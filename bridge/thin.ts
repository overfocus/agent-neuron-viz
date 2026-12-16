// Thinning a big swarm run for the page. A run of a thousand agents answering
// five times a second fires some 30,000 events a second: more than a page can
// keep, and more than the swarm view can show apart. When the demo's manifest
// asks for it (`swarm.sample: k`), the bridge sends every event that is not
// about one agent (the posts into the hub, the hub's broadcasts) and, of the
// events about an agent, those of one agent in k: a different share each
// second, so every agent is seen at work. What it sends is still the run's own
// events, unchanged; it only leaves some out.

/** How long one share of the agents is followed, in run time (ms). */
export const SAMPLE_WINDOW = 1000;

interface Ev {
  t?: number;
  from?: string;
  to?: string[];
}

/** The agent an event is about: one sent by an agent, or one the hub sends to a single agent; else null. */
export function agentOf<E extends Ev>(ev: E, hub: string, agents: Set<string>): string | null {
  if (ev.from && agents.has(ev.from)) return ev.from;
  if (ev.from === hub && ev.to?.length === 1 && agents.has(ev.to[0])) return ev.to[0];
  return null;
}

/** A small stable number for a name, so the share an agent falls in does not depend on the order seen. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A sampler: `keep(ev)` says whether to send it. `agents` are the swarm's
 * agents (every neuron but the hub and the sources, as the page draws them).
 */
export function sampler(hub: string, agents: Iterable<string>, k: number) {
  const set = new Set(agents);
  const slot = new Map<string, number>();
  for (const a of set) slot.set(a, hash(a) % Math.max(1, k));
  return {
    keep(ev: Ev): boolean {
      if (k <= 1) return true;
      const a = agentOf(ev, hub, set);
      if (a === null) return true;
      const w = Math.floor((ev.t ?? 0) / SAMPLE_WINDOW);
      return (slot.get(a)! + w) % k === 0;
    },
  };
}
