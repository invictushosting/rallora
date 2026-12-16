"use client";

import {BYE_LABEL, fixtureIsCompetitive} from "@/lib/leagues/fixture-discovery";

import RalloraLogo from "@/app/components/rallora-logo";
import SupportForm from "@/app/components/support-form";
import Loading from "@/app/loading";
import MatchScore from "@/app/components/match-score";
import ForfeitMatch from "@/app/components/forfeit-match";
import EditResult from "@/app/components/edit-result";
import ResultForm, { type ResultValues } from "@/app/components/result-form";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase";
import styles from "./admin.module.css";
import {fixturePlayerLabel} from "@/lib/fixture-rosters";
import ClubEditor, { type EditableClub, type EditableSeason } from "./club-editor";
import PrizePlanner from "./prize-planner";
import { isAwaitingConfirmation, isFinalFixture, isForfeited, OFFICIAL_RESULT_STATUSES } from "@/lib/leagues/result-workflow";
import PaymentSetup from "./payment-setup";
import SponsorManager from "./sponsor-manager";

type Club = EditableClub;
type LeagueRule = { key:string; label:string; text:string; enabled:boolean; custom?:boolean };
type Season = { round_windows: import("@/lib/competition-schedule").RoundWindow[]; competition_ends_on:string|null; starts_on:string|null; ends_on:string|null; previous_season_id:string|null; rolling_cycle_number:number; id: string; club_id: string; name: string; status: string; fixture_schedule_mode: "weekly" | "date_window"; registration_opens_at:string|null; registration_closes_at:string|null; registration_published:boolean; league_format:"standard"|"promotion_relegation_cycles"; teams_per_division:number|null; matches_per_cycle:number|null; division_assignment_mode:"manual"|"combined_rating"; max_divisions:number|null; allow_overflow_when_uneven:boolean; promotion_places:number; relegation_places:number; cycle_match_mode:"single_round_robin"|"double_round_robin"; require_cycle_completion:boolean; league_rules:LeagueRule[] };
type ApplicationRatings = {created_team_id:string|null;captain_name:string;partner_name:string;captain_playtomic_rating:number|null;partner_playtomic_rating:number|null};
function registrationRating(name:string|null,application:ApplicationRatings|undefined):number|null {
  if(!name||!application)return null;
  const normalise=(value:string)=>value.trim().replace(/\s+/g," ").toLowerCase();
  const player=normalise(name);
  if(player===normalise(application.captain_name))return application.captain_playtomic_rating;
  if(player===normalise(application.partner_name))return application.partner_playtomic_rating;
  return null;
}
type Membership = { club_id: string; user_id: string; role: string; status: string };
type DivisionSummary = { id: string; name: string; sort_order: number;
  teams: { id: string; name: string; player_one_name:string|null; player_two_name:string|null; player_one_email:string|null; player_two_email:string|null; player_one_rating:number|null; player_two_rating:number|null; roster_version:number }[] };
type AdminFixture = { id:string; season_id:string; division_id:string; home_team_id:string; away_team_id:string; week_number:number; play_by:string; status:string; home_player_names:(string|null)[]|null;away_player_names:(string|null)[]|null; home_label?:string; away_label?:string; result_id?:string|null; result_score?:string|null; submission_id?:string|null; submission_status?:string|null; submission_updated_at?:string|null; submitted_winner_team_id?:string|null; home_score?:string|null; away_score?:string|null; winner_team_id?:string|null; submitted_home_score?:string|null; submitted_away_score?:string|null; dispute_note?:string|null };
type Summary = {
  season: Season;
  divisions: number;
  teams: number;
  fixtures: number;
  confirmed: number;
  outstanding: number;
  awaitingResult: number;
  overdue: number;
  registrations: number;
  divisionSummaries: DivisionSummary[];
};
type PlaytomicBooking = { manual?:boolean;  matched_fixture_id:string|null; matched_player_count:number; match_state:"unmatched"|"possible"|"confirmed"|"ignored"; booking_status:string; starts_at:string; ends_at:string; court:string|null };
type View =
  | { status: "loading" | "signed_out" | "forbidden" | "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; club: Club; role: string; summaries: Summary[]; sponsors: number; fixtures: AdminFixture[]; playtomicConnected: boolean; playtomicBookings: PlaytomicBooking[] };

export default function ClubAdministration() {
  const params = useParams();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const supabase = useMemo(() => createClient(), []);
  const [view, setView] = useState<View>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signInLoading, setSignInLoading] = useState(false);
  const [signInError, setSignInError] = useState("");
  const [fixtureView, setFixtureView] = useState<"all"|"outstanding"|"booked"|"awaiting"|"confirmation"|"attention"|"played"|"disputed"|null>(null);
  const [reminderNotice, setReminderNotice] = useState("");
  const [resultBusy, setResultBusy] = useState("");
  const [approvalError, setApprovalError] = useState("");
  const fixtureOpener = useRef<HTMLButtonElement | null>(null);
  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSignInError("");
    setSignInLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) throw error;
      setPassword("");
      // onAuthStateChange refreshes membership-checked club state.
    } catch (error) {
      setSignInError(error instanceof Error ? error.message : "Could not sign in.");
    } finally {
      setSignInLoading(false);
    }
  }
  async function signOut() {
    await supabase.auth.signOut();
    setView({ status: "signed_out" });
  }

  async function setPlaytomicLater(skip:boolean) {
    if (view.status !== "ready") return;
    const { error } = await supabase.from("clubs")
      .update({ playtomic_setup_choice: skip ? "later" : null })
      .eq("id", view.club.id);
    if (!error) setRevision((value)=>value+1);
  }

  useEffect(() => {
    let alive = true;

    async function load(options?: { showLoading?: boolean }) {
      if (alive && options?.showLoading) setView({ status: "loading" });
      try {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
          if (alive) setView({ status: "missing" });
          return;
        }
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError && authError.name !== "AuthSessionMissingError") throw authError;
        if (!user) {
          if (alive) setView({ status: "signed_out" });
          return;
        }

        const { data: club, error: clubError } = await supabase
          .from("clubs")
          .select("id,slug,name,short_name,primary_color,welcome_text,logo_url,cover_image_url,website_url,booking_url,contact_email,email_sender_name,venue_name,address_line_1,town,postcode,player_registration_terms,playtomic_setup_choice")
          .eq("slug", slug).maybeSingle();
        if (clubError) throw clubError;
        if (!club) {
          if (alive) setView({ status: "missing" });
          return;
        }

        // Access is based on the verified Supabase Auth user ID, not email or URL.
        // A club member can only inspect their own club; a platform admin can oversee all clubs.
        const [memberReply, platformReply] = await Promise.all([
          supabase.from("rallora_club_memberships")
            .select("club_id,user_id,role,status")
            .eq("club_id", club.id).eq("user_id", user.id)
            .eq("status", "active").maybeSingle(),
          supabase.from("rallora_platform_admins")
            .select("user_id").eq("user_id", user.id).maybeSingle(),
        ]);
        if (memberReply.error) throw memberReply.error;
        if (platformReply.error) throw platformReply.error;
        const member = memberReply.data as Membership | null;
        const isPlatformAdmin = Boolean(platformReply.data?.user_id === user.id);
        const isClubMember = Boolean(
          member && member.club_id === club.id && member.user_id === user.id &&
          member.status === "active" &&
          ["owner", "admin", "organiser"].includes(member.role),
        );
        if (!isClubMember && !isPlatformAdmin) {
          if (alive) setView({ status: "forbidden" });
          return;
        }

        const [seasonReply, sponsorReply, playtomicReply, bookingReply, arrangementsReply] = await Promise.all([
          supabase.from("seasons").select("id,club_id,name,status,starts_on,ends_on,competition_ends_on,round_windows,previous_season_id,rolling_cycle_number,fixture_schedule_mode,registration_opens_at,registration_closes_at,registration_published,league_format,teams_per_division,matches_per_cycle,division_assignment_mode,max_divisions,allow_overflow_when_uneven,promotion_places,relegation_places,cycle_match_mode,require_cycle_completion,league_rules")
            .eq("club_id", club.id).order("created_at", { ascending: false }),
          supabase.from("sponsors").select("id", { count: "exact", head: true })
            .eq("club_id", club.id).eq("is_active", true),
          supabase.from("rallora_club_integrations").select("status")
            .eq("club_id", club.id).eq("provider","playtomic").maybeSingle(),
          supabase.from("rallora_playtomic_bookings").select("matched_fixture_id,matched_player_count,match_state,booking_status,starts_at,ends_at,court")
            .eq("club_id", club.id),
          supabase.from("rallora_fixture_arrangements").select("fixture_id,starts_at,ends_at,court").eq("club_id",club.id),
        ]);
        if (seasonReply.error) throw seasonReply.error;
        if (sponsorReply.error) throw sponsorReply.error;
        if (playtomicReply.error) throw playtomicReply.error;
        if (bookingReply.error) throw bookingReply.error;
        if(arrangementsReply.error)throw arrangementsReply.error;

        const seasons = ((seasonReply.data ?? []) as Season[])
          .filter((season) => season.club_id === club.id);
        const allFixtures: AdminFixture[] = [];
        const summaries = await Promise.all(seasons.map(async (season) => {
          const [divisionReply, fixtureReply, registrationReply] = await Promise.all([
            supabase.from("divisions").select("id,name,sort_order")
              .eq("season_id", season.id).order("sort_order", { ascending: true }),
            supabase.from("fixtures").select("id,season_id,division_id,home_team_id,away_team_id,week_number,play_by,status,home_player_names,away_player_names")
              .eq("season_id", season.id),
            supabase.from("rallora_team_applications").select("id",{count:"exact",head:true})
              .eq("season_id", season.id).in("status",["pending","approved"]),
          ]);
          if (divisionReply.error) throw divisionReply.error;
          if (fixtureReply.error) throw fixtureReply.error;
          if (registrationReply.error) throw registrationReply.error;

          const divisionIds = (divisionReply.data ?? []).map((item) => item.id as string);
          const seasonFixtures = (fixtureReply.data ?? []) as AdminFixture[];

          const fixtureIds = seasonFixtures.map((item) => item.id);
          const [teamsReply, resultsReply, submissionsReply, applicationRatingsReply] = await Promise.all([
            divisionIds.length
              ? supabase.rpc("rallora_admin_season_teams",{p_season_id:season.id}).select("id,division_id,name,player_one_name,player_two_name,player_one_email,player_two_email,player_one_rating,player_two_rating,roster_version")
                  .in("division_id", divisionIds).order("name", { ascending: true })
              : Promise.resolve({ data: [] as { id: string; division_id: string; name: string; player_one_name:string|null; player_two_name:string|null; player_one_email:string|null; player_two_email:string|null; player_one_rating:number|null; player_two_rating:number|null; roster_version:number }[], error: null }),
            fixtureIds.length
              ? supabase.from("results").select("id,fixture_id,home_score,away_score,winner_team_id")
                  .in("fixture_id", fixtureIds).in("status", OFFICIAL_RESULT_STATUSES)
              : Promise.resolve({ data: [] as { id:string; fixture_id: string; home_score:string|null; away_score:string|null; winner_team_id:string|null }[], error: null }),
            fixtureIds.length
              ? supabase.from("result_submissions").select("id,fixture_id,home_score,away_score,winner_team_id,notes,dispute_note,status,updated_at").in("fixture_id",fixtureIds).order("updated_at",{ascending:false}).order("id",{ascending:true})
              : Promise.resolve({ data: [] as { id:string; fixture_id:string; home_score:string|null; away_score:string|null; winner_team_id:string|null; notes:string|null; dispute_note:string|null; status:string; updated_at:string }[], error:null }),
            supabase.from("rallora_team_applications").select("created_team_id,captain_name,partner_name,captain_playtomic_rating,partner_playtomic_rating").eq("season_id",season.id).eq("status","approved"),
          ]);
          if (applicationRatingsReply.error) throw applicationRatingsReply.error;
          const applicationRatings = new Map(((applicationRatingsReply.data??[]) as ApplicationRatings[]).map(application=>[application.created_team_id,application]));
          if (teamsReply.error) throw teamsReply.error;
          if (resultsReply.error) throw resultsReply.error;
          if (submissionsReply.error) throw submissionsReply.error;
          const knownFixtureIds = new Set(fixtureIds);
          const roster = (teamsReply.data ?? []) as { id: string; division_id: string; name: string; player_one_name:string|null; player_two_name:string|null; player_one_email:string|null; player_two_email:string|null; player_one_rating:number|null; player_two_rating:number|null; roster_version:number }[];
          const labels = new Map(roster.map((team)=>[team.id,[team.player_one_name,team.player_two_name].filter(Boolean).join(" / ") || "Players to be confirmed"]));
          const resultByFixture = new Map((resultsReply.data ?? []).map((result)=>[result.fixture_id,{id:result.id as string,home_score:result.home_score,away_score:result.away_score,winner_team_id:result.winner_team_id,score:[result.home_score,result.away_score].filter(Boolean).join(" : ") || null}]));
          const submissionByFixture = new Map<string,{id:string;home_score:string|null;away_score:string|null;winner_team_id:string|null;notes:string|null;dispute_note:string|null;status:string;updated_at:string}>();
          for (const submission of (submissionsReply.data ?? [])) if (!submissionByFixture.has(submission.fixture_id)) submissionByFixture.set(submission.fixture_id,submission);
          allFixtures.push(...seasonFixtures.map((fixture)=>({...fixture,home_label:fixturePlayerLabel(fixture,fixture.home_team_id,labels.get(fixture.home_team_id)??"Players"),away_label:fixturePlayerLabel(fixture,fixture.away_team_id,labels.get(fixture.away_team_id)??"Players"),result_id:resultByFixture.get(fixture.id)?.id ?? null,result_score:resultByFixture.get(fixture.id)?.score ?? null,home_score:resultByFixture.get(fixture.id)?.home_score ?? null,away_score:resultByFixture.get(fixture.id)?.away_score ?? null,winner_team_id:resultByFixture.get(fixture.id)?.winner_team_id ?? null,submission_id:submissionByFixture.get(fixture.id)?.id ?? null,submission_status:submissionByFixture.get(fixture.id)?.status ?? null,submission_updated_at:submissionByFixture.get(fixture.id)?.updated_at ?? null,submitted_winner_team_id:submissionByFixture.get(fixture.id)?.winner_team_id ?? null,submitted_home_score:submissionByFixture.get(fixture.id)?.home_score ?? null,submitted_away_score:submissionByFixture.get(fixture.id)?.away_score ?? null,dispute_note:submissionByFixture.get(fixture.id)?.status==="disputed"?(submissionByFixture.get(fixture.id)?.dispute_note ?? submissionByFixture.get(fixture.id)?.notes) ?? null:null})));
          const divisionSummaries: DivisionSummary[] = (divisionReply.data ?? [])
            .map((division) => ({
              id: division.id as string,
              name: division.name as string,
              sort_order: division.sort_order as number,
              teams: roster.filter((team) => team.division_id === division.id)
                .map((team) => ({ id: team.id, name: team.name, roster_version: team.roster_version, player_one_name: team.player_one_name, player_two_name: team.player_two_name, player_one_email: team.player_one_email, player_two_email: team.player_two_email, player_one_rating: team.player_one_rating??registrationRating(team.player_one_name,applicationRatings.get(team.id)), player_two_rating: team.player_two_rating??registrationRating(team.player_two_name,applicationRatings.get(team.id)) })),
            }));
          return {
            season,
            divisions: divisionIds.length,
            teams: roster.length,
            fixtures: seasonFixtures.filter(fixtureIsCompetitive).length,
            confirmed: (resultsReply.data ?? [])
              .filter((result) => knownFixtureIds.has(result.fixture_id)).length,
            outstanding: seasonFixtures.filter((fixture) => fixtureIsCompetitive(fixture) && !isFinalFixture(fixture.status)).length,
            awaitingResult: seasonFixtures.filter((fixture) => fixture.status === "played" || fixture.status === "awaiting_result").length,
            overdue: seasonFixtures.filter((fixture) => fixtureIsCompetitive(fixture) && !isFinalFixture(fixture.status) && fixture.play_by && fixture.play_by < new Date().toISOString().slice(0,10)).length,
            registrations: registrationReply.count ?? 0,
            divisionSummaries,
          };
        }));
        if (alive) setView({
          status: "ready",
          club: club as Club,
          role: isClubMember ? member!.role : "platform administrator",
          summaries,
          sponsors: sponsorReply.count ?? 0,
          fixtures: allFixtures,
          playtomicConnected: playtomicReply.data?.status === "connected",
          playtomicBookings: [
            ...(arrangementsReply.data??[]).map(a=>({manual:true,matched_fixture_id:a.fixture_id,starts_at:a.starts_at,ends_at:a.ends_at,court:a.court,match_state:"confirmed" as const,matched_player_count:4,booking_status:new Date(a.ends_at)<new Date()?"FINISHED":"CONFIRMED"})),
            ...(bookingReply.data??[]).filter(b=>!(arrangementsReply.data??[]).some(a=>a.fixture_id===b.matched_fixture_id))
          ] as PlaytomicBooking[],
        });
      } catch (error) {
        if (alive) setView({
          status: "error",
          message: error instanceof Error ? error.message : "Could not load club administration.",
        });
      }
    }

    void load({ showLoading: revision === 0 });
    // Only reload after the Supabase callback completes, avoiding auth-client deadlocks.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { data: listener } = supabase.auth.onAuthStateChange(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void load({ showLoading: false }); }, 0);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      listener.subscription.unsubscribe();
    };
  }, [slug, supabase, revision]);

  if (view.status === "loading") return <Loading />;

  if (view.status !== "ready") {
    const title = view.status === "signed_out" ? "Sign in required" :
      view.status === "forbidden" ? "Access denied" :
      view.status === "missing" ? "Club not found" : "You hit a Double Fault!";
    const explanation = view.status === "signed_out"
      ? "Sign in to access this club’s administrative dashboard."
      : view.status === "forbidden"
        ? "Your account has no active administrative membership for this club."
        : view.status === "error" ? "Something went wrong loading this club. Head back to the club hub and try again."
          : view.status === "missing" ? "This club could not be found." : "";
    return <main className={styles.page}><section className={styles.message} role="status">
      <RalloraLogo variant="light" width={214} /><h1>{title}</h1><p>{explanation}</p>
      {view.status === "signed_out" && <form className={styles.loginForm} onSubmit={signIn}>
        <label>Email<input type="email" autoComplete="username" required value={email}
          onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required
          value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {signInError && <p className={styles.loginError} role="alert">{signInError}</p>}
        <button type="submit" disabled={signInLoading}>{signInLoading ? "Signing in…" : "Sign in"}</button>
      </form>}
      <a href={`/clubs/${encodeURIComponent(slug)}`}>Back to club hub</a>
    </section></main>;
  }

  const totals = view.summaries.reduce((acc, item) => ({
    divisions: acc.divisions + item.divisions,
    teams: acc.teams + item.teams,
    fixtures: acc.fixtures + item.fixtures,
    confirmed: acc.confirmed + item.confirmed,
    outstanding: acc.outstanding + item.outstanding,
    awaitingResult: acc.awaitingResult + item.awaitingResult,
    overdue: acc.overdue + item.overdue,
  }), { divisions: 0, teams: 0, fixtures: 0, confirmed: 0, outstanding: 0, awaitingResult: 0, overdue: 0 });
  const excludedBookingIds = new Set(view.fixtures.filter(fixture=>(fixture.status==="bye" || isForfeited(fixture.status))).map(fixture=>fixture.id));
  const competitiveBookings = view.playtomicBookings.filter(booking=>!booking.matched_fixture_id||!excludedBookingIds.has(booking.matched_fixture_id));
  const confirmedBookings = competitiveBookings.filter((booking)=>booking.match_state==="confirmed" && booking.matched_player_count===4);
  const bookedFixtureIds = new Set(confirmedBookings.filter((booking)=>booking.booking_status!=="CANCELED").map((booking)=>booking.matched_fixture_id).filter(Boolean));
  const possibleBookings = competitiveBookings.filter((booking)=>booking.match_state==="possible" && booking.matched_player_count===3).length;
  const finishedBookingIds = new Set(confirmedBookings.filter(booking=>booking.booking_status==="FINISHED").map(booking=>booking.matched_fixture_id));
  const supersededSeasonIds = new Set(view.summaries.map(({ season }) => season.previous_season_id));
  const activeSeasonIds = new Set(view.summaries.filter(({ season }) =>
    season.status === "active" && !supersededSeasonIds.has(season.id)).map(({ season }) => season.id));
  const awaitingConfirmation = (fixture: AdminFixture) => activeSeasonIds.has(fixture.season_id) && isAwaitingConfirmation(fixture);
  const awaitingUnsubmittedResult = (fixture: AdminFixture) => activeSeasonIds.has(fixture.season_id)
    && !isFinalFixture(fixture.status) && !["bye","cancelled","submitted","disputed"].includes(fixture.status)
    && (["played","awaiting_result"].includes(fixture.status) || finishedBookingIds.has(fixture.id));
  const confirmationCount = view.fixtures.filter(awaitingConfirmation).length;
  const awaitingResultCount = view.fixtures.filter(awaitingUnsubmittedResult).length;
  const firstCompetition = view.summaries[0];
  const publishedCompetition = view.summaries.find(({season})=>season.registration_published);
  const registrationReady = Boolean(publishedCompetition);
  const playtomicDeferred = view.club.playtomic_setup_choice === "later";
  const playtomicSetupDone = view.playtomicConnected || playtomicDeferred;
  const clubProfileDone = Boolean(view.club.logo_url && view.club.cover_image_url && view.club.welcome_text);
  const registrationSettingsDone = Boolean(view.club.player_registration_terms);
  const competitionCreated = Boolean(firstCompetition);
  const launchSteps = [
    {label:"Club profile & branding",done:clubProfileDone,hint:"Add your logo, cover image, venue details and welcome message.",tab:"branding" as const,action:"Complete profile"},
    {label:"Player registration settings",done:registrationSettingsDone,hint:"Set the club-level registration terms players will see.",tab:"branding" as const,action:"Set registration terms"},
    {label:"Create your first competition",done:competitionCreated,hint:"Use the guided builder to create your first private competition draft.",tab:"seasons" as const,action:"Create competition"},
  ];
  const launchComplete = launchSteps.every((step)=>step.done) && playtomicSetupDone;
  const openFixtureView = (value: typeof fixtureView, opener?: HTMLButtonElement) => {
    if (opener) fixtureOpener.current = opener;
    setFixtureView(value); setReminderNotice("");
    window.setTimeout(() => {
      const panel = document.getElementById("fixture-operations");
      if (opener) panel?.focus({preventScroll:true});
      panel?.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});
    },0);
  };
  const closeFixtureView = () => { setFixtureView(null); fixtureOpener.current?.focus(); };
  const fixtureRows = view.fixtures.filter((fixture)=>{
    if (!fixtureView || fixtureView==="all") return true;
    if(fixture.status==="bye")return false;
    const booking = confirmedBookings.find((item)=>item.matched_fixture_id===fixture.id && item.booking_status!=="CANCELED");
    if (fixtureView==="disputed") return fixture.status==="disputed";
    if (fixtureView==="confirmation") return awaitingConfirmation(fixture);
    if (fixtureView==="booked") return Boolean(booking && booking.booking_status!=="FINISHED");
    if (fixtureView==="played") return isFinalFixture(fixture.status);
    if (isForfeited(fixture.status)) return false;
    if (fixtureView==="awaiting") return awaitingUnsubmittedResult(fixture);
    if (fixtureView==="attention") return Boolean((fixture.play_by && fixture.play_by < new Date().toISOString().slice(0,10) && fixture.status!=="confirmed") || view.playtomicBookings.some((item)=>item.matched_fixture_id===fixture.id && item.match_state==="possible"));
    return fixture.status!=="confirmed" && !booking;
  });
  const bookingForFixture = (fixtureId:string) => view.playtomicBookings.find((item)=>item.matched_fixture_id===fixtureId && item.booking_status!=="CANCELED");
  const bookingHealth = (fixture:AdminFixture) => {
    if (isForfeited(fixture.status)) return {tone:"green",label:"Forfeit recorded"};
    if (awaitingConfirmation(fixture)) return {tone:"amber",label:"Awaiting confirmation"};
    const booking = bookingForFixture(fixture.id);
    if (booking?.match_state==="confirmed" && booking.matched_player_count===4) return {tone:"green",label:booking.manual?"Booking recorded":"Court booked"};
    if (booking?.match_state==="possible" || booking?.matched_player_count===3) return {tone:"amber",label:"Booking pending"};
    if (fixture.status==="disputed") return {tone:"red",label:"Disputed result"};
    if (fixture.status==="confirmed") return {tone:"green",label:"Result confirmed"};
    return {tone:"red",label:"Court not booked"};
  };
  const disputedCount = view.fixtures.filter((fixture)=>fixture.status==="disputed").length;
  async function resolveDisputedResult(fixture:AdminFixture,values:ResultValues){
    const {home,away,winner,notes}=values;
    setResultBusy(fixture.id);
    try {
      const reply=await supabase.rpc("rallora_admin_resolve_result",{p_fixture_id:fixture.id,p_home_score:home,p_away_score:away,p_winner_team_id:winner==="draw"?null:winner,p_notes:notes||null});
      if(reply.error)throw reply.error;
      document.getElementById(`result-${fixture.id}`)?.hidePopover(); setRevision(v=>v+1); setReminderNotice("Result resolved and standings updated.");
    } finally {setResultBusy("");}
  }
  async function approveSubmittedResult(fixture: AdminFixture) {
    if (resultBusy || !awaitingConfirmation(fixture) || !fixture.submission_id || !fixture.submission_updated_at) return;
    setResultBusy(fixture.id);
    setApprovalError("");
    setReminderNotice("");
    try {
      const reply = await supabase.rpc("rallora_admin_approve_submission", {
        p_submission_id: fixture.submission_id,
        p_expected_updated_at: fixture.submission_updated_at,
      });
      if (reply.error) throw reply.error;
      document.getElementById(`approval-${fixture.id}`)?.hidePopover();
      setRevision(v => v + 1);
      setReminderNotice("Result approved by organiser and standings updated.");
    } catch (error) {
      setApprovalError(error && typeof error === "object" && "message" in error
        ? String(error.message) : "The result could not be approved. Refresh and try again.");
    } finally {
      setResultBusy("");
    }
  }
  const demoMode = view.club.slug==="rallora-demo";
  async function sendFixtureReminder(fixture: AdminFixture) {
    if (demoMode) {setReminderNotice("Demo mode: no message was sent.");return;}
    if(resultBusy)return;
    setResultBusy(fixture.id);setReminderNotice("");
    try {
      const preview=await supabase.rpc("rallora_fixture_reminder",{p_fixture_id:fixture.id,p_send:false});
      if(preview.error)throw preview.error;
      const data=preview.data as {enabled:boolean;category:string;recipients:{email:string}[]};
      if(!data.enabled){setReminderNotice("Enable this reminder in Notifications & reminders first.");return;}
      if(!data.recipients.length){setReminderNotice("No eligible captain needs this reminder. Check captain assignments and fixture status.");return;}
      if(!window.confirm(`Queue a ${data.category.replaceAll("_"," ")} reminder for ${data.recipients.map(p=>p.email).join(", ")}? Club channels, sending hours and daily limits apply.`))return;
      const sent=await supabase.rpc("rallora_fixture_reminder",{p_fixture_id:fixture.id,p_send:true});
      if(sent.error)throw sent.error;
      setReminderNotice(sent.data.queued?`${sent.data.queued} reminder(s) queued. Delivery follows your club settings; see Notifications & reminders for progress.`:"No new reminder queued. A reminder was already queued or sent in the past 24 hours, or the fixture no longer needs it.");
    } catch(error){setReminderNotice(error&&typeof error==="object"&&"message" in error?String(error.message):"Could not queue the reminder. Please try again.");}
    finally{setResultBusy("");}
  }

  return <main className={styles.page}><div className={styles.shell}>
    <header className={styles.nav}>
      <Link href="/" className={styles.wordmark}><RalloraLogo variant="light" width={218} /></Link>
      <div className={styles.navActions}>
        <Link className={styles.profileAction} href={`/account?club=${encodeURIComponent(view.club.slug)}`} aria-label="Open profile">
          <span className={styles.profileIcon} aria-hidden="true">●</span><span>Profile</span>
        </Link>
        <button className={styles.signOutAction} onClick={()=>void signOut()}>
          <span aria-hidden="true">↗</span><span>Sign out</span>
        </button>
        <span className={styles.badge}><span aria-hidden="true">◆</span> CLUB ADMIN</span>
      </div>
    </header>
    <section className={styles.hero}>
      <div className={styles.heroTop}><span className={styles.eyebrow}>YOUR CLUB CONTROL CENTRE</span><span className={styles.rolePill}>{view.role}</span></div>
      <h1>{view.club.name}</h1>
      <p>Everything you need to prepare, run and review your club competitions.</p>{demoMode && <div className={styles.demoShowcase}><strong>LIVE PRODUCT DEMO</strong><span>Explore a fully populated club: Playtomic booking detection, player ratings, league operations, results, sponsors and automated workflows.</span></div>}
      <div className={styles.heroActions}>
        <Link className={styles.primaryAction} href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/registrations`}>Review registrations</Link>
        <a href={`/clubs/${encodeURIComponent(view.club.slug)}`}>View public hub</a>
      </div>
      <div className={styles.adminShortcuts}>
        <Link href={`/help/club-getting-started?club=${encodeURIComponent(view.club.slug)}`}>Help &amp; guides</Link>
        <a href="#club-leagues">Leagues</a>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/registrations`}>Registrations</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/contacts`}>Captain contacts</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/matches`}>Match inbox</Link>
        <a href="#club-management">Teams &amp; players</a>
        <a href="#club-sponsors">Sponsors</a>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/staff`}>Club staff</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/reminders`}>Notifications & reminders</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/captain`}>Match centre</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/events`}>Events</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/social`}>Social Studio</Link>
        <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/integrations`}>Integrations {view.playtomicConnected ? "✓" : ""}</Link>
      </div>
    </section>
    <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>CLUB OVERVIEW</span><h2>Your club at a glance</h2></div>
      <p>Live totals and season structure for {view.club.name}.</p></div>
    <section className={styles.metrics} aria-label="League operations overview">
      <button type="button" className={styles.metricButton} aria-controls="club-leagues" onClick={()=>{const leagues=document.getElementById("club-leagues");leagues?.focus({preventScroll:true});leagues?.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});}}><span>Active leagues</span><strong>{view.summaries.filter(({season})=>season.status==="active").length}</strong><small>Currently being played</small><b className={styles.metricAction}>View leagues</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="all"} onClick={event=>openFixtureView("all",event.currentTarget)}><span>Total fixtures</span><strong>{totals.fixtures}</strong><small>Across all leagues</small><b className={styles.metricAction}>View fixtures</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="outstanding"} onClick={event=>openFixtureView("outstanding",event.currentTarget)}><span>Outstanding</span><strong>{Math.max(0, totals.outstanding - bookedFixtureIds.size)}</strong><small>No confirmed booking yet</small><b className={styles.metricAction}>View fixtures</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="booked"} onClick={event=>openFixtureView("booked",event.currentTarget)}><span>Booked</span><strong>{bookedFixtureIds.size}</strong><small>Recorded or Playtomic matched</small><b className={styles.metricAction}>View bookings</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="awaiting"} onClick={event=>openFixtureView("awaiting",event.currentTarget)}><span>Awaiting result</span><strong>{awaitingResultCount}</strong><small>Played, score not submitted</small><b className={styles.metricAction}>Review results</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="confirmation"} onClick={event=>openFixtureView("confirmation",event.currentTarget)}><span>Awaiting confirmation</span><strong>{confirmationCount}</strong><small>Submitted scores to review</small><b className={styles.metricAction}>Review submissions</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="attention"} onClick={event=>openFixtureView("attention",event.currentTarget)}><span>Needs attention</span><strong>{totals.overdue + possibleBookings}</strong><small>{possibleBookings ? possibleBookings+" possible 3/4 booking"+(possibleBookings===1?"":"s")+" to review" : "Overdue fixtures"}</small><b className={styles.metricAction}>View overdue</b></button>
      <button type="button" className={styles.metricButton} aria-controls={fixtureView?"fixture-operations":undefined} aria-expanded={fixtureView==="played"} onClick={event=>openFixtureView("played",event.currentTarget)}><span>Played</span><strong>{totals.confirmed}</strong><small>Confirmed results</small><b className={styles.metricAction}>View results</b></button>
    </section>
    {fixtureView && <section id="fixture-operations" tabIndex={-1} aria-labelledby="fixture-operations-heading" className={styles.fixtureOperations}>
      <div className={styles.fixtureHeader}><div><span className={styles.eyebrow}>FIXTURE OPERATIONS</span><h2 id="fixture-operations-heading">{fixtureView==="all"?"All fixtures":fixtureView==="outstanding"?"To book":fixtureView==="booked"?"Booked fixtures":fixtureView==="awaiting"?"Awaiting result":fixtureView==="confirmation"?"Awaiting confirmation":fixtureView==="played"?"Played fixtures":fixtureView==="disputed"?"Disputed results":"Needs attention"}</h2><p>{fixtureRows.length} fixture{fixtureRows.length===1?"":"s"} in this view</p></div><button className={styles.fixtureClose} type="button" aria-label="Close fixture panel" onClick={closeFixtureView}>Close</button></div>
      <div className={styles.fixtureFilters} role="group" aria-label="Filter fixtures by status">
        {([
          ["all","All",view.fixtures.length],
          ["outstanding","To book",Math.max(0, totals.outstanding - bookedFixtureIds.size)],
          ["booked","Booked",bookedFixtureIds.size],
          ["awaiting","Awaiting result",awaitingResultCount],
          ["confirmation","Awaiting confirmation",confirmationCount],
          ["disputed","Disputed result",disputedCount],
          ["played","Played",totals.confirmed],
          ["attention","Needs attention",totals.overdue + possibleBookings],
        ] as const).map(([value,label,count])=><button key={value} type="button" aria-pressed={fixtureView===value} className={fixtureView===value?styles.fixtureFilterActive:""} onClick={()=>openFixtureView(value)}>{label} <span>{count}</span></button>)}
      </div>
      {reminderNotice && <p className={styles.fixtureNotice} role="status">{reminderNotice}</p>}
      <div className={styles.fixtureList}>
        {fixtureRows.map((fixture)=>fixture.status==="bye"?<article className={styles.fixtureOperationRow} key={fixture.id}>
          <div className={styles.fixtureOperationMain}><strong>{BYE_LABEL}</strong><p>{fixture.home_label} / {fixture.away_label}</p></div>
        </article>:<article className={styles.fixtureOperationRow} key={fixture.id}>
          <div className={styles.fixtureOperationMain}><strong>{fixture.home_label || "Players"} <span>vs</span> {fixture.away_label || "Players"}</strong><div className={styles.fixtureMeta}><span>Week {fixture.week_number}</span><span>Play by {fixture.play_by}</span><b data-status={fixture.status}>{fixture.status==="confirmed"?"Played":isForfeited(fixture.status)?"Forfeited":awaitingConfirmation(fixture)?"Awaiting confirmation":fixture.status.replaceAll("_"," ")}</b></div></div>
          <div className={styles.fixtureActions}>
            <span className={styles.bookingHealth} data-tone={bookingHealth(fixture).tone}><i aria-hidden="true" />{bookingHealth(fixture).label}</span>
            {awaitingConfirmation(fixture) && <button className={styles.fixtureResult} type="button" disabled={Boolean(resultBusy)} onClick={()=>{setApprovalError("");document.getElementById(`approval-${fixture.id}`)?.showPopover();}}>Review submitted result</button>}
            {fixture.status==="disputed" && <button className={styles.fixtureTakeAction} type="button" onClick={()=>document.getElementById(`result-${fixture.id}`)?.showPopover()}>Take action</button>}
            {fixture.status==="confirmed" && <button className={styles.fixtureResult} type="button" onClick={()=>document.getElementById(`result-${fixture.id}`)?.showPopover()}>See result</button>}{fixture.status==="confirmed"&&<EditResult fixtureId={fixture.id} homeId={fixture.home_team_id} awayId={fixture.away_team_id} homeLabel={fixture.home_label||"Home"} awayLabel={fixture.away_label||"Away"} onSaved={()=>{setRevision(v=>v+1);setReminderNotice("Result corrected and standings updated.");}}/>}
            {demoMode && bookingForFixture(fixture.id) && <a className={styles.playtomicView} href="https://app.playtomic.com/" target="_blank" rel="noreferrer">View in Playtomic ↗</a>}
            {fixture.status==="open" && !fixture.result_id && activeSeasonIds.has(fixture.season_id) &&
              <ForfeitMatch fixtureId={fixture.id} home={{id:fixture.home_team_id,label:fixture.home_label||"Home"}}
                away={{id:fixture.away_team_id,label:fixture.away_label||"Away"}}
                onSaved={()=>{setRevision(v=>v+1);setReminderNotice("Forfeit recorded and standings updated.");}}/>}
            {fixture.status==="forfeit" && fixture.result_id && fixture.winner_team_id && activeSeasonIds.has(fixture.season_id) &&
              <ForfeitMatch fixtureId={fixture.id} home={{id:fixture.home_team_id,label:fixture.home_label||"Home"}}
                away={{id:fixture.away_team_id,label:fixture.away_label||"Away"}} currentWinnerId={fixture.winner_team_id}
                onSaved={()=>{setRevision(v=>v+1);setReminderNotice("Forfeit corrected and standings updated.");}}/>}
            {!isFinalFixture(fixture.status) && fixture.status!=="disputed" && <button className={styles.fixtureReminder} type="button" disabled={Boolean(resultBusy)} onClick={()=>void sendFixtureReminder(fixture)}>{awaitingConfirmation(fixture)?"Request confirmation":fixtureView==="awaiting"?"Request result":"Send reminder"}</button>}
          </div>
          {isForfeited(fixture.status) && fixture.winner_team_id &&
            <p>{fixture.winner_team_id===fixture.home_team_id?fixture.home_label:fixture.away_label} won by forfeit</p>}
          {awaitingConfirmation(fixture) && <div id={`approval-${fixture.id}`} popover="auto" className={styles.resultPopover}>
            <button className={styles.resultPopoverClose} type="button" popoverTarget={`approval-${fixture.id}`} popoverTargetAction="hide" aria-label="Close review" disabled={Boolean(resultBusy)}>×</button>
            <span className={styles.eyebrow}>AWAITING CONFIRMATION</span>
            <h3>Review submitted result</h3>
            <MatchScore homeLabel={fixture.home_label||"Home"} awayLabel={fixture.away_label||"Away"}
              homeScore={fixture.submitted_home_score} awayScore={fixture.submitted_away_score}
              outcome={fixture.submitted_winner_team_id===fixture.home_team_id?"home":fixture.submitted_winner_team_id===fixture.away_team_id?"away":"draw"}/>
            <p>Only approve after checking that this score is correct. Your approval makes it official, notifies the players and updates the league table.</p>
            {approvalError && <p className={styles.loginError} role="alert">{approvalError}</p>}
            <div className={styles.disputeActions}>
              <button type="button" className={styles.fixtureResult} disabled={Boolean(resultBusy)} popoverTarget={`approval-${fixture.id}`} popoverTargetAction="hide">Cancel</button>
              <button type="button" className={styles.fixtureTakeAction} disabled={Boolean(resultBusy) || !fixture.submission_updated_at || !fixture.submitted_home_score || !fixture.submitted_away_score}
                onClick={()=>void approveSubmittedResult(fixture)}>{resultBusy===fixture.id?"Approving…":"Approve result"}</button>
            </div>
          </div>}
          {fixture.status==="disputed" && <div id={`result-${fixture.id}`} popover="auto" className={styles.resultPopover}><button className={styles.resultPopoverClose} type="button" popoverTarget={`result-${fixture.id}`} popoverTargetAction="hide" aria-label="Close result">×</button><span className={styles.disputeEyebrow}>DISPUTED RESULT</span><h3>{fixture.home_label || "Players"} <span>vs</span> {fixture.away_label || "Players"}</h3><strong className={styles.resultScore}>{fixture.submitted_home_score || "—"} : {fixture.submitted_away_score || "—"}</strong><div className={styles.disputeNote}><strong>Information from the disputing team</strong><p>{fixture.dispute_note || "No additional information was provided with this dispute."}</p></div><ResultForm homeId={fixture.home_team_id} awayId={fixture.away_team_id} homeLabel={fixture.home_label||"Home"} awayLabel={fixture.away_label||"Away"} initial={{home:fixture.submitted_home_score||"",away:fixture.submitted_away_score||""}} admin disabled={Boolean(resultBusy)} onSave={values=>resolveDisputedResult(fixture,values)}/></div>}
          {fixture.status==="confirmed" && <div id={`result-${fixture.id}`} popover="auto" className={styles.resultPopover}><button className={styles.resultPopoverClose} type="button" popoverTarget={`result-${fixture.id}`} popoverTargetAction="hide" aria-label="Close result">×</button><span className={styles.eyebrow}>CONFIRMED RESULT</span><h3>{fixture.home_label || "Players"} <span>vs</span> {fixture.away_label || "Players"}</h3><MatchScore homeLabel={fixture.home_label||"Home"} awayLabel={fixture.away_label||"Away"} homeScore={fixture.home_score} awayScore={fixture.away_score} outcome={fixture.winner_team_id===fixture.home_team_id?"home":fixture.winner_team_id===fixture.away_team_id?"away":"draw"}/><p>Week {fixture.week_number} · Result confirmed in Rallora</p><EditResult fixtureId={fixture.id} homeId={fixture.home_team_id} awayId={fixture.away_team_id} homeLabel={fixture.home_label||"Home"} awayLabel={fixture.away_label||"Away"} onSaved={()=>{setRevision(v=>v+1);setReminderNotice("Result corrected and standings updated.");}}/></div>}
        </article>)}
        {!fixtureRows.length && <div className={styles.fixtureEmpty}>No fixtures in this view.</div>}
      </div>
    </section>}
    <div id="club-leagues" tabIndex={-1} role="region" aria-labelledby="club-leagues-heading" className={styles.sectionHeading}><div><span className={styles.eyebrow}>LEAGUE MANAGEMENT</span><h2 id="club-leagues-heading">Leagues</h2></div>
      <p>Manage leagues, divisions, fixtures and results.</p><Link href={`/clubs/${slug}/admin/withdrawals`}>Withdraw Team &amp; Manage Byes</Link></div>
    <section className={styles.grid}>
      {view.summaries.map(({ season, divisions, teams, fixtures, confirmed, outstanding, awaitingResult, overdue, divisionSummaries }) =>
        <article className={styles.card} key={season.id}>
          <div className={styles.seasonCardTop}><span className={styles.status}>{season.status}</span>
            <button type="button" className={styles.seasonEdit} onClick={() => window.dispatchEvent(new CustomEvent("rallora:edit-season",{detail:{seasonId:season.id}}))}>Edit league</button>
          </div>
          <h3>{season.name}</h3>
          <div className={styles.numbers}>
            <span><strong>{divisions}</strong> {divisions === 1 ? "division" : "divisions"}</span>
            <span><strong>{teams}</strong> {teams === 1 ? "team" : "teams"}</span>
            <span><strong>{fixtures}</strong> {fixtures === 1 ? "fixture" : "fixtures"}</span>
          </div>
          <div className={styles.operationStats}>
            <span><strong>{outstanding}</strong> Outstanding</span>
            <span><strong>{awaitingResult}</strong> Awaiting result</span>
            <span><strong>{confirmed}</strong> Played</span>
          </div>
          <div className={styles.divisionList}>
            <h4>Divisions</h4>
            {divisionSummaries.map((division) => <div key={division.id} className={styles.divisionRow}>
              <div><strong>{division.name}</strong><span>{division.teams.length} {division.teams.length === 1 ? "team" : "teams"}</span></div>
              <button type="button" className={styles.divisionAction} onClick={() => window.dispatchEvent(new CustomEvent("rallora:edit-season",{detail:{seasonId:season.id}}))}>Manage division</button>
            </div>)}
            {!divisionSummaries.length && <p>No divisions yet.</p>}
          </div>
          <a className={styles.cardAction} href={`/clubs/${encodeURIComponent(view.club.slug)}`}>View public season</a>
        </article>)}
      {!view.summaries.length && <article className={styles.card}>
        <h3>No seasons yet</h3><p>Club seasons will appear here when configured.</p>
      </article>}
    </section>
    <section className={`${styles.launchPanel} ${launchComplete ? styles.launchCompletePanel : ""}`}>
      {launchComplete ? <>
        <div className={styles.completeState}>
          <span className={styles.completeCheck}>✓</span>
          <div><span>SETUP COMPLETE</span><h2>Your club setup is complete</h2>
            <p>Your club-level setup is complete. Competition registration, divisions, fixtures and launch are managed inside each competition.</p></div>
          <strong>4/4</strong>
        </div>
        <div className={styles.completeActions}>
          <button type="button" onClick={() => document.getElementById("club-management")?.scrollIntoView({behavior:"smooth",block:"start"})}>Review club setup ↓</button>
          <Link href={`/clubs/${encodeURIComponent(view.club.slug)}`}>View public hub →</Link>
        </div>
      </> : <>
        <div className={styles.launchHead}><div><span>GET STARTED</span><h2>Set up your club</h2>
          <p>Follow these steps to get your club ready. Each one takes you straight to the right setup area.</p></div>
          <strong>{launchSteps.filter(step=>step.done).length + (playtomicSetupDone?1:0)}/4</strong></div>
        <ol className={styles.launchList}>{launchSteps.map((step,index)=><li key={step.label} className={step.done?styles.launchDone:""}>
          <button className={styles.launchLink} type="button" onClick={() => {
            window.dispatchEvent(new CustomEvent("rallora:open-club-setup",{detail:{tab:step.tab}}));
          }}>
            <span className={styles.launchNumber}>{step.done?"✓":index+1}</span>
            <div className={styles.launchCopy}><strong>{step.label}</strong><p>{step.hint}</p></div>
            <span className={styles.launchCta}>{step.done?"Review":step.action} →</span>
          </button>
        </li>)}</ol>
        <div className={styles.playtomicSetup}>
          <div className={styles.playtomicSetupCopy}>
            <span className={playtomicSetupDone?styles.completeCheck:styles.launchNumber}>{playtomicSetupDone?"✓":"3"}</span>
            <div><strong>Connect Playtomic</strong>
              <p>{view.playtomicConnected
                ? "Playtomic is connected. You can manage or re-verify it from Integrations."
                : playtomicDeferred
                  ? "Skipped for now. You can connect Playtomic later from Integrations."
                  : "If your club has Playtomic API access, connect it now for player and rating sync."}</p></div>
          </div>
          <div className={styles.playtomicSetupActions}>
            <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/admin/integrations`}>{view.playtomicConnected?"Manage integration":"Connect Playtomic"} →</Link>
            {!view.playtomicConnected && <label>
              <input type="checkbox" checked={playtomicDeferred}
                onChange={(event)=>void setPlaytomicLater(event.target.checked)} />
              I don’t have Playtomic API access — I’ll add this later
            </label>}
          </div>
        </div>
        {competitionCreated && <div className={styles.launchActions}><button type="button" onClick={()=>window.dispatchEvent(new CustomEvent("rallora:open-club-setup",{detail:{tab:"seasons"}}))}>Continue competition setup →</button>{registrationReady && <>
          <Link href={`/clubs/${encodeURIComponent(view.club.slug)}/register`}>Open team registration →</Link>
          <button type="button" onClick={()=>void navigator.clipboard.writeText(`${window.location.origin}/clubs/${view.club.slug}/register`)}>Copy registration link</button></>}
        </div>}
        {competitionCreated && !registrationReady && <p className={styles.launchGate}>Player registration is opened from the competition setup journey when you are ready to publish it.</p>}
      </>}
    </section>
    <ClubEditor
      club={view.club}
      seasons={view.summaries.map((summary): EditableSeason => ({
        id: summary.season.id, name: summary.season.name,
        club_id: summary.season.club_id, status: summary.season.status,
        round_windows: summary.season.round_windows,
        starts_on: summary.season.starts_on, ends_on: summary.season.ends_on, competition_ends_on: summary.season.competition_ends_on,
        previous_season_id: summary.season.previous_season_id, rolling_cycle_number: summary.season.rolling_cycle_number,
        fixture_schedule_mode: summary.season.fixture_schedule_mode,
        registration_opens_at: summary.season.registration_opens_at,
        registration_closes_at: summary.season.registration_closes_at,
        registration_published: summary.season.registration_published,
        league_format: summary.season.league_format,
        teams_per_division: summary.season.teams_per_division,
        matches_per_cycle: summary.season.matches_per_cycle,
        division_assignment_mode: summary.season.division_assignment_mode,
        max_divisions: summary.season.max_divisions,
        allow_overflow_when_uneven: summary.season.allow_overflow_when_uneven,
        promotion_places: summary.season.promotion_places,
        relegation_places: summary.season.relegation_places,
        cycle_match_mode: summary.season.cycle_match_mode,
        require_cycle_completion: summary.season.require_cycle_completion,
        league_rules: summary.season.league_rules ?? [],
        registrations: summary.registrations,
        divisions: summary.divisionSummaries,
      }))}
      onSaved={() => setRevision((value) => value + 1)}
      fixtures={view.fixtures}
    />
    <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>ADDITIONAL TOOLS</span><h2>More ways to run your club</h2></div>
      <p>These tools support your league once the core setup is in place.</p></div>
    <section className={styles.socialInvite}>
      <span>RALLORA SOCIAL</span><h2>Turn league updates into share-ready club stories.</h2>
      <p>Create news, prepare a confirmed result or weekly roundup, preview each channel
        and download a branded graphic. Manual sharing only for this first release.</p>
      <a href={`/clubs/${encodeURIComponent(view.club.slug)}/social`}>
        Open Content Studio ↗</a>
    </section>
    <SponsorManager clubId={view.club.id} slug={view.club.slug} seasons={view.summaries.map(summary => ({id:summary.season.id,name:summary.season.name,divisions:summary.divisionSummaries}))} />
    <PrizePlanner clubName={view.club.name}
      seasons={view.summaries.map(({season,teams})=>({
        id:season.id,name:season.name,status:season.status,teams,
      }))} />
    <PaymentSetup clubName={view.club.name}
      seasons={view.summaries.map(({season})=>({
        id:season.id,name:season.name,status:season.status,
      }))} />
    <p className={styles.note}>All changes are restricted to this club by verified membership and database permissions.</p>
  </div>{view.status==="ready"&&<SupportForm clubId={view.club.id}/>}</main>;
}
