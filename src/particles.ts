// The swarm's particles on the GPU. Each particle is written once, when it is
// spawned: where it starts and ends (a fixed point, or an agent by index), when
// it starts, how long it flies, its colour, arc and size. The vertex shader
// works out where it is from the clock, so a frame costs the CPU nothing per
// particle: only the particles spawned since the last frame are uploaded.
// Agents move while particles fly to them, so their positions are a small
// float texture the shader reads, written once a frame.
//
// A tail is the same particles drawn again a little behind themselves in time,
// smaller and fainter: TRAIL copies share one geometry.
import * as THREE from "three";

/**
 * Which slots of a ring buffer were written since the last upload, as
 * [start, count] ranges: one, or two when the writes wrapped past the end.
 * Pure, so it is tested without a page.
 */
export class Ring {
  head = 0;
  private pending = 0;

  constructor(readonly cap: number) {}

  /** The next slot to write; the oldest particle's when the ring is full. */
  slot(): number {
    const s = this.head;
    this.head = (this.head + 1) % this.cap;
    this.pending++;
    return s;
  }

  /** The ranges written since the last call, and start counting again. */
  take(): [number, number][] {
    const n = this.pending;
    this.pending = 0;
    if (!n) return [];
    if (n >= this.cap) return [[0, this.cap]];
    const start = (this.head - n + this.cap) % this.cap;
    return start + n <= this.cap ? [[start, n]] : [[start, this.cap - start], [0, n - (this.cap - start)]];
  }

  reset(): void {
    this.head = 0;
    this.pending = 0;
  }
}

export interface Spawn {
  /** A fixed start point, used when `fromAgent` is -1. */
  from?: THREE.Vector3;
  fromAgent?: number;
  to?: THREE.Vector3;
  toAgent?: number;
  /** Start time (ms on the particle clock) and flight time (ms). */
  start: number;
  duration: number;
  color: THREE.Color;
  /** How far the path bows upward at its middle. */
  arc?: number;
  size?: number;
  /** Part of the story being followed: it stays lit while the rest fades. */
  followed?: boolean;
}

/** Tail copies, each further behind (a share of the flight) and fainter. */
const TRAIL = [
  { lag: 0, size: 1, fade: 0.6 },
  { lag: 0.035, size: 0.8, fade: 0.28 },
  { lag: 0.07, size: 0.65, fade: 0.15 },
  { lag: 0.105, size: 0.5, fade: 0.07 },
];
/** Every path meets at the hub: within this radius particles dim, so thousands of them stay coloured instead of summing to white. */
const CORE = 14;
/**
 * Auto-exposure: up to this many particles in the air draw at full strength;
 * beyond it each one dims, so a blizzard keeps its colours and a quiet feed
 * keeps its brightness.
 */
const EXPOSE_AT = 2500;
const MIN_EXPOSURE = 0.12;

/** The exposure for this many particles in the air. Pure, so it is tested without a page. */
export function exposure(inFlight: number): number {
  return Math.max(MIN_EXPOSURE, Math.min(1, Math.sqrt(EXPOSE_AT / Math.max(1, inFlight))));
}
/** Agents' positions: a texture this wide, as many rows as needed. */
const TEX_W = 256;

const vertex = /* glsl */ `
uniform float uNow;
uniform float uLag;
uniform float uSize;
uniform float uScale;
uniform sampler2D uAgents;
uniform float uFocus;
uniform float uExposure;
attribute vec3 aFrom;
attribute vec3 aTo;
attribute vec4 aMeta; // start, duration, from agent, to agent (-1: the fixed point)
attribute vec3 aColor;
attribute vec3 aShape; // arc, size, followed (1: part of the story being followed)
varying vec3 vColor;
varying float vAlpha;

vec3 agentAt(float i) {
  int n = int(i);
  return texelFetch(uAgents, ivec2(n % ${TEX_W}, n / ${TEX_W}), 0).xyz;
}

void main() {
  float k = (uNow - aMeta.x) / aMeta.y - uLag;
  if (aMeta.y <= 0.0 || k < 0.0 || k > 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec3 a = aMeta.z >= 0.0 ? agentAt(aMeta.z) : aFrom;
  vec3 b = aMeta.w >= 0.0 ? agentAt(aMeta.w) : aTo;
  float e = k < 0.5 ? 2.0 * k * k : 1.0 - pow(-2.0 * k + 2.0, 2.0) / 2.0;
  vec3 p = mix(a, b, e);
  p.y += sin(3.14159265 * k) * aShape.x;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float lit = aShape.z > 0.5 ? 1.0 : 0.0;
  gl_PointSize = aShape.y * uSize * uScale / -mv.z * mix(1.0, 1.0 + lit, uFocus);
  vColor = aColor;
  // While a story is followed, everything else fades back.
  // ...and the followed story is drawn at full strength, however busy the air (the fragment applies the exposure).
  vAlpha = mix(1.0, mix(0.08, 1.0 / max(uExposure, 0.01), lit), uFocus) * min(1.0, k / 0.15) * min(1.0, (1.0 - k) / 0.12) * mix(0.2, 1.0, smoothstep(1.5, ${CORE}.0, length(p)));
}
`;

const fragment = /* glsl */ `
uniform float uFade;
uniform float uExposure;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float core = pow(1.0 - d, 2.2);
  gl_FragColor = vec4(vColor * (0.6 + 0.8 * core), core * vAlpha * uFade * uExposure);
}
`;

export class Particles {
  readonly group = new THREE.Group();
  private ring: Ring;
  private geo = new THREE.BufferGeometry();
  private attrs: Record<"aFrom" | "aTo" | "aMeta" | "aColor" | "aShape", THREE.BufferAttribute>;
  private materials: THREE.ShaderMaterial[] = [];
  private agentData = new Float32Array(TEX_W * 4);
  private agentTex = new THREE.DataTexture(this.agentData, TEX_W, 1, THREE.RGBAFormat, THREE.FloatType);
  /** After a reset every slot changed: the next upload is the whole buffer. */
  private whole = true;
  /** Particles in the air, kept from spawns and landings rather than counted each frame. */
  /** When each particle in the air lands, oldest first (flights are near enough equal), and how many are up. */
  private landings: number[] = [];
  private landed = 0;
  private air = 0;
  private lit = 1;

  constructor(readonly cap: number) {
    this.ring = new Ring(cap);
    const attr = (size: number) => new THREE.BufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage);
    this.attrs = { aFrom: attr(3), aTo: attr(3), aMeta: attr(4), aColor: attr(3), aShape: attr(3) };
    // A position attribute three.js counts vertices by; the shader does not read it.
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
    for (const [name, a] of Object.entries(this.attrs)) this.geo.setAttribute(name, a);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    for (const t of TRAIL) {
      const m = new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms: {
          uNow: { value: 0 },
          uLag: { value: t.lag },
          uSize: { value: t.size },
          uFade: { value: t.fade },
          uExposure: { value: 1 },
          uFocus: { value: 0 },
          uScale: { value: 400 },
          uAgents: { value: this.agentTex },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pts = new THREE.Points(this.geo, m);
      pts.frustumCulled = false;
      // The head draws last, over its own tail.
      pts.renderOrder = -this.materials.length;
      this.materials.push(m);
      this.group.add(pts);
    }
    this.reset();
  }

  /** Where every agent is now (scene units), for the particles flying to and from them. */
  setAgents(pos: THREE.Vector3[]): void {
    const rows = Math.max(1, Math.ceil(pos.length / TEX_W));
    if (this.agentData.length < rows * TEX_W * 4) {
      this.agentData = new Float32Array(rows * TEX_W * 4);
      this.agentTex.dispose();
      this.agentTex = new THREE.DataTexture(this.agentData, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
      for (const m of this.materials) m.uniforms.uAgents.value = this.agentTex;
    }
    pos.forEach((p, i) => this.agentData.set([p.x, p.y, p.z], i * 4));
    this.agentTex.needsUpdate = true;
  }

  spawn(s: Spawn): void {
    const i = this.ring.slot();
    const { aFrom, aTo, aMeta, aColor, aShape } = this.attrs;
    const f = s.from ?? ZERO;
    const t = s.to ?? ZERO;
    aFrom.setXYZ(i, f.x, f.y, f.z);
    aTo.setXYZ(i, t.x, t.y, t.z);
    aMeta.setXYZW(i, s.start, s.duration, s.fromAgent ?? -1, s.toAgent ?? -1);
    aColor.setXYZ(i, s.color.r, s.color.g, s.color.b);
    aShape.setXYZ(i, s.arc ?? 0, s.size ?? 1, s.followed ? 1 : 0);
    // The tail's last copy lands this long after the head.
    this.landings.push(s.start + s.duration * (1 + TRAIL[TRAIL.length - 1].lag));
  }

  /** Upload what was spawned since the last frame and set the clock. */
  frame(now: number, viewHeight: number): void {
    const ranges = this.ring.take();
    for (const a of Object.values(this.attrs)) {
      a.clearUpdateRanges();
      if (this.whole) a.needsUpdate = true;
      else if (ranges.length) {
        for (const [start, count] of ranges) a.addUpdateRange(start * a.itemSize, count * a.itemSize);
        a.needsUpdate = true;
      }
    }
    this.whole = false;
    while (this.landed < this.landings.length && this.landings[this.landed] <= now) this.landed++;
    if (this.landed > 4096) {
      this.landings = this.landings.slice(this.landed);
      this.landed = 0;
    }
    this.air = Math.min(this.cap, this.landings.length - this.landed);
    // Ease toward the new exposure, so a burst does not flicker.
    this.lit += (exposure(this.air) - this.lit) * 0.12;
    for (const m of this.materials) {
      m.uniforms.uNow.value = now;
      m.uniforms.uScale.value = viewHeight / 2;
      m.uniforms.uExposure.value = this.lit;
    }
  }

  /** How many particles were in the air at the last frame. */
  get inFlight(): number {
    return this.air;
  }

  /** How far the rest fades for a followed story: 0 none, 1 all the way. */
  setFocus(f: number): void {
    for (const m of this.materials) m.uniforms.uFocus.value = f;
  }

  /** The exposure the last frame drew at. */
  get exposure(): number {
    return this.lit;
  }

  /** Nothing in the air. */
  reset(): void {
    this.ring.reset();
    const meta = this.attrs.aMeta;
    for (let i = 0; i < this.cap; i++) meta.setXYZW(i, -1e9, 0, -1, -1);
    this.landings = [];
    this.landed = 0;
    this.air = 0;
    this.whole = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.agentTex.dispose();
    for (const m of this.materials) m.dispose();
  }
}

const ZERO = new THREE.Vector3();
