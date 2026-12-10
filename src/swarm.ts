// The swarm view: a hub at the centre, every agent on a sphere around it, and
// every item a particle in its topic's colour. An item flies from the source
// into the hub, then out to exactly the agents the hub named; a take arcs back
// brighter, and the agent warms toward that topic's colour. As an agent's takes
// lean to one topic it drifts toward that topic's anchor on the sphere, so
// specialists gather into coloured clusters while the run plays. A broadcast is
// a blizzard; a feed is a few clean threads.
//
// Hundreds of agents and thousands of particles: one instanced mesh for the
// agents, one point cloud for the particles, one line set for the spokes, and
// eight labels. Everything it draws comes from the run's events (SwarmState);
// the demo's manifest only says which neuron is the hub and which field colours.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { drift, fibonacci, SwarmState, type SwarmEffect, type SwarmHint } from "./swarm-state.ts";
import type { NetworkDesc, TraceEvent } from "./types.ts";

/** Eight topic colours, bright on black, told apart by hue and named in the panel. */
export const TOPIC_COLORS = ["#39ff00", "#22d3ee", "#f472b6", "#facc15", "#a78bfa", "#ff9f43", "#5eead4", "#fb7185", "#93c5fd", "#d9f99d"];
const IDLE = new THREE.Color("#4b5563");
const RADIUS = 30;
const SOURCE_AT = new THREE.Vector3(0, RADIUS * 1.7, 0);
const MAX_PARTICLES = 16000;
const FLIGHT_MS = 900;
const FLASH_MS = 650;

interface Particle {
  from: THREE.Vector3;
  /** An agent index to fly to (its position moves), or -1 for the hub. */
  to: number;
  toFixed?: THREE.Vector3;
  start: number;
  color: THREE.Color;
  arc: number;
  size: number;
}

export class SwarmScene {
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private labels = new CSS2DRenderer();
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.1, 4000);
  private controls: OrbitControls;
  private group = new THREE.Group();
  private hud = document.createElement("div");
  private reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private state: SwarmState | null = null;
  private keyIndex = new Map<string, number>();
  private home: [number, number, number][] = [];
  private anchors: [number, number, number][] = [];
  private pos: THREE.Vector3[] = [];
  private flashAt: number[] = [];
  private flashColor: THREE.Color[] = [];
  private agentsMesh: THREE.InstancedMesh | null = null;
  private spokes: THREE.LineSegments | null = null;
  private hub: THREE.Mesh | null = null;
  private source: THREE.Mesh | null = null;
  private points: THREE.Points;
  private pGeo = new THREE.BufferGeometry();
  private pPos = new Float32Array(MAX_PARTICLES * 3);
  private pCol = new Float32Array(MAX_PARTICLES * 3);
  private particles: Particle[] = [];
  private anchorLabels: HTMLElement[] = [];
  private hubFlash = -Infinity;
  private hudAt = 0;
  private title = "";
  private tmp = new THREE.Object3D();
  private c = new THREE.Color();
  speed = 1;
  active = false;

  constructor(private container: HTMLElement) {
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor("#05070a");
    this.renderer.domElement.className = "swarm-canvas";
    this.labels.domElement.className = "labels swarm-labels";
    this.hud.className = "swarm-hud";
    this.hud.setAttribute("role", "status");
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(20, 40, 30);
    this.scene.add(sun, this.group);
    this.scene.fog = new THREE.FogExp2(0x05070a, 0.006);

    this.pGeo.setAttribute("position", new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute("color", new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setDrawRange(0, 0);
    this.points = new THREE.Points(
      this.pGeo,
      new THREE.PointsMaterial({ size: 2.2, map: dot(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }),
    );
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    new ResizeObserver(() => this.resize()).observe(container);
  }

  /** Take over the stage for a swarm run. */
  show(net: NetworkDesc, hint: SwarmHint, title: string): void {
    this.clear();
    this.title = title;
    const sources = new Set(net.neurons.filter((n) => n.kind === "source").map((n) => n.id));
    const agents = net.neurons.map((n) => n.id).filter((id) => id !== hint.hub && !sources.has(id));
    this.state = new SwarmState(agents, hint);
    hint.keys.forEach((k, i) => this.keyIndex.set(k, i));
    this.home = fibonacci(agents.length);
    this.anchors = fibonacci(hint.keys.length).map(([x, y, z]) => [y, z, x] as [number, number, number]);
    this.pos = this.home.map((h) => new THREE.Vector3(...h).multiplyScalar(RADIUS));
    this.flashAt = agents.map(() => -Infinity);
    this.flashColor = agents.map(() => new THREE.Color());

    const size = Math.max(0.35, Math.min(1.1, 9 / Math.sqrt(agents.length)));
    this.agentsMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(size, 16, 12), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1, emissive: 0xffffff, emissiveIntensity: 0.12 }), agents.length);
    this.agentsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < agents.length; i++) this.agentsMesh.setColorAt(i, IDLE);
    this.group.add(this.agentsMesh);

    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(agents.length * 6), 3).setUsage(THREE.DynamicDrawUsage));
    sGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(agents.length * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.spokes = new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.spokes.frustumCulled = false;
    this.group.add(this.spokes);

    this.hub = new THREE.Mesh(new THREE.IcosahedronGeometry(2.4, 2), new THREE.MeshStandardMaterial({ color: "#22d3ee", emissive: "#22d3ee", emissiveIntensity: 0.5, roughness: 0.2, wireframe: true }));
    this.hub.add(label(hint.hub, "swarm-hub-label", 3.4));
    this.source = new THREE.Mesh(new THREE.SphereGeometry(1.4, 20, 14), new THREE.MeshStandardMaterial({ color: "#39ff00", emissive: "#39ff00", emissiveIntensity: 0.6 }));
    this.source.position.copy(SOURCE_AT);
    this.source.add(label([...sources][0] ?? "source", "swarm-hub-label", 2.4));
    const feedLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([SOURCE_AT, new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: "#39ff00", transparent: true, opacity: 0.25 }));
    this.group.add(this.hub, this.source, feedLine);

    // Each topic's anchor: a soft halo and its name, just outside the sphere.
    this.anchorLabels = hint.keys.map((k, i) => {
      const a = new THREE.Vector3(...this.anchors[i]).multiplyScalar(RADIUS * 1.28);
      const holder = new THREE.Object3D();
      holder.position.copy(a);
      const el = document.createElement("div");
      el.className = "swarm-topic";
      el.style.setProperty("--c", this.colorOf(k));
      el.textContent = k;
      holder.add(new CSS2DObject(el));
      const halo = new THREE.Mesh(new THREE.SphereGeometry(1.1, 12, 8), new THREE.MeshBasicMaterial({ color: this.colorOf(k), transparent: true, opacity: 0.35 }));
      holder.add(halo);
      this.group.add(holder);
      return el;
    });

    this.layoutAgents(true);
    const d = RADIUS * 2.35;
    this.camera.position.set(d * 0.35, d * 0.25, d);
    // Aim a little right of the hub, so the panel over the left of the stage hides none of the sphere.
    this.controls.target.set(-RADIUS * 0.35, RADIUS * 0.15, 0);
    this.controls.autoRotate = !this.reducedMotion.matches;
    this.controls.autoRotateSpeed = 0.35;
    this.setActive(true);
    this.renderHud(true);
  }

  setActive(on: boolean): void {
    this.active = on;
    if (on) {
      this.container.append(this.renderer.domElement, this.labels.domElement, this.hud);
      this.resize();
      this.renderer.setAnimationLoop((now) => this.frame(now));
    } else {
      this.renderer.setAnimationLoop(null);
      this.renderer.domElement.remove();
      this.labels.domElement.remove();
      this.hud.remove();
    }
  }

  clear(): void {
    for (const obj of [...this.group.children]) {
      this.group.remove(obj);
      obj.traverse((o) => {
        if (o instanceof CSS2DObject) o.element.remove();
        if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
    }
    this.particles = [];
    this.pGeo.setDrawRange(0, 0);
    this.state = null;
    this.keyIndex.clear();
    this.agentsMesh = this.spokes = this.hub = this.source = null;
  }

  /** Back to before any event. */
  reset(): void {
    this.state?.reset();
    this.particles = [];
    this.flashAt.fill(-Infinity);
    this.layoutAgents(true);
    this.renderHud(true);
  }

  event(ev: TraceEvent, instant: boolean): void {
    if (!this.state) return;
    const fx = this.state.event(ev);
    if (instant || this.reducedMotion.matches) return;
    const now = performance.now();
    for (const f of fx) this.animate(f, now);
  }

  private animate(f: SwarmEffect, now: number): void {
    const st = this.state!;
    switch (f.kind) {
      case "post":
        this.spawn({ from: SOURCE_AT.clone(), to: -1, toFixed: new THREE.Vector3(), start: now, color: this.c3(f.key), arc: 0, size: 1.4 });
        break;
      case "show": {
        const i = st.index.get(f.to)!;
        this.spawn({ from: new THREE.Vector3(), to: i, start: now, color: this.c3(f.key), arc: 0, size: 1 });
        this.hubFlash = now;
        break;
      }
      case "take": {
        const i = st.index.get(f.agent)!;
        this.flashAt[i] = now;
        this.flashColor[i].set(this.colorOf(f.key));
        this.spawn({ from: this.pos[i].clone(), to: -1, toFixed: new THREE.Vector3(), start: now, color: this.c3(f.key).multiplyScalar(1.6), arc: 6, size: 1.6 });
        break;
      }
      case "pass":
        break;
    }
  }

  private spawn(p: Particle): void {
    if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
    this.particles.push(p);
  }

  private colorOf(key: string | null): string {
    const i = key === null ? -1 : (this.keyIndex.get(key) ?? -1);
    return i < 0 ? "#9aa3ad" : TOPIC_COLORS[i % TOPIC_COLORS.length];
  }

  private c3(key: string | null): THREE.Color {
    return new THREE.Color(this.colorOf(key));
  }

  /** Move every agent toward where its specialty puts it; colour it by how far it has gone. */
  private layoutAgents(snap: boolean, now = performance.now()): void {
    const st = this.state;
    const mesh = this.agentsMesh;
    if (!st || !mesh) return;
    const keys = st.hint.keys.length;
    const spokePos = this.spokes!.geometry.getAttribute("position") as THREE.BufferAttribute;
    const spokeCol = this.spokes!.geometry.getAttribute("color") as THREE.BufferAttribute;
    st.agents.forEach((a, i) => {
      const s = st.specialty(a);
      const ki = s.key ? this.keyIndex.get(s.key) : undefined;
      const target = new THREE.Vector3(...drift(this.home[i], ki === undefined ? null : this.anchors[ki], s.share, keys)).multiplyScalar(RADIUS);
      if (snap || this.reducedMotion.matches) this.pos[i].copy(target);
      else this.pos[i].lerp(target, 0.035);
      const lean = Math.max(0, Math.min(1, (s.share - 1 / keys) / (0.6 - 1 / keys)));
      const col = IDLE.clone().lerp(new THREE.Color(this.colorOf(s.key)), s.takes ? lean : 0);
      const k = Math.max(0, 1 - (now - this.flashAt[i]) / FLASH_MS);
      if (k > 0) col.lerp(this.flashColor[i], k * 0.8).multiplyScalar(1 + k);
      mesh.setColorAt(i, col);
      const scale = 0.7 + Math.min(1.6, Math.sqrt(s.takes) * 0.14) + k * 0.4;
      this.tmp.position.copy(this.pos[i]);
      this.tmp.scale.setScalar(scale);
      this.tmp.updateMatrix();
      mesh.setMatrixAt(i, this.tmp.matrix);
      spokePos.setXYZ(i * 2, 0, 0, 0);
      spokePos.setXYZ(i * 2 + 1, this.pos[i].x, this.pos[i].y, this.pos[i].z);
      const sc = col.clone().multiplyScalar(0.6 + lean);
      spokeCol.setXYZ(i * 2, sc.r * 0.3, sc.g * 0.3, sc.b * 0.3);
      spokeCol.setXYZ(i * 2 + 1, sc.r, sc.g, sc.b);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    spokePos.needsUpdate = true;
    spokeCol.needsUpdate = true;
  }

  private frame(now: number): void {
    this.layoutAgents(false, now);
    const flight = FLIGHT_MS / Math.max(0.25, Math.min(this.speed, 4));
    let n = 0;
    const keep: Particle[] = [];
    const at = new THREE.Vector3();
    for (const p of this.particles) {
      const k = (now - p.start) / flight;
      if (k >= 1) continue;
      keep.push(p);
      const to = p.to >= 0 ? this.pos[p.to] : p.toFixed!;
      at.lerpVectors(p.from, to, ease(k));
      if (p.arc) at.y += Math.sin(Math.PI * k) * p.arc;
      this.pPos.set([at.x, at.y, at.z], n * 3);
      const fade = k < 0.15 ? k / 0.15 : 1;
      this.pCol.set([p.color.r * fade, p.color.g * fade, p.color.b * fade], n * 3);
      n++;
    }
    this.particles = keep;
    this.pGeo.setDrawRange(0, n);
    (this.pGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    if (this.hub) {
      const k = Math.max(0, 1 - (now - this.hubFlash) / 300);
      const m = this.hub.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 0.5 + k * 1.2;
      if (!this.reducedMotion.matches) this.hub.rotation.y += 0.004;
    }
    if (now - this.hudAt > 200) {
      this.renderHud(false);
      this.hudAt = now;
    }
    // A topic on the far side of the sphere would print its name over the hub: fade it with how far round it is.
    const view = this.camera.position.clone().sub(this.controls.target).normalize();
    this.anchorLabels.forEach((el, i) => {
      const facing = view.dot(new THREE.Vector3(...this.anchors[i]));
      el.style.opacity = String(Math.max(0.12, Math.min(1, 0.55 + facing)));
    });
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }

  private renderHud(force: boolean): void {
    const st = this.state;
    if (!st || (!force && !this.active)) return;
    const s = st.stats();
    const n = st.agents.length;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const rows: [string, string][] = [
      ["agents", String(n)],
      ["items in", String(s.items)],
      ["shown", `${s.shown} · ${s.shownPerAgent.toFixed(1)} each`],
      ["taken", String(s.takes)],
      ["taken twice or more", String(s.twice)],
      ["not taken yet", String(s.untaken)],
      ["top-topic share", `${pct(s.meanShare)} (chance ${pct(1 / Math.max(1, st.hint.keys.length))})`],
    ];
    const max = Math.max(1, ...s.specialists.values());
    this.hud.innerHTML = "";
    const h = document.createElement("h2");
    h.textContent = this.title;
    const dl = document.createElement("dl");
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    const bars = document.createElement("ul");
    bars.className = "swarm-bars";
    bars.setAttribute("aria-label", "Specialists per topic");
    for (const k of st.hint.keys) {
      const c = s.specialists.get(k) ?? 0;
      const li = document.createElement("li");
      li.style.setProperty("--c", this.colorOf(k));
      li.style.setProperty("--w", `${(c / max) * 100}%`);
      li.innerHTML = `<span class="name"></span><span class="bar"></span><span class="n"></span>`;
      (li.querySelector(".name") as HTMLElement).textContent = k;
      (li.querySelector(".n") as HTMLElement).textContent = String(c);
      bars.append(li);
    }
    const cap = document.createElement("p");
    cap.className = "muted";
    cap.textContent = "Specialists per topic: half an agent's takes or more on one topic.";
    this.hud.append(h, dl, cap, bars);
    this.anchorLabels.forEach((el, i) => {
      const k = st.hint.keys[i];
      el.textContent = `${k} · ${s.specialists.get(k) ?? 0}`;
    });
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
  }
}

const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);

function label(text: string, cls: string, y: number): CSS2DObject {
  const el = document.createElement("div");
  el.className = `label ${cls}`;
  el.textContent = text;
  const o = new CSS2DObject(el);
  o.position.set(0, y, 0);
  return o;
}

/** A soft round dot for the particles. */
function dot(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.7)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
