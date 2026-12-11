// One item's story, read off a run's events: where it came in, which
// programs the hub sent it to, and what each of them decided. The swarm view
// plays it slowly with captions ("follow a post"); everything here is what the
// trace says, nothing guessed. Pure, so it is tested without a page.
import type { SwarmHint } from "./swarm-state.ts";
import type { TraceEvent } from "./types.ts";

export interface StoryDecision {
  agent: string;
  took: boolean;
  /** Run time of the reply, ms. */
  t: number;
  /** The numeric fields of a take's payload: what it decided by, when the program says. */
  numbers: [string, number][];
}

export interface Story {
  item: string;
  key: string | null;
  /** The neuron the item came in from, and when (run time, ms). */
  from: string;
  t: number;
  /** The programs the hub sent it to, in the order it named them. */
  to: string[];
  decisions: StoryDecision[];
}

const data = (ev: TraceEvent): Record<string, unknown> | null => {
  const p = ev.payload;
  return p && p.type === "json" && p.data && typeof p.data === "object" && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : null;
};

const itemOf = (ev: TraceEvent, hint: SwarmHint): string | null => {
  const d = data(ev);
  const v = d?.[hint.item ?? "id"];
  return typeof v === "string" ? v : null;
};

/** Is this event an item coming into the hub from outside the swarm? */
const isEntry = (ev: TraceEvent, hint: SwarmHint, agents: Set<string>) =>
  ev.type === "signal" && !!ev.from && !agents.has(ev.from) && ev.from !== hint.hub && !!ev.to?.includes(hint.hub);

/** The first item to come into the hub at or after `t`; the last one, if none comes after. */
export function nextItem(events: TraceEvent[], hint: SwarmHint, agents: Set<string>, t: number): string | null {
  let last: string | null = null;
  for (const ev of events) {
    if (!isEntry(ev, hint, agents)) continue;
    const item = itemOf(ev, hint);
    if (!item) continue;
    if (ev.t >= t) return item;
    last = item;
  }
  return last;
}

export function story(events: TraceEvent[], hint: SwarmHint, agents: Set<string>, item: string): Story | null {
  const entry = events.find((ev) => isEntry(ev, hint, agents) && itemOf(ev, hint) === item);
  if (!entry) return null;
  const d = data(entry);
  const key = typeof d?.[hint.key] === "string" ? (d[hint.key] as string) : null;
  const sent = new Set<string>();
  const to: string[] = [];
  for (const ev of events) {
    if (ev.type !== "signal" || ev.from !== hint.hub || itemOf(ev, hint) !== item) continue;
    if (ev.id) sent.add(ev.id);
    for (const a of ev.to ?? []) if (agents.has(a) && !to.includes(a)) to.push(a);
  }
  const decisions: StoryDecision[] = [];
  for (const ev of events) {
    if (!ev.from || !agents.has(ev.from) || !ev.replyTo || !sent.has(ev.replyTo)) continue;
    if (ev.type === "answer") {
      const numbers = Object.entries(data(ev) ?? {}).filter((e): e is [string, number] => typeof e[1] === "number");
      decisions.push({ agent: ev.from, took: true, t: ev.t, numbers });
    } else if (ev.type === "quiet") {
      decisions.push({ agent: ev.from, took: false, t: ev.t, numbers: [] });
    }
  }
  return { item, key, from: entry.from!, t: entry.t, to, decisions };
}
