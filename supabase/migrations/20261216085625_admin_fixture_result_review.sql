begin;

-- Only the organiser can reverse an official single-match forfeit. Preserve the
-- original fixture, no-play score difference, and the previous result note.
create function rallora_private.admin_correct_forfeit(
  p_fixture_id uuid, p_losing_team_id uuid, p_expected_winner_id uuid,
  p_expected_points integer[], p_reason text
)
returns integer[] language plpgsql security definer set search_path = '' as $$
declare
  f public.fixtures%rowtype;
  s public.seasons%rowtype;
  r public.results%rowtype;
  winner uuid;
  points integer[];
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not public.rallora_can_manage_fixture(p_fixture_id) then
    raise exception 'Not authorised for this fixture';
  end if;

  -- Lock the current round before the teams and fixture, as in player forfeits.
  select * into f from public.fixtures where id = p_fixture_id;
  select * into s from public.seasons where id = f.season_id for update;
  perform id from public.teams where id in (f.home_team_id, f.away_team_id) order by id for share;
  select * into f from public.fixtures where id = p_fixture_id for update;
  if f.id is null or not public.rallora_can_manage_fixture(f.id)
    or s.status is distinct from 'active' or f.status is distinct from 'forfeit'
    or exists (select 1 from public.seasons where previous_season_id = s.id) then
    raise exception 'Only a current recorded forfeit can be corrected';
  end if;
  if p_losing_team_id is null or p_losing_team_id not in (f.home_team_id, f.away_team_id) then
    raise exception 'Choose a pairing from this fixture';
  end if;

  select * into r from public.results where fixture_id = f.id for update;
  if r.id is null or r.status not in ('confirmed','admin_override')
    or r.winner_team_id is null or r.winner_team_id not in (f.home_team_id, f.away_team_id)
    or r.home_score is not null or r.away_score is not null then
    raise exception 'This fixture does not have an official single-match forfeit';
  end if;
  if p_expected_winner_id is distinct from r.winner_team_id then
    raise exception 'The recorded winner has changed. Refresh and review the forfeit again.';
  end if;
  winner := case when p_losing_team_id = f.home_team_id then f.away_team_id else f.home_team_id end;
  if winner = r.winner_team_id then raise exception 'Choose the pair that actually conceded'; end if;

  select array[coalesce(forfeit_win_points, 3), coalesce(forfeit_loss_points, 0)] into points
  from public.club_rules cr
  where cr.club_id = s.club_id and (cr.season_id = s.id or cr.season_id is null)
  order by (cr.season_id = s.id) desc nulls last,
    cr.updated_at desc nulls last, cr.created_at desc nulls last, cr.id
  limit 1 for share;
  points := coalesce(points, array[3, 0]);

  if p_expected_points is null then return points; end if;
  if p_expected_points is distinct from points then
    raise exception 'The league points have changed. Close this window and review the forfeit again.';
  end if;
  if nullif(trim(p_reason),'') is null or length(trim(p_reason)) > 500 then
    raise exception 'Enter a reason of 1 to 500 characters';
  end if;

  update public.results set winner_team_id = winner, status = 'admin_override',
    confirmed_at = now(),
    notes = concat_ws(E'\n', nullif(r.notes,''), 'Forfeit correction: ' || trim(p_reason))
  where id = r.id;
  -- Updating the official result invokes the existing standings refresh trigger.
  insert into public.rallora_fixture_player_actions(fixture_id, actor_user_id, action)
    values (f.id, auth.uid(), 'admin_correct_forfeit');
  return points;
end;
$$;

create function public.rallora_admin_correct_forfeit(
  p_fixture_id uuid, p_losing_team_id uuid, p_expected_winner_id uuid,
  p_expected_points integer[] default null, p_reason text default null
)
returns integer[] language sql security invoker set search_path = '' as $$
  select rallora_private.admin_correct_forfeit(p_fixture_id, p_losing_team_id,
    p_expected_winner_id, p_expected_points, p_reason);
$$;

-- Approve the exact pending score reviewed by an organiser. The player's
-- submission is preserved, and admin approval is not recorded as an opponent's
-- confirmation. A stale review cannot overwrite a changed or disputed score.
create function rallora_private.admin_approve_submission(
  p_submission_id uuid, p_expected_updated_at timestamptz
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  sub public.result_submissions%rowtype;
  f public.fixtures%rowtype;
  s public.seasons%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into sub from public.result_submissions where id = p_submission_id;
  if sub.id is null or not public.rallora_can_manage_fixture(sub.fixture_id) then
    raise exception 'Not authorised for this fixture';
  end if;

  select * into f from public.fixtures where id = sub.fixture_id;
  select * into s from public.seasons where id = f.season_id for update;
  perform id from public.teams where id in (f.home_team_id, f.away_team_id) order by id for share;
  select * into f from public.fixtures where id = sub.fixture_id for update;
  select * into sub from public.result_submissions where id = p_submission_id for update;
  if sub.id is null or f.id is null or sub.fixture_id is distinct from f.id
    or not public.rallora_can_manage_fixture(f.id)
    or s.status is distinct from 'active' or f.status is distinct from 'submitted'
    or exists (select 1 from public.seasons where previous_season_id = s.id) then
    raise exception 'This fixture is no longer available for review';
  end if;
  if sub.status is distinct from 'pending_opponent'
    or p_expected_updated_at is null or p_expected_updated_at is distinct from sub.updated_at then
    raise exception 'The submission has changed. Refresh and review the latest result.';
  end if;
  if exists (select 1 from public.results where fixture_id = f.id and status in ('confirmed','admin_override'))
    or exists (select 1 from public.result_submissions where fixture_id = f.id and id <> sub.id
      and status in ('pending_opponent','disputed')) then
    raise exception 'Review the current fixture and its other results before approving';
  end if;
  if sub.submitting_team_id not in (f.home_team_id, f.away_team_id)
    or (sub.winner_team_id is not null and sub.winner_team_id not in (f.home_team_id, f.away_team_id))
    or nullif(trim(sub.home_score),'') is null or nullif(trim(sub.away_score),'') is null
    or length(sub.home_score) > 100 or length(sub.away_score) > 100 then
    raise exception 'The submitted result is incomplete or invalid; use Result recovery';
  end if;

  update public.result_submissions set status = 'admin_approved',
    confirmed_at = now(), reviewed_by_user_id = auth.uid(), reviewed_at = now(),
    opponent_confirmed_by_user_id = null, opponent_confirmed_by_email = null,
    updated_at = now()
  where id = sub.id;
  update public.fixtures set status = 'confirmed' where id = f.id;
  insert into public.results(fixture_id, home_score, away_score, winner_team_id, notes, status, confirmed_at)
    values(f.id, sub.home_score, sub.away_score, sub.winner_team_id, sub.notes, 'admin_override', now())
    on conflict(fixture_id) do update set home_score = excluded.home_score,
      away_score = excluded.away_score, winner_team_id = excluded.winner_team_id,
      notes = excluded.notes, status = 'admin_override', confirmed_at = now();
  -- Existing submission triggers record the actor and notify both teams;
  -- the official-results trigger refreshes the standings.
end;
$$;

create function public.rallora_admin_approve_submission(
  p_submission_id uuid, p_expected_updated_at timestamptz
)
returns void language sql security invoker set search_path = '' as $$
  select rallora_private.admin_approve_submission(p_submission_id, p_expected_updated_at);
$$;

revoke all on function rallora_private.admin_correct_forfeit(uuid,uuid,uuid,integer[],text),
  public.rallora_admin_correct_forfeit(uuid,uuid,uuid,integer[],text),
  rallora_private.admin_approve_submission(uuid,timestamptz),
  public.rallora_admin_approve_submission(uuid,timestamptz) from public, anon, authenticated;
grant execute on function rallora_private.admin_correct_forfeit(uuid,uuid,uuid,integer[],text),
  public.rallora_admin_correct_forfeit(uuid,uuid,uuid,integer[],text),
  rallora_private.admin_approve_submission(uuid,timestamptz),
  public.rallora_admin_approve_submission(uuid,timestamptz) to authenticated;

commit;
