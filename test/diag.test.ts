import { describe, expect, it } from "vitest";
import { grouped, shape } from "../src/diag.ts";

const w = (message: string, line = 1) => ({ file: "net.json", line, col: 1, message });

describe("grouped diagnostics", () => {
  it("leaves out what a message quotes", () => {
    expect(shape("an http neuron ('http://127.0.0.1:9/d/1') needs the network")).toBe("an http neuron (…) needs the network");
  });

  it("lists a few of a group and counts the rest", () => {
    const many = Array.from({ length: 50 }, (_, i) => w(`an http neuron ('http://127.0.0.1:9/d/${i}') needs the network`, i));
    const other = w("a neuron 'x' has no links");
    const out = grouped([...many, other]);
    expect(out.map((o) => o.more)).toEqual([0, 0, 47, 0]);
    expect(out[3].d).toBe(other);
  });

  it("keeps a short list as it is", () => {
    const ds = [w("one 'a'"), w("two 'b'")];
    expect(grouped(ds)).toEqual(ds.map((d) => ({ d, more: 0 })));
  });
});
