import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs tool with no types
import { withBrain } from "../bin/brain-scenario.mjs";
import { resolveNext } from "../src/clock.ts";
import { BrainState, MAX_IDLE, colourKeys, hasPeers, pacedTime, type BrainHint } from "../src/brain.ts";
import { Player } from "../src/player.ts";
import type { TraceEvent } from "../src/types.ts";

const hint: BrainHint = {
  vaults: { "v-0": { peer: "p0", notes: [{ id: "v-0/a.md" }, { id: "v-0/new.md", new: true }] }, "v-1": { peer: "p1", notes: [{ id: "v-1/b.md" }] } },
  cites: { q1: ["v-1/b.md"] },
};
const json = (type: string, from: string, to: string[], data: object, t = 0): TraceEvent => ({ t, type, from, to, payload: { type: "json", data } });

describe("BrainState", () => {
  it("counts questions and writes in, and cites the notes an answer names", () => {
    const b = new BrainState("brain", hint);
    expect(b.event(json("signal", "ask", ["brain"], { kind: "ask", id: "q1" }))).toEqual([{ kind: "ask", id: "q1", write: false }]);
    expect(b.event(json("signal", "ask", ["brain"], { kind: "write", id: "w1" }))[0]).toMatchObject({ write: true });
    expect(b.event(json("answer", "brain", ["ask"], { kind: "answer", id: "q1" }))).toEqual([{ kind: "cite", id: "q1", notes: ["v-1/b.md"] }]);
    expect([b.asked, b.writes, [...b.cited]]).toEqual([1, 1, ["v-1/b.md"]]);
  });

  it("reads a vault's applied and refused writes from its answers only, and resets", () => {
    const b = new BrainState("brain", hint);
    expect(b.event(json("answer", "v-0", ["brain"], { kind: "written", note: "v-0/new.md" }))).toEqual([{ kind: "written", vault: "v-0", note: "v-0/new.md" }]);
    expect(b.event(json("signal", "v-0", ["brain"], { kind: "written", note: "v-0/new.md" }))).toEqual([]);
    expect(b.event(json("answer", "v-0", ["brain"], { kind: "refused", note: "v-1/b.md", reason: "not-owner" }))[0]).toMatchObject({ kind: "refused", reason: "not-owner" });
    expect([b.written.size, b.refused.length]).toEqual([1, 1]);
    b.reset();
    expect([b.written.size, b.refused.length, b.asked]).toEqual([0, 0, 0]);
  });

  it("colours by vault, or by peer when the vaults say where they run", () => {
    expect(colourKeys(hint, "vault")).toEqual(["v-0", "v-1"]);
    expect(colourKeys(hint, "peer")).toEqual(["p0", "p1"]);
    expect(hasPeers(hint)).toBe(true);
    expect(hasPeers({ vaults: { a: {} } })).toBe(false);
  });
});

describe("pace", () => {
  it("is plain time at pace 1, stretched above it, and skips an idle stretch", () => {
    expect(pacedTime(100, 16, 2, 1, 5000)).toBe(132);
    expect(pacedTime(100, 1000, 1, 100, 110)).toBe(110);
    // The next event is a long way off: the clock jumps to MAX_IDLE of play before it.
    expect(pacedTime(0, 0, 1, 100, 250)).toBe(250 - MAX_IDLE / 100);
    expect(pacedTime(0, 0, 1, 100, 250)).toBe(238);
  });

  it("slows a player without changing the events' t", () => {
    const fired: number[] = [];
    const p = new Player({ fire: (e) => fired.push(e.t), reset: () => {} });
    p.pace = 100;
    p.load([{ t: 0, type: "signal" }, { t: 10, type: "signal" }, { t: 500, type: "signal" }]);
    p.playing = true;
    p.tick(0, 500);
    expect(p.time).toBe(5);
    expect(fired).toEqual([0]);
    p.tick(0, 1000);
    expect(fired).toEqual([0, 10]);
    p.tick(0, 100);
    // 500 is far off: the gap is skipped to MAX_IDLE of play before it.
    expect(p.time).toBe(500 - MAX_IDLE / 100 + 1);
  });
});

describe("resolveNext", () => {
  const page = "https://site.example/viewer/index.html?scenario=/scenes/brain-12.json.gz";
  it("resolves against the scenario file, then holds to the page's origin", () => {
    expect(resolveNext("brain-100.json.gz", "/scenes/brain-12.json.gz", page)?.pathname).toBe("/scenes/brain-100.json.gz");
    expect(resolveNext("/x.json", "/scenes/a.json", page)?.pathname).toBe("/x.json");
    expect(resolveNext("brain-100.json", "https://other.example/s/a.json", page)).toBeNull();
    expect(resolveNext("https://other.example/b.json", "/scenes/a.json", page)).toBeNull();
  });
});

describe("withBrain", () => {
  const scenario = { title: "t", network: { neurons: [{ id: "ask", kind: "source" }, { id: "brain", kind: "serve" }, { id: "v-0", kind: "serve" }, { id: "v-1", kind: "serve" }] }, swarm: { hub: "brain", key: "id", keys: [] }, events: [] };
  const record = {
    vaults: [{ id: "v-0", owner: "keeper", peer: "p0" }],
    notes: [{ id: "v-0/a.md", vault: "v-0", title: "a" }],
    questions: [{ id: "q1", cited: [{ note: "v-0/a.md" }] }],
    writes: [{ vault: "v-0", note: "v-0/n.md", result: "applied" }, { vault: "v-0", note: "v-1/x.md", result: "refused" }],
  };
  it("lists every vault, adds an applied write's note as new, and maps cites", () => {
    const s = withBrain(scenario, record, { pace: 300, next: { url: "n.json", label: "Next" } });
    expect(Object.keys(s.swarm.brain.vaults)).toEqual(["v-0", "v-1"]);
    expect(s.swarm.brain.vaults["v-0"].notes).toEqual([{ id: "v-0/a.md", title: "a" }, { id: "v-0/n.md", new: true }]);
    expect(s.swarm.brain.vaults["v-1"]).toEqual({});
    expect(s.swarm.brain.cites).toEqual({ q1: ["v-0/a.md"] });
    expect([s.pace, s.next.url, s.swarm.cluster]).toEqual([300, "n.json", false]);
  });
});
