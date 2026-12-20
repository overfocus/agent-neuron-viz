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

  it("counts every reply as a decision: takes, passes, and decisions per second of run time", () => {
    const s = new SwarmState(["a1", "a2"], hint);
    s.event(show(0, "p1", "tides", ["a1", "a2"]));
    s.event(take(100, "a1", "p1", "tides"));
    s.event({ t: 200, type: "quiet", from: "a2", to: ["board"] });
    s.event({ t: 250, type: "quiet", from: "board", to: ["a1"] }); // the hub's quiet is not an agent's decision
    expect(s.passed).toEqual([0, 1]);
    expect(s.stats()).toMatchObject({ decisions: 2, passes: 1, takes: 1, perSecond: 2 });
    s.event(show(1150, "p2", "glass", ["a1"])); // the window is the last second before the latest event
    expect(s.stats().perSecond).toBe(1);
    s.event(show(2500, "p3", "glass", ["a1"]));
    expect(s.stats().perSecond).toBe(0);
    // The history: decisions per second in each 100 ms step, from the start of the run.
    expect(s.history()).toEqual({ perSecond: [0, 10, 10], peak: 10 });
    s.reset();
    expect(s.stats()).toMatchObject({ decisions: 0, passes: 0, perSecond: 0 });
    expect(s.history()).toEqual({ perSecond: [], peak: 0 });
  });

  it("keeps each program's last decisions: a take with its numbers, a pass named by the signal it answers", () => {
    const s = new SwarmState(["a1"], hint);
    s.event({ ...show(0, "p1", "tides", ["a1"]), id: "s1" });
    s.event({ t: 1, type: "answer", from: "a1", to: ["board"], replyTo: "s1", payload: json({ note: true, agent: "a1", post: "p1", topic: "tides", chance: 0.4, roll: 0.15 }) });
    s.event({ ...show(2, "p2", "glass", ["a1"]), id: "s2" });
    s.event({ t: 3, type: "quiet", from: "a1", to: ["board"], replyTo: "s2" });
    expect(s.recent[0]).toEqual([
      { t: 1, item: "p1", key: "tides", took: true, numbers: [["chance", 0.4], ["roll", 0.15]] },
      { t: 3, item: "p2", key: "glass", took: false, numbers: [] },
    ]);
    for (let i = 0; i < 20; i++) s.event({ t: 10 + i, type: "quiet", from: "a1", to: ["board"], replyTo: "s2" });
    expect(s.recent[0]).toHaveLength(8);
    s.reset();
    expect(s.recent[0]).toEqual([]);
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

describe("Ring (the GPU particles' slots)", () => {
  it("reports one range, two when the writes wrap, and the whole buffer when they lap it", async () => {
    const { Ring } = await import("../src/particles.ts");
    const r = new Ring(8);
    expect(r.take()).toEqual([]);
    for (let i = 0; i < 3; i++) r.slot();
    expect(r.take()).toEqual([[0, 3]]);
    const slots = Array.from({ length: 7 }, () => r.slot());
    expect(slots).toEqual([3, 4, 5, 6, 7, 0, 1]); // the oldest slots are reused
    expect(r.take()).toEqual([[3, 5], [0, 2]]);
    for (let i = 0; i < 20; i++) r.slot();
    expect(r.take()).toEqual([[0, 8]]);
    r.reset();
    expect(r.slot()).toBe(0);
  });

  it("exposure: full strength for a quiet feed, dimmer as the air fills, never dark", async () => {
    const { exposure } = await import("../src/particles.ts");
    expect(exposure(0)).toBe(1);
    expect(exposure(2500)).toBe(1);
    expect(exposure(10000)).toBeCloseTo(0.5);
    expect(exposure(40000)).toBeCloseTo(0.25);
    expect(exposure(1e7)).toBe(0.12);
  });
});
