begin;
do $$
declare
  club uuid := gen_random_uuid();
  season uuid := gen_random_uuid();
  division uuid := gen_random_uuid();
  home uuid := gen_random_uuid();
  away uuid := gen_random_uuid();
  fixture uuid := gen_random_uuid();
  admin uuid := '00000000-0000-0000-0000-000000000999';
  player uuid := gen_random_uuid();
  request uuid;
begin
  if has_function_privilege('anon','public.rallora_forfeit_match(uuid,uuid,boolean,integer[])','execute') then
    raise exception 'Anonymous users can call the forfeit function';
  end if;
  perform set_config('request.jwt.claim.sub', admin::text, true);
  insert into public.clubs(id,slug,name) values(club,'forfeit-test','Forfeit club');
  insert into public.rallora_club_memberships(club_id,user_id,role,status) values(club,admin,'organiser','active');
  insert into auth.users(id,email) values(player,'forfeit-player@example.invalid');
  insert into public.seasons(id,club_id,name,status,starts_on,ends_on)
    values(season,club,'Forfeit league','draft',current_date,current_date+14);
  insert into public.club_rules(id,club_id,season_id,forfeit_win_points,forfeit_loss_points)
    values(gen_random_uuid(),club,null,3,0),(gen_random_uuid(),club,season,5,1);
  insert into public.divisions(id,season_id,name) values(division,season,'Forfeit division');
  insert into public.teams(id,division_id,name) values(home,division,'Home pair'),(away,division,'Away pair');
  insert into public.fixtures(id,season_id,division_id,home_team_id,away_team_id,play_by,available_from,status)
    values(fixture,season,division,home,away,current_date+7,current_date-1,'open');
  insert into public.rallora_team_registration_requests(club_id,season_id,division_id,team_id,player_user_id,player_name,status)
    values(club,season,division,home,player,'Home player','approved') returning id into request;
  insert into public.rallora_team_roster_memberships(registration_request_id,club_id,season_id,division_id,team_id,player_user_id,role)
    values(request,club,season,division,home,player,'player');
  update public.seasons set status='active' where id=season;

  perform set_config('request.jwt.claim.sub',player::text,true);
  set local role authenticated;
  if public.rallora_forfeit_match(fixture,home,false) is distinct from array[5,1] then
    raise exception 'Preview ignored custom points';
  end if;
  begin
    perform public.rallora_forfeit_match(fixture,away,false,array[5,1]);
    raise exception using errcode='check_violation', message='Player forfeited the opposing team';
  exception when raise_exception then null;
  end;
  begin
    perform public.rallora_forfeit_match(fixture,away,true,array[5,1]);
    raise exception using errcode='check_violation', message='Player used the admin action';
  exception when raise_exception then null;
  end;
  begin
    perform public.rallora_forfeit_match(fixture,home,false,array[3,0]);
    raise exception using errcode='check_violation', message='Stale points were accepted';
  exception when raise_exception then null;
  end;
  perform public.rallora_forfeit_match(fixture,home,false,array[5,1]);
  begin
    perform public.rallora_forfeit_match(fixture,home,false,array[5,1]);
    raise exception using errcode='check_violation', message='Duplicate forfeit was accepted';
  exception when raise_exception then null;
  end;
  reset role;
  if not exists(select 1 from public.results where fixture_id=fixture and winner_team_id=away
    and status='confirmed' and home_score is null and away_score is null)
    or not exists(select 1 from public.standings where season_id=season and team_id=away and won=1 and points=5 and score_diff=0)
    or not exists(select 1 from public.standings where season_id=season and team_id=home and lost=1 and points=1 and score_diff=0)
    or not exists(select 1 from public.rallora_fixture_player_actions where fixture_id=fixture and actor_user_id=player and action='player_forfeit')
  then raise exception 'Player forfeit, standings or audit row is incorrect'; end if;

  insert into public.fixtures(season_id,division_id,home_team_id,away_team_id,week_number,play_by,available_from,status)
    values(season,division,home,away,2,current_date+7,current_date-1,'open') returning id into fixture;
  perform set_config('request.jwt.claim.sub',admin::text,true);
  set local role authenticated;
  perform public.rallora_forfeit_match(fixture,away,true,array[5,1]);
  reset role;
  if not exists(select 1 from public.results where fixture_id=fixture and winner_team_id=home and status='admin_override')
    or not exists(select 1 from public.fixtures where id=fixture and status='forfeit')
    or not exists(select 1 from public.rallora_fixture_player_actions where fixture_id=fixture and actor_user_id=admin and action='admin_forfeit')
  then raise exception 'Admin did not record the selected pair as forfeited'; end if;
end;
$$;
rollback;
