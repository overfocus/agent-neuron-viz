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
import { nextItem, story, type Story } from "./follow.ts";
import { agentAnswers, agentCaption, pickAgent, type Answer } from "./agent-follow.ts";
import { Particles } from "./particles.ts";
import { BrainLayer, REFUSE_COLOR } from "./brain-scene.ts";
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
/** Following a post: when each beat starts (ms of wall time from the start), and when it ends. */
const BEAT = { arrive: 0, send: 1600, decide: 3400, reveal: 4700, end: 9800 };
/** While a post is followed, at most this many programs get a label: some that took it and some that passed, when both happened. */
const FOLLOW_TOOK = 5;
const FOLLOW_PASSED = 3;
const TOOK_COLOR = "#39ff00";

/** What the swarm needs from the page to follow a post. */
export interface FollowHooks {
  events(): TraceEvent[];
  /** The playhead, run time ms. */
  time(): number;
  /** Hold the run; say whether it was playing. */
  pause(): boolean;
  resume(wasPlaying: boolean): void;
}

/** Where the camera eases to: a view (position and target), and how fast (share of the way per frame). */
interface CameraGoal {
  position: THREE.Vector3;
  target: THREE.Vector3;
}
const CAMERA_EASE = 0.045;

interface Following {
  story: Story;
  /** Following one agent while the run plays on: its answers, and the index of it. */
  agent?: { i: number; answers: Answer[] };
  start: number;
  beat: number;
  wasPlaying: boolean;
  involved: Set<number>;
  labels: { i: number; obj: CSS2DObject; el: HTMLElement }[];
}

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
  /** A brain (hint.brain): its vaults as clusters of notes. */
  private brain: BrainLayer | null = null;
  /** The vault whose refused write is in the event being drawn: its answer is red. */
  private refusedNow = -1;
  private readonly colourBtn = document.createElement("button");
  private selectedLabel: CSS2DObject;
  private neuronInfo = new Map<string, { kind: string; description: string }>();
  private raycaster = new THREE.Raycaster();
  private downAt: [number, number] | null = null;
  /** Following one post: its story and how far it has played. */
  private following: Following | null = null;
  private focus = 0;
  private caption = document.createElement("div");
  private captionText = document.createElement("p");
  private captionRows = document.createElement("table");
  private followBtn = document.createElement("button");
  followHooks: FollowHooks | null = null;
  /** Whether a post can be followed now (not while a run is coming in live). */
  canFollow = false;
  /** The camera eases toward this while a post is followed, and back to `cameraHome` after; a drag hands it back to the person. */
  private cameraGoal: CameraGoal | null = null;
  private cameraHome: CameraGoal | null = null;
  /**
   * Side by side: the other run's swarm. Following a post (or ending it) in
   * one does the same in the other, and the page mirrors the camera of the one
   * last dragged onto the other (`touchedAt`, `mirrored`).
   */
  partner: SwarmScene | null = null;
  touchedAt = 0;
  mirrored = false;
  /** When the current run was shown: until the camera is dragged after it, a resize refits the view to the pane. */
  private shownAt = 0;
  /** Whether this pane shows its own "Follow a post" button (the side pane follows its partner's). */
  showFollow = true;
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
  /** Whether the particles' clock runs: the player sets it (a followed post runs it too). */
  running = true;

  /** A phone: the panel is folded to one line (style.css), so nothing covers the sphere and it sits in the middle. */
  private readonly phone = matchMedia("(max-width: 800px)");
  /** Opens the folded panel on a phone; a wide screen shows the whole panel and hides this. */
  private readonly statsBtn = document.createElement("button");

  private openStats(on: boolean): void {
    this.hud.classList.toggle("open", on);
    this.statsBtn.textContent = on ? "Hide stats" : "Stats";
    this.statsBtn.setAttribute("aria-expanded", String(on));
  }

  /** Back the camera off along its line of sight until the sphere fits the pane, whichever of its sides is narrower. */
  private fit(): void {
    const d = this.distanceFor(RADIUS * (this.phone.matches ? 1.35 : 1.15) + (this.brain?.radius ?? 0));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    // Aim a little right of the hub, so the panel over the left of the pane hides less of the sphere: less in a narrow pane, whose panel is smaller.
    this.controls.target.set(this.phone.matches ? 0 : -RADIUS * (this.camera.aspect > 1.3 ? 0.35 : 0.12), RADIUS * 0.15, 0);
    this.camera.position.copy(this.controls.target).add(dir.multiplyScalar(d));
  }

  /** After a new run is shown: the camera starts close in and eases out to the whole (the zoom from a few vaults to many). */
  zoomOut(): void {
    const goal = this.view();
    const to = this.controls.target;
    this.camera.position.copy(to).addScaledVector(goal.position.clone().sub(to), 0.4);
    this.cameraGoal = goal;
    this.touchedAt = 0;
  }

  /** The camera's view, to mirror onto a partner. */
  view(): CameraGoal {
    return { position: this.camera.position.clone(), target: this.controls.target.clone() };
  }

  setView(v: CameraGoal): void {
    this.camera.position.copy(v.position);
    this.controls.target.copy(v.target);
  }

  /** Is a post (or an agent) being followed? */
  /** The selected program's id, or null. */
  get selectedId(): string | null {
    return this.selected >= 0 && this.state ? this.state.agents[this.selected] : null;
  }
  /** The agent being followed (a hint with follow "agent"), or null. */
  get followedId(): string | null {
    const f = this.following?.agent;
    return f && this.state ? this.state.agents[f.i] : null;
  }
  get isFollowing(): boolean {
    return this.following !== null;
  }
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private anchorLabels: HTMLElement[] = [];
  private hubFlash = -Infinity;
  private hudAt = 0;
  /** The decisions-per-second history, drawn under the panel's headline. */
  private spark = Object.assign(document.createElement("canvas"), { className: "swarm-spark" });
  private sparkNote = Object.assign(document.createElement("p"), { className: "swarm-spark-note" });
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
    // A decision in the panel: follow that post.
    this.inspectBody.addEventListener("click", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-item]");
      if (li?.dataset.item) this.followItem(li.dataset.item);
    });
    this.caption.className = "swarm-caption";
    this.captionRows.setAttribute("aria-label", "Each program's decision");
    this.caption.append(this.captionText, this.captionRows);
    this.caption.setAttribute("role", "status");
    this.caption.hidden = true;
    this.followBtn.type = "button";
    this.followBtn.className = "swarm-follow";
    this.followBtn.addEventListener("click", () => (this.following ? this.endFollow() : this.followNext()));
    this.colourBtn.type = "button";
    this.colourBtn.hidden = true;
    this.colourBtn.className = "swarm-follow";
    this.colourBtn.addEventListener("click", () => this.brain?.setBy(this.brain.by === "vault" ? "peer" : "vault"));
    this.statsBtn.type = "button";
    this.statsBtn.className = "swarm-follow swarm-stats";
    this.statsBtn.addEventListener("click", () => this.openStats(!this.hud.classList.contains("open")));
    this.openStats(false);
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
      if (e.key !== "Escape" || !this.active) return;
      if (this.following) this.endFollow();
      else if (this.selected >= 0) this.select(-1);
    });
    this.hud.setAttribute("role", "status");
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    // A drag takes the camera back from any easing.
    this.controls.addEventListener("start", () => {
      this.cameraGoal = null;
      this.cameraHome = null;
      this.touchedAt = performance.now();
      if (this.following?.agent) this.endFollow();
    });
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
    // A brain's vaults keep their places: they are clusters of notes, not a swarm that sorts itself.
    if (hint.brain) hint = { ...hint, cluster: false };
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

    this.brain = hint.brain ? new BrainLayer(this.group, hint.hub, hint.brain, agents, () => this.reducedMotion.matches, RADIUS) : null;
    if (this.brain && agents.length <= 16) {
      agents.forEach((a, i) => {
        const tag = label(a, "swarm-vault-label", 0);
        tag.position.copy(this.pos[i]).add(new THREE.Vector3(0, -this.brain!.radius - 1.2, 0));
        this.group.add(tag);
      });
    }
    // Each topic's anchor: a soft halo and its name, just outside the sphere.
    this.anchorLabels = (this.brain ? [] : hint.keys).map((k, i) => {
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
    this.shownAt = performance.now();
    this.fit();
    this.setActive(true);
    this.renderHud(true);
  }

  setActive(on: boolean): void {
    this.active = on;
    if (on) {
      this.container.append(this.renderer.domElement, this.labels.domElement, this.hud, this.inspect, this.caption, this.followBtn, this.colourBtn, this.statsBtn);
      this.resize();
      this.renderer.setAnimationLoop((now) => this.frame(now));
    } else {
      this.renderer.setAnimationLoop(null);
      this.renderer.domElement.remove();
      this.labels.domElement.remove();
      this.hud.remove();
      this.inspect.remove();
      this.caption.remove();
      this.followBtn.remove();
      this.colourBtn.remove();
      this.statsBtn.remove();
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
          if (o instanceof THREE.InstancedMesh) o.dispose();
        }
      });
    }
    this.particles.reset();
    this.state = null;
    this.keyIndex.clear();
    this.endFollow();
    this.agentsMesh = this.rings = this.spokes = this.hub = this.source = this.brain = null;
    this.select(-1);
    this.activity = [];
  }

  /** Back to before any event. */
  reset(): void {
    this.state?.reset();
    this.brain?.reset();
    this.particles.reset();
    this.flashAt.fill(-Infinity);
    this.activity.fill(0);
    this.layoutAgents(true);
    this.renderHud(true);
  }

  event(ev: TraceEvent, instant: boolean): void {
    if (!this.state) return;
    const fx = this.state.event(ev);
    const now = performance.now();
    // A brain's lights are colour, not motion: they show with reduced motion too.
    const bfx = this.brain?.event(ev, instant, now) ?? [];
    if (instant || this.reducedMotion.matches) return;
    this.refusedNow = -1;
    for (const b of bfx) {
      if (b.kind === "refused") this.refusedNow = this.state.index.get(b.vault) ?? -1;
      if (b.kind === "cite") this.answerFlight(b.notes, now);
    }
    for (const f of fx) this.animate(f, now);
  }

  /** A cited answer: each vault that holds a cited note sends it to the hub in gold, and the hub's answer goes back to the asker. */
  private answerFlight(notes: string[], now: number): void {
    const start = this.clock + FLIGHT_MS / 2;
    const gold = new THREE.Color("#ffe27a");
    for (const v of new Set(notes.map((n) => this.brain!.vaultOf(n)).filter((i) => i >= 0))) this.particles.spawn({ fromAgent: v, start: this.clock, duration: FLIGHT_MS, color: gold, arc: 4, size: 1.8 });
    this.particles.spawn({ to: SOURCE_AT, start, duration: FLIGHT_MS, color: gold, size: 2.4 });
    this.hubFlash = now;
  }

  private animate(f: SwarmEffect, now: number): void {
    const st = this.state!;
    const start = this.clock;
    const duration = FLIGHT_MS / Math.max(0.25, Math.min(this.speed, 4));
    // Following an agent: only its own ticks and answers stay lit.
    const fa = this.following?.agent?.i ?? -1;
    switch (f.kind) {
      case "post":
        this.particles.spawn({ from: SOURCE_AT, start, duration, color: this.brain ? this.brain.askColour : this.c3(f.key), size: 1.6 });
        break;
      case "show": {
        this.particles.spawn({ toAgent: st.index.get(f.to)!, start, duration, color: this.brain ? this.brain.colour(st.index.get(f.to)!) : this.c3(f.key), size: fa >= 0 && st.index.get(f.to) === fa ? 2 : 1, followed: fa >= 0 && st.index.get(f.to) === fa });
        this.hubFlash = now;
        break;
      }
      case "take": {
        const i = st.index.get(f.agent)!;
        this.activity[i] = Math.min(1.5, this.activity[i] + 0.5);
        this.flashAt[i] = now;
        if (this.brain) this.flashColor[i].copy(i === this.refusedNow ? REFUSE_COLOR : this.brain.colour(i));
        else this.flashColor[i].set(this.colorOf(f.key));
        this.particles.spawn({ fromAgent: i, start, duration, color: (i === this.refusedNow ? REFUSE_COLOR.clone() : this.brain ? this.brain.colour(i).clone() : this.c3(f.key)).multiplyScalar(1.25), arc: 6, size: i === fa ? 2.4 : 1.7, followed: i === fa });
        break;
      }
      case "pass": {
        const i = st.index.get(f.agent)!;
        this.activity[i] = Math.min(1.5, this.activity[i] + 0.5);
        const out = this.pos[i].clone().multiplyScalar(1.12);
        this.particles.spawn({ fromAgent: i, to: out, start, duration: PASS_MS / Math.max(0.25, Math.min(this.speed, 4)), color: PASS_COLOR, size: 0.7, followed: i === fa });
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
    const cluster = st.hint.cluster !== false;
    st.agents.forEach((a, i) => {
      const s = st.specialty(a);
      const ki = s.key ? this.keyIndex.get(s.key) : undefined;
      const target = new THREE.Vector3(...(cluster ? drift(this.home[i], ki === undefined ? null : this.anchors[ki], s.share, keys) : this.home[i])).multiplyScalar(RADIUS);
      if (snap || this.reducedMotion.matches) this.pos[i].copy(target);
      else this.pos[i].lerp(target, 0.035);
      let col: THREE.Color;
      let lean = 0.6;
      if (cluster) {
        lean = Math.max(0, Math.min(1, (s.share - 1 / keys) / (0.6 - 1 / keys)));
        col = IDLE.clone().lerp(new THREE.Color(this.colorOf(s.key)), s.takes ? lean : 0);
      } else {
        // Not clustering: the colour of what it did last.
        const last = st.recent[i].at(-1);
        col = last?.key ? new THREE.Color(this.colorOf(last.key)) : IDLE.clone();
      }
      if (this.brain) col = this.brain.colour(i).clone().multiplyScalar(0.55);
      const k = Math.max(0, 1 - (now - this.flashAt[i]) / FLASH_MS);
      if (k > 0) col.lerp(this.flashColor[i], k * 0.8).multiplyScalar(1 + k);
      const back = this.focus > 0 && !this.following?.involved.has(i) ? 1 - this.focus * 0.8 : 1;
      if (back < 1) col.multiplyScalar(back);
      mesh.setColorAt(i, col);
      // Size: how much it has done, times how specialised it is. A generalist
      // (a broadcast's every program) stays small however busy; a specialist grows.
      const grown = Math.min(1, (Math.sqrt(s.takes) * 0.14) / 1.6) * (cluster ? 0.2 + 0.8 * lean : 1);
      const scale = this.brain ? 0.8 + k * 0.4 : 0.7 + 1.6 * grown + k * 0.4;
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
        const f = this.following;
        if (f && f.involved.has(i) && f.beat >= 2) this.rings.setColorAt(i, this.c.set(this.ringFor(f, i)));
        else if (i === this.selected) this.rings.setColorAt(i, this.c.set(SELECTED_COLOR));
        else this.rings.setColorAt(i, this.c.copy(RING_COLOR).multiplyScalar(a * RING_MAX * back));
        this.tmp.quaternion.identity();
      }
      spokePos.setXYZ(i * 2, 0, 0, 0);
      spokePos.setXYZ(i * 2 + 1, this.pos[i].x, this.pos[i].y, this.pos[i].z);
      const sc = col.clone().multiplyScalar(0.6 + lean);
      spokeCol.setXYZ(i * 2, sc.r * 0.3, sc.g * 0.3, sc.b * 0.3);
      spokeCol.setXYZ(i * 2 + 1, sc.r, sc.g, sc.b);
    });
    for (const l of this.following?.labels ?? []) l.obj.position.copy(this.pos[l.i]).add(LABEL_LIFT);
    if (this.selected >= 0 && this.pos[this.selected]) this.selectedLabel.position.copy(this.pos[this.selected]).add(LABEL_LIFT);
    mesh.instanceMatrix.needsUpdate = true;
    if (this.rings) {
      this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    spokePos.needsUpdate = true;
    spokeCol.needsUpdate = true;
    this.brain?.frame(now, this.pos, this.camera, (i) => Math.max(0, 1 - (now - this.flashAt[i]) / FLASH_MS));
  }

  private frame(now: number): void {
    // A long gap (a background tab) is not flown through: the clock moves at most a few frames' worth.
    const dt = this.running || this.following ? Math.min(100, Math.max(0, now - this.lastFrame)) : 0;
    this.clock += dt;
    this.lastFrame = now;
    if (this.following && !this.following.agent) this.stepFollow(now);
    this.focus += ((this.following ? 1 : 0) - this.focus) * 0.08;
    if (this.focus < 0.002) this.focus = 0;
    this.particles.setFocus(this.focus);
    this.followBtn.hidden = !!this.brain || !this.showFollow || (!this.following && !this.canFollow);
    this.colourBtn.hidden = !this.brain?.hasPeers;
    if (this.brain) this.colourBtn.textContent = `Colour by ${this.brain.by === "vault" ? "peer" : "vault"}`;
    this.controls.autoRotate = !this.reducedMotion.matches && !this.following && !this.mirrored;
    const w = this.state?.hint.follow === "agent" ? (this.state.hint.noun ?? "agent") : "post";
    this.followBtn.textContent = this.following ? "Back to the run" : `Follow ${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;
    this.layoutAgents(false, now, dt);
    // A clustering agent drifts toward its key as it is followed: the camera goal moves with it.
    if (this.following?.agent && this.state?.hint.cluster !== false) this.cameraGoal = this.frameStory(this.following.involved);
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
      this.updateAgentCaption();
      this.hudAt = now;
    }
    // A topic on the far side of the sphere would print its name over the hub: fade it with how far round it is.
    const view = this.camera.position.clone().sub(this.controls.target).normalize();
    this.anchorLabels.forEach((el, i) => {
      const facing = view.dot(new THREE.Vector3(...this.anchors[i]));
      el.style.opacity = String(Math.max(0.12, Math.min(1, 0.55 + facing)));
    });
    this.easeCamera();
    this.controls.update();
    this.composer.render();
    this.labels.render(this.scene, this.camera);
  }

  private renderHud(force: boolean): void {
    const st = this.state;
    if (!st || (!force && !this.active)) return;
    if (this.brain) return this.renderBrainHud();
    const s = st.stats();
    const n = st.agents.length;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const drones = st.hint.follow === "agent";
    const noun = st.hint.noun ?? "agent";
    const keyLabel = st.hint.keyLabel ?? "shape";
    const rows: [string, string][] = drones
      ? [
          ["decisions", `${s.decisions}`],
          ["answered", String(s.decisions - s.passes)],
          ...(st.hint.lateness === false ? [] : [["ticks sent", `${s.shown} · ${s.shownPerAgent.toFixed(1)} each`] as [string, string]]),
        ]
      : [
      ["decisions", `${s.decisions}`],
      ["items in", String(s.items)],
      ["shown", `${s.shown} · ${s.shownPerAgent.toFixed(1)} each`],
      ["taken", String(s.takes)],
      ["passed", String(s.passes)],
      ["taken twice or more", String(s.twice)],
      ["not taken yet", String(s.untaken)],
      ["top-topic share", `${pct(s.meanShare)} (chance ${pct(1 / Math.max(1, st.hint.keys.length))})`],
    ];
    // Drones: how many last answered with each shape, in place of specialists.
    const counts = s.specialists;
    if (drones) {
      for (const k of st.hint.keys) counts.set(k, 0);
      for (const r of st.recent) {
        const k = r.at(-1)?.key;
        if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    const max = Math.max(1, ...counts.values());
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
    bars.setAttribute("aria-label", drones ? `${noun}s by ${keyLabel}` : "Specialists per topic");
    for (const k of st.hint.keys) {
      const c = counts.get(k) ?? 0;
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
    cap.textContent = drones ? `${noun}s by the ${keyLabel} of their latest recorded answer.` : "Specialists per topic: half an agent's takes or more on one topic.";
    // What the picture is: programs, each deciding on what it is shown.
    const pulse = document.createElement("p");
    pulse.className = "swarm-pulse";
    const big = (text: string) => Object.assign(document.createElement("strong"), { textContent: text });
    pulse.append(big(n.toLocaleString()), ` ${this.programs} · `, big(Math.round(s.perSecond).toLocaleString()), " decisions/s");
    this.drawSpark();
    const how = document.createElement("p");
    how.className = "muted";
    how.textContent = drones
      ? st.hint.lateness === false
        ? `Each sphere is a ${noun}; it answers with its ${keyLabel}, in colour. Its ring lights as it answers.`
        : `Each sphere is a ${noun}; the hub ticks, and each ${noun} answers with its ${keyLabel}, in colour. Its ring lights as it answers.`
      : "Each sphere is a program; each dot, a post. A program takes a post (a note back, in colour) or lets it pass (grey); its ring lights while it decides.";
    this.hud.append(h, pulse, this.spark, this.sparkNote, how, dl, cap, bars);
    this.anchorLabels.forEach((el, i) => {
      const k = st.hint.keys[i];
      el.textContent = `${k} · ${counts.get(k) ?? 0}`;
    });
  }

  /**
   * Decisions per second through the run so far, as a filled line. Side by
   * side, both panes share one scale (the higher peak) and one length, so the
   * two runs' throughput compare at a glance.
   */
  private drawSpark(): void {
    const st = this.state;
    if (!st) return;
    const { perSecond, peak } = st.history();
    const other = this.partner?.active ? this.partner.state?.history() : undefined;
    const top = Math.max(peak, other?.peak ?? 0, 1);
    const span = Math.max(perSecond.length, other?.perSecond.length ?? 0, 30);
    const cv = this.spark;
    const w = cv.clientWidth || 240;
    const h = cv.clientHeight || 36;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const x = (i: number) => (i / Math.max(1, span - 1)) * w;
    const y = (v: number) => h - 1 - (v / top) * (h - 3);
    g.beginPath();
    g.moveTo(0, h);
    perSecond.forEach((v, i) => g.lineTo(x(i), y(v)));
    g.lineTo(x(Math.max(0, perSecond.length - 1)), h);
    g.closePath();
    g.fillStyle = "rgba(34, 211, 238, 0.22)";
    g.fill();
    g.beginPath();
    perSecond.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
    g.strokeStyle = "#22d3ee";
    g.lineWidth = 1.5;
    g.stroke();
    const shared = other ? " · same scale as the other pane" : "";
    this.sparkNote.textContent = `decisions/s, peak ${Math.round(peak).toLocaleString()}${shared}`;
  }

  /** The brain's panel: what has been asked, cited and written, and what a colour means. */
  private renderBrainHud(): void {
    const b = this.brain!;
    const st = this.state!;
    const h = document.createElement("h2");
    h.textContent = this.title;
    const pulse = document.createElement("p");
    pulse.className = "swarm-pulse";
    const big = (text: string) => Object.assign(document.createElement("strong"), { textContent: text });
    pulse.append(big(st.agents.length.toLocaleString()), " vaults · ", big(b.noteCount().toLocaleString()), " notes");
    const how = document.createElement("p");
    how.className = "muted";
    how.textContent = "Each cluster is a vault its own neuron owns, its notes the points inside. A question goes to every vault; a cited note lights gold. A write goes only to the vault that owns the note; a refused one stops in red.";
    const dl = document.createElement("dl");
    const q = b.state;
    for (const [k, v] of [
      ["questions asked", q.asked],
      ["notes cited", q.cited.size],
      ["writes sent", q.writes],
      ["applied", q.written.size],
      ["refused", q.refused.length],
    ] as const) dl.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: String(v) }));
    const colour = document.createElement("p");
    colour.className = "muted";
    colour.textContent = `Colour: ${b.by === "peer" ? "the peer a vault runs on" : "each vault its own"}.`;
    this.hud.replaceChildren(h, pulse, how, dl, colour);
  }

  /** The selected vault's panel: who owns it, where it runs, and its notes (cited ones marked). */
  private renderBrainInspect(i: number): void {
    const b = this.brain!;
    const id = this.state!.agents[i];
    const v = b.vaultInfo(i);
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    const body = document.createDocumentFragment();
    body.append(el("p", "what-it-is", `a vault${v?.owner ? ` · ${v.owner}` : ""}${v?.peer ? ` · on ${v.peer}` : ""}`));
    const ol = el("ol", "swarm-decisions");
    for (const n of b.notesOf(i)) if (n.shown) ol.append(el("li", n.cited ? "took" : "passed", `${n.title ?? n.id}${n.cited ? " · cited" : ""}`));
    if (!ol.children.length) ol.append(el("li", "muted", "No notes known."));
    body.append(el("p", "muted", `${id}'s notes:`), ol);
    this.inspectBody.replaceChildren(body);
  }

  /** Follow the next post to come in after the playhead. */
  followNext(): void {
    const h = this.followHooks;
    const st = this.state;
    if (!h || !st) return;
    if (st.hint.follow === "agent") {
      const a = pickAgent(h.events(), st.agents, st.hint, h.time(), this.selected >= 0 ? st.agents[this.selected] : null, this.following?.agent ? st.agents[this.following.agent.i] : null);
      if (a) this.followAgent(a);
      return;
    }
    const item = nextItem(h.events(), st.hint, new Set(st.agents), h.time());
    if (item) this.followItem(item);
  }

  /** Hold the run and play one post's story, slowly, with captions. */
  followItem(item: string, fromPartner = false): void {
    if (!fromPartner) this.partner?.followItem(item, true);
    const h = this.followHooks;
    const st = this.state;
    if (!h || !st || !this.canFollow) return;
    const s = story(h.events(), st.hint, new Set(st.agents), item);
    if (!s) return;
    const wasPlaying = this.following ? this.following.wasPlaying : h.pause();
    this.clearFollowLabels();
    const involved = new Set(s.to.map((a) => st.index.get(a)!).filter((i) => i !== undefined));
    this.following = { story: s, start: performance.now(), beat: -1, wasPlaying, involved, labels: [] };
    this.cameraHome ??= { position: this.camera.position.clone(), target: this.controls.target.clone() };
    this.cameraGoal = this.frameStory(involved);
    this.captionText.textContent = "";
    this.captionRows.replaceChildren();
    this.caption.hidden = false;
  }

  /** Follow one agent: select it, ease the camera to it and hold, light its traffic, caption it live. The run plays on. */
  followAgent(id: string): void {
    const h = this.followHooks;
    const st = this.state;
    const i = st?.index.get(id);
    if (!h || !st || i === undefined || !this.canFollow) return;
    this.clearFollowLabels();
    this.following = { story: { item: id, key: null, from: "", t: 0, to: [id], decisions: [] }, agent: { i, answers: agentAnswers(h.events(), st.hint, id) }, start: performance.now(), beat: -1, wasPlaying: false, involved: new Set([i]), labels: [] };
    if (i !== this.selected) this.select(i);
    this.cameraHome ??= { position: this.camera.position.clone(), target: this.controls.target.clone() };
    this.cameraGoal = this.frameStory(this.following.involved);
    this.captionRows.replaceChildren();
    this.caption.hidden = false;
    this.updateAgentCaption();
    this.onFollow?.(id);
  }

  /** Told when following an agent starts or switches (its id) and when it ends (null). */
  onFollow: ((id: string | null) => void) | null = null;

  private updateAgentCaption(): void {
    const f = this.following?.agent;
    if (!f || !this.state || !this.followHooks) return;
    this.captionText.textContent = agentCaption(this.state.agents[f.i], f.answers, this.followHooks.time(), this.sampled, this.state.hint);
  }

  endFollow(fromPartner = false): void {
    if (!fromPartner) this.partner?.endFollow(true);
    const f = this.following;
    if (!f) return;
    this.clearFollowLabels();
    this.following = null;
    this.caption.hidden = true;
    this.cameraGoal = this.cameraHome;
    this.cameraHome = null;
    if (f.agent) this.onFollow?.(null);
    else this.followHooks?.resume(f.wasPlaying);
  }

  /** How far back the camera must sit for a sphere of this radius to fit the pane, whichever of its sides is narrower. */
  private distanceFor(radius: number): number {
    const v = THREE.MathUtils.degToRad(this.camera.fov);
    const h = 2 * Math.atan(Math.tan(v / 2) * this.camera.aspect);
    return radius / Math.sin(Math.min(v, h) / 2);
  }

  /**
   * A view of the hub and a story's programs: from the side the camera is on
   * now, as near as fits them all (never further out than the resting view),
   * and aimed a little low so they sit above the caption.
   */
  private frameStory(involved: Set<number>): CameraGoal {
    const pts = [new THREE.Vector3(), ...[...involved].map((i) => this.pos[i])];
    const sphere = new THREE.Box3().setFromPoints(pts).getBoundingSphere(new THREE.Sphere());
    const dist = Math.max(RADIUS * 0.9, Math.min(this.distanceFor(RADIUS * 1.15), this.distanceFor(sphere.radius * 1.2 + 3)));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const target = sphere.center.clone().addScaledVector(up, -0.3 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    return { position: target.clone().add(dir.multiplyScalar(dist)), target };
  }

  private easeCamera(): void {
    const g = this.cameraGoal;
    if (!g) return;
    if (this.reducedMotion.matches) {
      this.camera.position.copy(g.position);
      this.controls.target.copy(g.target);
    } else {
      this.camera.position.lerp(g.position, CAMERA_EASE);
      this.controls.target.lerp(g.target, CAMERA_EASE);
    }
    if (this.camera.position.distanceTo(g.position) < 0.05 && this.controls.target.distanceTo(g.target) < 0.05) this.cameraGoal = null;
  }

  private clearFollowLabels(): void {
    for (const l of this.following?.labels ?? []) l.obj.removeFromParent();
    if (this.following) this.following.labels = [];
  }

  /** A program's ring while its post is followed: cyan deciding, then green for a take, grey for a pass. */
  private ringFor(f: Following, i: number): string {
    if (f.beat < 3) return SELECTED_COLOR;
    const d = f.story.decisions.find((x) => this.state!.index.get(x.agent) === i);
    return !d ? SELECTED_COLOR : d.took ? TOOK_COLOR : "#6b7280";
  }

  private stepFollow(now: number): void {
    const f = this.following!;
    const st = this.state!;
    const s = f.story;
    const el = now - f.start;
    const beats = [BEAT.arrive, BEAT.send, BEAT.decide, BEAT.reveal, BEAT.end];
    let beat = 0;
    while (beat + 1 < beats.length && el >= beats[beat + 1]) beat++;
    if (beat === f.beat) return;
    f.beat = beat;
    const start = this.clock;
    const color = this.c3(s.key);
    const motion = !this.reducedMotion.matches;
    const n = s.to.length;
    const took = s.decisions.filter((d) => d.took);
    const passed = s.decisions.filter((d) => !d.took);
    const hub = st.hint.hub;
    const said = (text: string) => {
      this.captionText.textContent = text;
      if (beat < 3) this.captionRows.replaceChildren();
    };
    switch (beat) {
      case 0:
        said(`${s.item} · ${s.key ?? ""} comes in from ${s.from}.`);
        if (motion) this.particles.spawn({ from: SOURCE_AT, start, duration: BEAT.send, color, size: 2.4, followed: true });
        break;
      case 1: {
        const names = n <= 6 ? `: ${s.to.join(", ")}` : "";
        const whom = n === st.agents.length ? `all ${n} programs` : `${n} of ${st.agents.length} programs${names}`;
        said(n ? `${hub} sends it to ${whom}.` : `${hub} sends it to no program.`);
        this.hubFlash = now;
        if (motion) for (const i of f.involved) this.particles.spawn({ toAgent: i, start, duration: BEAT.decide - BEAT.send, color, size: 1.8, followed: true });
        break;
      }
      case 2: {
        said(n === 1 ? "It decides." : `Each of the ${n} decides on its own.`);
        // Label some that took it and some that passed; spare places go to whichever has more, then to any not answered yet.
        const max = FOLLOW_TOOK + FOLLOW_PASSED;
        const t = took.slice(0, Math.max(FOLLOW_TOOK, max - Math.min(FOLLOW_PASSED, passed.length)));
        const p = passed.slice(0, max - Math.min(t.length, max));
        const shown = [...new Set([...t, ...p].map((d) => d.agent).concat(s.to))].slice(0, max);
        for (const a of shown) {
          const i = st.index.get(a);
          if (i === undefined) continue;
          const tag = document.createElement("div");
          tag.className = "label swarm-decision";
          tag.textContent = `${a} · deciding…`;
          const obj = new CSS2DObject(tag);
          this.group.add(obj);
          f.labels.push({ i, obj, el: tag });
        }
        break;
      }
      case 3: {
        // A short tag on each program (a cluster's tags would hide each other's numbers); the numbers go in the caption's table.
        const rows: HTMLTableRowElement[] = [];
        for (const l of f.labels) {
          const d = s.decisions.find((x) => st.index.get(x.agent) === l.i);
          const a = st.agents[l.i];
          const verdict = !d ? "no answer yet" : d.took ? "took" : "passed";
          l.el.classList.toggle("took", !!d?.took);
          l.el.classList.toggle("passed", d ? !d.took : false);
          l.el.textContent = `${a} · ${verdict}`;
          const tr = document.createElement("tr");
          tr.className = d?.took ? "took" : "passed";
          for (const text of [a, verdict, d?.numbers.map(([k, v]) => `${k} ${v}`).join(" · ") ?? ""]) tr.append(Object.assign(document.createElement("td"), { textContent: text }));
          rows.push(tr);
        }
        this.captionRows.replaceChildren(...rows);
        if (motion)
          for (const d of s.decisions) {
            const i = st.index.get(d.agent);
            if (i === undefined) continue;
            if (d.took) this.particles.spawn({ fromAgent: i, start, duration: 1700, color: color.clone().multiplyScalar(1.3), arc: 6, size: 2, followed: true });
            else this.particles.spawn({ fromAgent: i, to: this.pos[i].clone().multiplyScalar(1.15), start, duration: 900, color: PASS_COLOR, size: 1.2, followed: true });
          }
        const waiting = n - s.decisions.length;
        const parts = [
          took.length && `${took.length === n ? (n === 1 ? "It took it" : `All ${n} took it`) : `${took.length} took it`}, each a note back to ${hub}`,
          passed.length && `${passed.length === n ? (n === 1 ? "It passed" : `all ${n} passed`) : `${passed.length} passed`}`,
          waiting > 0 && `${waiting} had not answered yet`,
        ].filter(Boolean) as string[];
        const more = n > f.labels.length ? ` (${f.labels.length} of them shown)` : "";
        said(`${parts.join("; ")}.${more}`.replace(/^./, (c) => c.toUpperCase()));
        break;
      }
      case 4:
        this.endFollow();
        break;
    }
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

  /** The recorded traffic is one agent in this many (a static scenario of a big fleet). */
  sampled = 1;

  /** Told of each selection made here (a click, or the close button), by neuron id; null: none. */
  onSelect: ((id: string | null) => void) | null = null;

  /** Select a program by its neuron id, as another view names it (not told back to onSelect). */
  selectId(id: string | null): void {
    const i = id === null ? -1 : (this.state?.index.get(id) ?? -1);
    if (i !== this.selected) this.select(i, false);
  }

  /** Select a program by index (-1: none). */
  select(i: number, tell = true): void {
    if (tell) this.onSelect?.(i >= 0 && this.state ? this.state.agents[i] : null);
    this.selected = i;
    // While following an agent, picking another one (here or in the view) switches the follow.
    if (i >= 0 && this.state && this.following?.agent && this.following.agent.i !== i) this.followAgent(this.state.agents[i]);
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
    // While following an agent the caption says what it is doing; the inspector would cover the picture.
    this.inspect.hidden = !!this.following?.agent;
    if (!this.inspect.hidden) this.renderInspect();
  }

  private renderInspect(): void {
    const st = this.state;
    const i = this.selected;
    if (!st || i < 0) return;
    const id = st.agents[i];
    if (this.brain) return this.renderBrainInspect(i);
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
      if (d.item) {
        li.dataset.item = d.item;
        li.title = `Follow ${d.item}`;
      }
      const what = el("span", "what", `${d.item ?? "?"} ${d.key ?? ""}`);
      what.style.setProperty("--c", this.colorOf(d.key));
      li.append(el("span", "t", `${d.t} ms`), what, el("b", "", d.took ? "took" : "passed"));
      if (d.numbers.length) li.append(el("span", "nums", d.numbers.map(([k, v]) => `${k} ${v}`).join(" · ")));
      ol.append(li);
    }
    if (!st.recent[i].length) ol.append(el("li", "muted", this.sampled > 1 && !st.shown[i] && !st.passed[i] ? `Nothing recorded: the trace holds one program in ${this.sampled}.` : "Nothing yet."));
    body.append(ol);
    this.inspectBody.replaceChildren(body);
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.state && this.touchedAt < this.shownAt && !this.following) this.fit();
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
