// What the swarm view knows about a run, read off its events and nothing else.
// A swarm is a hub (one neuron every signal passes through) and the agents it
// shows things to. Each signal out of the hub carries an item whose `key`
// field (a topic, say) colours it; an agent's answer that carries the same
// field is a "take": the agent picked the item up, and its quiet reply is a
// "pass": it looked and let the item go. Either is one decision of a program. From those alone come the
// picture's numbers: what each agent was shown, what it took, how many items
// were taken twice or more, which went untaken, and how far each agent has
// specialised. Pure, so it is tested without a page.
import type { BrainHint } from "./brain.ts";
import type { TraceEvent } from "./types.ts";

export interface SwarmHint {
  /** The neuron every item passes through on its way to the agents. */
  hub: string;
  /** The payload field that colours an item: its topic. */
  key: string;
  /** Every value the key can take, in a fixed order: the palette follows it. */
  keys: string[];
  /** The payload field that names an item (default "id"). */
  item?: string;
  /**
   * false: agents keep their places on the sphere and take the colour of
   * their latest take, for a swarm whose agents all do the same thing at once
   * (drones flying one formation), which would otherwise gather in one spot.
   * Default true: agents drift toward the topic they take most.
   */
  cluster?: boolean;
  /** The bridge sends one agent in `sample` of a big run's agent traffic (bridge/thin.ts). */
  sample?: number;
  /**
   * What "follow" follows. 'item' (default): one item's story, played slowly
   * ("Follow a post"). 'agent': one agent while the run keeps playing ("Follow
   * a drone"), for a swarm whose agents all answer every tick.
   */
  follow?: "item" | "agent";
  /** What an agent is called in the button and the panel when following agents (default "agent"). */
  noun?: string;
  /** follow "agent": the caption's verb before the key (default "flying"; an ant: "carrying"). */
  doing?: string;
  /** follow "agent": what its answers are called, plural, in the caption (default "ticks answered"; an ant: "trips"). */
  answers?: string;
  /** follow "agent": false when the agents answer a clock, not the hub's signals, so "late" means nothing: drops ", N late" and the hub's "ticks sent" (default true). */
  lateness?: boolean;
  /** follow "agent": the panel's name for the key (default "shape"; an ant: "food"). */
  keyLabel?: string;
  /** The agents are vaults that own notes: each is drawn as a cluster of them (brain.ts). */
  brain?: BrainHint;
}

/** Decisions per second are counted over this much of the run's own time. */
export const RATE_WINDOW = 1000;
/** The width of one step of the decisions-per-second history (run time, ms). */
export const HISTORY_BIN = 100;

/** An agent is a specialist once this share of its takes is on one key... */
export const SPECIALIST_SHARE = 0.5;
/** ...and it has taken at least this many. */
export const SPECIALIST_MIN = 3;

export interface Specialty {
  key: string | null;
  share: number;
  takes: number;
}

/** One decision of one program, for its inspector. */
export interface Decision {
  /** Run time, ms. */
  t: number;
  item: string | null;
  key: string | null;
  took: boolean;
  /** The numeric fields of a take's payload: what it decided by, when the program says. */
  numbers: [string, number][];
}

/** How many decisions an agent's inspector keeps. */
export const RECENT = 8;

export type SwarmEffect =
  | { kind: "post"; from: string; key: string | null }
  | { kind: "show"; to: string; key: string | null }
  | { kind: "take"; agent: string; key: string | null }
  | { kind: "pass"; agent: string };

const data = (ev: TraceEvent): Record<string, unknown> | null => {
  const p = ev.payload;
  return p && p.type === "json" && p.data && typeof p.data === "object" && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : null;
};

export class SwarmState {
  readonly agents: string[];
  readonly index = new Map<string, number>();
  shown: number[];
  passed: number[];
  takes: Map<string, number>[];
  /** When each decision was made (run time, ms), in order, and the first still inside the rate window. */
  private decided: number[] = [];
  private windowStart = 0;
  /** Decisions per HISTORY_BIN ms of run time, from the start: the throughput's history. */
  bins: number[] = [];
  /** The run time of the latest event applied. */
  now = 0;
  /** Each program's latest decisions, newest last. */
  recent: Decision[][];
  /** What each of the hub's signals carried, by event id: a pass names only the signal it answers. */
  private carried = new Map<string, { item: string | null; key: string | null }>();
  items = new Set<string>();
  takers = new Map<string, number>();

  constructor(
    agents: string[],
    readonly hint: SwarmHint,
  ) {
    this.agents = agents;
    agents.forEach((a, i) => this.index.set(a, i));
    this.shown = agents.map(() => 0);
    this.passed = agents.map(() => 0);
    this.takes = agents.map(() => new Map());
    this.recent = agents.map(() => []);
  }

  private remember(i: number, d: Decision): void {
    const r = this.recent[i];
    r.push(d);
    if (r.length > RECENT) r.shift();
  }

  reset(): void {
    this.shown = this.agents.map(() => 0);
    this.passed = this.agents.map(() => 0);
    this.takes = this.agents.map(() => new Map());
    this.items.clear();
    this.takers.clear();
    this.decided = [];
    this.bins = [];
    this.windowStart = 0;
    this.now = 0;
    this.recent = this.agents.map(() => []);
    this.carried.clear();
  }

  private decide(t: number): void {
    this.decided.push(t);
    const b = Math.max(0, Math.floor(t / HISTORY_BIN));
    while (this.bins.length <= b) this.bins.push(0);
    this.bins[b]++;
  }

  /** Decisions per second in each HISTORY_BIN step up to now, and the highest. */
  history(): { perSecond: number[]; peak: number } {
    const perSecond = this.bins.map((c) => (c * 1000) / HISTORY_BIN);
    return { perSecond, peak: perSecond.reduce((a, b) => Math.max(a, b), 0) };
  }

  /** Decisions in the last RATE_WINDOW ms of run time, per second. */
  rate(): number {
    const from = this.now - RATE_WINDOW;
    while (this.windowStart < this.decided.length && this.decided[this.windowStart] <= from) this.windowStart++;
    return ((this.decided.length - this.windowStart) * 1000) / RATE_WINDOW;
  }

  /** Apply one event; return what happened in it, for the picture to animate. */
  event(ev: TraceEvent): SwarmEffect[] {
    const d = data(ev);
    const key = d && typeof d[this.hint.key] === "string" ? (d[this.hint.key] as string) : null;
    const item = d ? d[this.hint.item ?? "id"] : undefined;
    const out: SwarmEffect[] = [];
    if (typeof ev.t === "number") this.now = Math.max(this.now, ev.t);
    if (ev.type === "signal" && ev.to?.includes(this.hint.hub) && ev.from && !this.index.has(ev.from)) {
      if (typeof item === "string") this.items.add(item);
      out.push({ kind: "post", from: ev.from, key });
    } else if (ev.type === "signal" && ev.from === this.hint.hub) {
      if (ev.id) this.carried.set(ev.id, { item: typeof item === "string" ? item : null, key });
      for (const to of ev.to ?? []) {
        const i = this.index.get(to);
        if (i === undefined) continue;
        this.shown[i]++;
        out.push({ kind: "show", to, key });
      }
    } else if (ev.type === "answer" && ev.from && this.index.has(ev.from) && key) {
      const t = this.takes[this.index.get(ev.from)!];
      t.set(key, (t.get(key) ?? 0) + 1);
      if (typeof item === "string" || typeof d?.post === "string") {
        const id = (typeof d?.post === "string" ? d.post : item) as string;
        this.takers.set(id, (this.takers.get(id) ?? 0) + 1);
      }
      this.decide(ev.t);
      const took = typeof d?.post === "string" ? d.post : typeof item === "string" ? item : null;
      const numbers = Object.entries(d ?? {}).filter((e): e is [string, number] => typeof e[1] === "number");
      this.remember(this.index.get(ev.from)!, { t: ev.t, item: took, key, took: true, numbers });
      out.push({ kind: "take", agent: ev.from, key });
    } else if (ev.type === "quiet" && ev.from && this.index.has(ev.from)) {
      const i = this.index.get(ev.from)!;
      this.passed[i]++;
      this.decide(ev.t);
      const c = (ev.replyTo && this.carried.get(ev.replyTo)) || { item: null, key: null };
      this.remember(i, { t: ev.t, item: c.item, key: c.key, took: false, numbers: [] });
      out.push({ kind: "pass", agent: ev.from });
    }
    return out;
  }

  specialty(agent: string): Specialty {
    const t = this.takes[this.index.get(agent) ?? -1];
    if (!t || !t.size) return { key: null, share: 0, takes: 0 };
    let total = 0;
    let best: [string, number] = ["", 0];
    for (const [k, n] of t) {
      total += n;
      if (n > best[1] || (n === best[1] && this.hint.keys.indexOf(k) < this.hint.keys.indexOf(best[0]))) best = [k, n];
    }
    return { key: best[0], share: best[1] / total, takes: total };
  }

  isSpecialist(s: Specialty): boolean {
    return s.share >= SPECIALIST_SHARE && s.takes >= SPECIALIST_MIN;
  }

  /** The numbers the panel shows. */
  stats() {
    const shown = this.shown.reduce((a, b) => a + b, 0);
    const takes = [...this.takers.values()].reduce((a, b) => a + b, 0);
    const specialists = new Map(this.hint.keys.map((k) => [k, 0]));
    let shares = 0;
    let withTakes = 0;
    for (const a of this.agents) {
      const s = this.specialty(a);
      if (!s.takes) continue;
      withTakes++;
      shares += s.share;
      if (this.isSpecialist(s) && s.key) specialists.set(s.key, (specialists.get(s.key) ?? 0) + 1);
    }
    const passes = this.passed.reduce((a, b) => a + b, 0);
    return {
      decisions: this.decided.length,
      perSecond: this.rate(),
      passes,
      items: this.items.size,
      shown,
      shownPerAgent: this.agents.length ? shown / this.agents.length : 0,
      takes,
      twice: [...this.takers.values()].filter((n) => n > 1).length,
      untaken: Math.max(0, this.items.size - this.takers.size),
      meanShare: withTakes ? shares / withTakes : 0,
      specialists,
    };
  }
}

/** n directions spread evenly over a sphere (the Fibonacci lattice): where agents sit at rest. */
export function fibonacci(n: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r]);
  }
  return out;
}

/**
 * Where an agent drifts to: from its own resting direction toward its
 * specialty's anchor, as far as it has specialised beyond chance. On the unit
 * sphere; the scene scales it.
 */
export function drift(home: [number, number, number], anchor: [number, number, number] | null, share: number, keys: number): [number, number, number] {
  const chance = 1 / Math.max(1, keys);
  const k = anchor ? Math.max(0, Math.min(1, (share - chance) / (0.75 - chance))) * 0.85 : 0;
  const v = home.map((h, i) => h * (1 - k) + (anchor ? anchor[i] : 0) * k) as [number, number, number];
  const len = Math.hypot(...v) || 1;
  return v.map((x) => x / len) as [number, number, number];
}
