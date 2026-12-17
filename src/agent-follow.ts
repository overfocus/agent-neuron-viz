// Following one agent (a drone, an ant): what the trace says it did, read off the run's
// events and nothing else. A drone's hub sends its ticks (one signal naming many
// agents); the agent answers each, its answer carrying the field `hint.key`
// (a drone's shape). An ant answers a clock source instead (its answer carrying
// its food), so only `from` and the key are read, never who it answered. The run keeps playing, so the caption is a function of the
// playhead. Pure, so it is tested without a page.
import type { SwarmHint } from "./swarm-state.ts";
import type { TraceEvent } from "./types.ts";

export interface Answer {
  /** Run time of the answer, ms. */
  t: number;
  key: string | null;
  /** It came after the hub had already sent the next tick. */
  late: boolean;
}

const keyOf = (ev: TraceEvent, hint: SwarmHint): string | null => {
  const p = ev.payload;
  const v = p && p.type === "json" && p.data && typeof p.data === "object" ? (p.data as Record<string, unknown>)[hint.key] : undefined;
  return typeof v === "string" ? v : null;
};

/**
 * The agents that can be followed: those with a recorded answer carrying the hint's
 * key (a drone's shape), in the network's order. Another program that also answers
 * the hub (the camera drone, whose answers carry no shape) is not one of them.
 */
export function recordedAgents(events: TraceEvent[], agents: string[], hint: SwarmHint): string[] {
  const seen = new Set<string>();
  for (const ev of events) if (ev.type === "answer" && ev.from && keyOf(ev, hint) !== null) seen.add(ev.from);
  return agents.filter((a) => seen.has(a));
}

/**
 * Who to follow: the one after `current` in the recorded list (wrapping), else
 * `selected` if it has traffic, else the first agent to answer at or after `t`
 * (the last one to answer, if none does).
 */
export function pickAgent(events: TraceEvent[], agents: string[], hint: SwarmHint, t: number, selected: string | null, current: string | null): string | null {
  const rec = recordedAgents(events, agents, hint);
  if (!rec.length) return null;
  if (current !== null) return rec[(rec.indexOf(current) + 1) % rec.length];
  if (selected !== null && rec.includes(selected)) return selected;
  const set = new Set(rec);
  let last: string | null = null;
  for (const ev of events) {
    if (ev.type !== "answer" || !ev.from || !set.has(ev.from)) continue;
    if (ev.t >= t) return ev.from;
    last = ev.from;
  }
  return last ?? rec[0];
}

/** Every answer of one agent, in time order, each marked late or not. */
export function agentAnswers(events: TraceEvent[], hint: SwarmHint, agent: string): Answer[] {
  const ticks = new Map<string, number>();
  const times: number[] = [];
  for (const ev of events) {
    if (ev.type !== "signal" || ev.from !== hint.hub || !ev.to?.includes(agent)) continue;
    if (ev.id) ticks.set(ev.id, ev.t);
    times.push(ev.t);
  }
  const out: Answer[] = [];
  for (const ev of events) {
    if (ev.type !== "answer" || ev.from !== agent) continue;
    const sent = ev.replyTo ? ticks.get(ev.replyTo) : undefined;
    let lo = 0;
    let hi = times.length;
    while (sent !== undefined && lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] > sent) hi = m;
      else lo = m + 1;
    }
    const next = sent === undefined ? undefined : times[lo];
    out.push({ t: ev.t, key: keyOf(ev, hint), late: next !== undefined && next <= ev.t });
  }
  return out;
}

/** The caption at run time `t`: "d-133 · flying helix · 412 ticks answered, 0 late"; an ant's hint says "a-12 · carrying seeds · 7 trips". */
export function agentCaption(agent: string, answers: Answer[], t: number, sampled = 1, hint: Partial<SwarmHint> = {}): string {
  let n = 0;
  let late = 0;
  let key: string | null = null;
  for (const a of answers) {
    if (a.t > t) break;
    n++;
    if (a.late) late++;
    key = a.key ?? key;
  }
  const what = key ? `${hint.doing ?? "flying"} ${key}` : "no answer yet";
  // shortcut: a sampled trace holds only some seconds of each agent, so the counts are of what is recorded.
  const rec = sampled > 1 ? " (recorded)" : "";
  // shortcut: the singular drops the first word's final "s" ("ticks answered" -> "tick answered"); fine for plain English plurals.
  const words = hint.answers ?? "ticks answered";
  const name = n === 1 ? words.replace(/^(\S+?)s\b/, "$1") : words;
  return `${agent} · ${what} · ${n} ${name}${hint.lateness === false ? "" : `, ${late} late`}${rec}`;
}
