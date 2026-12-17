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

export function clockMessage(t: number, playing: boolean, rate: number): ClockMessage {
  return { type: "clock", t: Math.max(0, Math.round(t)), playing, rate };
}

/** A view's request to seek: its time in ms, or null when the message is anything else. */
export function parseClockSeek(data: unknown): number | null {
  const d = data as { type?: unknown; t?: unknown } | null;
  return d && d.type === "clock-seek" && typeof d.t === "number" && Number.isFinite(d.t) ? Math.max(0, d.t) : null;
}

/** Whether a clock message is due: the state changed, or it is playing and the last one is old. */
export function clockDue(last: { playing: boolean; rate: number; at: number } | null, playing: boolean, rate: number, now: number): boolean {
  if (!last) return true;
  if (last.playing !== playing || last.rate !== rate) return true;
  return playing && now - last.at >= CLOCK_EVERY;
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
