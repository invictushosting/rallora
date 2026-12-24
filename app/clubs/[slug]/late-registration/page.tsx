"use client";

import Link from "next/link";
import {useEffect, useMemo, useState} from "react";
import {useParams} from "next/navigation";
import BackLink from "@/app/components/back-link";
import PlayerEmailFields from "@/app/components/player-email-fields";
import {createClient} from "@/lib/supabase";
import {playerEmails} from "@/lib/player-emails";
import {normalizeRestrictedCode} from "@/lib/restricted-registration";
import styles from "../register/register.module.css";

export default function RestrictedRegistrationPage() {
  const params = useParams();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const supabase = useMemo(() => createClient(), []);
  const [loading, setLoading] = useState(true);
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accountMode, setAccountMode] = useState<"create" | "signin">("create");
  const [code, setCode] = useState("");
  const [pair, setPair] = useState<{captain:string;partner:string;division:string}|null>(null);
  const [playtomicEmail, setPlaytomicEmail] = useState("");
  const [partnerEmail, setPartnerEmail] = useState("");
  const [partnerPlaytomicEmail, setPartnerPlaytomicEmail] = useState("");
  const [partnerDifferent, setPartnerDifferent] = useState(false);
  const [phone, setPhone] = useState("");
  const [captainRating, setCaptainRating] = useState("");
  const [partnerRating, setPartnerRating] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState("");

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({data}) => {
      if (!active) return;
      if (data.user?.email_confirmed_at && data.user.email) {
        setEmail(data.user.email);
        setVerifiedEmail(data.user.email);
      }
      setLoading(false);
    }, () => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [supabase]);

  async function authenticate(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const credentials = {email: email.trim().toLowerCase(), password};
      const reply = accountMode === "signin"
        ? await supabase.auth.signInWithPassword(credentials)
        : await supabase.auth.signUp({...credentials, options: {emailRedirectTo: window.location.origin + "/clubs/" + slug + "/late-registration"}});
      if (reply.error) throw reply.error;
      setPassword("");
      if (reply.data.session && reply.data.user?.email_confirmed_at && reply.data.user.email) {
        setVerifiedEmail(reply.data.user.email);
      } else {
        setAccountMode("signin");
        setMessage("Check your email to verify your account, then return to this page and sign in. Your registration has not been submitted yet.");
      }
    } catch (caught) {
      setError(caught && typeof caught === "object" && "message" in caught ? String(caught.message) : "Could not sign in. Please try again.");
    } finally { setBusy(false); }
  }

  function resetPair() {
    setPair(null); setCode(""); setError("");
    setPlaytomicEmail(""); setPartnerEmail(""); setPartnerPlaytomicEmail("");
    setPartnerDifferent(false); setPhone(""); setCaptainRating(""); setPartnerRating("");
  }

  async function checkCode(event: React.FormEvent) {
    event.preventDefault();
    setError(""); setMessage(""); setBusy(true);
    try {
      const normalizedCode = normalizeRestrictedCode(code);
      if (!normalizedCode) throw new Error("Paste the complete 32-character private registration code from your organiser.");
      const result = await supabase.rpc("rallora_lookup_restricted_pair", {p_slug:slug,p_code:normalizedCode});
      if (result.error) throw result.error;
      if (!result.data?.captain || !result.data?.partner) throw new Error("Your approved pairing could not be found. Contact your club.");
      setCode(normalizedCode);
      setPair(result.data);
    } catch (caught) {
      setError(caught && typeof caught === "object" && "message" in caught ? String(caught.message) : "Could not check your registration code.");
    } finally { setBusy(false); }
  }

  async function register(event: React.FormEvent) {
    event.preventDefault();
    if (!pair) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const partnerDetails = playerEmails(partnerPlaytomicEmail, partnerEmail, partnerDifferent);
      if (partnerDetails.issue) throw new Error(partnerDetails.issue);
      const result = await supabase.rpc("rallora_claim_restricted_pair", {
        p_slug: slug, p_code: code, p_captain: pair.captain,
        p_partner: pair.partner, p_partner_email: partnerDetails.contact,
        p_phone: phone.trim(), p_captain_rating: Number(captainRating),
        p_partner_rating: Number(partnerRating), p_playtomic_email: playtomicEmail.trim() || verifiedEmail,
        p_partner_playtomic_email: partnerDetails.playtomic,
      });
      if (result.error) throw result.error;
      if (!result.data?.partner_invite_id) throw new Error("Registration could not be confirmed. Contact your club before trying again.");
      setInvite(result.data.partner_invite_id);
      setCode("");
    } catch (caught) {
      setError(caught && typeof caught === "object" && "message" in caught ? String(caught.message) : "Could not complete registration.");
    } finally { setBusy(false); }
  }

  return <main className={styles.page}><section className={styles.card}>
    <BackLink href={"/clubs/" + slug}>Back to club</BackLink>
    <span className={styles.eyebrow}>INVITATION ONLY</span>
    <h1>{invite ? "Pairing registered" : "Late league registration"}</h1>
    {invite ? <>
      <p>Your approved pairing is registered and your fixtures are ready in Match Centre. Your partner can claim their own login using the invitation below.</p>
      <Link className={styles.primaryLink} href={"/clubs/" + slug + "/captain"}>Open Match Centre</Link>
      <p><Link href={"/clubs/" + slug + "/join-team?invite=" + invite}>Partner account invitation</Link></p>
    </> : <>
      <p>Only pairings approved by your club can enter using this page. Use the private registration code supplied by your organiser. Public registration remains closed.</p>
      {loading ? <p role="status">Checking your account…</p> : !verifiedEmail ? <form onSubmit={authenticate}>
        <div className={styles.choiceGrid}>
          <button type="button" className={accountMode==="create"?styles.choiceActive:""} onClick={()=>setAccountMode("create")}>Create account</button>
          <button type="button" className={accountMode==="signin"?styles.choiceActive:""} onClick={()=>setAccountMode("signin")}>Sign in</button>
        </div>
        <label>Rallora contact email<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label>
        <label>Password<input type="password" minLength={accountMode==="create"?8:1} required autoComplete={accountMode==="create"?"new-password":"current-password"} value={password} onChange={e=>setPassword(e.target.value)}/></label>
        <button type="submit" disabled={busy}>{busy?"Please wait…":accountMode==="create"?"Create account":"Sign in"}</button>
        <p><Link href="/account">Forgot your password?</Link></p>
      </form> : <form onSubmit={pair ? register : checkCode}>
        <p>Signed in as {verifiedEmail}. Use the first player named on your invitation as captain.</p>
        <button type="button" disabled={busy} onClick={async()=>{await supabase.auth.signOut();setVerifiedEmail("");setEmail("");setPassword("");resetPair();}}>Use a different account</button>
        {!pair ? <>
          <label>Private registration code<input autoComplete="off" autoCapitalize="none" spellCheck={false} required value={code} disabled={busy} onChange={e=>setCode(e.target.value)}/></label>
          <button type="submit" disabled={busy}>{busy?"Checking code…":"Find my approved pairing"}</button>
        </> : <>
        <div className={styles.applicationState}><strong>{pair.captain} / {pair.partner}</strong><p>{pair.division} · Approved pairing</p><p>{pair.captain} must complete this registration using their own account. If this is not your pairing, do not continue.</p></div>
        <button type="button" disabled={busy} onClick={resetPair}>Use a different code</button>
        <label>Captain’s full name<input readOnly value={pair.captain}/></label>
        <label>Captain’s Playtomic email (if different)<input type="email" value={playtomicEmail} onChange={e=>setPlaytomicEmail(e.target.value)}/></label>
        <label>Captain’s phone (optional)<input type="tel" maxLength={40} value={phone} onChange={e=>setPhone(e.target.value)}/></label>
        <label>Captain’s Playtomic rating<input type="number" min="0" max="7" step="0.01" required value={captainRating} onChange={e=>setCaptainRating(e.target.value)}/></label>
        <label>Partner’s full name<input readOnly value={pair.partner}/></label>
        <PlayerEmailFields partner playtomic={partnerPlaytomicEmail} contact={partnerEmail} different={partnerDifferent} onPlaytomic={setPartnerPlaytomicEmail} onContact={setPartnerEmail} onDifferent={setPartnerDifferent} checkClass={styles.check} noticeClass={styles.terms}/>
        <label>Partner’s Playtomic rating<input type="number" min="0" max="7" step="0.01" required value={partnerRating} onChange={e=>setPartnerRating(e.target.value)}/></label>
        <button type="submit" disabled={busy}>{busy?"Registering…":"Register approved pairing"}</button>
        </>}
      </form>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </>}
  </section></main>;
}
