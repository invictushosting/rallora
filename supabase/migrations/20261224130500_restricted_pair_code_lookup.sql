begin;
-- The verified account and high-entropy private code are required before
-- revealing the reserved pairing. Lookup does not claim or mutate the token.
create or replace function rallora_private.lookup_restricted_pair(p_slug text, p_code text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_uid uuid := auth.uid();
  v_pair jsonb;
  v_code text := lower(regexp_replace(coalesce(p_code,''),'[[:space:]]','','g'));
begin
  if v_uid is null or not exists(select 1 from auth.users u where u.id=v_uid and u.email_confirmed_at is not null and u.deleted_at is null) then
    raise exception 'Sign in with a verified account to check your registration code';
  end if;
  if v_code !~ '^[a-f0-9]{32}$' then
    raise exception 'Invalid, expired or already used registration code';
  end if;
  select jsonb_build_object('captain',t.player_one_name,'partner',t.player_two_name,'division',d.name)
  into v_pair
  from rallora_private.restricted_pair_entries e
  join public.teams t on t.id=e.team_id
  join public.divisions d on d.id=t.division_id
  join public.seasons s on s.id=d.season_id
  join public.clubs c on c.id=s.club_id
  where e.code_hash=pg_catalog.sha256(pg_catalog.convert_to(v_code,'UTF8'))
    and e.used_at is null and e.expires_at>now()
    and c.slug=p_slug and c.is_active and t.is_active
    and s.status in ('active','draft') and s.ends_on>=current_date
    and not exists(select 1 from public.seasons successor where successor.previous_season_id=s.id);
  if v_pair is null then raise exception 'Invalid, expired or already used registration code'; end if;
  return v_pair;
end $$;
revoke all on function rallora_private.lookup_restricted_pair(text,text) from public,anon,authenticated;
grant execute on function rallora_private.lookup_restricted_pair(text,text) to authenticated;
create or replace function public.rallora_lookup_restricted_pair(p_slug text,p_code text)
returns jsonb language sql stable security invoker set search_path='' as $$
select rallora_private.lookup_restricted_pair(p_slug,p_code);
$$;
revoke all on function public.rallora_lookup_restricted_pair(text,text) from public,anon,authenticated;
grant execute on function public.rallora_lookup_restricted_pair(text,text) to authenticated;
commit;
