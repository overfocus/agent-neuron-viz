// Turn a recorded brain run into a scenario the viewer plays as a brain (src/brain.ts).
//   node bin/brain-scenario.mjs <scenario.json[.gz]> <brain.json> <out.json[.gz]> [--pace 300] [--next <url> --label "<text>" [--auto]]
// <scenario> is the run as the swarm view plays it ({title, network, swarm, events}); <brain.json> is
// the demo's own record of it (vaults with owner and peer, notes, each question's cited notes, writes).
// Adds `swarm.brain` ({vaults, cites}), `pace` and `next`; the events are not touched.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const read = (f) => JSON.parse((f.endsWith(".gz") ? gunzipSync(readFileSync(f)) : readFileSync(f)).toString());

/** The scenario with its brain block, from the demo's record. Every vault of the network is listed; one the record does not know has no notes. */
export function withBrain(scenario, record, { pace, next } = {}) {
  const hub = scenario.swarm.hub;
  const vaults = {};
  for (const n of scenario.network.neurons) if (n.id !== hub && n.kind !== "source") vaults[n.id] = {};
  for (const v of record.vaults ?? []) if (vaults[v.id]) Object.assign(vaults[v.id], { owner: v.owner, peer: v.peer });
  for (const n of record.notes ?? []) if (vaults[n.vault]) (vaults[n.vault].notes ??= []).push({ id: n.id, title: n.title });
  // A write that was applied made its note: it is there only once the write is.
  for (const w of record.writes ?? []) {
    const v = vaults[w.vault];
    if (v && w.result === "applied" && !v.notes?.some((n) => n.id === w.note)) (v.notes ??= []).push({ id: w.note, new: true });
  }
  const cites = Object.fromEntries((record.questions ?? []).map((q) => [q.id, (q.cited ?? []).map((c) => c.note)]));
  return { ...scenario, ...(pace ? { pace } : {}), ...(next ? { next } : {}), swarm: { ...scenario.swarm, cluster: false, brain: { vaults, cites } } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [inFile, recordFile, outFile, ...rest] = process.argv.slice(2);
  const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
  if (!outFile) throw new Error("usage: brain-scenario.mjs <scenario> <brain.json> <out> [--pace N] [--next url --label text [--auto]]");
  const out = withBrain(read(inFile), read(recordFile), {
    pace: rest.includes("--pace") ? Number(opt("--pace")) : undefined,
    next: rest.includes("--next") ? { url: opt("--next"), label: opt("--label") ?? "Next", ...(rest.includes("--auto") ? { auto: true } : {}) } : undefined,
  });
  const text = JSON.stringify(out);
  writeFileSync(outFile, outFile.endsWith(".gz") ? gzipSync(text) : text);
}
