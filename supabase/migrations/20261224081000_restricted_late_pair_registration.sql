begin;

-- Invitations reserve existing, administrator-approved fixture slots. No public
-- access to the token hash, and no change to the normal registration policies.
create table if not exists rallora_private.restricted_pair_entries (
  team_id uuid primary key references public.teams(id) on delete cascade,
  code_hash bytea not null unique,
  expires_at timestamptz not null,
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  check (octet_length(code_hash)=32)
);
alter table rallora_private.restricted_pair_entries enable row level security;
revoke all on rallora_private.restricted_pair_entries from public,anon,authenticated;

-- An internal operation record provides the predecessor hashes and exact successor
-- IDs required to verify or reverse a custom round without touching other leagues.
create table if not exists rallora_private.custom_round_batches (
  batch_key text primary key,
  old_season_ids uuid[] not null,
  new_season_ids uuid[] not null,
  before_history jsonb not null,
  created_at timestamptz not null default now(),
  rolled_back_at timestamptz
);
alter table rallora_private.custom_round_batches enable row level security;
revoke all on rallora_private.custom_round_batches from public,anon,authenticated;

create or replace function rallora_private.claim_restricted_pair(
  p_slug text, p_code text, p_captain text, p_partner text,
  p_partner_email text, p_phone text, p_captain_rating numeric, p_partner_rating numeric,
  p_playtomic_email text, p_partner_playtomic_email text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_entry rallora_private.restricted_pair_entries%rowtype;
  v_team public.teams%rowtype;
  v_season public.seasons%rowtype;
  v_club_slug text;
  v_partner_email text := lower(trim(coalesce(p_partner_email,'')));
  v_playtomic_email text := lower(trim(coalesce(p_playtomic_email,'')));
  v_partner_playtomic_email text := lower(trim(coalesce(p_partner_playtomic_email,'')));
  v_application uuid;
  v_request uuid;
  v_invite uuid;
begin
  if v_uid is null then raise exception 'Sign in to register'; end if;
  select lower(trim(email)) into v_email from auth.users
    where id=v_uid and email_confirmed_at is not null and deleted_at is null;
  if v_email is null then raise exception 'Verify your account email before registering'; end if;
  if coalesce(p_code,'') !~ '^[a-f0-9]{32}$' then
    raise exception 'Invalid, expired or already used registration code';
  end if;
  -- A season lock and the row lock serialize claims, duplicate detection and rollover.
  select e.* into v_entry from rallora_private.restricted_pair_entries e
    where e.code_hash=pg_catalog.sha256(pg_catalog.convert_to(p_code,'UTF8'));
  if not found then raise exception 'Invalid, expired or already used registration code'; end if;
  select s.* into v_season from public.teams t join public.divisions d on d.id=t.division_id
    join public.seasons s on s.id=d.season_id where t.id=v_entry.team_id for update of s;
  if not found then raise exception 'Invalid, expired or already used registration code'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_season.id::text,0));
  select e.* into v_entry from rallora_private.restricted_pair_entries e
    where e.team_id=v_entry.team_id and e.code_hash=pg_catalog.sha256(pg_catalog.convert_to(p_code,'UTF8')) for update;
  if not found or v_entry.used_at is not null or v_entry.expires_at<=now() then
    raise exception 'Invalid, expired or already used registration code';
  end if;
  select t.* into v_team from public.teams t where t.id=v_entry.team_id for update;
  select c.slug into v_club_slug from public.clubs c where c.id=v_season.club_id and c.is_active;
  if v_club_slug is distinct from p_slug or not coalesce(v_team.is_active,false)
     or v_season.status not in ('active','draft')
     or exists(select 1 from public.seasons s where s.previous_season_id=v_season.id)
     or v_season.ends_on < current_date
     or lower(trim(coalesce(p_captain,''))) is distinct from lower(trim(v_team.player_one_name))
     or lower(trim(coalesce(p_partner,''))) is distinct from lower(trim(v_team.player_two_name)) then
    raise exception 'This registration code is not valid for the supplied pairing';
  end if;
  if v_partner_email=v_email or char_length(v_partner_email)>254
     or v_partner_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     or char_length(coalesce(p_phone,''))>40
     or p_captain_rating is null or p_partner_rating is null
     or p_captain_rating not between 0 and 7 or p_partner_rating not between 0 and 7 then
    raise exception 'Enter distinct contact emails and both Playtomic ratings (0–7)';
  end if;
  if v_playtomic_email='' then v_playtomic_email:=v_email; end if;
  if v_partner_playtomic_email='' then v_partner_playtomic_email:=v_partner_email; end if;
  if char_length(v_playtomic_email)>254 or char_length(v_partner_playtomic_email)>254
     or v_playtomic_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     or v_partner_playtomic_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'Enter valid Playtomic emails';
  end if;
  if exists(select 1 from public.rallora_team_applications where created_team_id=v_team.id)
     or exists(select 1 from public.rallora_team_roster_memberships where team_id=v_team.id)
     or exists(select 1 from public.rallora_team_roster_memberships m join auth.users u on u.id=m.player_user_id
        where m.season_id=v_season.id and (m.player_user_id=v_uid or lower(trim(u.email))=v_partner_email))
     or exists(select 1 from public.rallora_team_applications a join auth.users u on u.id=a.requested_by
        where a.season_id=v_season.id and a.status in ('pending','approved')
        and (lower(trim(a.partner_email)) in (v_email,v_partner_email) or lower(trim(u.email)) in (v_email,v_partner_email))) then
    raise exception 'One of these players already has a registration in this round';
  end if;

  -- Bind the existing reserved team; never create a second team or regenerate matches.
  update public.teams set player_one_email=v_email,player_two_email=v_partner_email,
    player_one_rating=p_captain_rating,player_two_rating=p_partner_rating,
    player_one_rating_source='manual',player_two_rating_source='manual'
    where id=v_team.id;
  insert into public.rallora_player_profiles(user_id,display_name,phone,playtomic_rating,playtomic_email)
  values(v_uid,v_team.player_one_name,nullif(trim(p_phone),''),p_captain_rating,v_playtomic_email)
  on conflict(user_id) do update set display_name=excluded.display_name,phone=coalesce(excluded.phone,public.rallora_player_profiles.phone),
    playtomic_rating=excluded.playtomic_rating,playtomic_email=excluded.playtomic_email,updated_at=now();

  insert into public.rallora_team_applications(club_id,season_id,division_id,requested_by,team_name,
    captain_name,captain_phone,captain_playtomic_rating,partner_name,partner_email,partner_playtomic_email,
    partner_playtomic_rating,status,organiser_note,created_team_id)
  values(v_season.club_id,v_season.id,v_team.division_id,v_uid,v_team.name,
    v_team.player_one_name,nullif(trim(p_phone),''),p_captain_rating,v_team.player_two_name,v_partner_email,
    v_partner_playtomic_email,p_partner_rating,'pending','Pre-approved restricted late entry',v_team.id)
  returning id into v_application;
  insert into public.rallora_team_registration_requests(club_id,season_id,division_id,team_id,player_user_id,player_name,
    player_phone,status,organiser_note,reviewed_at)
  values(v_season.club_id,v_season.id,v_team.division_id,v_team.id,v_uid,v_team.player_one_name,
    nullif(trim(p_phone),''),'approved','Pre-approved restricted late entry',now()) returning id into v_request;
  insert into public.rallora_team_roster_memberships(registration_request_id,club_id,season_id,division_id,team_id,player_user_id,role)
  values(v_request,v_season.club_id,v_season.id,v_team.division_id,v_team.id,v_uid,'captain');
  insert into public.rallora_team_member_invites(team_application_id,club_id,season_id,division_id,team_id,invited_name,invited_email,playtomic_rating)
  values(v_application,v_season.club_id,v_season.id,v_team.division_id,v_team.id,v_team.player_two_name,v_partner_email,p_partner_rating)
  returning id into v_invite;
  update public.rallora_team_applications set status='approved',partner_invite_id=v_invite,reviewed_at=now(),updated_at=now()
  where id=v_application;
  -- Suppress the generic pending-review message; this pre-approved entry is already live.
  delete from public.rallora_delivery_queue where club_id=v_season.club_id and event_key='application:'||v_application
    and status='queued';
  perform rallora_private.enqueue_message(v_season.club_id,null,v_partner_email,'registration','invite:'||v_invite,
    'Your pairing is ready to join','Your pairing has been approved. Sign in or create your account using this email address to claim your place.',
    '/clubs/'||v_club_slug||'/join-team?invite='||v_invite,null,v_invite);
  update rallora_private.restricted_pair_entries set used_by=v_uid,used_at=now() where team_id=v_team.id;
  return jsonb_build_object('team_id',v_team.id,'partner_invite_id',v_invite);
end $$;
revoke all on function rallora_private.claim_restricted_pair(text,text,text,text,text,text,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function rallora_private.claim_restricted_pair(text,text,text,text,text,text,numeric,numeric,text,text) to authenticated;

create or replace function public.rallora_claim_restricted_pair(
  p_slug text, p_code text, p_captain text, p_partner text,
  p_partner_email text, p_phone text, p_captain_rating numeric, p_partner_rating numeric,
  p_playtomic_email text, p_partner_playtomic_email text
) returns jsonb language sql security invoker set search_path='' as $$
  select rallora_private.claim_restricted_pair(p_slug,p_code,p_captain,p_partner,p_partner_email,p_phone,
    p_captain_rating,p_partner_rating,p_playtomic_email,p_partner_playtomic_email);
$$;
revoke all on function public.rallora_claim_restricted_pair(text,text,text,text,text,text,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function public.rallora_claim_restricted_pair(text,text,text,text,text,text,numeric,numeric,text,text) to authenticated;
commit;
