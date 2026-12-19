import "./style.css";
import { layout } from "./layout.ts";
import { Player } from "./player.ts";
import { EVENT_COLORS, KIND_COLORS, NetworkScene } from "./scene.ts";
import { grouped } from "./diag.ts";
import { SwarmScene } from "./swarm.ts";
import type { SwarmHint } from "./swarm-state.ts";
import type { DescribeBody, Diagnostic, JobState, NetworkDesc, TraceEvent } from "./types.ts";
import { trips } from "./walk.ts";
import { counted, progressText } from "./progress.ts";
import { clockDue, clockMessage, parseClockSeek, queryAutoplay, resolveNext, sameOriginView } from "./clock.ts";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const networkSel = $<HTMLSelectElement>("#network");
const inputsSel = $<HTMLSelectElement>("#inputs");
const runBtn = $<HTMLButtonElement>("#run");
const stateEl = $<HTMLSpanElement>("#state");
const about = $<HTMLElement>("#about");
const selectedEl = $<HTMLElement>("#selected");
const log = $<HTMLOListElement>("#log");
const count = $<HTMLSpanElement>("#count");
const playBtn = $<HTMLButtonElement>("#play");
const scrub = $<HTMLInputElement>("#scrub");
const clock = $<HTMLOutputElement>("#clock");
const speedSel = $<HTMLSelectElement>("#speed");

const LOG_MAX = 200;
let selected: string | null = null;
// Events fired since the last frame, for the log: written once a frame, and
// only the last LOG_MAX of them (a swarm fires thousands a second).
const logQueue: TraceEvent[] = [];
let stream: EventSource | null = null;

const scene = new NetworkScene($("#stage"), (key) => {
  selected = key;
  renderSelected();
});
// The swarm view (a hub and its many agents) takes the stage when a demo's
// manifest asks for it; every other run is drawn as a network.
// Side by side: when a swarm run follows a finished run of the same demo (the
// feed demo's broadcast, then its feed, on the same posts), the earlier one
// plays in a second pane on the left, on the same clock as the new one.
const pane = (cls: string) => {
  const el = document.createElement("div");
  el.className = `swarm-pane ${cls}`;
  $("#stage").append(el);
  return el;
};
const swarm = new SwarmScene(pane("main"));
const side = new SwarmScene(pane("side"));
side.showFollow = false;
const sidePlayer = new Player({
  fire: (ev, instant) => side.event(ev, instant),
  reset: () => side.reset(),
});
side.followHooks = {
  events: () => sidePlayer.events,
  time: () => sidePlayer.time,
  // The main player holds both: the side pane neither pauses nor resumes it.
  pause: () => false,
  resume: () => {},
};
interface SwarmRun {
  demo: string;
  title: string;
  network: NetworkDesc;
  hint: SwarmHint;
}
/** The last swarm run seen to its end, to pair with the next one, and the one showing now. */
let lastSwarm: (SwarmRun & { events: TraceEvent[] }) | null = null;
let thisSwarm: SwarmRun | null = null;

function setSide(pair: (SwarmRun & { events: TraceEvent[] }) | null) {
  document.body.classList.toggle("swarm-split", !!pair);
  if (!pair) {
    player.holdUntil = 0;
    swarm.partner = side.partner = null;
    if (side.active) {
      side.setActive(false);
      side.clear();
    }
    return;
  }
  side.show(pair.network, pair.hint, pair.title);
  sidePlayer.load(pair.events);
  sidePlayer.playing = false;
  // One clock for both: it runs until the longer of the two runs has played out.
  player.holdUntil = sidePlayer.duration;
  swarm.partner = side;
  side.partner = swarm;
}

/** Both runs' swarms have the same programs and topics: they can be compared side by side. */
function pairs(a: { network: NetworkDesc; hint: SwarmHint }, b: { network: NetworkDesc; hint: SwarmHint }): boolean {
  const programs = (x: typeof a) => x.network.neurons.filter((n) => n.id !== x.hint.hub && n.kind !== "source").length;
  return a.hint.hub === b.hint.hub && a.hint.keys.join() === b.hint.keys.join() && programs(a) === programs(b);
}
const player = new Player({
  fire(ev, instant) {
    if (swarm.active) swarm.event(ev, instant);
    else scene.event(ev, instant);
    if (!instant && ev.type !== "quiet") logQueue.push(ev);
  },
  reset() {
    if (swarm.active) swarm.reset();
    scene.resetActivity();
    logQueue.length = 0;
    log.replaceChildren();
  },
});

function useSwarm(on: boolean) {
  if (!on) setSide(null);
  if (on === swarm.active) return;
  if (!on) {
    swarm.setActive(false);
    swarm.clear();
  }
  scene.setActive(!on);
  document.body.classList.toggle("swarm", on);
}

function status(text: string, error = false) {
  stateEl.textContent = text;
  stateEl.classList.toggle("error", error);
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? `${r.status}`);
  return body as T;
}

// -- Networks -----------------------------------------------------------------

async function loadLists() {
  const { networks, inputs } = await api<{ networks: string[]; inputs: string[] }>("/api/networks");
  networkSel.replaceChildren(...networks.map((f) => new Option(short(f), f)));
  inputsSel.replaceChildren(new Option("(none)", ""), ...inputs.map((f) => new Option(short(f), f)));
  const params = new URLSearchParams(location.search);
  const want = params.get("network") ?? networks.find((n) => n.endsWith("/alerts.network.json")) ?? networks[0];
  if (want) networkSel.value = want;
  await describe();
}

function short(file: string) {
  return file.split("/").pop()!.replace(/\.(network\.json|inputs\.jsonl)$/, "");
}

/** The inputs file that goes with a network: same name, or its name before the first dash. */
function inputsFor(network: string): string {
  const base = short(network);
  const options = [...inputsSel.options].map((o) => o.value).filter(Boolean);
  return options.find((o) => short(o) === base) ?? options.find((o) => short(o) === base.split("-")[0]) ?? "";
}

let current: NetworkDesc | null = null;

async function describe() {
  stopStream();
  const file = networkSel.value;
  inputsSel.value = new URLSearchParams(location.search).get("inputs") ?? inputsFor(file);
  status(`Describing ${short(file)}…`);
  runBtn.disabled = true;
  try {
    const { body, isError } = await api<{ body: DescribeBody; isError: boolean }>(`/api/describe?file=${encodeURIComponent(file)}`);
    if (isError || !body.ok) {
      current = null;
      scene.clear();
      const b = body as Extract<DescribeBody, { ok: false }>;
      renderAbout(null, b.errors ?? [], b.warnings ?? [], b.error);
      status("The network does not check", true);
      return;
    }
    current = body.network;
    scene.show(layout(body.network));
    player.load([]);
    renderAbout(body.network, [], body.warnings);
    syncTimeline();
    runBtn.disabled = !inputsSel.value;
    status(inputsSel.value ? "Ready" : "Pick an inputs file to run");
  } catch (e) {
    status((e as Error).message, true);
  }
}

// -- Runs ---------------------------------------------------------------------

async function run(e: Event) {
  e.preventDefault();
  if (!current || !inputsSel.value) return;
  stopStream();
  runBtn.disabled = true;
  status("Starting…");
  try {
    const { body, isError } = await api<{ body: { job_id?: string; error?: string }; isError: boolean }>("/api/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file: networkSel.value, inputs: inputsSel.value }),
    });
    if (isError || !body.job_id) throw new Error(body.error ?? "the run did not start");
    player.startLive(performance.now());
    speedSel.value = "1";
    status(`Running ${body.job_id}…`);
    watch(body.job_id);
  } catch (err) {
    status((err as Error).message, true);
    runBtn.disabled = false;
  }
}

function watch(jobId: string) {
  stream = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  stream.addEventListener("state", (m) => {
    const s = JSON.parse((m as MessageEvent).data) as JobState;
    player.update(s.events_so_far ?? []);
    status(`Running: ${s.events_so_far?.length ?? 0} events`);
  });
  stream.addEventListener("done", (m) => {
    const s = JSON.parse((m as MessageEvent).data) as JobState;
    stopStream();
    const events = s.trace_events ?? s.events ?? [];
    player.update(events, true);
    player.endLive();
    player.playing = player.time < player.duration;
    runBtn.disabled = false;
    if (s.status === "done") status(`Done: ${events.length} events, ${s.answers?.length ?? 0} answers`);
    else status(`${s.status}: ${s.reason ?? s.error ?? ""}`, true);
  });
  stream.addEventListener("error", (m) => {
    const data = (m as MessageEvent).data;
    if (data) status(JSON.parse(data).message, true);
    else if (stream?.readyState === EventSource.CLOSED) status("Lost the engine's stream", true);
    stopStream();
    player.endLive();
    runBtn.disabled = false;
  });
}

function stopStream() {
  stream?.close();
  stream = null;
}

// -- Panels -------------------------------------------------------------------

function renderAbout(net: NetworkDesc | null, errors: Diagnostic[], warnings: Diagnostic[], error?: string) {
  const parts: (Node | string)[] = [];
  if (net) {
    const h = document.createElement("h2");
    h.textContent = net.name || short(net.file);
    const p = document.createElement("p");
    p.textContent = net.description;
    const meta = document.createElement("p");
    meta.className = "muted";
    const inner = net.neurons.filter((n) => n.kind === "composed").length;
    meta.textContent = `${net.neurons.length} neurons, ${net.links.length} links${inner ? `, ${inner} composed` : ""}`;
    parts.push(h, p, meta);
  }
  if (error || errors.length || warnings.length) {
    const ul = document.createElement("ul");
    ul.className = "diag";
    const item = (cls: string, d: Diagnostic | string) => {
      const li = document.createElement("li");
      li.className = cls;
      li.textContent = typeof d === "string" ? d : `${d.file ?? ""}${d.line ? `:${d.line}:${d.col}` : ""} ${d.message}`;
      ul.append(li);
    };
    if (error) item("error", error);
    errors.forEach((d) => item("error", d));
    for (const { d, more } of grouped(warnings)) {
      item("warn", d);
      if (more) item("warn more", `and ${more} more like it`);
    }
    parts.push(ul);
  }
  about.replaceChildren(...parts);
}

function renderSelected() {
  const p = selected ? scene.neuron(selected) : undefined;
  selectedEl.hidden = !p;
  if (!p) return;
  const st = scene.stats(p.key)!;
  const h = document.createElement("h2");
  const dot = document.createElement("span");
  dot.className = "kind";
  dot.style.background = KIND_COLORS[p.neuron.kind] ?? "#9aa3ad";
  h.append(dot, p.key);
  const desc = document.createElement("p");
  desc.textContent = p.neuron.description;
  const kind = document.createElement("p");
  kind.className = "muted";
  const opts = p.neuron.options ? Object.entries(p.neuron.options).map(([k, v]) => `${k} ${v}`).join(", ") : "";
  const waiting = scene.waiting(p.key);
  kind.textContent = [
    p.neuron.kind,
    opts,
    p.neuron.effect ? "effect: never cut, a crash is unknown" : "",
    waiting ? `waiting on a person (${waiting})` : "",
    p.cycle ? "its file loops back on itself" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const parts: Node[] = [h, desc, kind];
  if (p.level > 0) {
    const sealed = document.createElement("p");
    sealed.className = "muted";
    sealed.textContent = "Inside a composed neuron: sealed, so a run's events never name it.";
    parts.push(sealed);
  } else {
    const dl = document.createElement("dl");
    dl.className = "stats";
    for (const [k, v] of Object.entries(st)) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = String(v);
      dl.append(dt, dd);
    }
    parts.push(dl);
  }
  selectedEl.replaceChildren(...parts);
}

function describeEvent(ev: TraceEvent): string {
  const to = ev.to?.join(", ") ?? "";
  switch (ev.type) {
    case "signal":
      return `signal ${ev.from} → ${to}`;
    case "answer":
    case "quiet":
      return `${ev.type} ${ev.from} → ${to}`;
    case "drop":
      return `drop at ${ev.neuron} (${ev.reason})`;
    case "error":
    case "unknown":
      return `${ev.type} at ${ev.neuron}: ${ev.message ?? ev.code ?? ""}`;
    case "fail":
      return `run failed: ${ev.message}`;
    case "finished":
      return `finished ${ev.status}`;
    case "note":
      return `note ${ev.what}${ev.neuron ? ` at ${ev.neuron}` : ""}`;
    default:
      return ev.truncated ? `… ${ev.truncated} events in all` : ev.type;
  }
}

// A quiet reply says nothing: it is counted on its neuron, not logged (a
// colony's ticks would bury every other line), so it never reaches the queue.
function flushLog() {
  if (!logQueue.length) return;
  const rows = document.createDocumentFragment();
  for (const ev of logQueue.slice(-LOG_MAX)) {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = String(ev.t);
    li.append(t, describeEvent(ev));
    li.title = li.textContent ?? "";
    rows.append(li);
  }
  logQueue.length = 0;
  log.append(rows);
  const extra = log.childElementCount - LOG_MAX;
  for (let i = 0; i < extra; i++) log.firstElementChild!.remove();
  log.scrollTop = log.scrollHeight;
}

function renderLegend() {
  const items: [string, string][] = [
    ...Object.entries(KIND_COLORS).map(([k, c]) => [k, c] as [string, string]),
    ...Object.entries(EVENT_COLORS)
      .filter(([, c], i, all) => all.slice(0, i).every(([, c2]) => c2 !== c))
      .map(([k, c]) => [k, c] as [string, string]),
  ];
  $("#legend").replaceChildren(
    ...items.map(([name, color]) => {
      const li = document.createElement("li");
      const dot = document.createElement("span");
      dot.className = "kind";
      dot.style.background = color;
      li.append(dot, name);
      return li;
    }),
  );
}

// -- Timeline -----------------------------------------------------------------

function syncTimeline() {
  const has = player.events.length > 0;
  scrub.disabled = !has || player.live;
  playBtn.disabled = !has || player.live;
  scrub.max = String(player.duration);
  scrub.value = String(Math.round(Math.min(player.time, player.duration)));
  clock.value = `${Math.round(player.time)} ms`;
  playBtn.textContent = player.playing ? "❚❚" : "▶";
  playBtn.setAttribute("aria-label", player.playing ? "Pause" : "Play");
  count.textContent = has ? `${player.fired} / ${player.events.length}` : "";
  sendClock();
}

playBtn.addEventListener("click", () => {
  if (player.playing) player.playing = false;
  else {
    if (player.time >= player.duration) player.seek(0);
    player.playing = true;
  }
  sendClock(performance.now(), true);
});
scrub.addEventListener("input", () => {
  player.seek(Number(scrub.value));
  renderSelected();
  sendClock(performance.now(), true);
});
speedSel.addEventListener("change", () => {
  player.speed = Number(speedSel.value);
  scene.speed = player.speed;
  swarm.speed = player.speed;
  sendClock(performance.now(), true);
});
networkSel.addEventListener("change", () => {
  history.replaceState(null, "", `?network=${encodeURIComponent(networkSel.value)}`);
  void describe();
});
inputsSel.addEventListener("change", () => (runBtn.disabled = !current || !inputsSel.value));
$<HTMLFormElement>("#controls").addEventListener("submit", run);

let last = performance.now();
let panelAt = 0;
function loop(now: number) {
  player.tick(now, now - last);
  last = now;
  if (nextAuto && !player.playing && player.time >= player.duration && player.events.length && pageWants !== false) {
    nextAuto = false;
    void goNext();
  }
  swarm.running = player.playing;
  swarm.canFollow = !player.live && player.events.length > 0;
  if (side.active) {
    sidePlayer.syncTo(player.time);
    side.running = player.playing;
    side.canFollow = swarm.canFollow;
    side.speed = player.speed;
    // One viewpoint for both: the pane dragged last leads, unless a post is being followed (each frames its own).
    const lead = side.touchedAt > swarm.touchedAt ? side : swarm;
    const other = lead === swarm ? side : swarm;
    const mirror = !swarm.isFollowing && !side.isFollowing;
    other.mirrored = mirror;
    lead.mirrored = false;
    if (mirror) other.setView(lead.view());
  } else swarm.mirrored = false;
  scene.aging(player.time);
  if (scene.walking.size) scene.walk(player.time);
  syncTimeline();
  flushLog();
  if (selected && now - panelAt > 250) {
    renderSelected();
    panelAt = now;
  }
  requestAnimationFrame(loop);
}

// -- Attach: follow the runs a demo harness announces --------------------------

interface AttachedRun {
  manifest: {
    demo: string;
    title?: string;
    started: number;
    ended: boolean;
    people?: { id: string; name: string; roles: string[]; url: string }[];
    /** Neurons the demo asks to see walking between the places their file gives them (`at`). */
    walk?: string[];
    /** The network file's ground (SPEC 4.5), announced so the trail glow ages as the engine does. */
    ground?: { evaporate?: number };
    /** Draw the run as a swarm: which neuron is the hub, and which payload field colours an item. */
    swarm?: SwarmHint;
    /** The demo's own view of the run, a page it serves on this machine: shown beside the network. */
    view?: string;
  };
  describe: { body: DescribeBody; isError: boolean };
}

// The demo's view (manifest `view`): its page in a pane beside the swarm, and
// a selection made in either shown in both. The two pages tell each other by
// postMessage: {type: "neuron-select", id} with a neuron's id, or null.
const viewFrame = document.createElement("iframe");
viewFrame.className = "view-pane";
viewFrame.title = "The demo's view of the run";
viewFrame.hidden = true;
$("#stage").append(viewFrame);
let viewOrigin: string | null = null;

/** Only a page this machine serves: the pane must not become a window onto the web. */
function localView(url: string | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

function setView(u: URL | null) {
  document.body.classList.toggle("view-split", !!u);
  viewFrame.hidden = !u;
  viewOrigin = u?.origin ?? null;
  if (u && viewFrame.src !== u.href) viewFrame.src = u.href;
  if (!u) viewFrame.removeAttribute("src");
  lastClock = null;
}

// The shared clock (clock.ts): sent when the pane loads, when play/pause/rate/seek change, and ~4/s while playing.
let lastClock: { playing: boolean; rate: number; at: number } | null = null;
// An embedding page on this origin gets the same clock, so it can show what the run is doing at the playhead.
const embedded = window.parent !== window;
function sendClock(now = performance.now(), force = false) {
  const toView = !!viewOrigin && !viewFrame.hidden;
  if (!toView && !embedded) return;
  const rate = player.speed / player.pace;
  if (!force && !clockDue(lastClock, player.playing, rate, now)) return;
  lastClock = { playing: player.playing, rate, at: now };
  const msg = clockMessage(player.time, player.playing, rate);
  if (toView) viewFrame.contentWindow?.postMessage(msg, viewOrigin!);
  if (embedded) window.parent.postMessage(msg, location.origin);
}
viewFrame.addEventListener("load", () => sendClock(performance.now(), true));

swarm.onSelect = (id) => {
  if (viewOrigin) viewFrame.contentWindow?.postMessage({ type: "neuron-select", id }, viewOrigin);
};
// Following a drone: tell the view, so its player can chase it; null when it ends.
swarm.onFollow = (id) => {
  if (viewOrigin) viewFrame.contentWindow?.postMessage({ type: "follow", id }, viewOrigin);
};
window.addEventListener("message", (e) => {
  if (!viewOrigin || e.origin !== viewOrigin || e.source !== viewFrame.contentWindow) return;
  const d = e.data as { type?: string; id?: unknown };
  if (d?.type === "neuron-select" && (typeof d.id === "string" || d.id === null)) swarm.selectId(d.id);
  // The view is listening now (its own run has loaded): say again what it may have missed while it loaded.
  if (d?.type === "ready") {
    sendClock(performance.now(), true);
    const sel = swarm.selectedId;
    if (sel) viewFrame.contentWindow?.postMessage({ type: "neuron-select", id: sel }, viewOrigin);
    const fol = swarm.followedId;
    if (fol) viewFrame.contentWindow?.postMessage({ type: "follow", id: fol }, viewOrigin);
  }
  // The view ended its chase itself (a drag, Escape, its own button): end the follow here too.
  if (d?.type === "follow" && d.id === null && swarm.isFollowing) swarm.endFollow();
  const to = parseClockSeek(e.data);
  if (to !== null && !player.live) {
    player.seek(to);
    renderSelected();
    sendClock(performance.now(), true);
  }
});

function attach() {
  document.body.classList.add("attached");
  for (const el of [networkSel, inputsSel, runBtn]) (el.closest("label") ?? el).setAttribute("hidden", "");
  status("Watching for a demo run (npm run demo <name> in agent-neuron-demos)…");
  let events: TraceEvent[] = [];
  let people: AttachedRun["manifest"]["people"] = [];
  const src = new EventSource("/api/attach");
  src.addEventListener("run", (m) => {
    const r = JSON.parse((m as MessageEvent).data) as AttachedRun;
    const body = r.describe.body;
    if (r.describe.isError || !body.ok) {
      const b = body as Extract<DescribeBody, { ok: false }>;
      current = null;
      scene.clear();
      renderAbout(null, b.errors ?? [], b.warnings ?? [], b.error);
      status(`${r.manifest.demo}: the network does not check`, true);
      return;
    }
    current = body.network;
    people = r.manifest.people ?? [];
    setView(localView(r.manifest.view));
    const hint = r.manifest.swarm;
    if (hint && body.network.neurons.some((n) => n.id === hint.hub)) {
      useSwarm(true);
      scene.clear();
      swarm.show(body.network, hint, r.manifest.title ?? r.manifest.demo);
      const run: SwarmRun = { demo: r.manifest.demo, title: r.manifest.title ?? r.manifest.demo, network: body.network, hint };
      thisSwarm = run;
      // The demo's own view takes the other half; else an earlier run of it, to compare.
      setSide(!viewOrigin && lastSwarm && lastSwarm.demo === run.demo && pairs(lastSwarm, run) ? lastSwarm : null);
    } else {
      useSwarm(false);
      thisSwarm = null;
      scene.setEvaporate(r.manifest.ground?.evaporate ?? 0);
      scene.show(layout(body.network));
      scene.setWalkers(r.manifest.walk ?? []);
    }
    renderAbout(body.network, [], body.warnings);
    renderPeople(people);
    events = [];
    // The run's t = 0 on this page's clock, from the harness's wall clock.
    player.startLive(performance.now() - (Date.now() - r.manifest.started));
    speedSel.value = "1";
    status(`${r.manifest.title ?? r.manifest.demo}: running`);
  });
  src.addEventListener("events", (m) => {
    const { events: more } = JSON.parse((m as MessageEvent).data) as { events: TraceEvent[] };
    for (const e of more) events.push(e);
    if (scene.walking.size) scene.setTrips(trips(events, scene.walking));
    player.append(more);
    player.catchUp(performance.now());
    status(`${current?.name ?? "run"}: ${events.length} events${people?.length ? " · the desk is open" : ""}`);
  });
  src.addEventListener("done", (m) => {
    const d = JSON.parse((m as MessageEvent).data) as { code?: number; trace_events?: TraceEvent[] };
    const all = d.trace_events ?? events;
    if (scene.walking.size) scene.setTrips(trips(all, scene.walking));
    player.update(all, true);
    player.endLive();
    if (thisSwarm) lastSwarm = { ...thisSwarm, events: all };
    player.playing = player.time < player.duration;
    status(`${current?.name ?? "run"}: done, ${all.length} events${d.code ? ` (exit ${d.code})` : ""}. Waiting for the next run…`, !!d.code);
  });
  src.addEventListener("problem", (m) => status(JSON.parse((m as MessageEvent).data).message, true));
}

function renderPeople(people: AttachedRun["manifest"]["people"]) {
  if (!people?.length) return;
  const h = document.createElement("h2");
  h.textContent = "The desk";
  const ul = document.createElement("ul");
  ul.className = "people";
  for (const p of people) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = p.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = p.name;
    li.append(a, ` ${p.roles.join(", ")}`);
    ul.append(li);
  }
  about.append(h, ul);
}

swarm.followHooks = {
  events: () => player.events,
  time: () => player.time,
  pause() {
    const was = player.playing;
    player.playing = false;
    return was;
  },
  resume(was) {
    player.playing = was && player.time < player.duration;
  },
};

// -- Static scenarios: a kept run from a JSON file, with no engine and no bridge ----
//
// A page that cannot host the bridge (a static site, a share card, a talk) can
// still show a run: `?scenario=<url>` fetches one file -- the run's own network
// and manifest hint, and its trace -- draws it, and plays it. Nothing here
// invents data. Side-by-side works too: a scenario's `side` is the run it is
// compared with, on the same clock.

interface StaticScenario {
  title: string;
  network: NetworkDesc;
  swarm: SwarmHint;
  events: TraceEvent[];
  /** Start at once (default true); a page may prefer to wait for a click. */
  autoplay?: boolean;
  /** A page of this site (relative, or the viewer's own origin) for the view pane, kept in step by the shared clock. `?view=` wins. */
  view?: string;
  /**
   * Play-time per run-time (default 1): 300 plays a 15 ms question in 4.5 s. Only the pace of the replay changes: the events' `t`, the
   * scrubber and the shared clock stay in run time, and a stretch with no events is skipped past after a second or so.
   */
  pace?: number;
  /** A scenario to zoom to (a page of this site, relative or same origin): a button names it, a `"next"` message from the page presses it, and `auto` goes at the run's end. */
  next?: { url: string; label: string; auto?: boolean };
  /** The events carry one drone in this many (the network lists them all): the rest are drawn idle, and say so when picked. */
  sampled?: number;
}

/** A scenario file, or the same gzipped (a broadcast trace is many megabytes of JSON): read it either way. */
/** While a kept run downloads, its progress in the middle of the stage (and in the status line). */
const loadingEl = document.createElement("div");
loadingEl.className = "loading";
loadingEl.hidden = true;

async function readScenario(url: string, show = false): Promise<StaticScenario> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
  const total = Number(r.headers.get("content-length")) || null;
  const say = (n: number) => {
    if (!show) return;
    const t = progressText("the run", n, total);
    loadingEl.textContent = t;
    status(t);
  };
  if (show) {
    loadingEl.hidden = false;
    say(0);
  }
  const body = r.body ? counted(r.body, say) : null;
  let text: string;
  if (url.endsWith(".gz") || url.includes(".gz?")) {
    if (typeof DecompressionStream === "undefined") throw new Error("this browser cannot unwind a gzipped scenario");
    text = await new Response(body!.pipeThrough(new DecompressionStream("gzip"))).text();
  } else {
    text = body ? await new Response(body).text() : await r.text();
  }
  return JSON.parse(text) as StaticScenario;
}

// The next scenario (the zoom from a few vaults to a hundred): a button over the stage, or the page's "next" message.
const nextBtn = document.createElement("button");
nextBtn.type = "button";
nextBtn.className = "swarm-follow swarm-next";
nextBtn.hidden = true;
let nextTo: NonNullable<StaticScenario["next"]> | null = null;
let nextAuto = false;
function setNext(n: StaticScenario["next"], scenarioUrl: string): void {
  const to = n && resolveNext(n.url, scenarioUrl, location.href);
  nextTo = n && to ? { ...n, url: to.href } : null;
  nextAuto = !!nextTo?.auto;
  nextBtn.hidden = !nextTo;
  nextBtn.textContent = nextTo?.label ?? "";
  if (nextBtn.hidden) nextBtn.remove();
  else document.querySelector(".swarm-pane.main")?.append(nextBtn);
}
async function goNext(): Promise<void> {
  const was = nextTo;
  if (!was) return;
  nextTo = null;
  nextBtn.disabled = true;
  try {
    showScenario(await readScenario(was.url), was.url);
    swarm.zoomOut();
  } catch (e) {
    // It did not load: the button stays, to try again.
    nextTo = was;
    status(`The next scenario did not load: ${(e as Error).message}`, true);
  } finally {
    nextBtn.disabled = false;
  }
}
nextBtn.addEventListener("click", () => void goNext());

function showScenario(s: StaticScenario, url: string): void {
  if (!s.network.neurons.some((n) => n.id === s.swarm.hub)) throw new Error("the hub the scenario names is not in its network");
  current = s.network;
  useSwarm(true);
  scene.clear();
  swarm.show(s.network, s.swarm, s.title);
  swarm.sampled = s.sampled ?? 1;
  renderAbout(s.network, [], []);
  player.pace = s.pace && s.pace > 1 ? s.pace : 1;
  player.load(s.events);
  speedSel.value = "1";
  player.speed = swarm.speed = side.speed = scene.speed = 1;
  setNext(s.next, url);
  // The embedding page's last play/pause wins over the scenario's own autoplay: it can arrive while the run is still loading.
  player.playing = pageWants ?? s.autoplay !== false;
  status(`${s.title}: ${s.events.length.toLocaleString()} events, replayed from the trace`);
}

async function playScenario(url: string, sideUrl: string | null, viewUrl: string | null): Promise<void> {
  document.body.classList.add("attached", "static");
  for (const el of [networkSel, inputsSel, runBtn]) (el.closest("label") ?? el).setAttribute("hidden", "");
  status("Loading the run…");
  $("#stage").append(loadingEl);
  // A view named in the query opens now, so its own run downloads beside this one, not after it.
  const early = viewUrl ? sameOriginView(viewUrl, location.href) : null;
  if (early) setView(early);
  let s: StaticScenario;
  try {
    s = await readScenario(url, true);
  } finally {
    loadingEl.hidden = true;
  }
  const view = early ?? (s.view ? sameOriginView(s.view, location.href) : null);
  if ((viewUrl || s.view) && !view) status("The view must be a page of this site: not shown.", true);
  showScenario({ ...s, autoplay: queryAutoplay(location.search) ?? s.autoplay }, url);
  // The view takes the other half, so no second swarm beside it.
  if (view) {
    if (!early) setView(view);
    // The view may have said ready before the run was here: tell it the clock now.
    sendClock(performance.now(), true);
    return;
  }
  // The comparison is the bigger file and the second thing to arrive: the run is already playing while it loads.
  if (sideUrl) {
    try {
      const side = await readScenario(sideUrl);
      setSide({ demo: "scenario", title: side.title, network: side.network, hint: side.swarm, events: side.events });
      status(`${s.title}: replayed from the trace, beside ${side.title}`);
    } catch (e) {
      status(`The comparison did not load: ${(e as Error).message}`, true);
    }
  }
}

// A page that embeds the viewer (the static scenario on a site) can start and stop it as the picture comes into view.
// What it asked for last is kept, so a scenario that loads after the message still obeys it.
let pageWants: boolean | null = null;
window.addEventListener("message", (e: MessageEvent) => {
  if (e.source !== window.parent) return;
  if (e.data === "play") {
    pageWants = true;
    // A finished run starts again; one that is mid-flight keeps its place.
    if (player.time >= player.duration) player.seek(0);
    player.playing = true;
  } else if (e.data === "pause") {
    pageWants = false;
    player.playing = false;
  } else if (e.data === "next") {
    void goNext();
    return;
  } else return;
  sendClock(performance.now(), true);
});

// Dev only: a handle for browser checks.
if (import.meta.env.DEV) Object.assign(window, { __viz: { scene, player, swarm } });

renderLegend();
requestAnimationFrame(loop);
const params = new URLSearchParams(location.search);
if (params.get("scenario")) playScenario(params.get("scenario")!, params.get("side"), params.get("view")).catch((e) => status(`The scenario did not load: ${(e as Error).message}`, true));
else if (params.has("attach")) attach();
else loadLists().catch((e) => status(`The bridge is not answering: ${(e as Error).message}`, true));
