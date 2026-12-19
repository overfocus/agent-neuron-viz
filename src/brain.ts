// The brain view: a swarm whose agents are vaults (each a neuron that owns a
// folder of notes). The scenario's `swarm.brain` names each vault's notes and
// which notes an answer cites; the events say the rest. Pure, so it is tested
// without a page.
//
// The events it reads (a vault's `answer` events, and the hub's), by the
// payload's `kind`:
//   signal  ask -> hub   {kind: "ask" | "write", id, ...}   a question or a write comes in
//   answer  hub          {kind: "answer", id}                the question's merged answer: it cites `brain.cites[id]`
//   answer  vault        {kind: "written", vault, note}      the write was applied
//   answer  vault        {kind: "refused", vault, note, reason}   the write was refused
import type { TraceEvent } from "./types.ts";

export interface BrainNote {
  id: string;
  title?: string;
  /** Not there until a `written` event names it (a write makes a note). */
  new?: boolean;
}

export interface BrainVault {
  owner?: string;
  /** The peer (machine) the vault runs on: the colour toggle's second key. */
  peer?: string;
  notes?: BrainNote[];
}

export interface BrainHint {
  /** Vault id (an agent of the swarm) to what it holds. A vault absent here is drawn with no notes. */
  vaults: Record<string, BrainVault>;
  /** Question id to the note ids its answer cites. */
  cites?: Record<string, string[]>;
}

export type BrainEffect =
  | { kind: "ask"; id: string; write: boolean }
  | { kind: "cite"; id: string; notes: string[] }
  | { kind: "written"; vault: string; note: string }
  | { kind: "refused"; vault: string; note: string; reason: string };

const data = (ev: TraceEvent): Record<string, unknown> | null => {
  const p = ev.payload;
  return p && p.type === "json" && p.data && typeof p.data === "object" && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export class BrainState {
  asked = 0;
  writes = 0;
  /** Every note an answer has cited so far. */
  cited = new Set<string>();
  /** Notes a write has made so far. */
  written = new Set<string>();
  refused: { vault: string; note: string; reason: string }[] = [];

  constructor(
    private hub: string,
    readonly hint: BrainHint,
  ) {}

  reset(): void {
    this.asked = this.writes = 0;
    this.cited.clear();
    this.written.clear();
    this.refused = [];
  }

  event(ev: TraceEvent): BrainEffect[] {
    const d = data(ev);
    if (!d) return [];
    const kind = d.kind;
    if (ev.type === "signal" && ev.to?.includes(this.hub) && (kind === "ask" || kind === "write") && ev.from && !Object.hasOwn(this.hint.vaults, ev.from)) {
      const write = kind === "write";
      if (write) this.writes++;
      else this.asked++;
      return [{ kind: "ask", id: str(d.id), write }];
    }
    if (ev.type !== "answer") return [];
    if (ev.from === this.hub && kind === "answer") {
      const notes = this.hint.cites?.[str(d.id)] ?? [];
      for (const n of notes) this.cited.add(n);
      return [{ kind: "cite", id: str(d.id), notes }];
    }
    if (ev.from && Object.hasOwn(this.hint.vaults, ev.from) && kind === "written") {
      this.written.add(str(d.note));
      return [{ kind: "written", vault: ev.from, note: str(d.note) }];
    }
    if (ev.from && Object.hasOwn(this.hint.vaults, ev.from) && kind === "refused") {
      const r = { vault: ev.from, note: str(d.note), reason: str(d.reason) || "refused" };
      this.refused.push(r);
      return [{ kind: "refused", ...r }];
    }
    return [];
  }
}

/** The colour keys of a brain, in order: its vaults, or its peers. */
export function colourKeys(hint: BrainHint, by: "vault" | "peer"): string[] {
  const ids = Object.keys(hint.vaults);
  return by === "vault" ? ids : [...new Set(ids.map((v) => hint.vaults[v].peer ?? ""))];
}

/** Whether the vaults say where they run: only then is there a peer colouring to toggle to. */
export const hasPeers = (hint: BrainHint): boolean => Object.values(hint.vaults).some((v) => v.peer);

/** A hue (degrees) for the i-th of n colour keys: spread by the golden angle so neighbours differ. */
export const hue = (i: number): number => (i * 137.508) % 360;

/**
 * The player's stretch (the scenario's `pace`): play-time ms per ms of run
 * time, and the longest an empty stretch of the run may last on screen. Run
 * time, and so every event's `t`, is untouched; only how long it takes shows.
 */
export const MAX_IDLE = 1200;

/**
 * Where the run's clock goes after `dt` ms on screen at `speed`: `time` plus
 * dt*speed/pace, but never across more than MAX_IDLE of empty run (the next
 * event at `next`): a gap between questions is skipped, not waited out.
 */
export function pacedTime(time: number, dt: number, speed: number, pace: number, next: number | undefined): number {
  if (pace <= 1) return time + dt * speed;
  let t = time;
  const idleRun = (MAX_IDLE * speed) / pace;
  if (next !== undefined && next - t > idleRun) t = next - idleRun;
  return t + (dt * speed) / pace;
}
