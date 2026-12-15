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
  disabled?: boolean;
  onSaved: () => void;
};

export default function ForfeitMatch({ fixtureId, home, away, playerTeamId, disabled, onSaved }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [losingId, setLosingId] = useState("");
  const [points, setPoints] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const admin = playerTeamId === undefined;
  const winner = losingId === home.id ? away : home;
  const loser = losingId === home.id ? home : away;

  async function request(teamId: string, expected: number[] | null = null) {
    setLosingId(teamId);
    setError("");
    setPoints(null);
    if (!teamId) return;
    setBusy(true);
    try {
      const reply = await supabase.rpc("rallora_forfeit_match", {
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
      dialog.current?.showModal();
      void request(playerTeamId ?? "");
    }}>{admin ? "Record forfeit" : "Forfeit match"}</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={heading}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <h2 id={heading}>{admin ? "Record a forfeit" : "Forfeit this match?"}</h2>
      <p>{home.label} vs {away.label}</p>
      {admin && <label className={styles.selection}>Forfeiting pair
        <select value={losingId} disabled={busy} onChange={event => void request(event.target.value)}>
          <option value="">Choose a pairing</option>
          <option value={home.id}>{home.label}</option>
          <option value={away.id}>{away.label}</option>
        </select>
      </label>}
      {busy && <p role="status">Updating forfeit details…</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {points && <p className={styles.warning}>
        {admin ? `${loser.label} will receive a loss. ` : "By forfeiting this match, you accept a loss for your pair. "}
        {admin ? winner.label : "The opposing pair"} will be awarded <strong>{points[0]} league {points[0] === 1 ? "point" : "points"}</strong>.
        {points[1] !== 0 && ` The forfeiting pair will receive ${points[1]} league ${points[1] === 1 ? "point" : "points"}.`}
      </p>}
      <p>Any court booking must be handled separately.</p>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" disabled={busy || !points} onClick={() => void request(losingId, points)}>Confirm forfeit</button>
      </div>
    </dialog>
  </>;
}
