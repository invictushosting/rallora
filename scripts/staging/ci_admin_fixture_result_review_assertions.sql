-- Transactional synthetic tenant: no real fixtures or messages are changed.
begin;
do $$
declare
  c uuid := gen_random_uuid(); other_club uuid := gen_random_uuid();
  s uuid := gen_random_uuid(); d uuid := gen_random_uuid();
  h uuid := gen_random_uuid(); a uuid := gen_random_uuid();
  f uuid := gen_random_uuid(); played_fixture uuid; draw_fixture uuid; disputed_fixture uuid;
  manager uuid := gen_random_uuid(); other_manager uuid := gen_random_uuid();
  home_player uuid := gen_random_uuid(); away_player uuid := gen_random_uuid();
  req uuid; sub uuid; draw_sub uuid; disputed_sub uuid; version_at timestamptz;
begin
  if has_function_privilege('anon','public.rallora_admin_correct_forfeit(uuid,uuid,uuid,integer[],text)','execute')
    or has_function_privilege('anon','rallora_private.admin_correct_forfeit(uuid,uuid,uuid,integer[],text)','execute')
    or has_function_privilege('anon','public.rallora_admin_approve_submission(uuid,timestamptz)','execute')
    or has_function_privilege('anon','rallora_private.admin_approve_submission(uuid,timestamptz)','execute') then
    raise exception 'Anonymous caller can use admin review';
  end if;
  insert into auth.users(id,email) values
    (manager,manager::text||'@example.invalid'),(other_manager,other_manager::text||'@example.invalid'),
    (home_player,home_player::text||'@example.invalid'),(away_player,away_player::text||'@example.invalid');
  perform set_config('request.jwt.claim.sub',manager::text,true);
  insert into public.clubs(id,slug,name) values
    (c,'review-'||c::text,'Review test'),(other_club,'review-'||other_club::text,'Other club');
  insert into public.rallora_club_memberships(club_id,user_id,role,status) values
    (c,manager,'organiser','active'),(other_club,other_manager,'organiser','active');
  insert into public.seasons(id,club_id,name,status,starts_on,ends_on)
    values(s,c,'Review test league','draft',current_date,current_date+14);
  insert into public.club_rules(id,club_id,season_id,forfeit_win_points,forfeit_loss_points,win_points,draw_points,loss_points)
    values(gen_random_uuid(),c,s,5,1,3,2,0);
  insert into public.divisions(id,season_id,name) values(d,s,'Review division');
  insert into public.teams(id,division_id,name) values(h,d,'Home pair'),(a,d,'Away pair');
  insert into public.fixtures(id,season_id,division_id,home_team_id,away_team_id,play_by,available_from,status)
    values(f,s,d,h,a,current_date+7,current_date,'open');
  insert into public.rallora_team_registration_requests(club_id,season_id,division_id,team_id,player_user_id,player_name,status)
    values(c,s,d,h,home_player,'Home player','approved') returning id into req;
  insert into public.rallora_team_roster_memberships(registration_request_id,club_id,season_id,division_id,team_id,player_user_id,role)
    values(req,c,s,d,h,home_player,'player');
  insert into public.rallora_team_registration_requests(club_id,season_id,division_id,team_id,player_user_id,player_name,status)
    values(c,s,d,a,away_player,'Away player','approved') returning id into req;
  insert into public.rallora_team_roster_memberships(registration_request_id,club_id,season_id,division_id,team_id,player_user_id,role)
    values(req,c,s,d,a,away_player,'player');
  update public.seasons set status='active' where id=s;

  perform set_config('request.jwt.claim.sub',home_player::text,true);
  set local role authenticated;
  perform public.rallora_forfeit_match(f,h,false,array[5,1]);
  begin
    perform public.rallora_admin_correct_forfeit(f,a,a,array[5,1],'Attempt');
    raise exception using errcode='check_violation',message='Player corrected a forfeit';
  exception when raise_exception then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub',other_manager::text,true);
  set local role authenticated;
  begin
    perform public.rallora_admin_correct_forfeit(f,a,a,array[5,1],'Attempt');
    raise exception using errcode='check_violation',message='Cross-club correction permitted';
  exception when raise_exception then null; end;
  reset role;

  perform set_config('request.jwt.claim.sub',manager::text,true);
  set local role authenticated;
  if public.rallora_admin_correct_forfeit(f,a,a) is distinct from array[5,1] then
    raise exception 'Correction preview used incorrect scoring';
  end if;
  begin
    perform public.rallora_admin_correct_forfeit(f,a,h,array[5,1],'Stale winner');
    raise exception using errcode='check_violation',message='Stale winner accepted';
  exception when raise_exception then null; end;
  begin
    perform public.rallora_admin_correct_forfeit(f,a,a,array[3,0],'Stale points');
    raise exception using errcode='check_violation',message='Stale points accepted';
  exception when raise_exception then null; end;
  begin
    perform public.rallora_admin_correct_forfeit(f,a,a,array[5,1],' ');
    raise exception using errcode='check_violation',message='Blank reason accepted';
  exception when raise_exception then null; end;
  reset role;
  if not exists(select 1 from public.results where fixture_id=f and winner_team_id=a and status='confirmed') then
    raise exception 'Preview or rejected change altered original result';
  end if;
  set local role authenticated;
  perform public.rallora_admin_correct_forfeit(f,a,a,array[5,1],'Away pair conceded');
  begin
    perform public.rallora_admin_correct_forfeit(f,a,a,array[5,1],'Duplicate');
    raise exception using errcode='check_violation',message='Duplicate correction accepted';
  exception when raise_exception then null; end;
  reset role;
  if not exists(select 1 from public.results where fixture_id=f and winner_team_id=h and status='admin_override'
    and home_score is null and away_score is null and notes like '%Away pair conceded%')
    or not exists(select 1 from public.fixtures where id=f and status='forfeit')
    or not exists(select 1 from public.standings where season_id=s and team_id=h and played=1 and won=1 and points=5 and score_diff=0)
    or not exists(select 1 from public.standings where season_id=s and team_id=a and played=1 and lost=1 and points=1 and score_diff=0)
    or not exists(select 1 from public.rallora_fixture_player_actions where fixture_id=f and actor_user_id=manager and action='admin_correct_forfeit')
    then raise exception 'Incorrect reversal, scoring or audit row'; end if;

  insert into public.fixtures(season_id,division_id,home_team_id,away_team_id,week_number,play_by,available_from,status)
    values(s,d,h,a,2,current_date+7,current_date,'open') returning id into played_fixture;
  perform set_config('request.jwt.claim.sub',home_player::text,true);
  set local role authenticated;
  sub := public.rallora_submit_captain_result(played_fixture,'6,6','4,3',h,'Exact submitted score');
  select updated_at into version_at from public.result_submissions where id=sub;
  begin
    perform public.rallora_admin_approve_submission(sub,version_at);
    raise exception using errcode='check_violation',message='Player used admin approval';
  exception when raise_exception then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub',other_manager::text,true);
  set local role authenticated;
  begin
    perform public.rallora_admin_approve_submission(sub,version_at);
    raise exception using errcode='check_violation',message='Other club approved submission';
  exception when raise_exception then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub',manager::text,true);
  set local role authenticated;
  begin
    perform public.rallora_admin_approve_submission(sub,version_at-interval '1 second');
    raise exception using errcode='check_violation',message='Stale submission accepted';
  exception when raise_exception then null; end;
  reset role;
  if exists(select 1 from public.results where fixture_id=played_fixture) then
    raise exception 'Rejected approval created an official result';
  end if;
  set local role authenticated;
  perform public.rallora_admin_approve_submission(sub,version_at);
  begin
    perform public.rallora_admin_approve_submission(sub,version_at);
    raise exception using errcode='check_violation',message='Duplicate approval accepted';
  exception when raise_exception then null; end;
  begin
    perform public.rallora_admin_correct_forfeit(played_fixture,h,h,array[5,1],'Not a forfeit');
    raise exception using errcode='check_violation',message='Played result changed as forfeit';
  exception when raise_exception then null; end;
  reset role;
  if not exists(select 1 from public.result_submissions where id=sub and status='admin_approved'
    and reviewed_by_user_id=manager and reviewed_at is not null and opponent_confirmed_by_user_id is null)
    or not exists(select 1 from public.fixtures where id=played_fixture and status='confirmed')
    or not exists(select 1 from public.results where fixture_id=played_fixture and status='admin_override'
      and winner_team_id=h and home_score='6,6' and away_score='4,3' and notes='Exact submitted score')
    or not exists(select 1 from public.standings where season_id=s and team_id=h and played=2 and won=2 and points=8 and score_diff=5)
    or not exists(select 1 from public.standings where season_id=s and team_id=a and played=2 and lost=2 and points=1 and score_diff=-5)
    or not exists(select 1 from public.rallora_fixture_player_actions where fixture_id=played_fixture and actor_user_id=manager and action='result_admin_approved')
    or (select count(distinct recipient_user_id) from public.rallora_notifications where source_submission_id=sub and notification_type='result_admin_approved')<>2
    then raise exception 'Admin approval failed score, actor, notification or points verification'; end if;

  insert into public.fixtures(season_id,division_id,home_team_id,away_team_id,week_number,play_by,available_from,status)
    values(s,d,h,a,3,current_date+7,current_date,'open') returning id into draw_fixture;
  perform set_config('request.jwt.claim.sub',home_player::text,true);
  set local role authenticated;
  draw_sub := public.rallora_submit_captain_result(draw_fixture,'6,4','4,6',null,'Draw');
  select updated_at into version_at from public.result_submissions where id=draw_sub;
  reset role;
  perform set_config('request.jwt.claim.sub',manager::text,true);
  set local role authenticated;
  perform public.rallora_admin_approve_submission(draw_sub,version_at);
  reset role;
  if not exists(select 1 from public.results where fixture_id=draw_fixture and winner_team_id is null and status='admin_override')
    or not exists(select 1 from public.standings where season_id=s and team_id=h and played=3 and drawn=1 and points=10)
    or not exists(select 1 from public.standings where season_id=s and team_id=a and played=3 and drawn=1 and points=3)
    then raise exception 'Admin draw approval incorrect'; end if;

  insert into public.fixtures(season_id,division_id,home_team_id,away_team_id,week_number,play_by,available_from,status)
    values(s,d,h,a,4,current_date+7,current_date,'open') returning id into disputed_fixture;
  perform set_config('request.jwt.claim.sub',home_player::text,true);
  set local role authenticated;
  disputed_sub := public.rallora_submit_captain_result(disputed_fixture,'6,6','4,3',h);
  reset role;
  perform set_config('request.jwt.claim.sub',away_player::text,true);
  set local role authenticated;
  perform public.rallora_dispute_captain_result(disputed_sub,'Wrong score');
  select updated_at into version_at from public.result_submissions where id=disputed_sub;
  reset role;
  perform set_config('request.jwt.claim.sub',manager::text,true);
  set local role authenticated;
  begin
    perform public.rallora_admin_approve_submission(disputed_sub,version_at);
    raise exception using errcode='check_violation',message='Disputed result was approved as pending';
  exception when raise_exception then null; end;
  reset role;
  if exists(select 1 from public.results where fixture_id=disputed_fixture) then raise exception 'Dispute was changed'; end if;

  -- Archived rounds cannot be rewritten.
  update public.seasons set status='completed' where id=s;
  set local role authenticated;
  begin
    perform public.rallora_admin_correct_forfeit(f,h,h,array[5,1],'Closed round');
    raise exception using errcode='check_violation',message='Completed round forfeit changed';
  exception when raise_exception then null; end;
  reset role;
end;
$$;
rollback;
