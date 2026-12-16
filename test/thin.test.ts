// The bridge's sampler for big swarm runs (bridge/thin.ts): what it keeps.
import { describe, expect, it } from "vitest";
import { agentOf, SAMPLE_WINDOW, sampler } from "../bridge/thin.ts";

const agents = Array.from({ length: 40 }, (_, i) => `a${i}`);
const set = new Set(agents);

describe("agentOf", () => {
  it("names the agent an event is about, or null", () => {
    expect(agentOf({ from: "a3", to: ["hub"] }, "hub", set)).toBe("a3");
    expect(agentOf({ from: "hub", to: ["a7"] }, "hub", set)).toBe("a7");
    expect(agentOf({ from: "hub", to: agents }, "hub", set)).toBeNull();
    expect(agentOf({ from: "clock", to: ["hub"] }, "hub", set)).toBeNull();
  });
});

describe("sampler", () => {
  it("keeps everything at k = 1", () => {
    const s = sampler("hub", agents, 1);
    expect(agents.every((a) => s.keep({ t: 5, from: a, to: ["hub"] }))).toBe(true);
  });

  it("keeps every event not about one agent", () => {
    const s = sampler("hub", agents, 8);
    for (let t = 0; t < 5000; t += 200) {
      expect(s.keep({ t, from: "clock", to: ["hub"] })).toBe(true);
      expect(s.keep({ t, from: "hub", to: agents })).toBe(true);
    }
  });

  it("keeps about one agent in k a window, all of an agent's events in it, and every agent in turn", () => {
    const k = 8;
    const s = sampler("hub", agents, k);
    const seen = new Set<string>();
    for (let w = 0; w < k; w++) {
      const t = w * SAMPLE_WINDOW + 100;
      const kept = agents.filter((a) => s.keep({ t, from: a, to: ["hub"] }));
      // An agent's report and the hub's reply to it go together.
      for (const a of kept) expect(s.keep({ t: t + 50, from: "hub", to: [a] })).toBe(true);
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThan(agents.length / 2);
      kept.forEach((a) => seen.add(a));
    }
    expect(seen.size).toBe(agents.length);
  });
});
