// The swarm view: a hub at the centre, every agent on a sphere around it, and
// every item a particle in its topic's colour. An item flies from the source
// into the hub, then out to exactly the agents the hub named; a take arcs back
// brighter, and the agent warms toward that topic's colour. As an agent's takes
// lean to one topic it drifts toward that topic's anchor on the sphere, so
// specialists gather into coloured clusters while the run plays. A broadcast is
// a blizzard; a feed is a few clean threads.
//
// Hundreds of agents and a hundred thousand particles: one instanced mesh for
// the agents, particles the GPU flies (particles.ts) with a tail each, one line
// set for the spokes, and eight labels, all through a bloom pass so the traffic
// glows. Everything it draws comes from the run's events (SwarmState);
// the demo's manifest only says which neuron is the hub and which field colours.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { Particles } from "./particles.ts";
import { drift, fibonacci, SwarmState, type SwarmEffect, type SwarmHint } from "./swarm-state.ts";
import type { NetworkDesc, TraceEvent } from "./types.ts";

/** Eight topic colours, bright on black, told apart by hue and named in the panel. */
export const TOPIC_COLORS = ["#39ff00", "#22d3ee", "#f472b6", "#facc15", "#a78bfa", "#ff9f43", "#5eead4", "#fb7185", "#93c5fd", "#d9f99d"];
const IDLE = new THREE.Color("#4b5563");
const RADIUS = 30;
const SOURCE_AT = new THREE.Vector3(0, RADIUS * 1.7, 0);
/** Particles in the air at once: a broadcast of 120 agents keeps about 20,000 up at 1x. */
const MAX_PARTICLES = 1 << 17;
const FLIGHT_MS = 900;
const FLASH_MS = 650;
/** World units across for a particle of size 1 (the old point cloud's size). */
const PARTICLE_SIZE = 2.2;
/** A pass: a short grey bounce off the agent, outward. */
const PASS_MS = 420;
const PASS_COLOR = new THREE.Color("#8b95a3").multiplyScalar(0.7);
/** An agent's activity ring: lit by each decision, halving every this many ms of the particles' clock. */
const ACTIVITY_HALF_LIFE = 220;
const RING_COLOR = new THREE.Color("#d6f4ff");
/** A fully lit ring stays under the bloom threshold: an outline, not a light. */
const RING_MAX = 0.42;
/** The selected program's ring: always lit. */
const SELECTED_COLOR = "#22d3ee";
const LABEL_LIFT = new THREE.Vector3(0, 2.6, 0);

export class SwarmScene {
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private labels = new CSS2DRenderer();
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.1, 4000);
  private controls: OrbitControls;
  private group = new THREE.Group();
  private hud = document.createElement("div");
  /** The selected program's panel: a fixed head (its name, a close button) over a body redrawn with the panel. */
  private inspect = document.createElement("aside");
  private inspectName = document.createElement("h3");
  private inspectBody = document.createElement("div");
  private selected = -1;
  private selectedLabel: CSS2DObject;
  private neuronInfo = new Map<string, { kind: string; description: string }>();
  private raycaster = new THREE.Raycaster();
  private downAt: [number, number] | null = null;
  private reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private state: SwarmState | null = null;
  private keyIndex = new Map<string, number>();
  private home: [number, number, number][] = [];
  private anchors: [number, number, number][] = [];
  private pos: THREE.Vector3[] = [];
  private flashAt: number[] = [];
  private flashColor: THREE.Color[] = [];
  private agentsMesh: THREE.InstancedMesh | null = null;
  /** One flat ring per agent, facing the camera: how busy the program has been deciding. */
  private rings: THREE.InstancedMesh | null = null;
  private activity: number[] = [];
  /** What the agents are, from the engine's describe: "programs running" for serve neurons. */
  private programs = "";
  private spokes: THREE.LineSegments | null = null;
  private hub: THREE.Mesh | null = null;
  private source: THREE.Mesh | null = null;
  private particles = new Particles(MAX_PARTICLES);
  /**
   * The particles' clock (ms): it runs only while the run plays, so a pause
   * holds every particle where it is. It starts at 0, so a float in the
   * shader keeps its precision.
   */
  private clock = 0;
  private lastFrame = 0;
  /** Whether the particles' clock runs: the player sets it. */
  running = true;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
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
    this.inspect.className = "swarm-inspect";
    this.inspect.setAttribute("aria-label", "The selected program");
    this.inspect.hidden = true;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => this.select(-1));
    const head = document.createElement("div");
    head.className = "head";
    head.append(this.inspectName, close);
    this.inspect.append(head, this.inspectBody);
    const tag = document.createElement("div");
    tag.className = "label swarm-selected";
    this.selectedLabel = new CSS2DObject(tag);
    // A click (not an orbit drag) on a program selects it; on empty space, clears it.
    const canvas = this.renderer.domElement;
    canvas.addEventListener("pointerdown", (e) => (this.downAt = [e.clientX, e.clientY]));
    canvas.addEventListener("pointerup", (e) => {
      const d = this.downAt;
      this.downAt = null;
      if (d && Math.hypot(e.clientX - d[0], e.clientY - d[1]) < 5) this.pick(e);
    });
    addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.active && this.selected >= 0) this.select(-1);
    });
    this.hud.setAttribute("role", "status");
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(20, 40, 30);
    this.scene.add(sun, this.group);
    this.scene.fog = new THREE.FogExp2(0x05070a, 0.006);
    // Drawn through the composer, the renderer's clear colour does not reach the screen; the scene's background does.
    this.scene.background = new THREE.Color("#05070a");

    this.scene.add(this.particles.group);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Strength, radius, threshold: idle grey agents stay matte; particles, flashes and the hub glow.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.4, 0.6);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    new ResizeObserver(() => this.resize()).observe(container);
  }

  /** Take over the stage for a swarm run. */
  show(net: NetworkDesc, hint: SwarmHint, title: string): void {
    this.clear();
    this.title = title;
    const sources = new Set(net.neurons.filter((n) => n.kind === "source").map((n) => n.id));
    this.neuronInfo = new Map(net.neurons.map((n) => [n.id, { kind: n.kind, description: n.description }]));
    const kinds = new Set(net.neurons.filter((n) => n.id !== hint.hub && !sources.has(n.id)).map((n) => n.kind));
    // A serve neuron is one long-lived process; a run neuron is a process started per item.
    this.programs = kinds.size === 1 && kinds.has("serve") ? "programs running" : kinds.size === 1 && kinds.has("run") ? "programs, one start per item" : "programs";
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
    this.activity = agents.map(() => 0);
    this.rings = new THREE.InstancedMesh(
      new THREE.RingGeometry(size * 1.32, size * 1.42, 40),
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
      agents.length,
    );
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < agents.length; i++) this.rings.setColorAt(i, new THREE.Color(0, 0, 0));
    this.rings.frustumCulled = false;
    this.group.add(this.rings);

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
      this.container.append(this.renderer.domElement, this.labels.domElement, this.hud, this.inspect);
      this.resize();
      this.renderer.setAnimationLoop((now) => this.frame(now));
    } else {
      this.renderer.setAnimationLoop(null);
      this.renderer.domElement.remove();
      this.labels.domElement.remove();
      this.hud.remove();
      this.inspect.remove();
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
    this.particles.reset();
    this.state = null;
    this.keyIndex.clear();
    this.agentsMesh = this.rings = this.spokes = this.hub = this.source = null;
    this.select(-1);
    this.activity = [];
  }

  /** Back to before any event. */
  reset(): void {
    this.state?.reset();
    this.particles.reset();
    this.flashAt.fill(-Infinity);
    this.activity.fill(0);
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
    const start = this.clock;
    const duration = FLIGHT_MS / Math.max(0.25, Math.min(this.speed, 4));
    switch (f.kind) {
      case "post":
        this.particles.spawn({ from: SOURCE_AT, start, duration, color: this.c3(f.key), size: 1.6 });
        break;
      case "show": {
        this.particles.spawn({ toAgent: st.index.get(f.to)!, start, duration, color: this.c3(f.key), size: 1 });
        this.hubFlash = now;
        break;
      }
      case "take": {
        const i = st.index.get(f.agent)!;
        this.activity[i] = Math.min(1.5, this.activity[i] + 0.5);
        this.flashAt[i] = now;
        this.flashColor[i].set(this.colorOf(f.key));
        this.particles.spawn({ fromAgent: i, start, duration, color: this.c3(f.key).multiplyScalar(1.25), arc: 6, size: 1.7 });
        break;
      }
      case "pass": {
        const i = st.index.get(f.agent)!;
        this.activity[i] = Math.min(1.5, this.activity[i] + 0.5);
        const out = this.pos[i].clone().multiplyScalar(1.12);
        this.particles.spawn({ fromAgent: i, to: out, start, duration: PASS_MS / Math.max(0.25, Math.min(this.speed, 4)), color: PASS_COLOR, size: 0.7 });
        break;
      }
    }
  }

  /** Particles in the air at the last frame. */
  inFlight(): number {
    return this.particles.inFlight;
  }

  private colorOf(key: string | null): string {
    const i = key === null ? -1 : (this.keyIndex.get(key) ?? -1);
    return i < 0 ? "#9aa3ad" : TOPIC_COLORS[i % TOPIC_COLORS.length];
  }

  private c3(key: string | null): THREE.Color {
    return new THREE.Color(this.colorOf(key));
  }

  /** Move every agent toward where its specialty puts it; colour it by how far it has gone. */
  private layoutAgents(snap: boolean, now = performance.now(), dt = 0): void {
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
      if (this.rings) {
        this.activity[i] *= Math.pow(0.5, dt / ACTIVITY_HALF_LIFE);
        const a = Math.min(1, this.activity[i]);
        this.tmp.quaternion.copy(this.camera.quaternion);
        this.tmp.scale.setScalar(scale * (1 + a * 0.25));
        this.tmp.updateMatrix();
        this.rings.setMatrixAt(i, this.tmp.matrix);
        if (i === this.selected) this.rings.setColorAt(i, this.c.set(SELECTED_COLOR));
        else this.rings.setColorAt(i, this.c.copy(RING_COLOR).multiplyScalar(a * RING_MAX));
        this.tmp.quaternion.identity();
      }
      spokePos.setXYZ(i * 2, 0, 0, 0);
      spokePos.setXYZ(i * 2 + 1, this.pos[i].x, this.pos[i].y, this.pos[i].z);
      const sc = col.clone().multiplyScalar(0.6 + lean);
      spokeCol.setXYZ(i * 2, sc.r * 0.3, sc.g * 0.3, sc.b * 0.3);
      spokeCol.setXYZ(i * 2 + 1, sc.r, sc.g, sc.b);
    });
    if (this.selected >= 0 && this.pos[this.selected]) this.selectedLabel.position.copy(this.pos[this.selected]).add(LABEL_LIFT);
    mesh.instanceMatrix.needsUpdate = true;
    if (this.rings) {
      this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    spokePos.needsUpdate = true;
    spokeCol.needsUpdate = true;
  }

  private frame(now: number): void {
    // A long gap (a background tab) is not flown through: the clock moves at most a few frames' worth.
    const dt = this.running ? Math.min(100, Math.max(0, now - this.lastFrame)) : 0;
    this.clock += dt;
    this.lastFrame = now;
    this.layoutAgents(false, now, dt);
    this.particles.setAgents(this.pos);
    this.particles.frame(this.clock, this.renderer.domElement.height * PARTICLE_SIZE);
    if (this.hub) {
      const k = Math.max(0, 1 - (now - this.hubFlash) / 300);
      const m = this.hub.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 0.5 + k * 1.2;
      if (!this.reducedMotion.matches) this.hub.rotation.y += 0.004;
    }
    if (now - this.hudAt > 200) {
      this.renderHud(false);
      this.renderInspect();
      this.hudAt = now;
    }
    // A topic on the far side of the sphere would print its name over the hub: fade it with how far round it is.
    const view = this.camera.position.clone().sub(this.controls.target).normalize();
    this.anchorLabels.forEach((el, i) => {
      const facing = view.dot(new THREE.Vector3(...this.anchors[i]));
      el.style.opacity = String(Math.max(0.12, Math.min(1, 0.55 + facing)));
    });
    this.controls.update();
    this.composer.render();
    this.labels.render(this.scene, this.camera);
  }

  private renderHud(force: boolean): void {
    const st = this.state;
    if (!st || (!force && !this.active)) return;
    const s = st.stats();
    const n = st.agents.length;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const rows: [string, string][] = [
      ["decisions", `${s.decisions}`],
      ["items in", String(s.items)],
      ["shown", `${s.shown} · ${s.shownPerAgent.toFixed(1)} each`],
      ["taken", String(s.takes)],
      ["passed", String(s.passes)],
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
    // What the picture is: programs, each deciding on what it is shown.
    const pulse = document.createElement("p");
    pulse.className = "swarm-pulse";
    const big = (text: string) => Object.assign(document.createElement("strong"), { textContent: text });
    pulse.append(big(n.toLocaleString()), ` ${this.programs} · `, big(Math.round(s.perSecond).toLocaleString()), " decisions/s");
    const how = document.createElement("p");
    how.className = "muted";
    how.textContent = "Each sphere is a program; each dot, a post. A program takes a post (a note back, in colour) or lets it pass (grey); its ring lights while it decides.";
    this.hud.append(h, pulse, how, dl, cap, bars);
    this.anchorLabels.forEach((el, i) => {
      const k = st.hint.keys[i];
      el.textContent = `${k} · ${s.specialists.get(k) ?? 0}`;
    });
  }

  /** The program under a click, or none. */
  private pick(e: PointerEvent): void {
    const mesh = this.agentsMesh;
    if (!mesh) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    // The agents move: the mesh's bounds are from wherever they were first measured.
    mesh.computeBoundingSphere();
    const hit = this.raycaster.intersectObject(mesh, false)[0];
    this.select(hit?.instanceId ?? -1);
  }

  /** Select a program by index (-1: none). */
  select(i: number): void {
    this.selected = i;
    this.selectedLabel.removeFromParent();
    const st = this.state;
    if (i < 0 || !st) {
      this.inspect.hidden = true;
      return;
    }
    const id = st.agents[i];
    this.inspectName.textContent = id;
    (this.selectedLabel.element as HTMLElement).textContent = id;
    this.group.add(this.selectedLabel);
    this.inspect.hidden = false;
    this.renderInspect();
  }

  private renderInspect(): void {
    const st = this.state;
    const i = this.selected;
    if (!st || i < 0) return;
    const id = st.agents[i];
    const info = this.neuronInfo.get(id);
    const sp = st.specialty(id);
    const body = document.createDocumentFragment();
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      e.textContent = text;
      return e;
    };
    const kind = info?.kind === "serve" ? "a program · one process for the whole run" : info?.kind === "run" ? "a program · a process started per item" : `a ${info?.kind ?? "program"}`;
    body.append(el("p", "what-it-is", kind));
    if (info?.description) body.append(el("p", "muted", info.description));
    const dl = el("dl", "");
    for (const [k, v] of [
      ["shown", st.shown[i]],
      ["took", sp.takes],
      ["passed", st.passed[i]],
    ] as const) dl.append(el("dt", "", k), el("dd", "", String(v)));
    body.append(dl);
    body.append(el("p", "muted", "Its notebook: what it has taken, by topic."));
    const takes = st.takes[i];
    const max = Math.max(1, ...takes.values());
    const bars = el("ul", "swarm-bars");
    bars.setAttribute("aria-label", "Takes by topic");
    for (const k of st.hint.keys) {
      const n = takes.get(k) ?? 0;
      const li = el("li", "");
      li.style.setProperty("--c", this.colorOf(k));
      li.style.setProperty("--w", `${(n / max) * 100}%`);
      li.append(el("span", "name", k), el("span", "bar"), el("span", "n", String(n)));
      bars.append(li);
    }
    body.append(bars);
    body.append(el("p", "muted", "Its last decisions:"));
    const ol = el("ol", "swarm-decisions");
    for (const d of [...st.recent[i]].reverse()) {
      const li = el("li", d.took ? "took" : "passed");
      const what = el("span", "what", `${d.item ?? "?"} ${d.key ?? ""}`);
      what.style.setProperty("--c", this.colorOf(d.key));
      li.append(el("span", "t", `${d.t} ms`), what, el("b", "", d.took ? "took" : "passed"));
      if (d.numbers.length) li.append(el("span", "nums", d.numbers.map(([k, v]) => `${k} ${v}`).join(" · ")));
      ol.append(li);
    }
    if (!st.recent[i].length) ol.append(el("li", "muted", "Nothing yet."));
    body.append(ol);
    this.inspectBody.replaceChildren(body);
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.labels.setSize(w, h);
  }
}

function label(text: string, cls: string, y: number): CSS2DObject {
  const el = document.createElement("div");
  el.className = `label ${cls}`;
  el.textContent = text;
  const o = new CSS2DObject(el);
  o.position.set(0, y, 0);
  return o;
}
