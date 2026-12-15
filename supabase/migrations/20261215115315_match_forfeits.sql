begin;

-- The private implementation can write an official result on behalf of a roster
-- member. The public wrapper runs with the caller's privileges.
create function rallora_private.forfeit_match(
  p_fixture_id uuid, p_losing_team_id uuid, p_as_admin boolean, p_expected_points integer[]
)
returns integer[] language plpgsql security definer set search_path = '' as $$
declare
  fixture public.fixtures%rowtype;
  season public.seasons%rowtype;
  winner uuid;
  points integer[];
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;

  select * into fixture from public.fixtures where id = p_fixture_id;
  -- Take locks in the same order as player result submission and roster changes.
  if p_expected_points is not null then
    select * into season from public.seasons where id = fixture.season_id for update;
    perform id from public.teams where id in (fixture.home_team_id, fixture.away_team_id) order by id for share;
    select * into fixture from public.fixtures where id = p_fixture_id for update;
  else
    select * into season from public.seasons where id = fixture.season_id;
  end if;

  if fixture.id is null or p_losing_team_id is null
    or p_losing_team_id not in (fixture.home_team_id, fixture.away_team_id) then
    raise exception 'Choose a pairing from this fixture';
  end if;

  if p_as_admin is true then
    if not public.rallora_can_manage_fixture(fixture.id) then raise exception 'Not authorised for this fixture'; end if;
  elsif not rallora_private.is_fixture_player(fixture.id, p_losing_team_id) then
    raise exception 'You can only forfeit for your own pairing';
  end if;

  if season.status <> 'active' or fixture.status <> 'open'
    or (p_as_admin is not true and fixture.available_from > (now() at time zone 'Europe/London')::date)
    or exists (select 1 from public.seasons where previous_season_id = season.id)
    or exists (select 1 from public.results where fixture_id = fixture.id)
    or exists (select 1 from public.result_submissions where fixture_id = fixture.id
      and status in ('pending_opponent','confirmed_by_opponent','admin_approved','disputed')) then
    raise exception 'This fixture is no longer available to forfeit';
  end if;

  select array[coalesce(forfeit_win_points, 3), coalesce(forfeit_loss_points, 0)] into points
  from public.club_rules cr
  where cr.club_id = season.club_id and (cr.season_id = season.id or cr.season_id is null)
  order by (cr.season_id = season.id) desc nulls last,
    cr.updated_at desc nulls last, cr.created_at desc nulls last, cr.id
  limit 1 for share;
  points := coalesce(points, array[3, 0]);
  if p_expected_points is null then return points; end if;
  if p_expected_points is distinct from points then
    raise exception 'The league points have changed. Close this window and review the forfeit again.';
  end if;

  winner := case when p_losing_team_id = fixture.home_team_id then fixture.away_team_id else fixture.home_team_id end;
  update public.fixtures set status = 'forfeit' where id = fixture.id;
  insert into public.results (fixture_id, winner_team_id, status, confirmed_at)
  values (fixture.id, winner, case when p_as_admin is true then 'admin_override' else 'confirmed' end, now());
  insert into public.rallora_fixture_player_actions (fixture_id, actor_user_id, action)
  values (fixture.id, auth.uid(), case when p_as_admin is true then 'admin_forfeit' else 'player_forfeit' end);
  return points;
end;
$$;

create function public.rallora_forfeit_match(
  p_fixture_id uuid, p_losing_team_id uuid, p_as_admin boolean, p_expected_points integer[] default null
)
returns integer[] language sql security invoker set search_path = '' as $$
  select rallora_private.forfeit_match(p_fixture_id, p_losing_team_id, p_as_admin, p_expected_points);
$$;

revoke all on function rallora_private.forfeit_match(uuid,uuid,boolean,integer[]),
  public.rallora_forfeit_match(uuid,uuid,boolean,integer[]) from public, anon, authenticated;
grant execute on function rallora_private.forfeit_match(uuid,uuid,boolean,integer[]),
  public.rallora_forfeit_match(uuid,uuid,boolean,integer[]) to authenticated;

commit;
