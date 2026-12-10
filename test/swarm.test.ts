import { describe, expect, it } from "vitest";
import { drift, fibonacci, SwarmState } from "../src/swarm-state.ts";
import type { TraceEvent } from "../src/types.ts";

const hint = { hub: "board", key: "topic", keys: ["tides", "glass", "clocks"] };
const json = (data: unknown) => ({ type: "json" as const, data });
const post = (t: number, id: string, topic: string): TraceEvent => ({ t, type: "signal", from: "posts", to: ["board"], payload: json({ id, topic }) });
const show = (t: number, id: string, topic: string, to: string[]): TraceEvent => ({ t, type: "signal", from: "board", to, payload: json({ id, topic }) });
const take = (t: number, agent: string, id: string, topic: string): TraceEvent => ({ t, type: "answer", from: agent, to: ["board"], payload: json({ note: true, agent, post: id, topic }) });

describe("SwarmState", () => {
  it("counts what each agent is shown and takes, twice-taken and untaken items", () => {
    const s = new SwarmState(["a1", "a2", "a3"], hint);
    const fx = [
      ...s.event(post(0, "p1", "tides")),
      ...s.event(show(1, "p1", "tides", ["a1", "a2"])),
      ...s.event(take(2, "a1", "p1", "tides")),
      ...s.event(take(3, "a2", "p1", "tides")),
      ...s.event(post(4, "p2", "glass")),
      ...s.event(show(5, "p2", "glass", ["a3"])),
      ...s.event({ t: 6, type: "quiet", from: "a3", to: ["board"] }),
    ];
    expect(fx.map((f) => f.kind)).toEqual(["post", "show", "show", "take", "take", "post", "show", "pass"]);
    const st = s.stats();
    expect(st.items).toBe(2);
    expect(st.shown).toBe(3);
    expect(st.takes).toBe(2);
    expect(st.twice).toBe(1);
    expect(st.untaken).toBe(1);
  });

  it("calls an agent a specialist at half its takes on one key, with three or more", () => {
    const s = new SwarmState(["a1"], hint);
    s.event(take(0, "a1", "p1", "tides"));
    s.event(take(1, "a1", "p2", "tides"));
    expect(s.isSpecialist(s.specialty("a1"))).toBe(false);
    s.event(take(2, "a1", "p3", "glass"));
    s.event(take(3, "a1", "p4", "tides"));
    const sp = s.specialty("a1");
    expect(sp).toEqual({ key: "tides", share: 0.75, takes: 4 });
    expect(s.isSpecialist(sp)).toBe(true);
    expect(s.stats().specialists.get("tides")).toBe(1);
  });

  it("forgets everything on reset", () => {
    const s = new SwarmState(["a1"], hint);
    s.event(post(0, "p1", "tides"));
    s.event(take(1, "a1", "p1", "tides"));
    s.reset();
    expect(s.stats()).toMatchObject({ items: 0, shown: 0, takes: 0 });
  });
});

describe("placement", () => {
  it("spreads n points on the unit sphere", () => {
    const pts = fibonacci(50);
    expect(pts).toHaveLength(50);
    for (const p of pts) expect(Math.hypot(...p)).toBeCloseTo(1, 6);
  });

  it("stays home at chance and leans toward the anchor as an agent specialises", () => {
    const home: [number, number, number] = [1, 0, 0];
    const anchor: [number, number, number] = [0, 1, 0];
    expect(drift(home, anchor, 1 / 8, 8)).toEqual([1, 0, 0]);
    const far = drift(home, anchor, 0.9, 8);
    expect(far[1]).toBeGreaterThan(far[0]);
    expect(Math.hypot(...far)).toBeCloseTo(1, 6);
  });
});
