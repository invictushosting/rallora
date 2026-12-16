"use client";

import { useId, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase";
import styles from "./forfeit-match.module.css";

type Pair = { id: string; label: string };
type Props = {
  fixtureId: string;
  home: Pair;
  away: Pair;
  playerTeamId?: string;
  /** Existing official winner; present only when an organiser is correcting a forfeit. */
  currentWinnerId?: string;
  disabled?: boolean;
  onSaved: () => void;
};

export default function ForfeitMatch({ fixtureId, home, away, playerTeamId, currentWinnerId, disabled, onSaved }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [losingId, setLosingId] = useState("");
  const [points, setPoints] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const admin = playerTeamId === undefined;
  const correcting = admin && currentWinnerId !== undefined;
  const currentWinner = currentWinnerId === home.id ? home : away;
  const winner = losingId === home.id ? away : home;
  const loser = losingId === home.id ? home : away;

  async function request(teamId: string, expected: number[] | null = null) {
    setLosingId(teamId);
    setError("");
    setPoints(null);
    if (!teamId) return;
    setBusy(true);
    try {
      const reply = correcting ? await supabase.rpc("rallora_admin_correct_forfeit", {
        p_fixture_id: fixtureId,
        p_losing_team_id: teamId,
        p_expected_winner_id: currentWinnerId,
        p_expected_points: expected,
        p_reason: expected ? reason.trim() : null,
      }) : await supabase.rpc("rallora_forfeit_match", {
        p_fixture_id: fixtureId,
        p_losing_team_id: teamId,
        p_as_admin: admin,
        p_expected_points: expected,
      });
      if (reply.error) throw reply.error;
      if (expected) {
        dialog.current?.close();
        onSaved();
      } else {
        setPoints(reply.data);
      }
    } catch (failure) {
      setError(failure && typeof failure === "object" && "message" in failure
        ? String(failure.message) : "The forfeit could not be processed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className={styles.open} disabled={disabled} onClick={() => {
      setReason("");
      dialog.current?.showModal();
      void request(playerTeamId ?? "");
    }}>{correcting ? "Correct forfeit" : admin ? "Record forfeit" : "Concede my match"}</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={heading}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <h2 id={heading}>{correcting ? "Correct recorded forfeit" : admin ? "Record a forfeit" : "Concede your own match?"}</h2>
      <p>{home.label} vs {away.label}</p>
      {correcting && <p><strong>Current winner:</strong> {currentWinner.label}. Choose the pair that actually conceded. The recorded winner and league table will be corrected without adding game scores.</p>}
      {!admin && <p><strong>Only use this if your own pair ({playerTeamId === home.id ? home.label : away.label}) is conceding.</strong> If your opponents are conceding, ask them to use their own concession button or contact the organiser in Match chat.</p>}
      {admin && <label className={styles.selection}>Forfeiting pair
        <select value={losingId} disabled={busy} onChange={event => void request(event.target.value)}>
          <option value="">Choose a pairing</option>
          <option value={home.id} disabled={correcting && currentWinnerId !== home.id}>{home.label}{correcting && currentWinnerId !== home.id ? " (already recorded as conceding)" : ""}</option>
          <option value={away.id} disabled={correcting && currentWinnerId !== away.id}>{away.label}{correcting && currentWinnerId !== away.id ? " (already recorded as conceding)" : ""}</option>
        </select>
      </label>}
      {busy && <p role="status">Updating forfeit details…</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {points && <p className={styles.warning}>
        {admin ? `${loser.label} will receive a loss. ` : `By conceding, you accept a loss for your pair (${loser.label}). `}
        {winner.label} will be awarded <strong>{points[0]} league {points[0] === 1 ? "point" : "points"}</strong>.
        {" "}The conceding pair will receive {points[1]} league {points[1] === 1 ? "point" : "points"}.
      </p>}
      {correcting && <label className={styles.selection}>Reason for correction (keep this factual)
        <textarea value={reason} onChange={event => setReason(event.target.value)} disabled={busy} maxLength={500} required rows={3} placeholder="Explain why the original forfeit was incorrect." />
      </label>}
      <p>Any court booking must be handled separately.</p>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" disabled={busy || !points || (correcting && !reason.trim())} onClick={() => void request(losingId, points)}>{correcting ? "Save corrected forfeit" : admin ? "Confirm forfeit" : "Confirm my concession"}</button>
      </div>
    </dialog>
  </>;
}
