import { describe, expect, it } from "vitest";
import { depths, layout } from "../src/layout.ts";
import { Player } from "../src/player.ts";
import type { NetworkDesc, TraceEvent } from "../src/types.ts";

const net: NetworkDesc = {
  file: "t.network.json",
  name: "t",
  description: "a made-up network",
  neurons: [
    { id: "in", kind: "source", description: "in" },
    { id: "a", kind: "run", description: "a" },
    { id: "b", kind: "run", description: "b" },
    {
      id: "c",
      kind: "composed",
      description: "c",
      network: {
        file: "inner.json",
        name: "inner",
        description: "inner",
        entry: "x",
        exit: "y",
        neurons: [
          { id: "x", kind: "run", description: "x" },
          { id: "y", kind: "run", description: "y" },
        ],
        links: [{ from: "x", to: "y" }],
      },
    },
  ],
  links: [
    { from: "in", to: "a" },
    { from: "in", to: "b" },
    { from: "a", to: "c" },
    { from: "b", to: "c" },
  ],
};

describe("layout", () => {
  it("measures depth from the sources", () => {
    expect(Object.fromEntries(depths(net))).toEqual({ in: 0, a: 1, b: 1, c: 2 });
  });

  it("flows along x, puts inner neurons inside their shell, and is deterministic", () => {
    const one = layout(net);
    const two = layout(net);
    expect(one.neurons.map((n) => n.pos)).toEqual(two.neurons.map((n) => n.pos));
    const at = (k: string) => one.neurons.find((n) => n.key === k)!;
    expect(at("in").pos[0]).toBeLessThan(at("a").pos[0]);
    expect(at("a").pos[0]).toBeLessThan(at("c").pos[0]);
    const c = at("c");
    for (const k of ["c/x", "c/y"]) {
      const n = at(k);
      expect(n.parent).toBe("c");
      expect(n.level).toBe(1);
      const d = Math.hypot(n.pos[0] - c.pos[0], n.pos[1] - c.pos[1], n.pos[2] - c.pos[2]);
      expect(d + n.radius).toBeLessThan(c.radius);
    }
    expect(one.links).toContainEqual({ from: "c/x", to: "c/y", parent: "c" });
    for (const n of one.neurons) expect(n.pos.every(Number.isFinite)).toBe(true);
  });

  it("marks a composed file that loops back", () => {
    const looped: NetworkDesc = {
      ...net,
      neurons: [net.neurons[0], { id: "c", kind: "composed", description: "c", network: { file: "c.json", cycle: true } }],
      links: [{ from: "in", to: "c" }],
    };
    const c = layout(looped).neurons.find((n) => n.key === "c")!;
    expect(c.cycle).toBe(true);
  });
});

describe("player", () => {
  const ev = (t: number, id: string): TraceEvent => ({ t, type: "signal", id, from: "in", to: ["a"] });

  function make() {
    const fired: string[] = [];
    let resets = 0;
    const p = new Player({ fire: (e) => fired.push(e.id!), reset: () => resets++ });
    return { p, fired, resets: () => resets };
  }

  it("fires events in time order as the playhead passes them", () => {
    const { p, fired } = make();
    p.load([ev(20, "b"), ev(10, "a"), ev(20, "c")]);
    p.playing = true;
    p.tick(0, 15);
    expect(fired).toEqual(["a"]);
    p.tick(0, 10);
    expect(fired).toEqual(["a", "b", "c"]);
    expect(p.playing).toBe(false);
  });

  it("seeks by replaying from the start", () => {
    const { p, fired, resets } = make();
    p.load([ev(10, "a"), ev(20, "b"), ev(30, "c")]);
    const before = resets();
    p.seek(25);
    expect(resets()).toBe(before + 1);
    expect(fired).toEqual(["a", "b"]);
  });

  it("live: trails the wall clock, keeps late events, and swaps in the trace without refiring", () => {
    const { p, fired } = make();
    p.startLive(0);
    p.update([ev(100, "a")]);
    p.tick(1000, 16); // 1000 - 1500 lag: nothing due yet
    expect(fired).toEqual([]);
    p.tick(1700, 16);
    expect(fired).toEqual(["a"]);
    p.update([ev(100, "a"), ev(150, "late")]); // arrived after its time: still fires
    p.tick(1716, 16);
    expect(fired).toEqual(["a", "late"]);
    p.update([ev(100, "a"), ev(150, "late"), ev(900, "z")], true);
    p.endLive();
    expect(fired).toEqual(["a", "late"]);
    p.tick(0, 800);
    expect(fired).toEqual(["a", "late", "z"]);
  });

  it("holdUntil: plays on past its own last event (side by side, the other run is longer)", () => {
    const { p } = make();
    p.load([ev(10, "a")]);
    p.holdUntil = 50;
    expect(p.duration).toBe(50);
    p.playing = true;
    p.tick(0, 30);
    expect(p.playing).toBe(true);
    p.tick(0, 30);
    expect(p.playing).toBe(false);
  });

  it("syncTo: plays up to another playhead, and seeks back when it went back", () => {
    const { p, fired, resets } = make();
    p.load([ev(10, "a"), ev(20, "b"), ev(30, "c")]);
    p.syncTo(25);
    expect(fired).toEqual(["a", "b"]);
    const before = resets();
    p.syncTo(15); // the other player was scrubbed back
    expect(resets()).toBe(before + 1);
    expect(fired).toEqual(["a", "b", "a"]);
    p.syncTo(40);
    expect(fired).toEqual(["a", "b", "a", "b", "c"]);
  });

  it("live append: merges a batch into what is still to play; a late event fires once, nothing refires", () => {
    const { p, fired } = make();
    p.startLive(0);
    p.append([ev(300, "c"), ev(100, "a")]);
    p.tick(1700, 16); // playhead at 200
    expect(fired).toEqual(["a"]);
    // 50 is behind both the playhead and a fired event; 250 lands between 200 and c.
    p.append([ev(400, "d"), ev(50, "late"), ev(250, "b")]);
    expect(p.events.map((e) => e.id)).toEqual(["a", "late", "b", "c", "d"]);
    p.tick(2000, 16); // playhead at 500
    expect(fired).toEqual(["a", "late", "b", "c", "d"]);
    p.append([]);
    expect(p.events).toHaveLength(5);
  });
});

describe("layout with `at` (decision 0011)", () => {
  const map: NetworkDesc = {
    file: "map.network.json",
    name: "map",
    description: "a made-up map",
    neurons: [
      { id: "nest", kind: "serve", description: "nest", at: [0, 0, 0] },
      { id: "near", kind: "serve", description: "near", at: [100, 0, 0] },
      { id: "far", kind: "serve", description: "far", at: [0, -300, 0] },
      { id: "free", kind: "run", description: "no at: the forces place it" },
    ],
    links: [
      { from: "nest", to: "near" },
      { from: "nest", to: "far" },
      { from: "near", to: "free" },
    ],
  };

  it("pins placed neurons at the file's coordinates, scaled, around the file's own origin", () => {
    const l = layout(map);
    const pos = (id: string) => l.neurons.find((n) => n.id === id)!.pos;
    expect(pos("nest")).toEqual([0, 0, 0]);
    const s = -pos("far")[1] / 300;
    expect(s).toBeGreaterThan(0);
    expect(pos("near")[0]).toBeCloseTo(100 * s);
    expect(pos("near")[1]).toBeCloseTo(0);
    expect(pos("free").every(Number.isFinite)).toBe(true);
  });
});
