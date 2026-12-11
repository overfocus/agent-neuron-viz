import { describe, expect, it } from "vitest";
import { nextItem, story } from "../src/follow.ts";
import type { TraceEvent } from "../src/types.ts";

const hint = { hub: "board", key: "topic", keys: ["tides", "glass"] };
const agents = new Set(["a1", "a2", "a3"]);
const json = (data: unknown) => ({ type: "json" as const, data });
const ev = (e: Partial<TraceEvent> & { t: number; type: TraceEvent["type"] }): TraceEvent => e as TraceEvent;

// p1 comes in, the board sends it to a1 and a3; a1 takes it (with its numbers), a3 passes.
// p2 comes in later and goes to a2. The board's quiet reply to a1's note is not a decision.
const events: TraceEvent[] = [
  ev({ t: 0, type: "signal", id: "1", from: "posts", to: ["board"], payload: json({ id: "p1", topic: "tides" }) }),
  ev({ t: 1, type: "signal", id: "2", from: "board", to: ["a1", "a3"], payload: json({ id: "p1", topic: "tides" }) }),
  ev({ t: 2, type: "answer", id: "3", from: "a1", to: ["board"], replyTo: "2", payload: json({ note: true, post: "p1", topic: "tides", chance: 0.6, roll: 0.2 }) }),
  ev({ t: 2, type: "signal", id: "4", from: "a1", to: ["board"], payload: json({ note: true, post: "p1", topic: "tides" }) }),
  ev({ t: 3, type: "quiet", id: "5", from: "a3", to: ["board"], replyTo: "2" }),
  ev({ t: 3, type: "quiet", id: "6", from: "board", to: ["a1"], replyTo: "4" }),
  ev({ t: 10, type: "signal", id: "7", from: "posts", to: ["board"], payload: json({ id: "p2", topic: "glass" }) }),
  ev({ t: 11, type: "signal", id: "8", from: "board", to: ["a2"], payload: json({ id: "p2", topic: "glass" }) }),
];

describe("follow a post", () => {
  it("reads one item's story: where it came in, who the hub sent it to, what each decided", () => {
    expect(story(events, hint, agents, "p1")).toEqual({
      item: "p1",
      key: "tides",
      from: "posts",
      t: 0,
      to: ["a1", "a3"],
      decisions: [
        { agent: "a1", took: true, t: 2, numbers: [["chance", 0.6], ["roll", 0.2]] },
        { agent: "a3", took: false, t: 3, numbers: [] },
      ],
    });
  });

  it("a story still running has no decisions yet; an unknown item has none", () => {
    expect(story(events, hint, agents, "p2")?.decisions).toEqual([]);
    expect(story(events, hint, agents, "p9")).toBeNull();
  });

  it("picks the next item to come in after the playhead, or the last one at the end", () => {
    expect(nextItem(events, hint, agents, 0)).toBe("p1");
    expect(nextItem(events, hint, agents, 5)).toBe("p2");
    expect(nextItem(events, hint, agents, 50)).toBe("p2");
    expect(nextItem([], hint, agents, 0)).toBeNull();
  });
});
