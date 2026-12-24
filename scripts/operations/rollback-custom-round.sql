-- Usage: psql -v ON_ERROR_STOP=1 -v batch_key='<recorded batch key>' -f scripts/operations/rollback-custom-round.sql
-- Run ONLY against the intended database, with explicit operator approval.
-- Refuses to remove a round after match activity or any new partner/code claim.
begin;
select set_config('rallora.rollback_batch', :'batch_key', true);
do $$
declare b rallora_private.custom_round_batches%rowtype; club uuid;
begin
  select * into b from rallora_private.custom_round_batches
    where batch_key=current_setting('rallora.rollback_batch') for update;
  if not found or b.rolled_back_at is not null then raise exception 'No outstanding amendment batch'; end if;
  perform id from public.seasons where id=any(b.old_season_ids||b.new_season_ids) for update;
  if (select count(*) from public.seasons where id=any(b.new_season_ids))<>cardinality(b.new_season_ids)
    or exists(select 1 from public.seasons where previous_season_id=any(b.new_season_ids))
    or exists(select 1 from public.seasons where id=any(b.old_season_ids) and status<>'completed')
    or exists(select 1 from public.seasons where id=any(b.new_season_ids) and status not in ('active','draft')) then
    raise exception 'Round lineage/state changed; manual review required';
  end if;
  select club_id into strict club from public.seasons where id=b.old_season_ids[1];
  if exists(select 1 from public.seasons where id=any(b.old_season_ids||b.new_season_ids) and club_id<>club) then
    raise exception 'Batch spans multiple clubs';
  end if;
  if exists(select 1 from public.fixtures f where f.season_id=any(b.new_season_ids) and
      (f.status<>'open' or f.arrangement_status<>'not_arranged' or f.booking_starts_at is not null
       or exists(select 1 from public.results r where r.fixture_id=f.id)
       or exists(select 1 from public.result_submissions r where r.fixture_id=f.id)
       or exists(select 1 from public.rallora_fixture_messages m where m.fixture_id=f.id)
       or exists(select 1 from public.rallora_fixture_arrangements a where a.fixture_id=f.id)
       or exists(select 1 from public.rallora_fixture_player_actions a where a.fixture_id=f.id)))
    or exists(select 1 from rallora_private.restricted_pair_entries e join public.teams t on t.id=e.team_id
       join public.divisions d on d.id=t.division_id where d.season_id=any(b.new_season_ids) and e.used_at is not null)
    or exists(select 1 from public.rallora_team_member_invites i where i.season_id=any(b.new_season_ids) and i.claimed_at>b.created_at)
    or exists(select 1 from public.rallora_team_applications a where a.season_id=any(b.new_season_ids) and a.created_at>b.created_at)
    or exists(select 1 from public.rallora_player_movements m where m.season_id=any(b.new_season_ids))
    or exists(select 1 from public.rallora_team_withdrawals w where w.season_id=any(b.new_season_ids))
    or exists(select 1 from public.rallora_division_round_movement_history h where h.season_id=any(b.new_season_ids)) then
    raise exception 'Round has player activity; manual review required, no rows changed';
  end if;
  -- Stop pending delivery. Already sent messages cannot be recalled.
  update public.rallora_delivery_queue q set status='cancelled'
    where q.status='queued' and q.club_id=club and (
      exists(select 1 from unnest(b.new_season_ids) x where q.event_key like 'cycle:'||x::text||':%')
      or exists(select 1 from public.rallora_team_member_invites i where i.season_id=any(b.new_season_ids) and i.id=q.invite_id)
      or exists(select 1 from public.fixtures f where f.season_id=any(b.new_season_ids) and f.id=q.fixture_id));
  delete from public.rallora_notifications n where n.club_id=club and n.created_at=b.created_at
    and n.notification_type='captain_assigned' and exists(select 1 from public.rallora_team_roster_memberships m
      where m.season_id=any(b.new_season_ids) and m.player_user_id=n.recipient_user_id);
  delete from public.fixtures where season_id=any(b.new_season_ids);
  -- Division movement overrides use non-cascading foreign keys. Only delete
  -- the new-round copies after confirming no subsequent movement-setting history.
  delete from public.rallora_division_round_movement where season_id=any(b.new_season_ids);
  delete from public.seasons where id=any(b.new_season_ids);
  update public.seasons set status='active' where id=any(b.old_season_ids);
  update rallora_private.custom_round_batches set rolled_back_at=now() where batch_key=b.batch_key;
end $$;
commit;
