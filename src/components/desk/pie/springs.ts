/**
 * A tiny spring engine for the portfolio pie. Every animated number is a
 * damped spring (stiffness k, damping c), integrated each animation frame, so
 * motion overshoots a little and settles the way physical things do. A scene
 * keeps one set of springs per wedge, starts entering wedges from an origin
 * (e.g. their parent category) and lets leaving wedges animate out before
 * removing them.
 */

export interface SpringConfig {
  k: number;
  c: number;
}

export const SPRING = {
  angle: { k: 150, c: 16 }, // ζ≈0.65: visible overshoot when slices swing
  radius: { k: 260, c: 19 },
  pop: { k: 320, c: 15 }, // bouncy
  fade: { k: 180, c: 26 },
  morph: { k: 110, c: 19 },
  tilt: { k: 120, c: 14 },
  flip: { k: 46, c: 11 },
} satisfies Record<string, SpringConfig>;

export class Spring {
  x: number;
  v = 0;
  target: number;
  constructor(
    value: number,
    public cfg: SpringConfig
  ) {
    this.x = value;
    this.target = value;
  }
  step(dt: number) {
    const a = -this.cfg.k * (this.x - this.target) - this.cfg.c * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
  }
  get settled() {
    return Math.abs(this.x - this.target) < 0.002 && Math.abs(this.v) < 0.002;
  }
  snap() {
    this.x = this.target;
    this.v = 0;
  }
}

export interface Geom {
  a0: number; // degrees, clockwise from 12 o'clock
  a1: number;
  r0: number;
  r1: number;
  pop: number; // 0..1: pushed out from the center
  alpha: number;
  bx: number; // bar layout
  by: number;
  bw: number;
  bh: number;
}
export type GeomKey = keyof Geom;

const CFG: Record<GeomKey, SpringConfig> = {
  a0: SPRING.angle,
  a1: SPRING.angle,
  r0: SPRING.radius,
  r1: SPRING.radius,
  pop: SPRING.pop,
  alpha: SPRING.fade,
  bx: SPRING.morph,
  by: SPRING.morph,
  bw: SPRING.morph,
  bh: SPRING.morph,
};

export interface SceneNode<D> {
  id: string;
  data: D;
  springs: Record<GeomKey, Spring>;
  leaving: boolean;
}

export interface Target<D> {
  id: string;
  data: D;
  geom: Geom;
  /** Where an entering node starts (defaults to its target, faded out). */
  origin?: Partial<Geom>;
}

export class Scene<D> {
  nodes = new Map<string, SceneNode<D>>();
  order: string[] = [];

  current(id: string): Geom | null {
    const n = this.nodes.get(id);
    if (!n) return null;
    return Object.fromEntries(Object.entries(n.springs).map(([k, s]) => [k, s.x])) as unknown as Geom;
  }

  /** Point the scene at a new set of nodes. Missing nodes leave toward `exitGeom`. */
  set(targets: Target<D>[], exitGeom: (id: string, now: Geom) => Partial<Geom> = () => ({})) {
    const ids = new Set(targets.map((t) => t.id));
    for (const [id, n] of this.nodes) {
      if (ids.has(id)) continue;
      n.leaving = true;
      const now = this.current(id)!;
      const exit = { ...exitGeom(id, now), alpha: 0 };
      for (const [k, v] of Object.entries(exit)) n.springs[k as GeomKey].target = v as number;
    }
    for (const t of targets) {
      let n = this.nodes.get(t.id);
      if (!n) {
        const start = { ...t.geom, alpha: 0, ...t.origin };
        n = {
          id: t.id,
          data: t.data,
          leaving: false,
          springs: Object.fromEntries(
            (Object.keys(CFG) as GeomKey[]).map((k) => [k, new Spring(start[k], CFG[k])])
          ) as Record<GeomKey, Spring>,
        };
        this.nodes.set(t.id, n);
      }
      n.data = t.data;
      n.leaving = false;
      for (const k of Object.keys(t.geom) as GeomKey[]) n.springs[k].target = t.geom[k];
    }
    // Leaving nodes draw underneath; the rest keep the target order.
    this.order = [...[...this.nodes.keys()].filter((id) => !ids.has(id)), ...targets.map((t) => t.id)];
  }

  /** Advance every spring; returns true while anything is still moving. */
  step(dt: number, reduced: boolean): boolean {
    let moving = false;
    for (const [id, n] of this.nodes) {
      for (const s of Object.values(n.springs)) {
        if (reduced) s.snap();
        else s.step(dt);
        if (!s.settled) moving = true;
      }
      if (n.leaving && n.springs.alpha.x < 0.01 && n.springs.alpha.target === 0) {
        this.nodes.delete(id);
        this.order = this.order.filter((x) => x !== id);
      }
    }
    return moving;
  }
}

// ─── Shapes ──────────────────────────────────────────────────

const SAMPLES = 36;

export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/**
 * A wedge and a bar as the same number of outline points, in matching order
 * (outer arc ↔ bar top edge, inner arc ↔ bottom edge), so blending them
 * bends the wedge into its bar instead of cross-fading.
 */
export function morphPath(g: Geom, cx: number, cy: number, rot: number, popPx: number, morph: number, gapDeg: number): string {
  const span = Math.max(0, g.a1 - g.a0);
  const gap = span > gapDeg * 3 ? gapDeg / 2 : 0;
  const a0 = g.a0 + rot + gap;
  const a1 = Math.max(a0, g.a1 + rot - gap);
  const mid = (a0 + a1) / 2;
  const [ox, oy] = polar(0, 0, g.pop * popPx, mid);
  const pts: [number, number][] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const f = i / (SAMPLES - 1);
    const [px, py] = polar(cx + ox, cy + oy, g.r1, a0 + (a1 - a0) * f);
    const bx = g.bx + g.bw * f;
    pts.push([px + (bx - px) * morph, py + (g.by - py) * morph]);
  }
  for (let i = SAMPLES - 1; i >= 0; i--) {
    const f = i / (SAMPLES - 1);
    const [px, py] = polar(cx + ox, cy + oy, g.r0, a0 + (a1 - a0) * f);
    const bx = g.bx + g.bw * f;
    const by = g.by + g.bh;
    pts.push([px + (bx - px) * morph, py + (by - py) * morph]);
  }
  return `M${pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" L")} Z`;
}
