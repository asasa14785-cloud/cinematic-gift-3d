import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { acceleratedRaycast, computeBoundsTree } from "three-mesh-bvh";
import { boardCanvas, bannerCanvas, canvasTexture, generativePainting, labelCanvas, screenCanvas } from "./art";
import { createSky, SUN_DIR } from "./sky";

(THREE.Mesh.prototype as any).raycast = acceleratedRaycast;
(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree;

export interface Config {
  guestName: string;
  intro: { bannerLine1: string; bannerLine2: string; bannerColor: string; bannerBackground: string; heroSubtitle: string };
  museum: { title: string };
  paintings: { src: string; title: string; artist?: string; text?: string }[];
  cassette: { title: string; audio: string; text: string; label: string };
  cinema: { title: string; video: string; caption: string };
  boards: { title: string; lines: string[] }[];
}

export type Phase = "loading" | "ready" | "intro" | "explore" | "sitting";

export interface Hooks {
  onProgress(p: number, label: string): void;
  onPhase(p: Phase): void;
  onPrompt(t: string | null): void;
  onCard(c: { title: string; artist?: string; text?: string } | null): void;
  onSubtitle(t: string | null): void;
  onPlace(t: string): void;
}

const S = 0.3; // museum model units -> meters
const mw = (x: number, y: number, z: number) => new THREE.Vector3(x * S, (y + 16.3) * S, (z + 500) * S);
const asset = (p: string) => new URL(p, document.baseURI).href;
const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);

// where the guest looks through the window at the start (model units)
const START = { x: -10.5, z: -444, yawDeg: -90 }; // looking +x (east)
const PLINTH = { x: -12.7, z: -522.75 };
// five large paintings along the long curved wall behind the guest at the start (ground floor, south wing)
const HANG_SLOTS: { x: number; z: number; ang: number; lvl: 0 | 1 }[] = [-481, -466, -451, -436, -421].map((z) => ({ x: -8, z, ang: 180, lvl: 0 as const }));

// intro flight
const FLIGHT = 18.5; // seconds of the flight
const FLIGHT_GAP = 16; // seconds of pause between flights while exploring
const K0 = 0.08; // path parameter at the start of the flight
const BANNER_L = 16;
const BANNER_H = BANNER_L / 5.69;

type RigLight = { l: THREE.Light; base: number };

export class Experience {
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(62, 1, 0.05, 1500);
  private last = 0;
  private raycaster = new THREE.Raycaster();
  private colliders: THREE.Mesh[] = [];
  private cfg!: Config;
  private raf = 0;
  private disposed = false;
  private maxAniso = 8;

  phase: Phase = "loading";
  private pos = new THREE.Vector3();
  private vy = 0;
  private yaw = 0;
  private pitch = 0;
  private cYaw = 0; // smoothed camera angles (comfortable look)
  private cPitch = 0;
  private eyeY = 0;
  private vel = new THREE.Vector2();
  private keys = new Set<string>();
  private joy = { x: 0, y: 0 };
  private touchLook: { id: number; x: number; y: number } | null = null;
  private touchMove: { id: number; x: number; y: number } | null = null;
  private dragging = false;
  private eye = 1.62;

  // lighting
  private rig: RigLight[] = [];
  private envBase = 0.2;
  private amb = 1;
  private sky!: THREE.Mesh;
  private skyMat!: THREE.ShaderMaterial;
  private glowTexture!: THREE.CanvasTexture;

  // intro / plane
  private introT = 0;
  private flightClock = 0;
  private introYaw = 0;
  private plane = new THREE.Group();
  private planeInner = new THREE.Group();
  private prop = new THREE.Group();
  private banner!: THREE.Mesh;
  private bannerBase!: Float32Array;
  private rope!: THREE.LineSegments;
  private pathPts: THREE.Vector3[] = [];
  private pathDs = 0.4;
  private pathS0 = 0;
  private pathS1 = 0;
  private planeLights: { tipL: THREE.Sprite; tipR: THREE.Sprite; tail: THREE.Sprite; strobe: THREE.Sprite; cabin: THREE.PointLight; wing: THREE.Group } | null = null;
  private lastHeading = 0;

  // frames
  private paintMeshes: THREE.Mesh[] = [];
  // walkman
  private walkRoot = new THREE.Group();
  private tape = new THREE.Group();
  private tapeFrom = new THREE.Vector3();
  private tapeTo = new THREE.Vector3();
  private tapeYaw = 0;
  private tapeState: "idle" | "inserting" | "playing" = "idle";
  private tapeAnim = 0;
  private audio?: HTMLAudioElement;
  private walkGlow!: THREE.PointLight;
  private walkWorld = new THREE.Vector3();
  // cinema
  private cinRoot = new THREE.Group();
  private cinModel!: THREE.Group;
  private door!: THREE.Mesh;
  private doorOpen = 0;
  private video!: HTMLVideoElement;
  private videoTex!: THREE.VideoTexture;
  private screenMesh!: THREE.Mesh;
  private posterTex!: THREE.CanvasTexture;
  private cinLight!: THREE.PointLight;
  private screenGlow!: THREE.PointLight;
  private screenSpot!: THREE.SpotLight;
  private screenCol = new THREE.Color(0.4, 0.45, 0.6);
  private screenLum = 0.4;
  private colorCanvas = document.createElement("canvas");
  private seats: THREE.Vector3[] = []; // local to cinModel (eye positions)
  private sitTarget = new THREE.Vector3();
  private sitYaw = 0;
  private cinFloorY = 0;
  private lastPrompt: string | null | undefined = undefined;
  private lastCard = "";
  private frameCount = 0;
  private subtitleSpans: string[] = [];

  // cinema local geometry (model units)
  private readonly DOOR_X = -67.7;
  private readonly BACK_Z = -32.25;

  constructor(
    private container: HTMLElement,
    private hooks: Hooks,
  ) {}

  /* ------------------------------------------------------------ init */
  async init() {
    const h = this.hooks;
    const w = this.container.clientWidth || window.innerWidth;
    const hh = this.container.clientHeight || window.innerHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(w, hh);
    // neutral tone mapping keeps paintings and wood natural (no harsh contrast / over-saturation)
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none;outline:none";
    this.container.appendChild(this.renderer.domElement);
    this.maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.camera.aspect = w / hh;
    this.camera.updateProjectionMatrix();
    this.camera.rotation.order = "YXZ";
    this.glowTexture = this.makeGlowTexture();

    this.buildEnvironment();
    window.addEventListener("resize", this.onResize);
    this.bindInput();

    h.onProgress(0.02, "تحميل الإعدادات");
    this.cfg = await fetch(asset("config.json") + "?t=" + Date.now())
      .then((r) => r.json())
      .catch(() => {
        throw new Error("config.json missing");
      });
    const q = new URLSearchParams(location.search).get("name");
    if (q) this.cfg.guestName = q;

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const names = ["museum", "boards", "walkman", "plane", "cinema"] as const;
    const prog: Record<string, number> = {};
    const labels: Record<string, string> = { museum: "المبنى", boards: "السبورات", walkman: "الكاسيت", plane: "الطائرة", cinema: "السينما" };
    const gl = await Promise.all(
      names.map((n) =>
        loader.loadAsync(asset(`models/${n}.glb`), (e) => {
          prog[n] = e.total ? e.loaded / e.total : 0;
          const avg = Object.values(prog).reduce((a, b) => a + b, 0) / names.length;
          h.onProgress(0.05 + avg * 0.75, "تحميل " + labels[n]);
        }),
      ),
    );
    const [museum, boards, walkman, plane, cinema] = gl;

    h.onProgress(0.82, "بناء المتحف");
    this.buildMuseum(museum.scene);
    this.buildCinema(cinema.scene);
    this.buildWalkman(walkman.scene);
    this.buildBoards(boards.scene);
    this.buildPlane(plane.scene);

    h.onProgress(0.9, "تعليق اللوحات وضبط الإضاءة");
    await this.buildPaintings();

    this.scene.updateMatrixWorld(true);
    this.colliders.forEach((m) => this.refreshBox(m));
    // starting point
    const sp = mw(START.x, 0, START.z);
    this.pos.set(sp.x, this.groundAt(sp.x, 1.5, sp.z) ?? 0, sp.z);
    this.yaw = this.pitch = 0;
    this.yaw = THREE.MathUtils.degToRad(START.yawDeg);
    this.snapCamera();
    this.setPhase("ready");
    h.onProgress(1, "جاهز");
    this.last = performance.now();
    this.loop();
    (window as any).__exp = this;
    (window as any).__THREE = THREE;
  }

  /* ----------------------------------------------------- environment */
  private makeGlowTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,1)");
    gr.addColorStop(0.22, "rgba(255,255,255,0.55)");
    gr.addColorStop(0.6, "rgba(255,255,255,0.12)");
    gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private glow(color: number, size: number, opacity = 1) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTexture, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity }));
    s.scale.setScalar(size);
    return s;
  }

  private addRig<T extends THREE.Light>(l: T): T {
    this.rig.push({ l, base: l.intensity });
    this.scene.add(l);
    return l;
  }

  private buildEnvironment() {
    // sunset sky dome (also used as the image-based light, warm and soft)
    const sky = createSky();
    this.sky = sky.mesh;
    this.skyMat = sky.mat;
    this.scene.add(this.sky);
    const pm = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.add(createSky().mesh);
    this.scene.environment = pm.fromScene(envScene, 0, 1, 2000).texture;
    this.scene.environmentIntensity = this.envBase;
    pm.dispose();

    this.scene.fog = new THREE.Fog(0xc98660, 70, 480);

    // soft dusk ambience + low warm sun (rig lights are dimmed inside the cinema)
    this.addRig(new THREE.HemisphereLight(0xe6dff0, 0xd2bda4, 1.6));
    const sun = this.addRig(new THREE.DirectionalLight(0xffb77a, 0.95));
    sun.position.copy(SUN_DIR).multiplyScalar(120);

    // ground: calm, low-contrast grass (no harsh noise that shimmers while walking)
    const gc = document.createElement("canvas");
    gc.width = gc.height = 256;
    const g = gc.getContext("2d")!;
    g.fillStyle = "#6c7a45";
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1400; i++) {
      g.fillStyle = `rgba(${80 + Math.random() * 40},${100 + Math.random() * 40},${50 + Math.random() * 30},0.10)`;
      g.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
    }
    const gt = canvasTexture(gc);
    gt.wrapS = gt.wrapT = THREE.RepeatWrapping;
    gt.repeat.set(80, 80);
    gt.anisotropy = this.maxAniso;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(700, 48), new THREE.MeshStandardMaterial({ map: gt, roughness: 1, color: 0xc4c29c, emissive: 0x2a351a }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.05;
    this.scene.add(ground);
    // trees
    const trunk = new THREE.CylinderGeometry(0.15, 0.22, 2, 6);
    const crown = new THREE.ConeGeometry(1.6, 5, 7);
    const tm = new THREE.InstancedMesh(trunk, new THREE.MeshStandardMaterial({ color: 0x5a4030 }), 70);
    const cm = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: 0x3a6444, roughness: 0.95 }), 70);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = 38 + Math.random() * 90;
      const x = Math.cos(a) * rr * 1.1 + 5;
      const z = Math.sin(a) * rr * 1.5 + 5;
      if ((Math.abs(x) < 34 && z > -46 && z < 70) || (x > 4 && x < 50 && z > -40 && z < 75)) {
        m4.makeScale(0, 0, 0);
        tm.setMatrixAt(i, m4);
        cm.setMatrixAt(i, m4);
        continue;
      }
      m4.makeTranslation(x, 1, z);
      tm.setMatrixAt(i, m4);
      const s = 0.8 + Math.random() * 0.9;
      m4.compose(new THREE.Vector3(x, 4 * s, z), new THREE.Quaternion(), new THREE.Vector3(s, s, s));
      cm.setMatrixAt(i, m4);
    }
    this.scene.add(tm, cm);
  }

  /* ---------------------------------------------------------- museum */
  private addCollider(m: THREE.Mesh) {
    const geo = m.geometry as any;
    if (!geo.boundsTree) geo.computeBoundsTree();
    this.colliders.push(m);
  }

  private refreshBox(m: THREE.Mesh) {
    m.updateMatrixWorld(true);
    m.userData.box = new THREE.Box3().setFromObject(m);
  }

  private buildMuseum(root: THREE.Group) {
    root.scale.setScalar(S);
    root.position.set(0, 16.3 * S, 500 * S);
    root.updateMatrixWorld(true);
    const wall = new THREE.Color(0xe6dccb);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mm) => {
        const sm = mm as THREE.MeshStandardMaterial;
        mm.side = THREE.DoubleSide;
        if (sm.isMeshStandardMaterial) {
          sm.envMapIntensity = 0.5;
          // matte, calm surfaces: no mirror-like glare on the floor, no dazzling pure white walls
          sm.roughness = Math.max(sm.roughness, 0.62);
          sm.metalness = Math.min(sm.metalness, 0.1);
          if (!sm.transparent) {
            const hsl = { h: 0, s: 0, l: 0 };
            sm.color.getHSL(hsl);
            if (hsl.l > 0.72 && hsl.s < 0.25) sm.color.copy(wall).multiplyScalar(0.9);
          }
          if (sm.map) {
            sm.map.anisotropy = this.maxAniso;
          }
        }
      });
      this.addCollider(m);
    });
    this.removeStatue(root);
    this.scene.add(root);
  }

  /** remove the green statue that stood on the plinth (the cassette player replaces it) */
  private removeStatue(root: THREE.Object3D) {
    const c = mw(PLINTH.x, 0, PLINTH.z);
    const topY = (-11.4 + 16.3) * S - 0.02;
    const a = new THREE.Vector3();
    const inside = (v: THREE.Vector3) => Math.abs(v.x - c.x) < 0.9 && Math.abs(v.z - c.z) < 0.9 && v.y > topY && v.y < topY + 2.2;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry.index) return;
      const pos = m.geometry.attributes.position;
      const idx = m.geometry.index;
      const keep: number[] = [];
      let removed = 0;
      for (let t = 0; t < idx.count; t += 3) {
        let all = true;
        for (let k = 0; k < 3; k++) {
          a.fromBufferAttribute(pos, idx.getX(t + k)).applyMatrix4(m.matrixWorld);
          if (!inside(a)) {
            all = false;
            break;
          }
        }
        if (all) removed++;
        else keep.push(idx.getX(t), idx.getX(t + 1), idx.getX(t + 2));
      }
      if (removed) {
        m.geometry.setIndex(keep);
        (m.geometry as any).disposeBoundsTree?.();
        (m.geometry as any).computeBoundsTree();
      }
    });
  }

  /* ------------------------------------------------------- collision */
  private cast(origin: THREE.Vector3, dir: THREE.Vector3, far: number, objs: THREE.Object3D[] = this.colliders) {
    this.raycaster.set(origin, dir);
    this.raycaster.near = 0;
    this.raycaster.far = far;
    (this.raycaster as any).firstHitOnly = true;
    const hits = this.raycaster.intersectObjects(objs, false);
    return hits.length ? hits[0] : null;
  }

  private groundAt(x: number, fromY: number, z: number, far = 6) {
    const hit = this.cast(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0), far);
    return hit ? hit.point.y : null;
  }

  // capsule vs. static triangles (three-mesh-bvh), same approach as the official character-movement example
  private tmpSeg = new THREE.Line3();
  private tmpBox = new THREE.Box3();
  private capBox = new THREE.Box3();
  private tmpInv = new THREE.Matrix4();
  private tmpTri = new THREE.Vector3();
  private tmpCap = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();

  /** slides the player's capsule (radius 0.3, steps up to 0.4m are ignored) by (dx,dz) and resolves collisions */
  private moveCapsule(dx: number, dz: number) {
    const R = 0.3;
    const start = new THREE.Vector3(this.pos.x + dx, this.pos.y + 0.4 + R, this.pos.z + dz);
    const end = new THREE.Vector3(this.pos.x + dx, this.pos.y + 1.55, this.pos.z + dz);
    for (let it = 0; it < 3; it++) {
      let pushed = false;
      this.capBox.makeEmpty();
      this.capBox.expandByPoint(start).expandByPoint(end);
      this.capBox.min.addScalar(-R - 0.02);
      this.capBox.max.addScalar(R + 0.02);
      for (const c of this.colliders) {
        if (!c.visible) continue;
        const wb = c.userData.box as THREE.Box3 | undefined;
        if (wb && !wb.intersectsBox(this.capBox)) continue;
        const bvh = (c.geometry as any).boundsTree;
        if (!bvh) continue;
        this.tmpInv.copy(c.matrixWorld).invert();
        const scale = c.matrixWorld.getMaxScaleOnAxis();
        const rl = R / scale;
        const seg = this.tmpSeg;
        seg.start.copy(start).applyMatrix4(this.tmpInv);
        seg.end.copy(end).applyMatrix4(this.tmpInv);
        this.tmpBox.makeEmpty();
        this.tmpBox.expandByPoint(seg.start).expandByPoint(seg.end);
        this.tmpBox.min.addScalar(-rl);
        this.tmpBox.max.addScalar(rl);
        let hit = false;
        bvh.shapecast({
          intersectsBounds: (b: THREE.Box3) => b.intersectsBox(this.tmpBox),
          intersectsTriangle: (tri: any) => {
            const dist = tri.closestPointToSegment(seg, this.tmpTri, this.tmpCap);
            if (dist < rl) {
              const depth = rl - dist;
              this.tmpDir.copy(this.tmpCap).sub(this.tmpTri);
              if (this.tmpDir.lengthSq() < 1e-12) tri.getNormal(this.tmpDir);
              this.tmpDir.normalize();
              // keep the push horizontal: never lift the player on walls
              seg.start.addScaledVector(this.tmpDir, depth);
              seg.end.addScaledVector(this.tmpDir, depth);
              hit = true;
            }
            return false;
          },
        });
        if (hit) {
          seg.start.applyMatrix4(c.matrixWorld);
          seg.end.applyMatrix4(c.matrixWorld);
          // convert the push back to world space (x/z only)
          start.x = seg.start.x;
          start.z = seg.start.z;
          end.x = seg.end.x;
          end.z = seg.end.z;
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    // never allow more than a little correction per frame (prevents teleporting through thin walls)
    const nx = start.x,
      nz = start.z;
    const cx = nx - this.pos.x,
      cz = nz - this.pos.z;
    const l = Math.hypot(cx, cz);
    const max = Math.hypot(dx, dz) + 0.05;
    if (l > max) {
      this.pos.x += (cx / l) * max;
      this.pos.z += (cz / l) * max;
    } else {
      this.pos.x = nx;
      this.pos.z = nz;
    }
  }

  /* --------------------------------------------------------- frames */
  private async buildPaintings() {
    const loader = new THREE.TextureLoader();
    const items = this.cfg.paintings.slice(0, 5);
    const texs = await Promise.all(
      items.map(
        (p, i) =>
          new Promise<{ tex: THREE.Texture; aspect: number }>((res) => {
            const fallback = () => {
              const c = generativePainting(i);
              res({ tex: canvasTexture(c), aspect: c.width / c.height });
            };
            if (!p.src) return fallback();
            loader.load(
              asset(p.src),
              (t) => {
                t.colorSpace = THREE.SRGBColorSpace;
                t.anisotropy = this.maxAniso;
                const im = t.image as HTMLImageElement;
                res({ tex: t, aspect: im.width / im.height });
              },
              undefined,
              fallback,
            );
          }),
      ),
    );
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xb8924a, metalness: 0.55, roughness: 0.5 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x15100c, metalness: 0.1, roughness: 0.7 });
    const passeMat = new THREE.MeshStandardMaterial({ color: 0xeee8dc, roughness: 0.95 });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.45, metalness: 0.6 });
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xffe7b8, toneMapped: false });
    items.forEach((p, i) => {
      const slot = HANG_SLOTS[i % HANG_SLOTS.length];
      const o = mw(slot.x, 0, slot.z);
      const floorY = this.groundAt(o.x, slot.lvl ? 7.2 : 2.6, o.z) ?? (slot.lvl ? 4.8 : 0);
      o.y = floorY + 1.62;
      const a = THREE.MathUtils.degToRad(slot.ang);
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const hit = this.cast(o, dir, 60);
      if (!hit) {
        console.warn("no wall for painting", i);
        return;
      }
      const n = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld);
      n.y = 0;
      n.normalize();
      if (n.dot(dir) > 0) n.negate();
      const { tex, aspect } = texs[i];
      const H = 1.9;
      const W = THREE.MathUtils.clamp(H * aspect, 1.4, 2.7);
      const g = new THREE.Group();
      const fw = 0.075;
      const mkBox = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
        b.position.set(x, y, z);
        g.add(b);
      };
      const OW = W + 0.16,
        OH = H + 0.16;
      mkBox(OW + fw * 2, fw, 0.08, 0, OH / 2 + fw / 2, 0.02, goldMat);
      mkBox(OW + fw * 2, fw, 0.08, 0, -OH / 2 - fw / 2, 0.02, goldMat);
      mkBox(fw, OH, 0.08, -OW / 2 - fw / 2, 0, 0.02, goldMat);
      mkBox(fw, OH, 0.08, OW / 2 + fw / 2, 0, 0.02, goldMat);
      mkBox(OW + 0.02, OH + 0.02, 0.03, 0, 0, -0.01, darkMat);
      const pm = new THREE.Mesh(new THREE.PlaneGeometry(OW, OH), passeMat);
      pm.position.z = 0.012;
      g.add(pm);
      const art = new THREE.Mesh(
        new THREE.PlaneGeometry(W, H),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.07 }),
      );
      art.position.z = 0.02;
      art.userData.card = { title: p.title, artist: p.artist, text: p.text };
      g.add(art);
      this.paintMeshes.push(art);
      const plaque = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.155), new THREE.MeshBasicMaterial({ map: canvasTexture(labelCanvas(p.title, `${i + 1} / ${items.length}`)) }));
      plaque.position.set(0, -OH / 2 - fw - 0.2, 0.01);
      g.add(plaque);
      g.position.copy(hit.point).addScaledVector(n, 0.05);
      g.lookAt(g.position.clone().add(n));
      this.scene.add(g);

      // museum picture light: ceiling-mounted track spot with a visible lens, warm 3000K
      const center = g.position.clone();
      center.y = o.y;
      const upHit = this.cast(new THREE.Vector3(center.x, center.y + 0.5, center.z).addScaledVector(n, 1.7), new THREE.Vector3(0, 1, 0), 6);
      const ceilY = upHit ? upHit.point.y : floorY + 4.0;
      const sp = new THREE.Vector3(center.x, ceilY - 0.45, center.z).addScaledVector(n, 1.7);
      const spot = this.addRig(new THREE.SpotLight(0xffd7a0, 13, 0, 0.58, 0.85, 2));
      spot.position.copy(sp);
      spot.target.position.copy(center);
      this.scene.add(spot.target);
      const toT = center.clone().sub(sp).normalize();
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.085, 0.22, 16), blackMat);
      head.position.copy(sp);
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), toT);
      this.scene.add(head);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.058, 16), lensMat);
      lens.position.copy(sp).addScaledVector(toT, 0.112);
      lens.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), toT);
      this.scene.add(lens);
      const halo = this.glow(0xffd9a0, 0.55, 0.7);
      halo.position.copy(sp).addScaledVector(toT, 0.16);
      this.scene.add(halo);
      const rodLen = ceilY - sp.y;
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, rodLen, 6), blackMat);
      rod.position.set(sp.x, sp.y + rodLen / 2, sp.z);
      this.scene.add(rod);
    });
  }

  /* --------------------------------------------------------- boards */
  private buildBoards(root: THREE.Group) {
    root.updateMatrixWorld(true);
    const byName = (s: string) => {
      let r: THREE.Mesh | undefined;
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.name === s) r = o as THREE.Mesh;
      });
      return r;
    };
    const defs: string[][] = [
      ["WBoard_V3_White_Board_0", "WBoard_V3_Markers_White_Board_0"],
      ["WBoard_V1_White_Board_0", "WBoard_V1_Markers_White_Board_0"],
      [
        "WBoard_V2_White_Board_0",
        "WBoard_Eraser_White_Board_0",
        "WBoard_Marker_Blk_White_Board_0",
        "WBoard_Marker_Blu_White_Board_0",
        "WBoard_Marker_Holder_White_Board_0",
        "WBoard_Papers_White_Board_0",
      ],
    ];
    // ground floor, in the open hall: a gentle arc behind the cassette plinth, all facing the entrance / the plinth
    const pl = mw(PLINTH.x, 0, PLINTH.z);
    const angles = [-52, 0, 52];
    const R = 5.2;
    const spots = angles.map((deg) => {
      const a = THREE.MathUtils.degToRad(deg);
      return { x: pl.x + Math.sin(a) * R, z: pl.z - Math.cos(a) * R, ry: -a };
    });
    defs.forEach((names, bi) => {
      const meshes = names.map(byName).filter(Boolean) as THREE.Mesh[];
      if (!meshes.length) return;
      const inner = new THREE.Group();
      meshes.forEach((m) => inner.attach(m));
      inner.updateMatrixWorld(true);
      const box = new THREE.Box3();
      meshes.forEach((m) => box.expandByObject(m));
      const c = box.getCenter(new THREE.Vector3());
      // overlay writing on both faces of the main panel
      const info = this.cfg.boards[bi % this.cfg.boards.length];
      const panels = this.findPanels(meshes[0]);
      panels.forEach((pn) => {
        const can = boardCanvas(info.title, info.lines, 1024, Math.max(256, Math.round((1024 * pn.h) / pn.w)));
        const mm = new THREE.Mesh(
          new THREE.PlaneGeometry(pn.w * 0.94, pn.h * 0.92),
          new THREE.MeshStandardMaterial({ map: canvasTexture(can), roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
        );
        mm.position.copy(pn.center).addScaledVector(pn.n, 0.06);
        mm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), pn.n);
        inner.add(mm);
      });
      inner.position.set(-c.x, -box.min.y, -c.z);
      const outer = new THREE.Group();
      outer.add(inner);
      const p = spots[bi];
      const fy = this.groundAt(p.x, 2.6, p.z) ?? 0;
      outer.position.set(p.x, fy, p.z);
      outer.rotation.y = p.ry;
      outer.scale.setScalar(1.3);
      this.scene.add(outer);
      outer.updateMatrixWorld(true);
      meshes.forEach((m) => this.addCollider(m));
    });
    // one soft wide wash over the arc of boards
    const wash = this.addRig(new THREE.SpotLight(0xffe0b4, 26, 0, 0.9, 1, 2));
    const up = this.cast(new THREE.Vector3(pl.x, 2.5, pl.z - 8), new THREE.Vector3(0, 1, 0), 8);
    const cy = up ? up.point.y - 0.4 : 4.2;
    wash.position.set(pl.x, cy, pl.z - 2.5);
    wash.target.position.set(pl.x, 1.1, pl.z - 8);
    this.scene.add(wash.target);
  }

  /** largest vertical flat faces of a mesh in (model) world space */
  private findPanels(mesh: THREE.Mesh) {
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    const clusters = new Map<string, { area: number; n: THREE.Vector3; pts: THREE.Vector3[] }>();
    const a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3();
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3,
        i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1,
        i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
      const area = n.length() / 2;
      if (area < 1e-6) continue;
      n.normalize();
      if (Math.abs(n.y) > 0.25) continue;
      const d = n.dot(a);
      const key = [Math.round(n.x / 0.05), Math.round(n.z / 0.05), Math.round(d / 0.015)].join(",");
      let cl = clusters.get(key);
      if (!cl) clusters.set(key, (cl = { area: 0, n: n.clone(), pts: [] }));
      cl.area += area;
      cl.pts.push(a.clone(), b.clone(), c.clone());
    }
    const list = [...clusters.values()].sort((x, y) => y.area - x.area).filter((x) => x.area > 0.25);
    const out: { center: THREE.Vector3; n: THREE.Vector3; w: number; h: number }[] = [];
    for (const cl of list.slice(0, 2)) {
      const n = cl.n.clone();
      n.y = 0;
      n.normalize();
      const t = new THREE.Vector3(-n.z, 0, n.x);
      let tmin = 1e9,
        tmax = -1e9,
        ymin = 1e9,
        ymax = -1e9;
      const base = new THREE.Vector3();
      cl.pts.forEach((p) => {
        const tv = p.dot(t);
        tmin = Math.min(tmin, tv);
        tmax = Math.max(tmax, tv);
        ymin = Math.min(ymin, p.y);
        ymax = Math.max(ymax, p.y);
        base.add(p);
      });
      base.divideScalar(cl.pts.length);
      const center = base.clone();
      center.addScaledVector(t, (tmin + tmax) / 2 - base.dot(t));
      center.y = (ymin + ymax) / 2;
      out.push({ center, n, w: tmax - tmin, h: ymax - ymin });
    }
    return out;
  }

  /* -------------------------------------------------------- walkman */
  private buildWalkman(root: THREE.Group) {
    root.updateMatrixWorld(true);
    const body = new THREE.Group();
    const tapeParts: THREE.Mesh[] = [];
    const bodyParts: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.name.includes("low002") && !m.name.includes("Material004")) tapeParts.push(m);
      else bodyParts.push(m);
    });
    bodyParts.forEach((m) => body.attach(m));
    // tape pivot at its bbox center
    const tb = new THREE.Box3();
    tapeParts.forEach((m) => tb.expandByObject(m));
    const tc = tb.getCenter(new THREE.Vector3());
    // the cassette bay is rotated ~66° against the cassette's resting pose (measured on the model)
    this.tapeYaw = 1.152;
    const tapeInner = new THREE.Group();
    tapeParts.forEach((m) => tapeInner.attach(m));
    tapeInner.position.set(-tc.x, -tc.y, -tc.z);
    this.tape.add(tapeInner);
    this.tape.position.copy(tc);
    this.tapeFrom.copy(tc);
    // final seat of the cassette inside the deck's bay (walkman model coordinates)
    this.tapeTo.set(-0.16, 0.038, -0.0055);
    this.walkRoot.add(body, this.tape);
    // combined box center to origin
    const all = new THREE.Box3().setFromObject(this.walkRoot);
    const cc = all.getCenter(new THREE.Vector3());
    const holder = new THREE.Group();
    holder.add(this.walkRoot);
    this.walkRoot.position.set(-cc.x, -all.min.y, -cc.z);
    holder.scale.setScalar(1.8);
    const p = mw(PLINTH.x, 0, PLINTH.z);
    const top = (-11.4 + 16.3) * S;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.05, 0.71), new THREE.MeshStandardMaterial({ color: 0xd6d0c6, roughness: 0.7 }));
    cap.position.set(p.x, top - 0.025, p.z);
    this.scene.add(cap);
    holder.position.set(p.x, top + 0.005, p.z);
    holder.rotation.y = Math.PI * 0.5;
    this.scene.add(holder);
    holder.updateMatrixWorld(true);
    this.walkWorld.copy(holder.position).setY(top + 0.4);
    this.walkGlow = new THREE.PointLight(0xffb86b, 0, 3.5, 1.6);
    this.walkGlow.position.set(p.x, top + 0.6, p.z);
    this.scene.add(this.walkGlow);
    // gallery spot on the exhibit
    const up = this.cast(new THREE.Vector3(p.x, top + 1, p.z), new THREE.Vector3(0, 1, 0), 8);
    const cy = up ? up.point.y - 0.35 : 4.0;
    const spot = this.addRig(new THREE.SpotLight(0xffd9a6, 22, 0, 0.3, 0.8, 2));
    spot.position.set(p.x + 0.4, cy, p.z + 0.3);
    spot.target.position.set(p.x, top + 0.1, p.z);
    this.scene.add(spot.target);
    // tape label (on top of tape) - subtle sticker
    const lab = new THREE.Mesh(
      new THREE.PlaneGeometry(0.1, 0.035),
      new THREE.MeshBasicMaterial({ map: canvasTexture(labelCanvas(this.cfg.cassette.label, this.cfg.cassette.title, 400, 140)), transparent: true }),
    );
    lab.rotation.x = -Math.PI / 2;
    lab.position.set(0, tb.max.y - tc.y + 0.002, 0.03);
    this.tape.add(lab);
  }

  private startTape() {
    if (this.tapeState === "inserting") return;
    if (this.tapeState === "playing") {
      this.stopTape();
      return;
    }
    this.tapeState = "inserting";
    this.tapeAnim = 0;
    if (!this.audio) {
      this.audio = new Audio(asset(this.cfg.cassette.audio));
      this.audio.crossOrigin = "anonymous";
      this.audio.onended = () => this.stopTape(true);
    }
    // sentences for subtitles
    this.subtitleSpans = this.cfg.cassette.text.split(/(?<=[.!؟?،,])\s+/).filter(Boolean);
    this.audio.currentTime = 0;
    this.audio.play().catch(() => undefined);
    this.audio.pause(); // start after insertion, but keep the gesture-unlocked
  }

  private stopTape(_finished = false) {
    this.audio?.pause();
    this.tapeState = "idle";
    this.tape.position.copy(this.tapeFrom);
    this.tape.rotation.set(0, 0, 0);
    this.hooks.onSubtitle(null);
    this.walkGlow.intensity = 0;
  }

  private updateTape(dt: number) {
    if (this.tapeState === "inserting") {
      this.tapeAnim += dt / 2.8;
      const t = Math.min(1, this.tapeAnim);
      const hover = this.tapeTo.clone().add(new THREE.Vector3(0, 0.14, 0));
      const ease = (k: number) => k * k * (3 - 2 * k);
      if (t < 0.45) {
        const ke = ease(t / 0.45);
        this.tape.position.lerpVectors(this.tapeFrom, hover, ke).y += Math.sin(ke * Math.PI) * 0.04;
        this.tape.rotation.y = this.tapeYaw * ke;
      } else {
        const ke = ease((t - 0.45) / 0.55);
        this.tape.position.lerpVectors(hover, this.tapeTo, ke);
        this.tape.rotation.y = this.tapeYaw;
      }
      if (t >= 1) {
        this.tapeState = "playing";
        this.audio?.play().catch(() => undefined);
        this.walkGlow.intensity = 3;
      }
    } else if (this.tapeState === "playing" && this.audio && !this.audio.paused) {
      const pr = this.audio.duration ? this.audio.currentTime / this.audio.duration : 0;
      const n = this.subtitleSpans.length;
      if (n) this.hooks.onSubtitle(this.subtitleSpans[Math.min(n - 1, Math.floor(pr * n))]);
      this.walkGlow.intensity = 2.2 + Math.sin(performance.now() / 260) * 0.5;
    }
  }

  /* --------------------------------------------------------- cinema */
  private buildCinema(model: THREE.Group) {
    this.cinModel = model;
    model.updateMatrixWorld(true);
    const hide = new Set(["Object_1015", "Object_1031"]);
    const C0 = new THREE.Vector3(-69.45, 0, -26.5);
    const meshesForCollide: THREE.Mesh[] = [];
    const bb = new THREE.Box3();
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (hide.has(m.name)) {
        m.visible = false;
        return;
      }
      bb.setFromObject(m);
      if (bb.max.y < 2.9) meshesForCollide.push(m);
    });
    model.position.set(-C0.x, 0, -C0.z);
    this.cinRoot.add(model);
    // placement on the second floor north wing (against the diagonal east wall)
    const cpos = mw(11.1, 0, -550.4);
    const fy = this.groundAt(cpos.x, 7.2, cpos.z) ?? 4.77;
    this.cinFloorY = fy;
    this.cinRoot.position.set(cpos.x, fy, cpos.z);
    this.cinRoot.rotation.y = THREE.MathUtils.degToRad(30);
    this.cinRoot.scale.setScalar(0.9);
    this.scene.add(this.cinRoot);

    const clip = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -(fy - 0.3))];
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      (Array.isArray(m.material) ? m.material : [m.material]).forEach((mm) => {
        mm.clippingPlanes = clip;
        mm.side = THREE.DoubleSide;
        const sm = mm as THREE.MeshStandardMaterial;
        if (sm.isMeshStandardMaterial) {
          sm.roughness = Math.max(sm.roughness, 0.6);
          sm.envMapIntensity = 0.4;
        }
      });
    });

    const white = new THREE.MeshStandardMaterial({ color: 0xe8e4dc, roughness: 0.6, metalness: 0.02, clippingPlanes: clip });
    const navy = new THREE.MeshStandardMaterial({ color: 0x1a1c2e, roughness: 0.9, clippingPlanes: clip });
    const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, mats: THREE.Material | THREE.Material[]) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), mats);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      model.add(m);
      this.addCollider(m);
      return m;
    };
    const X0 = -72.5,
      X1 = -66.5,
      Z0 = this.BACK_Z,
      Z1 = -20.75,
      Y0 = -1.0,
      Y1 = 3.86;
    // face order of BoxGeometry: +x, -x, +y, -y, +z, -z
    const west: THREE.Material[] = [navy, white, white, white, white, white];
    const east: THREE.Material[] = [white, navy, white, white, white, white];
    const back: THREE.Material[] = [white, white, white, white, navy, white];
    const front: THREE.Material[] = [white, white, white, white, white, navy];
    box(X0, X0 + 0.14, Y0, Y1, Z0, Z1, west);
    box(X1 - 0.14, X1, Y0, Y1, Z0, Z1, east);
    box(X0, X1, Y0, Y1, Z1 - 0.14, Z1, front);
    // back wall with the entrance door (this is where the guests come in, behind the last row)
    const DX = this.DOOR_X;
    const DW = 1.6;
    const SILL = 1.2; // the door sits at the level of the top row (classic cinema: enter from the back, look down at the screen)
    box(X0, DX - DW / 2, Y0, Y1, Z0, Z0 + 0.14, back);
    box(DX + DW / 2, X1, Y0, Y1, Z0, Z0 + 0.14, back);
    box(DX - DW / 2, DX + DW / 2, SILL + 2.35, Y1, Z0, Z0 + 0.14, back);
    // landing inside the door + a short flight of steps outside
    const stone = new THREE.MeshStandardMaterial({ color: 0x2a2630, roughness: 0.9 });
    box(X0 + 0.14, X1 - 0.14, Y0, SILL, Z0 + 0.14, Z0 + 1.5, stone);
    for (let i = 1; i <= 4; i++) box(DX - DW / 2 - 0.5, DX + DW / 2 + 0.5, -0.3, (SILL / 4) * i, Z0 - 0.5 * (5 - i), Z0, new THREE.MeshStandardMaterial({ color: 0xcfc8bc, roughness: 0.8 }));
    box(X0 - 0.05, X1 + 0.05, 3.72, Y1 + 0.1, Z0 - 0.05, Z1 + 0.05, white);
    // slim black skirting & roof edge accent
    box(X0 - 0.02, X1 + 0.02, 3.55, 3.7, Z0 - 0.02, Z1 + 0.02, new THREE.MeshStandardMaterial({ color: 0x222833, roughness: 0.5, clippingPlanes: clip }));
    // sliding door (slides sideways along the outside of the back wall)
    const doorMat = new THREE.MeshStandardMaterial({ color: 0xdedad2, roughness: 0.35, metalness: 0.1, clippingPlanes: clip });
    const door = new THREE.Mesh(new THREE.BoxGeometry(DW, 2.35, 0.07), doorMat);
    door.position.set(DX, SILL + 1.17, Z0 - 0.06);
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(1.05, 1.5),
      new THREE.MeshStandardMaterial({ color: 0x8fb4d8, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.4 }),
    );
    glass.rotation.y = Math.PI;
    glass.position.set(0, 0.2, -0.041);
    door.add(glass);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.9, 0.05), new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.9, roughness: 0.3 }));
    handle.position.set(0.62, -0.1, -0.06);
    door.add(handle);
    model.add(door);
    this.door = door;
    this.addCollider(door);
    // cinema sign above door (outside)
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.4), new THREE.MeshBasicMaterial({ map: canvasTexture(labelCanvas(this.cfg.cinema.title, "CINEMA", 600, 160)) }));
    sign.rotation.y = Math.PI;
    sign.position.set(DX - 2.0, SILL + 1.3, Z0 - 0.01);
    model.add(sign);
    // glowing exit sign (inside)
    const exitC = document.createElement("canvas");
    exitC.width = 256;
    exitC.height = 96;
    const eg = exitC.getContext("2d")!;
    eg.fillStyle = "#0b6b34";
    eg.fillRect(0, 0, 256, 96);
    eg.fillStyle = "#eaffef";
    eg.font = "bold 54px Segoe UI, Tahoma, Arial";
    eg.textAlign = "center";
    eg.fillText("خروج  EXIT", 128, 66);
    const exitSign = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.19), new THREE.MeshBasicMaterial({ map: canvasTexture(exitC), toneMapped: false }));
    exitSign.position.set(DX, 3.7, Z0 + 0.16);
    exitSign.rotation.y = 0;
    model.add(exitSign);
    meshesForCollide.forEach((m) => this.addCollider(m));

    // screen
    this.video = document.createElement("video");
    this.video.src = asset(this.cfg.cinema.video);
    this.video.crossOrigin = "anonymous";
    this.video.playsInline = true;
    this.video.preload = "auto";
    this.video.loop = false;
    this.videoTex = new THREE.VideoTexture(this.video);
    this.videoTex.colorSpace = THREE.SRGBColorSpace;
    this.posterTex = canvasTexture(screenCanvas(this.cfg.cinema.title, this.cfg.cinema.caption));
    const sMat = new THREE.MeshBasicMaterial({ map: this.posterTex, toneMapped: false });
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(4.12, 1.9), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    backdrop.position.set(-69.47, 1.79, -22.485);
    backdrop.rotation.y = Math.PI;
    model.add(backdrop);
    this.screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 1.8), sMat);
    this.screenMesh.position.set(-69.47, 1.79, -22.5);
    this.screenMesh.rotation.y = Math.PI;
    model.add(this.screenMesh);
    this.video.addEventListener("loadedmetadata", () => {
      const ar = this.video.videoWidth / this.video.videoHeight;
      const W = Math.min(4.0, 1.8 * ar),
        H = W / ar;
      this.screenMesh.scale.set(W / 4.0, H / 1.8, 1);
    });
    this.video.addEventListener("error", () => {
      if (this.phase === "sitting") this.hooks.onSubtitle("تعذّر تشغيل الفيديو — تأكد من مسار الفيديو في config.json");
    });
    this.video.addEventListener("ended", () => {
      (this.screenMesh.material as THREE.MeshBasicMaterial).map = this.posterTex;
      (this.screenMesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
      if (this.phase === "sitting") this.hooks.onSubtitle("انتهى الفيلم — اضغط E للوقوف");
    });

    // cinematic light: dim warm house light, step lights along the aisle, and the screen as the main source
    this.cinLight = new THREE.PointLight(0xffb072, 1.6, 9, 1.6);
    this.cinLight.position.set(-69.45, 3.0, -26.5);
    model.add(this.cinLight);
    this.screenGlow = new THREE.PointLight(0x9fb8ff, 0, 9, 1.6);
    this.screenGlow.position.set(-69.47, 1.8, -23.6);
    model.add(this.screenGlow);
    this.screenSpot = new THREE.SpotLight(0x9fb8ff, 0, 0, 1.0, 1, 1.4);
    this.screenSpot.position.set(-69.47, 1.9, -22.9);
    this.screenSpot.target.position.set(-69.47, 0.2, -29.5);
    model.add(this.screenSpot, this.screenSpot.target);
    this.colorCanvas.width = this.colorCanvas.height = 8;

    // seats (eye points in model coords)
    const xs = [-72.1, -71.6, -71.1, -70.7, -70.3, -69.8, -69.4, -68.9];
    const rows = [
      [-30.3, 1.2],
      [-29.5, 0.9],
      [-28.6, 0.6],
      [-27.8, 0.3],
      [-26.9, 0.0],
      [-26.1, -0.3],
      [-25.4, -0.5],
    ];
    const stepMat = new THREE.MeshBasicMaterial({ color: 0xffa04a, toneMapped: false });
    rows.forEach(([z, y]) => {
      xs.forEach((x) => this.seats.push(new THREE.Vector3(x, y + 1.15, z + 0.1)));
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.025, 0.4), stepMat);
      s.position.set(-68.45, y + 0.03, z);
      model.add(s);
    });
  }

  private inCinema() {
    const l = this.cinModel.worldToLocal(this.pos.clone());
    return l.x > -72.3 && l.x < -66.7 && l.z > -32.1 && l.z < -22.4 && l.y > -2;
  }

  private nearestSeat() {
    const l = this.cinModel.worldToLocal(this.pos.clone());
    let best = -1,
      bd = 1e9;
    this.seats.forEach((s, i) => {
      const d = Math.hypot(s.x - l.x, s.z - l.z) + Math.abs(s.y - 1.15 - l.y) * 0.8;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return bd < 1.6 ? best : -1;
  }

  private sit(i: number) {
    this.sitTarget.copy(this.cinModel.localToWorld(this.seats[i].clone()));
    // facing the screen: local +z
    const f = new THREE.Vector3(0, 0, 1).transformDirection(this.cinModel.matrixWorld);
    this.sitYaw = Math.atan2(-f.x, -f.z);
    this.setPhase("sitting");
    this.hooks.onSubtitle(null);
    (this.screenMesh.material as THREE.MeshBasicMaterial).map = this.videoTex;
    (this.screenMesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
    if (this.video.ended) this.video.currentTime = 0;
    this.video.play().catch(() => undefined);
    this.pitch = 0.06;
  }

  private stand() {
    this.video.pause();
    const l = this.cinModel.worldToLocal(this.camera.position.clone());
    // step out into the aisle next to the seats
    const aisle = new THREE.Vector3(-68.3, l.y, l.z);
    const w = this.cinModel.localToWorld(aisle);
    const g = this.groundAt(w.x, w.y + 0.3, w.z) ?? this.cinFloorY;
    this.pos.set(w.x, g + 0.05, w.z);
    this.vy = 0;
    this.vel.set(0, 0);
    this.setPhase("explore");
  }

  /* ---------------------------------------------------------- plane */
  private buildPlane(root: THREE.Group) {
    root.updateMatrixWorld(true);
    const find = (n: string) => {
      let r!: THREE.Object3D;
      root.traverse((o) => {
        if (o.name === n) r = o;
      });
      return r;
    };
    const cen = (n: string) => new THREE.Box3().setFromObject(find(n)).getCenter(new THREE.Vector3());
    const nose = cen("Pale_1_0"),
      tail = cen("Gouverne001_0"),
      wl = cen("Aileron_Gauche001_0"),
      wr = cen("Aileron_Droite001_0");
    const f = nose.clone().sub(tail).normalize();
    const w = wl.clone().sub(wr).normalize();
    const u = new THREE.Vector3().crossVectors(f, w).normalize();
    const w2 = new THREE.Vector3().crossVectors(u, f).normalize();
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(w2, u, f)).invert();
    find("Pale_1_0").visible = false;
    // lit cabin windows
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mm) => {
        const sm = mm as THREE.MeshStandardMaterial;
        if (sm.name === "Vitre") {
          sm.emissive = new THREE.Color(0xffb35c);
          sm.emissiveIntensity = 1.5;
          sm.transparent = false;
          sm.opacity = 1;
        }
        if (sm.isMeshStandardMaterial) sm.envMapIntensity = 0.8;
      });
    });
    const inner = this.planeInner;
    inner.add(root);
    inner.quaternion.copy(q);
    inner.updateMatrixWorld(true);
    const bx = new THREE.Box3().setFromObject(inner);
    const c = bx.getCenter(new THREE.Vector3());
    inner.position.sub(c);
    this.plane.add(inner);
    const toLocal = (v: THREE.Vector3) => v.clone().applyQuaternion(q).sub(c);
    const hub = toLocal(nose);
    const size = bx.getSize(new THREE.Vector3());
    // propeller: blur disc + blades
    this.prop.position.copy(hub);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(1.45, 32),
      new THREE.MeshBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.plane.add(this.prop);
    this.prop.add(disc);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.16, 0.03), new THREE.MeshStandardMaterial({ color: 0x1b1b1b }));
    this.prop.add(blade);
    const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.55, 16), new THREE.MeshStandardMaterial({ color: 0xcc1133, metalness: 0.5, roughness: 0.3 }));
    spinner.rotation.x = Math.PI / 2;
    spinner.position.z = 0.25;
    this.prop.add(spinner);

    // navigation lights: red on the left wing tip (+x), green on the right (-x), white tail, white strobe beacon, warm cabin light
    const wlL = toLocal(wl),
      wrL = toLocal(wr),
      tailL = toLocal(tail);
    const tipX = (size.x / 2) * 0.98;
    const mkLamp = (color: number, glowColor: number, p: THREE.Vector3, glowSize: number) => {
      const g = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 12), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
      g.position.copy(p);
      this.plane.add(g);
      const s = this.glow(glowColor, glowSize);
      s.position.copy(p);
      this.plane.add(s);
      return s;
    };
    const tipL = mkLamp(0xff3030, 0xff2020, new THREE.Vector3(tipX, wlL.y, wlL.z), 1.3);
    const tipR = mkLamp(0x30ff60, 0x20ff50, new THREE.Vector3(-tipX, wrL.y, wrL.z), 1.3);
    const tailS = mkLamp(0xffffff, 0xfff2d8, new THREE.Vector3(0, tailL.y + 0.1, tailL.z - 0.35), 0.9);
    const strobe = mkLamp(0xffffff, 0xffffff, new THREE.Vector3(0, tailL.y + 0.55, tailL.z - 0.1), 2.2);
    const cabin = new THREE.PointLight(0xffb867, 2.2, 5, 1.5);
    cabin.position.set(0, hub.y + 0.1, hub.z * 0.15);
    this.plane.add(cabin);
    const wing = new THREE.Group();
    this.plane.add(wing);
    this.planeLights = { tipL, tipR, tail: tailS, strobe, cabin, wing };
    const sc = 8.5 / Math.max(size.x, size.z); // ~7.5 m wingspan
    this.plane.scale.setScalar(sc);
    this.scene.add(this.plane);

    // flight path (world space), then resampled by arc length
    const raw = (k: number) => new THREE.Vector3(10.5 + 60 * k * k * k, 6.2 + Math.sin(k * 4) * 0.4, 56 - 86 * k);
    const dense: { p: THREE.Vector3; s: number }[] = [];
    let acc = 0,
      prev: THREE.Vector3 | null = null;
    const kS = -0.6,
      kE = 1.25;
    const sAtK = new Map<number, number>();
    for (let k = kS; k <= kE + 1e-9; k += 0.001) {
      const p = raw(k);
      if (prev) acc += p.distanceTo(prev);
      prev = p;
      dense.push({ p, s: acc });
      sAtK.set(Math.round(k * 1000), acc);
    }
    const total = acc;
    for (let s = 0; s <= total; s += this.pathDs) {
      let lo = 0,
        hi = dense.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (dense[mid].s < s) lo = mid;
        else hi = mid;
      }
      const a = dense[lo],
        b = dense[hi];
      const t = b.s - a.s > 0 ? (s - a.s) / (b.s - a.s) : 0;
      this.pathPts.push(a.p.clone().lerp(b.p, t));
    }
    this.pathS0 = sAtK.get(Math.round(K0 * 1000))!;
    this.pathS1 = sAtK.get(1000)!;

    // banner: a ribbon that follows the plane's own track
    const L = BANNER_L,
      H = BANNER_H;
    const geo = new THREE.PlaneGeometry(L, H, 60, 8);
    this.bannerBase = (geo.attributes.position.array as Float32Array).slice();
    const name = this.cfg.guestName;
    const can = bannerCanvas(this.cfg.intro.bannerLine1.replace("{name}", name), this.cfg.intro.bannerLine2.replace("{name}", name), this.cfg.intro.bannerColor, this.cfg.intro.bannerBackground);
    this.banner = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: canvasTexture(can), side: THREE.DoubleSide, color: 0xf2e6d6 }));
    this.banner.frustumCulled = false;
    this.scene.add(this.banner);
    const rg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]);
    this.rope = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x2a2220 }));
    this.rope.frustumCulled = false;
    this.scene.add(this.rope);
    this.plane.visible = this.banner.visible = this.rope.visible = false;
  }

  private pathAt(s: number, out: THREE.Vector3, tan?: THREE.Vector3) {
    const n = this.pathPts.length;
    const f = THREE.MathUtils.clamp(s / this.pathDs, 0, n - 1.001);
    const i = Math.floor(f);
    out.lerpVectors(this.pathPts[i], this.pathPts[i + 1], f - i);
    if (tan) tan.copy(this.pathPts[i + 1]).sub(this.pathPts[i]).normalize();
    return out;
  }

  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpT = new THREE.Vector3();

  private updatePlane(t: number) {
    const show = this.phase === "intro" || (this.phase !== "ready" && this.phase !== "loading" && t < FLIGHT);
    this.plane.visible = this.banner.visible = this.rope.visible = show && t < FLIGHT + 1;
    if (!this.plane.visible || !this.planeLights) return;
    const speed = (this.pathS1 - this.pathS0) / FLIGHT;
    const s = this.pathS0 + Math.min(t, FLIGHT + 1) * speed;
    const P = this.pathAt(s, this.tmpA, this.tmpT);
    // heading (yaw), climb (pitch) and bank (roll) from the track itself -> always pointing where it flies
    const yaw = Math.atan2(this.tmpT.x, this.tmpT.z);
    const pitch = -Math.asin(THREE.MathUtils.clamp(this.tmpT.y, -1, 1));
    const dYaw = THREE.MathUtils.euclideanModulo(yaw - this.lastHeading + Math.PI, Math.PI * 2) - Math.PI;
    this.lastHeading = yaw;
    const roll = THREE.MathUtils.clamp(-dYaw * 14, -0.3, 0.3);
    this.plane.rotation.order = "YXZ";
    this.plane.position.copy(P).y += Math.sin(t * 0.8) * 0.12;
    this.plane.rotation.set(pitch, yaw, roll * 0.6 + Math.sin(t * 0.9) * 0.02);
    this.prop.rotation.z = t * 90;

    // lights
    const L = this.planeLights;
    const pulse = 0.85 + Math.sin(t * 5) * 0.15;
    (L.tipL.material as THREE.SpriteMaterial).opacity = pulse;
    (L.tipR.material as THREE.SpriteMaterial).opacity = pulse;
    (L.tail.material as THREE.SpriteMaterial).opacity = 0.8;
    const ph = (t % 1.3) / 1.3;
    (L.strobe.material as THREE.SpriteMaterial).opacity = ph < 0.06 || (ph > 0.14 && ph < 0.19) ? 1 : 0;

    // banner ribbon
    const Lb = BANNER_L;
    const pos = this.banner.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const C = this.tmpB;
    const T = this.tmpT;
    const start = 4.2;
    let topFirst = new THREE.Vector3(),
      botFirst = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const bx = this.bannerBase[i * 3],
        by = this.bannerBase[i * 3 + 1];
      const uu = (bx + Lb / 2) / Lb;
      const d = start + uu * Lb;
      this.pathAt(s - d, C, T);
      const nx = -T.z,
        nz = T.x;
      const nl = Math.hypot(nx, nz) || 1;
      const amp = 0.04 + uu * uu * 0.5;
      const fl = (Math.sin(uu * 9 - t * 5) * 0.5 + Math.sin(uu * 5 - t * 2.8) * 0.5) * amp;
      const wob = Math.sin(uu * 6 - t * 4) * 0.07 * uu;
      const x = C.x + (nx / nl) * fl;
      const z = C.z + (nz / nl) * fl;
      const y = C.y - 0.55 + by + wob - uu * 0.35;
      arr[i * 3] = x;
      arr[i * 3 + 1] = y;
      arr[i * 3 + 2] = z;
      if (i === 0) topFirst.set(x, y, z);
      if (i === (60 + 1) * 8) botFirst.set(x, y, z);
    }
    pos.needsUpdate = true;
    // tow ropes from the plane's tail to the banner's front corners
    const tailP = this.pathAt(s - 3.4, new THREE.Vector3());
    tailP.y -= 0.15;
    const rp = this.rope.geometry.attributes.position as THREE.BufferAttribute;
    rp.setXYZ(0, tailP.x, tailP.y, tailP.z);
    rp.setXYZ(1, topFirst.x, topFirst.y, topFirst.z);
    rp.setXYZ(2, tailP.x, tailP.y, tailP.z);
    rp.setXYZ(3, botFirst.x, botFirst.y, botFirst.z);
    rp.needsUpdate = true;
  }

  /* --------------------------------------------------------- phases */
  private setPhase(p: Phase) {
    this.phase = p;
    this.hooks.onPhase(p);
  }

  startIntro() {
    if (this.phase !== "ready") return;
    // unlock audio/video on user gesture
    this.video.muted = true;
    this.video
      .play()
      .then(() => {
        this.video.pause();
        this.video.currentTime = 0;
        this.video.muted = false;
      })
      .catch(() => (this.video.muted = false));
    this.introT = 0;
    this.flightClock = 0;
    this.introYaw = 0;
    this.lastHeading = Math.PI;
    this.setPhase("intro");
    this.hooks.onSubtitle(null);
  }

  skipIntro() {
    if (this.phase === "intro") this.endIntro();
  }

  private endIntro() {
    this.setPhase("explore");
    this.vel.set(0, 0);
    this.hooks.onPlace(this.cfg.museum.title);
  }

  /* ---------------------------------------------------------- input */
  private bindInput() {
    const el = this.renderer.domElement;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("mousemove", this.onMouseMove);
    el.addEventListener("mousedown", this.onMouseDown);
    window.addEventListener("mouseup", this.onMouseUp);
    el.addEventListener("click", this.onClick);
    el.addEventListener("touchstart", this.onTouchStart, { passive: false });
    el.addEventListener("touchmove", this.onTouchMove, { passive: false });
    el.addEventListener("touchend", this.onTouchEnd);
    el.addEventListener("touchcancel", this.onTouchEnd);
  }

  private onBlur = () => {
    this.keys.clear();
    this.dragging = false;
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === "KeyE" || e.code === "Enter") this.interact();
    if (e.code === "Space" && this.phase === "sitting") {
      e.preventDefault();
      if (this.video.paused) this.video.play();
      else this.video.pause();
    }
  };
  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
  private onClick = () => {
    if (this.phase === "explore" || this.phase === "sitting") {
      if (!("ontouchstart" in window) && document.pointerLockElement !== this.renderer.domElement) {
        try {
          const r: any = this.renderer.domElement.requestPointerLock?.();
          r?.catch?.(() => undefined);
        } catch {
          /* drag-to-look fallback is active */
        }
      }
    }
  };
  private onMouseDown = (e: MouseEvent) => {
    if (e.button === 0) this.dragging = true;
  };
  private onMouseUp = () => {
    this.dragging = false;
  };
  private onMouseMove = (e: MouseEvent) => {
    const locked = document.pointerLockElement === this.renderer.domElement;
    if (!locked && !this.dragging) return;
    if (this.phase !== "explore" && this.phase !== "sitting") return;
    // clamp: a single odd event must never whip the camera around
    const mx = THREE.MathUtils.clamp(e.movementX, -90, 90);
    const my = THREE.MathUtils.clamp(e.movementY, -90, 90);
    const k = locked ? 0.0019 : 0.0026;
    this.yaw -= mx * k;
    this.pitch = THREE.MathUtils.clamp(this.pitch - my * k, -1.2, 1.2);
  };
  private onTouchStart = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX < window.innerWidth * 0.45 && !this.touchMove) this.touchMove = { id: t.identifier, x: t.clientX, y: t.clientY };
      else if (!this.touchLook) this.touchLook = { id: t.identifier, x: t.clientX, y: t.clientY };
    }
  };
  private onTouchMove = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of Array.from(e.changedTouches)) {
      if (this.touchMove && t.identifier === this.touchMove.id) {
        this.joy.x = THREE.MathUtils.clamp((t.clientX - this.touchMove.x) / 50, -1, 1);
        this.joy.y = THREE.MathUtils.clamp((t.clientY - this.touchMove.y) / 50, -1, 1);
      } else if (this.touchLook && t.identifier === this.touchLook.id) {
        this.yaw -= (t.clientX - this.touchLook.x) * 0.004;
        this.pitch = THREE.MathUtils.clamp(this.pitch - (t.clientY - this.touchLook.y) * 0.004, -1.2, 1.2);
        this.touchLook.x = t.clientX;
        this.touchLook.y = t.clientY;
      }
    }
  };
  private onTouchEnd = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (this.touchMove && t.identifier === this.touchMove.id) {
        this.touchMove = null;
        this.joy.x = this.joy.y = 0;
      }
      if (this.touchLook && t.identifier === this.touchLook.id) this.touchLook = null;
    }
  };
  private onResize = () => {
    const w = this.container.clientWidth,
      h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  /** E key / tap button */
  interact() {
    if (this.phase === "sitting") return this.stand();
    if (this.phase !== "explore") return;
    const s = this.cinModel && this.inCinema() ? this.nearestSeat() : -1;
    if (s >= 0) return this.sit(s);
    if (this.pos.distanceTo(this.walkWorld) < 2.8) return this.startTape();
  }

  /* ----------------------------------------------------------- loop */
  private forwardVec() {
    return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  private snapCamera() {
    this.cYaw = this.yaw;
    this.cPitch = this.pitch;
    this.eyeY = this.pos.y + this.eye;
  }

  private applyCamera(dt: number) {
    // very light look smoothing (removes jitter, keeps response instant enough to never feel laggy)
    const kLook = damp(this.phase === "explore" || this.phase === "sitting" ? 30 : 8, dt);
    this.cYaw += (this.yaw - this.cYaw) * kLook;
    this.cPitch += (this.pitch - this.cPitch) * kLook;
    // vertical eye smoothing: stairs/ramps never jerk the view (and no head-bob, which causes motion sickness)
    const ty = this.pos.y + this.eye;
    this.eyeY += (ty - this.eyeY) * damp(this.phase === "sitting" ? 20 : 12, dt);
    if (Math.abs(ty - this.eyeY) > 1.5) this.eyeY = ty;
    this.camera.position.set(this.pos.x, this.eyeY, this.pos.z);
    this.camera.rotation.set(this.cPitch, this.cYaw, 0);
  }

  private updatePlayer(dt: number) {
    const fwd = this.forwardVec();
    let mx = 0,
      mz = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) mz += 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) mz -= 1;
    if (this.keys.has("KeyD")) mx += 1;
    if (this.keys.has("KeyA")) mx -= 1;
    if (this.keys.has("ArrowLeft")) this.yaw += dt * 1.6;
    if (this.keys.has("ArrowRight")) this.yaw -= dt * 1.6;
    mx += this.joy.x;
    mz -= this.joy.y;
    const run = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    const speed = run ? 3.6 : 2.0;
    const rv = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const wish = new THREE.Vector3().addScaledVector(fwd, mz).addScaledVector(rv, mx);
    if (wish.lengthSq() > 1) wish.normalize();
    // smooth acceleration / braking instead of instant start-stop (the main cause of "head-ache walking")
    const k = damp(wish.lengthSq() > 0 ? 9 : 12, dt);
    this.vel.x += (wish.x * speed - this.vel.x) * k;
    this.vel.y += (wish.z * speed - this.vel.y) * k;
    if (this.vel.lengthSq() < 1e-5) this.vel.set(0, 0);
    const dx = this.vel.x * dt,
      dz = this.vel.y * dt;
    if (dx !== 0 || dz !== 0) {
      const before = this.pos.clone();
      this.moveCapsule(dx, dz);
      // if a wall stopped us, kill the velocity component so we do not "stick-slide"
      const moved = Math.hypot(this.pos.x - before.x, this.pos.z - before.z);
      if (moved < Math.hypot(dx, dz) * 0.2) this.vel.multiplyScalar(0.5);
    }
    // gravity / ground follow
    const g = this.groundAt(this.pos.x, this.pos.y + 0.7, this.pos.z, 8);
    if (g !== null) {
      if (g >= this.pos.y - 0.02) {
        this.pos.y += (g - this.pos.y) * Math.min(1, dt * 18);
        this.vy = 0;
      } else {
        this.vy -= 14 * dt;
        this.pos.y = Math.max(g, this.pos.y + this.vy * dt);
        if (this.pos.y === g) this.vy = 0;
      }
    }
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.05);
    this.last = now;
    this.frameCount++;
    this.flightClock += dt;
    this.skyMat.uniforms.uTime.value += dt;
    this.sky.position.copy(this.camera.position);

    if (this.phase === "intro") {
      this.introT += dt;
      const t = this.introT;
      // calm: the guest stands still at the window, the view only turns slowly to follow the plane
      const base = mw(START.x, 0, START.z);
      this.pos.set(base.x, this.pos.y, base.z);
      this.pitch = 0.05;
      const baseYaw = THREE.MathUtils.degToRad(START.yawDeg);
      const target = Math.atan2(-(this.plane.position.x - this.pos.x), -(this.plane.position.z - this.pos.z));
      const want = THREE.MathUtils.clamp(this.angDiff(target, baseYaw), -0.75, 0.75) * 0.85;
      this.introYaw += (want - this.introYaw) * damp(1.5, dt);
      this.yaw = baseYaw + this.introYaw;
      if (t > FLIGHT) this.endIntro();
    } else if (this.phase === "explore") {
      this.updatePlayer(dt);
    } else if (this.phase === "sitting") {
      this.pos.lerp(this.sitTarget.clone().setY(this.sitTarget.y - this.eye), Math.min(1, dt * 3));
      const rel = this.angDiff(this.yaw, this.sitYaw);
      if (Math.abs(rel) > 1.2) this.yaw = this.sitYaw + Math.sign(rel) * 1.2;
      this.pitch = THREE.MathUtils.clamp(this.pitch, -0.5, 0.6);
    }
    this.updatePlane(this.phase === "intro" ? this.introT : this.flightClock % (FLIGHT + FLIGHT_GAP));

    this.updateCinemaAndLights(dt);
    this.updateTape(dt);
    if (this.frameCount % 4 === 0) this.updateHud();

    this.applyCamera(dt);
    this.renderer.render(this.scene, this.camera);
  };

  /** door, cinematic dimming and the light that comes out of the screen */
  private updateCinemaAndLights(dt: number) {
    const playing = this.phase === "sitting" && !this.video.paused && !this.video.ended;
    const inside = this.phase === "sitting" || (this.phase === "explore" && this.inCinema());
    // 1) global museum lights dim when the guest is in the cinema, nearly off while the film is running
    let target = 1;
    if (inside) target = this.phase === "sitting" ? (playing ? 0.02 : 0.1) : 0.26;
    this.amb += (target - this.amb) * damp(playing ? 1.4 : 1.8, dt);
    if (Math.abs(this.amb - (this.rig.length ? this.rig[0].l.intensity / this.rig[0].base : 1)) > 0.002) {
      for (const r of this.rig) r.l.intensity = r.base * this.amb;
      this.scene.environmentIntensity = this.envBase * this.amb;
    }

    // 2) automatic back door
    const dw = this.cinModel.localToWorld(new THREE.Vector3(this.DOOR_X, 0.8, this.BACK_Z - 1.2));
    const want = this.pos.distanceTo(dw) < 3.4 && this.phase === "explore" ? 1 : 0;
    const prev = this.doorOpen;
    this.doorOpen += (want - this.doorOpen) * damp(2.8, dt);
    if (Math.abs(this.doorOpen - prev) > 1e-4) {
      this.door.position.x = this.DOOR_X - this.doorOpen * 1.75;
      this.refreshBox(this.door);
    }

    // 3) cinema lights
    const kk = damp(2.2, dt);
    this.cinLight.intensity += ((playing ? 0.0 : this.phase === "sitting" ? 0.25 : inside ? 1.5 : 0.9) - this.cinLight.intensity) * kk;
    if (playing && this.frameCount % 6 === 0) this.sampleScreenColor();
    const lum = this.screenLum;
    const spotT = playing ? 9 + lum * 70 : inside ? 1.5 : 0;
    this.screenSpot.intensity += (spotT - this.screenSpot.intensity) * damp(5, dt);
    this.screenGlow.intensity += ((playing ? 0.5 + lum * 5 : 0) - this.screenGlow.intensity) * damp(5, dt);
    this.screenSpot.color.lerp(playing ? this.screenCol : new THREE.Color(0x9fb8ff), damp(6, dt));
    this.screenGlow.color.copy(this.screenSpot.color);
  }

  private sampleScreenColor() {
    try {
      const g = this.colorCanvas.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(this.video, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      let r = 0,
        gg = 0,
        b = 0;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i];
        gg += d[i + 1];
        b += d[i + 2];
      }
      const n = d.length / 4;
      const c = new THREE.Color((r / n / 255) ** 2.2, (gg / n / 255) ** 2.2, (b / n / 255) ** 2.2);
      const hsl = { h: 0, s: 0, l: 0 };
      c.getHSL(hsl);
      this.screenLum += (Math.min(1, hsl.l * 2.2) - this.screenLum) * 0.35;
      const tint = new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 1.3 + 0.1), 0.62);
      this.screenCol.lerp(tint, 0.35);
    } catch {
      /* ignore cross-origin / not-ready frames */
    }
  }

  private angDiff(a: number, b: number) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  private updateHud() {
    let prompt: string | null = null;
    if (this.phase === "explore") {
      if (this.cinModel && this.inCinema() && this.nearestSeat() >= 0) prompt = "اضغط E للجلوس ومشاهدة الفيلم";
      else if (this.pos.distanceTo(this.walkWorld) < 2.8) prompt = this.tapeState === "playing" ? "اضغط E لإيقاف الشريط" : this.tapeState === "idle" ? "اضغط E لإدخال الشريط في المسجّل" : null;
      // paintings gaze
      const fwd = new THREE.Vector3();
      this.camera.getWorldDirection(fwd);
      this.raycaster.set(this.camera.position, fwd);
      this.raycaster.far = 7;
      const hit = this.raycaster.intersectObjects(this.paintMeshes, false)[0];
      const key = hit ? hit.object.userData.card.title : "";
      if (key !== this.lastCard) {
        this.lastCard = key;
        this.hooks.onCard(hit ? hit.object.userData.card : null);
      }
    } else if (this.phase === "sitting") prompt = "اضغط E للوقوف • مسافة للإيقاف المؤقت";
    else if (this.lastCard) {
      this.lastCard = "";
      this.hooks.onCard(null);
    }
    if (prompt !== this.lastPrompt) {
      this.lastPrompt = prompt;
      this.hooks.onPrompt(prompt);
    }
  }

  /* debug / navigation helpers */
  teleport(x: number, y: number, z: number, yawDeg: number, pitchDeg = 0) {
    this.pos.set(x, y, z);
    this.yaw = THREE.MathUtils.degToRad(yawDeg);
    this.pitch = THREE.MathUtils.degToRad(pitchDeg);
    this.vel.set(0, 0);
    this.snapCamera();
    this.setPhase("explore");
  }
  teleportModel(x: number, z: number, lvl: 0 | 1, yawDeg: number, pitchDeg = 0) {
    const p = mw(x, 0, z);
    const g = this.groundAt(p.x, lvl ? 7.2 : 2.6, p.z) ?? 0;
    this.teleport(p.x, g, p.z, yawDeg, pitchDeg);
  }
  debugSit(i: number) {
    this.setPhase("explore");
    this.sit(i);
    this.pos.copy(this.sitTarget).setY(this.sitTarget.y - this.eye);
    this.yaw = this.sitYaw;
    this.snapCamera();
  }
  goTo(key: string) {
    if (this.phase === "sitting") this.stand();
    if (this.phase !== "explore" && this.phase !== "intro") return;
    if (this.phase === "intro") this.setPhase("explore");
    this.vy = 0;
    if (key === "start") this.teleportModel(START.x, START.z, 0, START.yawDeg);
    else if (key === "paintings") this.teleportModel(-4, -436, 0, 90);
    else if (key === "cassette") this.teleportModel(-4.5, PLINTH.z, 0, 90, -12);
    else if (key === "boards") {
      const p = mw(PLINTH.x, 0, PLINTH.z);
      const g = this.groundAt(p.x, 2.6, p.z + 3.2) ?? 0;
      this.teleport(p.x, g, p.z + 3.2, 0, -4);
    } else if (key === "upstairs") this.teleportModel(-12, -560, 1, 0);
    else if (key === "cinema") {
      // outside the back door, facing it
      const w = this.cinModel.localToWorld(new THREE.Vector3(this.DOOR_X, 0, this.BACK_Z - 3.6));
      const t = this.cinModel.localToWorld(new THREE.Vector3(this.DOOR_X, 1.5, this.BACK_Z));
      const g = this.groundAt(w.x, this.cinFloorY + 2, w.z) ?? this.cinFloorY;
      this.teleport(w.x, g, w.z, THREE.MathUtils.radToDeg(Math.atan2(-(t.x - w.x), -(t.z - w.z))));
    }
  }
  debugTape() {
    this.setPhase("explore");
    this.startTape();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("mouseup", this.onMouseUp);
    document.removeEventListener("mousemove", this.onMouseMove);
    this.audio?.pause();
    this.video?.pause();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
