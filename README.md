# agent-neuron-viz

<img src="assets/brand/icon-256.png" width="92" align="right" alt="agent-neuron-viz's mark: a neon-green neuron inside a cyan orbit ring, on black">

Neuron Space: a 3D view of [agent-neuron](../agent-neuron) networks, driven
by the Rust engine over MCP. Pick a network file and it is drawn in 3D before
any traffic. Run it and the events play across the links as they happen, then
replay from the kept trace with a scrubber.

```
browser (three.js) ── HTTP + SSE ──▶ bridge (Vite middleware) ── stdio JSON-RPC ──▶ neuron-engine mcp
```

A browser cannot speak stdio, so the bridge in `bridge/` starts one
`neuron-engine mcp` child and turns it into a few endpoints. The bridge reads
only the inputs file from disk; everything about a network comes from the
engine:

| Page asks for | Bridge calls (MCP) |
|---|---|
| `GET /api/describe?file=` | `describe_network`: neurons, links, composed networks nested |
| `POST /api/run` | `start_run` with `keep_trace: true` |
| `GET /api/jobs/:id/stream` (SSE) | `resources/subscribe run://{id}`, then `resources/read` on each `notifications/resources/updated`; at the end `read_trace` on the kept trace |

`describe_network` is the sixth MCP tool, added to the Rust engine for this
project.

## Run it

```sh
# 1. Build the engine (agent-neuron checked out next to this repo)
(cd ../agent-neuron/rust-engine && cargo build)

# 2. Start the page
npm install
npm run dev            # http://localhost:5180
```

`AGENT_NEURON_ROOT` (default `../agent-neuron`) sets the checkout whose
`spec/examples` are listed and which is the engine's working directory;
`AGENT_NEURON_DEMOS` (default `../agent-neuron-demos`) is the checkout attach follows;
`NEURON_ENGINE` overrides the binary. `PORT` sets the dev port.

`ENGINE` names the agent-neuron commit this repo's `npm run check` last passed
on. It is a record, not a requirement: the viewer runs on whatever the checkout
builds. `npm run pin` builds the engine, runs the check and records the commit
when it passes.

## What you see

- **Neurons** are spheres coloured by kind (source, run, serve, http, human).
  Each network flows left to right by depth from its sources; a 3D force
  layout spreads each layer.
- **Composed neurons** are glass shells with their inner network inside. The
  inner neurons are dim because composition is sealed: a run's events never
  name them (TRACE.md). A composed file that composes itself is marked ↻
  instead of drawn forever.
- **Events**: a signal is a pulse along its link, an answer is a gold pulse
  arcing back to the sender, and drops, errors and `unknown`s flash at the
  neuron. A `fail` tints the scene. Links brighten as traffic accumulates.
  With reduced motion on, pulses become flashes.
- **Live, then replay**: while a run goes, the engine reports at most once a
  second, so playback trails the wall clock by 1.5 s and each batch plays at
  its real pace. At the end the kept trace replaces the live list (the run
  tool's own `events` stop at 300), and the timeline can be scrubbed.
- Click a neuron for its description, options and counts at the playhead.
  The log lists the same events as text.

Networks with `human` neurons are refused by the engine's run tools (the desk
is the person's surface, not an MCP surface). They can still be described and
drawn, and watched live through attach (below).

## Attach: watch the demos

[agent-neuron-demos](https://github.com/overfocus/agent-neuron-demos) runs its
demos on the engine's command line (people answer on the engine's desk, which
MCP never carries) and announces each run in `runs/current.json`. Open
`http://localhost:5180/?attach` and run any demo there: the page follows each
run as it starts.

| Page asks for | Bridge does |
|---|---|
| `GET /api/attach` (SSE) | reads the manifest; for each new run `describe_network` (MCP) on its network file, then the run's `--stream` file as it grows (SPEC 9.1: the stream is the trace), then `read_trace` (MCP) at the end |

Files the manifest names must sit inside the demos checkout
(`AGENT_NEURON_DEMOS`, default `../agent-neuron-demos`). In attach mode a human
neuron breathes and its label says `waiting N` while the desk waits on a
person, an effect neuron carries a ⚑, and the desk's people are linked in the
panel.

## Static scenario and the view pane

`?scenario=<url>` (a `.json` or `.json.gz`) plays a kept run with no engine and no bridge: `{title, network, swarm, events, autoplay?, side?, view?, sampled?, pace?, next?}`.
`?side=<url>` names a second scenario to compare beside it.

- `view`: a page for the view pane, in the scenario file or as `?view=<url>` (the query wins). Only a relative URL or one on the viewer's own origin, http(s), is shown; anything else is refused with a status line. The view takes the other half (beside the swarm; under it below 800 px), so `side` is not drawn with it.
  A `?view=` in the query opens at once, so the view's own run downloads beside the scenario rather than after it (one named only in the file opens once the file is in). While the scenario downloads, the stage shows its progress ("Loading the run… 45%", from the response's length).
- `autoplay`: `false` starts the run paused. `?autoplay=0|1` in the query wins over the file's (the first scenario only; `next` follows its own file).
- `sampled`: the events carry one program in this many while the network lists them all. All are drawn (idle ones grey); picking an unrecorded one says so. A `neuron-select` for an id the network lacks is ignored.

Pane messages (`postMessage`, same origin; attach mode uses the same ones):

| Direction | Message |
|---|---|
| both | `{type: "neuron-select", id}` (`id` null: none) |
| viz to view | `{type: "follow", id}`: following that drone began or switched; `id` null: it ended (hints with `follow: "agent"` only) |
| view to viz | `{type: "ready"}`: the view is listening (its own run has loaded); viz sends the clock, the selection and any follow again |
| view to viz | `{type: "follow", id: null}`: the view ended its chase itself (a drag, Escape, its own button); the follow here ends too |
| viz to view | `{type: "clock", t, playing, rate}`: `t` is ms on the run's clock (the events' `t`) |
| view to viz | `{type: "clock-seek", t}`: the viz seeks, then sends a clock |

The clock is sent when the pane loads, on every play, pause, seek and rate change (including the embedding page's `"play"` / `"pause"` messages), every 250 ms while playing so the view can correct drift, and every 2 s while paused so a view still loading its run holds too. A live attach run is not seekable: it ignores `clock-seek`.

When the viewer is itself embedded (a site's iframe), the same `clock` messages go to the parent page, on the viewer's own origin only, so the page can show what the run is doing at the playhead.

## The brain view

A swarm whose agents are vaults, each a neuron that owns a folder of notes (agent-neuron-demos' brain demo), is drawn as clusters: `swarm.brain` in the scenario (`src/brain.ts`, `src/brain-scene.ts`). Each vault is a faint shell with its notes as points inside; the hub's merged answer lights the notes it cites (gold) and sends each citing vault's answer back; a write goes only to the vault it names, a written note appears (green), and a refused one is a red ring at the vault with its reason. Colour is the vault's, or the peer it runs on (a button, when the vaults name peers). Click a vault for its owner, peer and notes.

```
swarm.brain: { vaults: { "v-0": { owner?, peer?, notes?: [{ id, title?, new? }] }, ... },   // every vault; `new`: there only once written
               cites: { "q1": ["v-5/tides-1.md", ...] } }                                  // question id -> the notes its answer cites
pace: 300                       // play-time per run-time: a 15 ms question takes 4.5 s; the events' `t` are untouched
next: { url, label, auto? }     // the zoom: a button (and the page's "next" message; `auto`: at the run's end) loads that scenario, camera easing out
```

A relative `next.url` resolves against the scenario file's own URL (so `brain-100.json.gz` beside `/scenes/brain-12.json.gz` loads `/scenes/brain-100.json.gz`), and must then be on the viewer's origin. The `next` scenario's own `view` and `side` are not applied, and it sets the speed back to 1×; a failed load keeps the button.

Events read (payload `kind`): `ask`/`write` from a source to the hub; `answer` from the hub (cites `cites[id]`); `written` / `refused` (+ `reason`) answers from a vault. `pace` slows the replay and skips a stretch with no events after about 1.2 s of play; the scrubber and the shared clock stay in run time (`rate` is speed over pace). Reduced motion: no particles or easing; lights, rings and the zoom still show, as colour changes and cuts. `node bin/brain-scenario.mjs <scenario> <brain.json> <out> [--pace N] [--next url --label text [--auto]]` builds the block from the demo's record of the run.

## The swarm view

A demo whose manifest carries `swarm: { hub, key, keys }` is drawn as a swarm
instead of a network: the hub at the centre, every other neuron but the sources
on a sphere around it, and every item a particle in its topic's colour (the
payload field `key`). An item flies from the source into the hub, then out to
exactly the agents the hub named in its answer's `to`. Each agent is a program,
and every item it is shown gets one decision, drawn: its answer that carries
the same field is a take, arcs back brighter, and warms the agent toward that
topic's colour; its quiet reply is a pass, a short grey bounce outward. A ring
around each agent lights with every decision and fades, so busy programs show
as lit (all of them, in a broadcast) and idle ones as dark. As an agent's takes lean to one topic it drifts toward that
topic's anchor on the sphere, so specialists gather into clusters while you
watch. The panel leads with how many programs there are (and whether they are
running, from the engine's describe: serve neurons are long-lived processes)
and their decisions per second of the run's own time, then counts decisions,
what was shown, taken, passed, taken twice or more and not yet taken, the
top-topic share against chance, and the specialists per topic.

Click a program to inspect it (Escape or × closes): what it is (its kind and
description, from the engine's describe), how many items it was shown, took
and passed, its notebook (its takes by topic, what makes it differ from the
others), and its last eight decisions. A take shows the numbers it carried in
its payload, when the program sends them (the feed demo sends its share,
chance and roll); a pass is a quiet reply and carries none.

**Follow a post** (the button over the swarm, or a decision in a program's
panel) holds the run and plays one item's story slowly with captions, read
off the run's events (`src/follow.ts`, tested): it comes in, the hub sends it
to n of the programs (named, when few), each decides, and each decision shows
by its program with the numbers in a table under it, while everything else
fades back. Then the run carries on as it was. Escape or "Back to the run"
ends it early. Not while a run is coming in live. While it plays, the camera
eases in on the hub and the programs it named, and back after; a drag hands
the camera back.

**Follow a drone.** A hint with `follow: "agent"` (and `noun`, say `"drone"`)
turns the button into "Follow a drone", for a swarm whose agents all answer every
tick. It follows one agent: the one selected, if it has recorded traffic, else the
next to answer at the playhead; press again to move to the next recorded one. The
run keeps playing at its speed (no slow story). The agent is selected, the camera
eases to it and holds, the rest fades, and the hub's tick to it and its answer back
(in its answer's `key` colour) stay lit. The caption follows the playhead and comes
from the trace alone (`src/agent-follow.ts`, tested): `d-133 · flying helix · 412
ticks answered, 0 late`, where late is an answer that came after the hub had sent
the next tick. The button reads "Back to the run"; it, Escape or a drag ends it and
the camera eases home. The panel then counts decisions, answered, ticks sent and the
agents by the shape of their latest answer, not the feed's taken/passed. The view
pane is sent `{type: "follow", id}` when following starts or switches and
`{type: "follow", id: null}` when it ends (and a `neuron-select`, as any selection
does); a `neuron-select` from the view while following switches to that agent.
Without `follow` the hint behaves exactly as before.

Hint fields: `hub`, `key`, `keys`, `item`, `cluster`, `sample`, `follow`
(`"item"` default, or `"agent"`), `noun` (what an agent is called, default "agent").

The words of `follow: "agent"` are the hint's, and read as drones' when absent:
`doing` (the caption's verb before the key, default `flying`), `answers` (what
an answer is called, plural, default `ticks answered`), `lateness` (default
true; false drops `, N late` and the panel's `ticks sent`, for agents driven by
a clock source's ticks rather than the hub's signals) and `keyLabel` (the
panel's name for the key, default `shape`). An ant colony's hint,
`{hub: "nest", key: "food", keys, cluster: true, follow: "agent", noun: "ant",
doing: "carrying", answers: "trips", lateness: false, keyLabel: "food"}`, reads
`a-12 · carrying seeds · 7 trips`. Which agents can be followed, and the
caption, read only who answered and the key in the answer, so agents that
answer a source, not the hub, work. With `cluster: true` the followed agent
drifts toward the key it takes most and the camera follows it as it goes.

**Side by side.** When a swarm run follows a finished run of the same demo
with the same programs and topics, as `npm run demo feed` runs broadcast and
then the feed on the same posts, the earlier run plays in a second pane on the
left, on the same clock (play, pause, scrub and speed move both; the clock runs
until the longer run has played out) and from the same viewpoint (the pane
dragged last leads). Following a post follows it in both: in a broadcast it
goes to every program, in the feed to a few. The page must be open for both
runs. The bridge finishes a run whose end it had not yet seen before it
follows the next one, so back-to-back runs each arrive whole.

Under the panel's headline, a line draws decisions per second through the run
so far (100 ms steps); side by side, both panes share its scale and length.
A program's sphere grows with what it has taken times how specialised it is,
so a broadcast's generalists stay small however busy, and the feed's
specialists stand out.

The player runs at ¼× to 30×; particles fly no faster than at 4×, so a fast
replay stays legible.

Everything it draws comes from the run's events (`src/swarm-state.ts`, tested);
the manifest only names the hub and the colouring field. One instanced mesh for
the agents; the particles are flown by the GPU (`src/particles.ts`): each is
written once when it is spawned and its shader works out where it is from the
particles' clock, with a fading tail and a bloom pass over the scene. A 120-agent
broadcast keeps about 17,000 in the air at 60 fps, and 42,000 still hold 60 fps.
The particles dim as the air fills (auto-exposure), so a broadcast keeps its
colours and a feed its brightness, and their clock stops when the player
pauses, so a paused frame holds every particle mid-flight. With reduced motion
there are no particles and the agents move without easing.

```sh
# in agent-neuron-demos, with this page open at /?attach
npm run demo feed -- --agents 120 --posts 480 --every 50 --mode feed
npm run demo feed -- --agents 32 --posts 160 --every 60     # broadcast, then the feed
```

## Check

```sh
npm run check          # tsc, vitest (the bridge test runs the real engine), vite build
```

The bridge test is skipped when the engine binary is missing.
