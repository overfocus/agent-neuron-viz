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

// An ant-like run: a clock source's ticks drive the ants, which answer the source
// (not the hub) with the food they carry; the nest then drums to every ant.
describe("follow an ant", () => {
  const ants = ["a-0", "a-1", "a-2"];
  const antHint = { hub: "nest", key: "food", keys: ["seeds", "nectar"], cluster: true, follow: "agent" as const, noun: "ant", doing: "carrying", answers: "trips", lateness: false, keyLabel: "food" };
  const trace: TraceEvent[] = [
    ev({ t: 0, type: "signal", id: "c1", from: "clock", to: ants }),
    ev({ t: 5, type: "answer", id: "r1", from: "a-1", to: ["clock"], replyTo: "c1", payload: json({ food: "seeds" }) }),
    ev({ t: 6, type: "answer", id: "r2", from: "a-0", to: ["clock"], replyTo: "c1", payload: json({ idle: true }) }),
    ev({ t: 7, type: "signal", id: "d1", from: "nest", to: ants }),
    ev({ t: 100, type: "signal", id: "c2", from: "clock", to: ants }),
    ev({ t: 104, type: "answer", id: "r3", from: "a-1", to: ["clock"], replyTo: "c2", payload: json({ food: "nectar" }) }),
    ev({ t: 106, type: "answer", id: "r4", from: "a-2", to: ["clock"], replyTo: "c2", payload: json({ food: "seeds" }) }),
  ];

  it("records the ants whose answers carry food, though they answer a source", () => {
    expect(recordedAgents(trace, ants, antHint)).toEqual(["a-1", "a-2"]);
  });

  it("picks by selection, playhead and rotation", () => {
    expect(pickAgent(trace, ants, antHint, 0, null, null)).toBe("a-1");
    expect(pickAgent(trace, ants, antHint, 105, null, null)).toBe("a-2");
    expect(pickAgent(trace, ants, antHint, 0, "a-0", null)).toBe("a-1");
    expect(pickAgent(trace, ants, antHint, 0, "a-2", null)).toBe("a-2");
    expect(pickAgent(trace, ants, antHint, 0, null, "a-2")).toBe("a-1");
  });

  it("says trips, not ticks, and no lateness", () => {
    const a = agentAnswers(trace, antHint, "a-1");
    expect(a.map((x) => x.late)).toEqual([false, false]);
    expect(agentCaption("a-1", a, 50, 1, antHint)).toBe("a-1 · carrying seeds · 1 trip");
    expect(agentCaption("a-1", a, 200, 1, antHint)).toBe("a-1 · carrying nectar · 2 trips");
    expect(agentCaption("a-1", a, 1, 1, antHint)).toBe("a-1 · no answer yet · 0 trips");
  });
});

describe("caption words", () => {
  const a = agentAnswers(events, hint, "d-1");
  it("keeps the drone caption when the hint names no words", () => {
    expect(agentCaption("d-1", a, 300, 1, hint)).toBe("d-1 · flying ring · 3 ticks answered, 1 late");
    expect(agentCaption("d-1", a, 50, 1, hint)).toBe("d-1 · flying helix · 1 tick answered, 0 late");
  });
  it("lateness off drops only the late part", () => {
    expect(agentCaption("d-1", a, 300, 4, { lateness: false })).toBe("d-1 · flying ring · 3 ticks answered (recorded)");
  });
  it("takes the verb and the answers' name from the hint", () => {
    expect(agentCaption("d-1", a, 300, 1, { doing: "tracing", answers: "laps" })).toBe("d-1 · tracing ring · 3 laps, 1 late");
  });
});
