// The bridge between the page and `neuron-engine mcp`: a browser cannot speak
// stdio, so this middleware owns one MCP session and turns it into a few
// HTTP endpoints plus a Server-Sent Events stream per run.
//
//   GET  /api/networks                 network and inputs files under the examples directory
//   GET  /api/describe?file=…          describe_network
//   POST /api/run {file, inputs}       start_run (keep_trace), answers {job_id}
//   GET  /api/jobs/:id/stream          SSE: `state` while it runs, then `done` with the trace's events
//   GET  /api/attach                   SSE: follow the runs a demo harness announces (runs/current.json)
//
// Every file is named relative to the agent-neuron checkout (the server's
// working directory) and must stay inside it, or inside the demos checkout.
//
// Attach: runs with `human` neurons are refused on the engine's MCP surface
// (the desk is the person's, not MCP's), so the demos start them on the
// command line with --stream and announce each in a manifest. The bridge
// still learns the network's shape from describe_network and the final record
// from read_trace; between the two it reads the run's own stream file, which
// SPEC 9.1 makes the trace event for event.
import type { IncomingMessage, ServerResponse } from "node:http";
import { statSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { McpClient, type Notification } from "./mcp-client.ts";
import { sampler } from "./thin.ts";

export interface BridgeOptions {
  /** The agent-neuron checkout: the MCP server's working directory. */
  root: string;
  /** The `neuron-engine` binary. */
  engine: string;
  /** Directories under root listed by /api/networks. */
  examples?: string[];
  /** The agent-neuron-demos checkout: its runs/current.json is what /api/attach follows. */
  demos?: string;
}

type Next = (err?: unknown) => void;

export function createBridge(opts: BridgeOptions) {
  const root = path.resolve(opts.root);
  const examples = opts.examples ?? ["spec/examples"];
  const demos = opts.demos ? path.resolve(opts.demos) : undefined;
  const under = (abs: string, dir: string) => abs === dir || abs.startsWith(dir + path.sep);
  let client: Promise<McpClient> | undefined;

  // The engine binary's mtime when the running child was started. A rebuilt
  // engine (a new field, a fix) would otherwise be shadowed by the child that
  // started from the old binary for as long as this server lives; so a child
  // whose binary has changed is replaced at its next use, unless a run it
  // started is still being streamed.
  let startedFrom = 0;
  let streaming = 0;
  const builtAt = () => {
    try {
      return statSync(opts.engine).mtimeMs;
    } catch {
      return 0;
    }
  };

  function mcp(): Promise<McpClient> {
    if (client && streaming === 0 && builtAt() !== startedFrom) {
      const old = client;
      client = undefined;
      void old.then((c) => c.close()).catch(() => {});
      process.stderr.write("[bridge] the engine binary changed: starting a fresh neuron-engine mcp\n");
    }
    if (!client) {
      startedFrom = builtAt();
      const starting: Promise<McpClient> = McpClient.start({ command: opts.engine, cwd: root }).then((c) => {
        c.on("log", (l: string) => process.stderr.write(`[neuron-engine] ${l}`));
        // Only this child's own exit forgets it: a replaced one exits late.
        c.on("exit", () => {
          if (client === starting) client = undefined;
        });
        return c;
      });
      starting.catch(() => {
        if (client === starting) client = undefined;
      });
      client = starting;
    }
    return client;
  }

  function inside(file: unknown): string {
    if (typeof file !== "string" || !file) throw new HttpError(400, "a file is needed");
    const abs = path.resolve(root, file);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new HttpError(400, "the file must be inside the agent-neuron checkout");
    return path.relative(root, abs);
  }

  async function networks() {
    const out = { networks: [] as string[], inputs: [] as string[] };
    for (const dir of examples) {
      const names = await readdir(path.join(root, dir)).catch(() => [] as string[]);
      for (const n of names.sort()) {
        if (n.endsWith(".network.json")) out.networks.push(path.join(dir, n));
        else if (n.endsWith(".inputs.jsonl")) out.inputs.push(path.join(dir, n));
      }
    }
    return out;
  }

  async function describe(file: string) {
    const c = await mcp();
    return c.callTool("describe_network", { file: inside(file) });
  }

  async function run(body: { file?: unknown; inputs?: unknown; timeout_ms?: unknown }) {
    const file = inside(body.file);
    const inputsFile = inside(body.inputs);
    const text = await readFile(path.join(root, inputsFile), "utf8");
    const inputs = text
      .split("\n")
      .filter((l) => l.trim())
      .map((l, i) => {
        try {
          return JSON.parse(l);
        } catch {
          throw new HttpError(400, `${inputsFile}:${i + 1} is not JSON`);
        }
      });
    const timeout = typeof body.timeout_ms === "number" ? body.timeout_ms : 60000;
    const c = await mcp();
    return c.callTool("start_run", { file, inputs, keep_trace: true, timeout_ms: timeout });
  }

  /** A file a manifest names: absolute, inside the demos checkout. */
  function demoFile(file: unknown): string {
    if (!demos || typeof file !== "string" || !path.isAbsolute(file) || !under(path.resolve(file), demos)) {
      throw new HttpError(400, "the manifest names a file outside the demos checkout");
    }
    return path.resolve(file);
  }

  interface Manifest {
    demo: string;
    title?: string;
    network: string;
    stream: string;
    /** Null for a live run (`--inputs -`): it keeps no trace, and its stream is the whole record. */
    trace: string | null;
    started: number;
    /** Draw it as a swarm; `sample: k` sends one agent in k of a big run's agent traffic (thin.ts). */
    swarm?: { hub: string; sample?: number };
    /** The demo's own view of the run (a page it serves), shown beside the network. */
    view?: string;
    ended: boolean;
    code?: number;
    people?: { id: string; name: string; roles: string[]; url: string }[];
  }

  async function attach(req: IncomingMessage, res: ServerResponse) {
    if (!demos) throw new HttpError(404, "no demos checkout is configured");
    const manifestPath = path.join(demos, "runs", "current.json");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let closed = false;
    req.on("close", () => (closed = true));
    let started = -1;
    let pos = 0;
    let buf = "";
    let finished = false;
    /** The run being followed, as its manifest last read. */
    let following: Manifest | null = null;
    /** Which events to send: all of them, unless the manifest asks to sample a big swarm. */
    let keep: (ev: { t?: number; from?: string; to?: string[] }) => boolean = () => true;
    /** Send what the run's stream has gained since the last look: read from where the last look ended, not the whole file again. */
    const flush = async (m: Manifest) => {
      const fh = await open(demoFile(m.stream), "r").catch(() => null);
      if (!fh) return;
      try {
        const size = (await fh.stat()).size;
        if (size <= pos) return;
        // At most 16 MB a look: a run far ahead of the page is caught up over a few.
        const chunk = Buffer.alloc(Math.min(size - pos, 16 << 20));
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
        pos += bytesRead;
        buf += chunk.subarray(0, bytesRead).toString("utf8");
      } finally {
        await fh.close();
      }
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      const events = lines.filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((ev) => keep(ev));
      if (events.length) send("events", { events });
    };
    /** Send the run's end: the trace's events, whole; or, for a run that kept none or was sampled, what the stream sent. */
    const finish = async (m: Manifest) => {
      finished = true;
      if (!m.trace || (m.swarm?.sample ?? 1) > 1) {
        send("done", { code: m.code });
        return;
      }
      const c = await mcp();
      const t = await c.callTool<{ events?: unknown[] }>("read_trace", { path: demoFile(m.trace) });
      send("done", { code: m.code, trace_events: t.isError ? undefined : t.body.events });
    };
    send("waiting", { manifest: manifestPath });
    while (!closed) {
      try {
        const m = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
        if (m.started !== started) {
          // A demo that runs twice back to back can announce the next run
          // before this loop saw the last one end: finish that one first, from
          // its own files (its trace is written: a harness starts the next run
          // only once the last one is done).
          if (following && !finished) {
            // The rest of it, whatever its size.
            for (let before = -1; before !== pos; ) {
              before = pos;
              await flush(following);
            }
            await finish(following);
          }
          started = m.started;
          pos = 0;
          buf = "";
          finished = false;
          const c = await mcp();
          const described = await c.callTool<{ ok?: boolean; network?: { neurons: { id: string; kind: string }[] } }>("describe_network", { file: demoFile(m.network) });
          keep = () => true;
          const k = m.swarm?.sample ?? 1;
          if (m.swarm && k > 1 && described.body.network) {
            // The swarm's agents as the page draws them: every neuron but the hub and the sources.
            const agents = described.body.network.neurons.filter((n) => n.id !== m.swarm!.hub && n.kind !== "source").map((n) => n.id);
            const s = sampler(m.swarm.hub, agents, k);
            keep = (ev) => s.keep(ev);
          }
          send("run", { manifest: m, describe: described });
        }
        following = m;
        await flush(m);
        if (m.ended && !finished) {
          for (let before = -1; before !== pos; ) {
            before = pos;
            await flush(m);
          }
          await finish(m);
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") send("problem", { message: (e as Error).message });
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    res.end();
  }

  async function stream(jobId: string, req: IncomingMessage, res: ServerResponse) {
    const c = await mcp();
    const uri = `run://${jobId}`;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let ended = false;
    let reading = false;
    let dirty = false;
    streaming++;

    const finish = () => {
      if (ended) return;
      ended = true;
      streaming--;
      c.off("notification", onNote);
      c.request("resources/unsubscribe", { uri }).catch(() => {});
      res.end();
    };

    const refresh = async (): Promise<void> => {
      if (ended) return;
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      try {
        const state = await c.readJson<{ status: string; trace_path?: string; [k: string]: unknown }>(uri);
        if (state.status === "running") {
          send("state", state);
        } else {
          let traceEvents: unknown[] | undefined;
          if (state.trace_path) {
            const t = await c.callTool<{ events?: unknown[] }>("read_trace", { path: state.trace_path });
            if (!t.isError) traceEvents = t.body.events;
          }
          send("done", { ...state, trace_events: traceEvents });
          finish();
          return;
        }
      } catch (e) {
        send("error", { message: (e as Error).message });
        finish();
        return;
      } finally {
        reading = false;
      }
      if (dirty) {
        dirty = false;
        void refresh();
      }
    };

    const onNote = (n: Notification) => {
      if (n.method === "notifications/resources/updated" && n.params?.uri === uri) void refresh();
    };
    c.on("notification", onNote);
    req.on("close", finish);
    try {
      await c.request("resources/subscribe", { uri });
    } catch (e) {
      send("error", { message: (e as Error).message });
      finish();
      return;
    }
    await refresh();
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return false;
    if (req.method === "GET" && url.pathname === "/api/networks") return json(res, 200, await networks()), true;
    if (req.method === "GET" && url.pathname === "/api/describe") {
      const r = await describe(url.searchParams.get("file") ?? "");
      return json(res, 200, r), true;
    }
    if (req.method === "POST" && url.pathname === "/api/run") {
      const r = await run(await readBody(req));
      return json(res, 200, r), true;
    }
    if (req.method === "GET" && url.pathname === "/api/attach") return await attach(req, res), true;
    const m = url.pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/stream$/);
    if (req.method === "GET" && m) return await stream(m[1], req, res), true;
    return json(res, 404, { error: "no such endpoint" }), true;
  }

  return {
    /** Connect-style middleware, for Vite's dev and preview servers. */
    middleware(req: IncomingMessage, res: ServerResponse, next: Next) {
      handle(req, res)
        .then((done) => {
          if (!done) next();
        })
        .catch((e) => {
          if (res.headersSent) return res.end();
          json(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message });
        });
    },
    async close() {
      if (client) (await client.catch(() => undefined))?.close();
    },
  };
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "the body is not JSON");
  }
}
