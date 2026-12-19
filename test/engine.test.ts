import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { engineForTests, findEngine, findRoot } from "../bridge/engine.ts";

describe("finding the engine", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("takes NEURON_ENGINE first, and AGENT_NEURON_ROOT for the checkout", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "viz-engine-"));
    const bin = path.join(dir, "neuron-engine");
    writeFileSync(bin, "");
    vi.stubEnv("NEURON_ENGINE", bin);
    vi.stubEnv("AGENT_NEURON_ROOT", dir);
    expect(findEngine()).toBe(bin);
    expect(findRoot()).toBe(dir);
    rmSync(dir, { recursive: true });
  });

  it("finds a build under the root, or one on PATH", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "viz-engine-"));
    mkdirSync(path.join(dir, "rust-engine/target/debug"), { recursive: true });
    const built = path.join(dir, "rust-engine/target/debug/neuron-engine");
    writeFileSync(built, "");
    vi.stubEnv("NEURON_ENGINE", "");
    expect(findEngine(dir)).toBe(built);
    rmSync(built);
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(path.join(dir, "bin/neuron-engine"), "");
    vi.stubEnv("PATH", path.join(dir, "bin"));
    expect(findEngine(dir)).toBe(path.join(dir, "bin/neuron-engine"));
    rmSync(dir, { recursive: true });
  });

  it("says so when there is none: a printed warning, and a failure under CI", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "viz-engine-"));
    vi.stubEnv("AGENT_NEURON_ROOT", dir);
    vi.stubEnv("NEURON_ENGINE", "");
    vi.stubEnv("PATH", dir);
    vi.stubEnv("HOME", dir); // ~/.cargo/bin is under it
    vi.stubEnv("CI", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(engineForTests().engine).toBeNull();
    expect(warn.mock.calls[0][0]).toContain("NO ENGINE FOUND");
    vi.stubEnv("CI", "1");
    expect(() => engineForTests()).toThrow(/NO ENGINE FOUND/);
    warn.mockRestore();
    rmSync(dir, { recursive: true });
  });
});
