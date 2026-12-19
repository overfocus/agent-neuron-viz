import { describe, expect, it } from "vitest";
import { CLOCK_EVERY, CLOCK_PAUSED_EVERY, clockDue, clockMessage, parseClockSeek, queryAutoplay, sameOriginView } from "../src/clock.ts";

describe("clock messages", () => {
  it("builds the message the view gets", () => {
    expect(clockMessage(1234.6, true, 2)).toEqual({ type: "clock", t: 1235, playing: true, rate: 2 });
    expect(clockMessage(-5, false, 1).t).toBe(0);
  });
  it("reads a seek request, and nothing else", () => {
    expect(parseClockSeek({ type: "clock-seek", t: 4200 })).toBe(4200);
    expect(parseClockSeek({ type: "clock-seek", t: -3 })).toBe(0);
    for (const bad of [null, "play", { type: "clock-seek" }, { type: "clock-seek", t: "9" }, { type: "clock-seek", t: NaN }, { type: "clock", t: 1 }]) {
      expect(parseClockSeek(bad)).toBeNull();
    }
  });
  it("sends on load, on a change, and about 4 a second while playing", () => {
    expect(clockDue(null, false, 1, 0)).toBe(true);
    const last = { playing: true, rate: 1, at: 1000 };
    expect(clockDue(last, true, 1, 1000 + CLOCK_EVERY - 1)).toBe(false);
    expect(clockDue(last, true, 1, 1000 + CLOCK_EVERY)).toBe(true);
    expect(clockDue(last, false, 1, 1001)).toBe(true);
    expect(clockDue(last, true, 4, 1001)).toBe(true);
    expect(clockDue({ playing: false, rate: 1, at: 0 }, false, 1, CLOCK_PAUSED_EVERY - 1)).toBe(false);
    expect(clockDue({ playing: false, rate: 1, at: 0 }, false, 1, CLOCK_PAUSED_EVERY)).toBe(true);
  });
});

describe("the view's URL", () => {
  const base = "https://site.example/viewer/index.html?scenario=/a.json";
  it("takes relative and same-origin pages", () => {
    expect(sameOriginView("/swarm/player.html?frames=/x.gz&embed=1", base)?.href).toBe("https://site.example/swarm/player.html?frames=/x.gz&embed=1");
    expect(sameOriginView("player.html", base)?.pathname).toBe("/viewer/player.html");
    expect(sameOriginView("https://site.example/p.html", base)).not.toBeNull();
  });
  it("rejects other origins, other schemes, and nothing", () => {
    for (const bad of ["https://evil.example/p.html", "//evil.example/p.html", "http://site.example/p.html", "javascript:alert(1)", "data:text/html,hi", "", null, undefined]) {
      expect(sameOriginView(bad, base)).toBeNull();
    }
  });
});

describe("?autoplay", () => {
  it("reads 0 and 1, and nothing else, so the scenario file's own autoplay stands", () => {
    expect(queryAutoplay("?scenario=/a.json&autoplay=0")).toBe(false);
    expect(queryAutoplay("?autoplay=1")).toBe(true);
    for (const q of ["", "?scenario=/a.json", "?autoplay=", "?autoplay=false", "?autoplay=2"]) expect(queryAutoplay(q)).toBeNull();
  });
});
