// Where the agent-neuron checkout and its engine are: the same answer for the
// dev server and the tests, from the main checkout too when this is a worktree.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const here = path.resolve(import.meta.dirname, "..");

/** The main checkout of this repo (a worktree's git common dir sits in it); `here` outside git. */
function mainCheckout(): string {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return path.dirname(common);
  } catch {
    return here;
  }
}

/** The agent-neuron checkout: AGENT_NEURON_ROOT, else the sibling of this checkout, else of the main one. */
export function findRoot(): string {
  if (process.env.AGENT_NEURON_ROOT) return path.resolve(process.env.AGENT_NEURON_ROOT);
  const sibling = path.resolve(here, "../agent-neuron");
  return existsSync(sibling) ? sibling : path.resolve(mainCheckout(), "../agent-neuron");
}

/** The engine: NEURON_ENGINE, the checkout's debug build, `neuron-engine` on PATH, then ~/.cargo/bin; null if none. */
export function findEngine(root = findRoot()): string | null {
  const bin = process.platform === "win32" ? "neuron-engine.exe" : "neuron-engine";
  const candidates = [
    process.env.NEURON_ENGINE,
    path.join(root, "rust-engine/target/debug", bin),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, bin)),
    path.join(homedir(), ".cargo/bin", bin),
  ];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

/** For the engine tests: when none is found, say so loudly, and fail under CI (which expects it). */
export function engineForTests(): { root: string; engine: string | null } {
  const root = findRoot();
  const engine = findEngine(root);
  if (!engine) {
    const why = `NO ENGINE FOUND: the bridge and attach tests are NOT running. Build ${path.join(root, "rust-engine")} (cargo build), or set NEURON_ENGINE / AGENT_NEURON_ROOT.`;
    if (process.env.CI) throw new Error(why);
    console.warn(`\n!!! ${why}\n`);
  }
  return { root, engine };
}
