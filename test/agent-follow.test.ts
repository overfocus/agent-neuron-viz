import { describe, expect, it } from "vitest";
import { agentAnswers, agentCaption, pickAgent, recordedAgents } from "../src/agent-follow.ts";
import { nextItem } from "../src/follow.ts";
import type { TraceEvent } from "../src/types.ts";

const hint = { hub: "world", key: "shape", keys: ["helix", "ring"], cluster: false, sample: 4, follow: "agent" as const, noun: "drone" };
const agents = ["d-0", "d-1", "d-2", "d-3"];
const json = (data: unknown) => ({ type: "json" as const, data });
const ev = (e: Partial<TraceEvent> & { t: number; type: TraceEvent["type"] }): TraceEvent => e as TraceEvent;

// Ticks at 0, 100, 200 to every drone. Only d-1 and d-3 are recorded.
// d-1 answers tick 1 on time, tick 2 after tick 3 went out (late), tick 3 on time; d-3 answers once.
const events: TraceEvent[] = [
  ev({ t: 0, type: "signal", id: "k1", from: "world", to: agents }),
  ev({ t: 10, type: "answer", id: "a1", from: "d-1", to: ["world"], replyTo: "k1", payload: json({ shape: "helix" }) }),
  ev({ t: 100, type: "signal", id: "k2", from: "world", to: agents }),
  ev({ t: 105, type: "answer", id: "a2", from: "d-3", to: ["world"], replyTo: "k2", payload: json({ shape: "ring" }) }),
  ev({ t: 200, type: "signal", id: "k3", from: "world", to: agents }),
  ev({ t: 230, type: "answer", id: "a3", from: "d-1", to: ["world"], replyTo: "k2", payload: json({ shape: "ring" }) }),
  ev({ t: 240, type: "answer", id: "a4", from: "d-1", to: ["world"], replyTo: "k3", payload: json({ shape: "ring" }) }),
];

describe("follow a drone", () => {
  it("records only agents with traffic of their own, in the network's order", () => {
    expect(recordedAgents(events, agents, hint)).toEqual(["d-1", "d-3"]);
  });

  it("never follows a program whose answers carry no key (the camera drone)", () => {
    const withCamera = [ev({ t: 1, type: "answer", id: "c1", from: "camera", to: ["world"], replyTo: "k1", payload: json({ eye: [0, 0, 0] }) }), ...events];
    const all = ["camera", ...agents];
    expect(recordedAgents(withCamera, all, hint)).toEqual(["d-1", "d-3"]);
    expect(pickAgent(withCamera, all, hint, 0, null, null)).toBe("d-1");
    expect(pickAgent(withCamera, all, hint, 0, "camera", null)).toBe("d-1");
  });

  it("picks the selected recorded agent, else the next to answer at the playhead, and cycles", () => {
    expect(pickAgent(events, agents, hint, 0, "d-3", null)).toBe("d-3");
    expect(pickAgent(events, agents, hint, 0, "d-2", null)).toBe("d-1");
    expect(pickAgent(events, agents, hint, 50, null, null)).toBe("d-3");
    expect(pickAgent(events, agents, hint, 999, null, null)).toBe("d-1");
    expect(pickAgent(events, agents, hint, 0, "d-3", "d-1")).toBe("d-3");
    expect(pickAgent(events, agents, hint, 0, null, "d-3")).toBe("d-1");
    expect(pickAgent([], agents, hint, 0, null, null)).toBeNull();
  });

  it("counts answered and late ticks up to the playhead, and names the latest shape", () => {
    const a = agentAnswers(events, hint, "d-1");
    expect(a).toEqual([
      { t: 10, key: "helix", late: false },
      { t: 230, key: "ring", late: true },
      { t: 240, key: "ring", late: false },
    ]);
    expect(agentCaption("d-1", a, 5)).toBe("d-1 · no answer yet · 0 ticks answered, 0 late");
    expect(agentCaption("d-1", a, 50)).toBe("d-1 · flying helix · 1 tick answered, 0 late");
    expect(agentCaption("d-1", a, 300)).toBe("d-1 · flying ring · 3 ticks answered, 1 late");
    expect(agentCaption("d-1", a, 300, 4)).toContain("(recorded)");
  });

  it("leaves a feed-style hint alone: items still come from the follow-a-post reader", () => {
    const feed = { hub: "board", key: "topic", keys: ["tides"] };
    const evs = [ev({ t: 0, type: "signal", id: "1", from: "posts", to: ["board"], payload: json({ id: "p1", topic: "tides" }) })];
    expect((feed as { follow?: string }).follow).toBeUndefined();
    expect(nextItem(evs, feed, new Set(["a1"]), 0)).toBe("p1");
  });
});
