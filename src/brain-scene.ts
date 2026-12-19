// The brain's picture (the swarm scene's brain layer): each vault is a faint
// shell holding its notes as small points; a cited note lights, a written note
// appears, a refused write is a red ring at the vault with its reason. Colour
// is the vault's, or its peer's. The events are read by BrainState (brain.ts).
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { type BrainEffect, type BrainHint, BrainState, colourKeys, hasPeers, hue } from "./brain.ts";
import { fibonacci } from "./swarm-state.ts";
import type { TraceEvent } from "./types.ts";

/** How long a cited (or written) note stays lit, and a refusal stays up, in ms on screen. */
const LIT_MS = 4200;
const REFUSE_MS = 6500;
export const CITE_COLOR = new THREE.Color("#ffe27a");
export const WRITE_COLOR = new THREE.Color("#39ff00");
export const REFUSE_COLOR = new THREE.Color("#ff3b4a");
const ASK_COLOR = new THREE.Color("#e6f6ff");
const DIM = 0.42;

interface Refusal {
  vault: number;
  at: number;
  ring: THREE.Mesh;
  tag: CSS2DObject;
}

export class BrainLayer {
  readonly state: BrainState;
  by: "vault" | "peer" = "vault";
  /** Cluster radius: a vault's shell. */
  readonly radius: number;
  private ids: string[];
  private index = new Map<string, number>();
  private noteIds: string[] = [];
  private noteIndex = new Map<string, number>();
  private noteVault: number[] = [];
  private offset: THREE.Vector3[] = [];
  private isNew: boolean[] = [];
  private shown: boolean[] = [];
  private litAt: number[] = [];
  private litColor: THREE.Color[] = [];
  private notes: THREE.InstancedMesh;
  private shells: THREE.InstancedMesh;
  private refusals: Refusal[] = [];
  private tmp = new THREE.Object3D();
  private c = new THREE.Color();
  private palette: THREE.Color[] = [];

  constructor(
    private group: THREE.Group,
    hub: string,
    private hint: BrainHint,
    agents: string[],
    private reduced: () => boolean,
    spread: number,
  ) {
    this.ids = agents;
    agents.forEach((a, i) => this.index.set(a, i));
    this.state = new BrainState(hub, hint);
    // A shell about a fifth of the space between neighbours on the sphere, no bigger than 5.
    this.radius = Math.min(5, 0.22 * Math.sqrt((4 * Math.PI * spread * spread) / Math.max(1, agents.length)));
    agents.forEach((a, v) => {
      const list = hint.vaults[a]?.notes ?? [];
      const dirs = fibonacci(list.length);
      const turn = v * 1.3;
      list.forEach((n, k) => {
        this.noteIndex.set(n.id, this.noteIds.length);
        this.noteIds.push(n.id);
        this.noteVault.push(v);
        this.isNew.push(!!n.new);
        const [x, y, z] = dirs[k];
        this.offset.push(new THREE.Vector3(x * Math.cos(turn) + z * Math.sin(turn), y, z * Math.cos(turn) - x * Math.sin(turn)).multiplyScalar(this.radius * 0.7));
      });
    });
    this.shown = this.isNew.map((n) => !n);
    this.litAt = this.noteIds.map(() => -Infinity);
    this.litColor = this.noteIds.map(() => CITE_COLOR);
    const nr = Math.max(0.22, this.radius * 0.09);
    this.notes = new THREE.InstancedMesh(new THREE.SphereGeometry(nr, 8, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), Math.max(1, this.noteIds.length));
    this.notes.count = this.noteIds.length;
    this.notes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.notes.frustumCulled = false;
    this.shells = new THREE.InstancedMesh(new THREE.SphereGeometry(this.radius, 20, 14), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.09, depthWrite: false }), agents.length);
    this.shells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shells.frustumCulled = false;
    this.group.add(this.shells, this.notes);
    this.setBy("vault");
  }

  get hasPeers(): boolean {
    return hasPeers(this.hint);
  }

  /** Colour the vaults each their own, or by the peer they run on. */
  setBy(by: "vault" | "peer"): void {
    this.by = by === "peer" && this.hasPeers ? "peer" : "vault";
    const keys = colourKeys(this.hint, this.by);
    // A vault the hint does not list (no notes known) still gets its own colour.
    this.palette = this.ids.map((a, i) => {
      const k = this.by === "vault" ? a : (this.hint.vaults[a]?.peer ?? "");
      const at = keys.indexOf(k);
      return new THREE.Color().setHSL(hue(at < 0 ? i : at) / 360, 0.72, 0.6);
    });
  }

  /** The colour of vault `i`: its particles, shell and notes. */
  colour(i: number): THREE.Color {
    return this.palette[i] ?? ASK_COLOR;
  }

  get askColour(): THREE.Color {
    return ASK_COLOR;
  }

  vaultInfo(i: number) {
    return this.hint.vaults[this.ids[i]];
  }

  noteCount(): number {
    return this.shown.filter(Boolean).length;
  }

  vaultOf(note: string): number {
    const n = this.noteIndex.get(note);
    return n === undefined ? -1 : this.noteVault[n];
  }

  /** Where vault `i`'s notes are, for its inspector. */
  notesOf(i: number): { id: string; title?: string; cited: boolean; shown: boolean }[] {
    return (this.hint.vaults[this.ids[i]]?.notes ?? []).map((n) => ({ id: n.id, title: n.title, cited: this.state.cited.has(n.id), shown: this.shown[this.noteIndex.get(n.id)!] }));
  }

  reset(): void {
    this.state.reset();
    this.shown = this.isNew.map((n) => !n);
    this.litAt.fill(-Infinity);
    for (const r of this.refusals) this.drop(r);
    this.refusals = [];
  }

  /** Apply what an event did. `instant` (a seek) keeps the state but lights and draws nothing. */
  event(ev: TraceEvent, instant: boolean, now: number): BrainEffect[] {
    const fx = this.state.event(ev);
    for (const f of fx) {
      if (f.kind === "cite") {
        if (!instant) for (const n of f.notes) this.light(n, now, CITE_COLOR);
      } else if (f.kind === "written") {
        const n = this.noteIndex.get(f.note);
        if (n !== undefined) this.shown[n] = true;
        if (!instant) this.light(f.note, now, WRITE_COLOR);
      } else if (f.kind === "refused" && !instant) this.refuse(f.vault, f.reason, now);
    }
    return fx;
  }

  private light(note: string, now: number, color: THREE.Color): void {
    const n = this.noteIndex.get(note);
    if (n === undefined) return;
    this.litAt[n] = now;
    this.litColor[n] = color;
  }

  private refuse(vault: string, reason: string, now: number): void {
    const v = this.index.get(vault);
    if (v === undefined) return;
    const ring = new THREE.Mesh(new THREE.RingGeometry(this.radius * 1.05, this.radius * 1.3, 40), new THREE.MeshBasicMaterial({ color: REFUSE_COLOR, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    const el = document.createElement("div");
    el.className = "label swarm-refused";
    el.textContent = `refused: ${reason}`;
    const tag = new CSS2DObject(el);
    this.group.add(ring, tag);
    this.refusals.push({ vault: v, at: now, ring, tag });
  }

  private drop(r: Refusal): void {
    r.ring.removeFromParent();
    r.tag.removeFromParent();
    r.tag.element.remove();
    r.ring.geometry.dispose();
    (r.ring.material as THREE.Material).dispose();
  }

  /** Place and colour every shell and note, and age the refusals. `flash` lifts a vault that has just answered. */
  frame(now: number, pos: THREE.Vector3[], camera: THREE.Camera, flash: (i: number) => number): void {
    for (let v = 0; v < this.ids.length; v++) {
      this.tmp.position.copy(pos[v]);
      this.tmp.scale.setScalar(1 + flash(v) * 0.12);
      this.tmp.updateMatrix();
      this.shells.setMatrixAt(v, this.tmp.matrix);
      this.shells.setColorAt(v, this.colour(v));
    }
    this.shells.instanceMatrix.needsUpdate = true;
    if (this.shells.instanceColor) this.shells.instanceColor.needsUpdate = true;
    for (let n = 0; n < this.noteIds.length; n++) {
      const v = this.noteVault[n];
      const k = this.shown[n] ? Math.max(0, 1 - (now - this.litAt[n]) / LIT_MS) : 0;
      this.tmp.position.copy(pos[v]).add(this.offset[n]);
      this.tmp.scale.setScalar(this.shown[n] ? 1 + k * 1.2 : 0.0001);
      this.tmp.updateMatrix();
      this.notes.setMatrixAt(n, this.tmp.matrix);
      // Dim at rest, a little brighter once cited, white-gold while lit.
      this.c.copy(this.colour(v)).multiplyScalar(DIM + (this.state.cited.has(this.noteIds[n]) ? 0.3 : 0));
      if (k > 0) this.c.lerp(this.litColor[n], Math.min(1, k * 1.6)).multiplyScalar(1 + k);
      this.notes.setColorAt(n, this.c);
    }
    this.notes.instanceMatrix.needsUpdate = true;
    if (this.notes.instanceColor) this.notes.instanceColor.needsUpdate = true;
    this.refusals = this.refusals.filter((r) => {
      const age = now - r.at;
      if (age > REFUSE_MS) {
        this.drop(r);
        return false;
      }
      const fade = Math.min(1, (REFUSE_MS - age) / 1500);
      (r.ring.material as THREE.MeshBasicMaterial).opacity = fade * (this.reduced() ? 1 : 0.65 + 0.35 * Math.sin(age / 90) * Math.max(0, 1 - age / 900));
      r.ring.quaternion.copy(camera.quaternion);
      r.ring.position.copy(pos[r.vault]);
      r.tag.position.copy(pos[r.vault]).add(new THREE.Vector3(0, this.radius * 1.5 + 1, 0));
      r.tag.element.style.opacity = String(fade);
      return true;
    });
  }
}
