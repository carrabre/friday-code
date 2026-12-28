import { useEffect, useRef } from "react";
import type { SessionEvent } from "../types.js";
import { finishedAnswer, reader, type Reader } from "./read-aloud.js";
import { voicePrefs } from "./voice-prefs.js";

/**
 * Reads this mate's answers as each finishes while its page is open (read-aloud.ts). Silent at once when you start speaking (the
 * talk or the mic: `hush`), press Escape, write to it again, or leave the page. Draws nothing.
 */
export function ReadAloud({ events, lane, hush }: { events: readonly SessionEvent[]; lane: string; hush: boolean }) {
  const since = useRef(Date.now());
  const said = useRef(0);
  const voice = useRef<Reader | null>(null);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    // Asked for once early: some browsers list the voices only after the first ask.
    speechSynthesis.getVoices();
    const r = (voice.current = reader(speechSynthesis, () => voicePrefs().language));
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !r.speaking) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      r.stop();
    };
    const leave = () => r.stop();
    addEventListener("keydown", key, true);
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("keydown", key, true);
      removeEventListener("pagehide", leave);
      r.stop();
      voice.current = null;
    };
  }, []);
  useEffect(() => {
    if (hush) voice.current?.stop();
  }, [hush]);
  useEffect(() => {
    const last = events.findLast((e) => (e.lane ?? "main") === lane && (e.body.type === "instruction" || e.body.type === "run.started" || e.body.type === "run.ended"));
    if (last && last.body.type !== "run.ended") return void voice.current?.stop();
    const a = finishedAnswer(events, lane, since.current);
    if (!a || a.seq <= said.current) return;
    said.current = a.seq;
    if (!hush) voice.current?.say(a.text);
  }, [events, lane, hush]);
  return null;
}
