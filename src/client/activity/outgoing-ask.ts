/** A mail or an event waiting for the person's yes (mailbox/outgoing.ts): its first line says which, and the rest is the whole of it, over as many items as it took. */
export function outgoingAsk(b: { guard?: string; hostsOwn?: boolean; items: readonly string[] }): { does: string; chip: { label: string; tone: string }; text: string } | null {
  if (b.guard !== "outside" || !b.hostsOwn) return null;
  const all = b.items.join("");
  const at = all.indexOf("\n");
  const what = { "Send this email": "send an email", "Add this event": "add an event to your calendar", "Change this event": "change an event on your calendar" }[all.slice(0, at)];
  if (!what) return null;
  return { does: what, chip: what === "send an email" ? { label: "Goes out as you", tone: "warn" } : { label: "Your calendar", tone: "" }, text: all.slice(at + 1) };
}
