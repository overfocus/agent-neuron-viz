// The shared clock between this page and a view pane (a demo's own page, a 3D
// player). postMessage, both ways; `t` is ms on the run's clock, the axis of
// the events' `t`.
//   viz -> view: {type: "clock", t, playing, rate}
//   view -> viz: {type: "clock-seek", t}

export interface ClockMessage {
  type: "clock";
  t: number;
  playing: boolean;
  rate: number;
}

/** While playing, the clock is sent again this often (ms) so the view can correct drift. */
export const CLOCK_EVERY = 250;
/** While paused it is sent again this often (ms), so a view that was not yet listening (still loading its run) holds too. */
export const CLOCK_PAUSED_EVERY = 2000;

export function clockMessage(t: number, playing: boolean, rate: number): ClockMessage {
  return { type: "clock", t: Math.max(0, Math.round(t)), playing, rate };
}

/** A view's request to seek: its time in ms, or null when the message is anything else. */
export function parseClockSeek(data: unknown): number | null {
  const d = data as { type?: unknown; t?: unknown } | null;
  return d && d.type === "clock-seek" && typeof d.t === "number" && Number.isFinite(d.t) ? Math.max(0, d.t) : null;
}

/** Whether a clock message is due: the state changed, or the last one is old (CLOCK_EVERY playing, CLOCK_PAUSED_EVERY paused). */
export function clockDue(last: { playing: boolean; rate: number; at: number } | null, playing: boolean, rate: number, now: number): boolean {
  if (!last) return true;
  if (last.playing !== playing || last.rate !== rate) return true;
  return now - last.at >= (playing ? CLOCK_EVERY : CLOCK_PAUSED_EVERY);
}

/** A scenario's `next`: resolved against the scenario file's own URL, then held to the page's origin (null if it is not). */
export function resolveNext(url: string, scenarioUrl: string, page: string): URL | null {
  try {
    return sameOriginView(new URL(url, new URL(scenarioUrl, page)).href, page);
  } catch {
    return null;
  }
}

/** The page a static scenario may show in its view pane: relative, or the viewer's own origin; http(s) only. */
export function sameOriginView(url: string | null | undefined, base: string): URL | null {
  if (!url) return null;
  try {
    const b = new URL(base);
    const u = new URL(url, b);
    return (u.protocol === "http:" || u.protocol === "https:") && u.origin === b.origin ? u : null;
  } catch {
    return null;
  }
}

/** `?autoplay=0|1` in the query (the query wins over the scenario file's `autoplay`): false, true, or null when absent or not 0/1. */
export function queryAutoplay(search: string): boolean | null {
  const v = new URLSearchParams(search).get("autoplay");
  return v === "0" ? false : v === "1" ? true : null;
}
