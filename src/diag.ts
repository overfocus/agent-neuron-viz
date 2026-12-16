// Diagnostics for the about panel, grouped: a network of a thousand http
// neurons gets the same warning a thousand times, each naming its own URL.
// Warnings that differ only in what they quote are one group; the first few
// are listed, and the rest counted.
import type { Diagnostic } from "./types.ts";

/** A message with what it quotes ('…' or "…") left out: what its group shares. */
export const shape = (message: string) => message.replace(/'[^']*'|"[^"]*"/g, "…");

/** The diagnostics to list, in order, and after each group's last listed one, how many more it has. */
export function grouped(ds: Diagnostic[], keep = 3): { d: Diagnostic; more: number }[] {
  const groups = new Map<string, Diagnostic[]>();
  for (const d of ds) {
    const k = shape(d.message);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(d);
  }
  const out: { d: Diagnostic; more: number }[] = [];
  for (const g of groups.values()) {
    const shown = g.slice(0, keep);
    shown.forEach((d, i) => out.push({ d, more: i === shown.length - 1 ? g.length - shown.length : 0 }));
  }
  return out;
}
