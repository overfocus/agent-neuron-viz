import { describe, expect, it } from "vitest";
import { counted, progressText } from "../src/progress.ts";

describe("loading progress", () => {
  it("says a percentage when the size is known, else the KB so far", () => {
    expect(progressText("the run", 0, 1000)).toBe("Loading the run… 0%");
    expect(progressText("the run", 455, 1000)).toBe("Loading the run… 45%");
    expect(progressText("the run", 2000, 1000)).toBe("Loading the run… 100%");
    expect(progressText("the run", 320_000, null)).toBe("Loading the run… 313 KB");
  });

  it("counts a body's bytes as they pass, unchanged", async () => {
    const seen: number[] = [];
    const src = new Response(new Uint8Array([1, 2, 3, 4, 5])).body!;
    const out = await new Response(counted(src, (n) => seen.push(n))).arrayBuffer();
    expect([...new Uint8Array(out)]).toEqual([1, 2, 3, 4, 5]);
    expect(seen.at(-1)).toBe(5);
  });
});
