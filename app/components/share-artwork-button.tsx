"use client";

import {useRef, useState, useSyncExternalStore} from "react";
import type {PreparedArtworkShare} from "@/lib/social/browser";

const subscribe = () => () => {};
const canOpenShareMenu = () =>
  typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function";
const serverShareSupport = () => false;
const fallback = "Use Download graphic and Copy caption to share from your app.";

export default function ShareArtworkButton({className, disabled, prepare}: {
  className?: string;
  disabled?: boolean;
  prepare: () => Promise<PreparedArtworkShare | undefined>;
}) {
  const supported = useSyncExternalStore(subscribe, canOpenShareMenu, serverShareSupport);
  const [prepared, setPrepared] = useState<PreparedArtworkShare>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const active = useRef(false);

  if (!supported) return null;

  async function share() {
    if (disabled || active.current) return;
    active.current = true;
    setBusy(true);
    setStatus("");

    try {
      if (prepared?.isCurrent()) {
        const files = [prepared.file];
        const post = {files, text: prepared.caption};
        // Open synchronously on this tap. Verification and PNG rendering ran on the first tap.
        const canShareCaption = navigator.canShare(post);
        await navigator.share(canShareCaption ? post : {files});
        setPrepared(undefined);
        setStatus("If the app leaves the caption blank, use Copy caption.");
        return;
      }

      setPrepared(undefined);
      const next = await prepare();
      if (!next?.isCurrent()) return;
      if (!navigator.canShare({files: [next.file]})) {
        setStatus(fallback);
        return;
      }
      setPrepared(next);
      setStatus("Graphic ready. Open the share menu and choose an app.");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setStatus(fallback);
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <>
    <button className={className} type="button" disabled={disabled || busy} onClick={() => void share()}>
      {busy ? "Preparing share…" : prepared ? "Open share menu" : "Share to apps"}
    </button>
    {status && <p role="status">{status}</p>}
  </>;
}
