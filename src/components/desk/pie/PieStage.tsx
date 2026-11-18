"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AnimatedNumber } from "@/components/live/primitives";
import type { Slice } from "@/lib/portfolio/allocation";
import { Scene, Spring, SPRING, morphPath, polar, type Geom, type Target } from "./springs";
import { money, pct, type Wedge } from "./PiePanels";

// Stage (SVG units). Angles in degrees, clockwise from 12 o'clock.
export const VB_W = 680;
export const VB_H = 440;
const CX = 340;
const CY = 220;
const R_OUT = 120;
const R_IN = 78;
const R_ZOOM = 128; // a category grows a little as it fills the circle
const POP_PX = 16;
const GAP_DEG = 1.4;
const FACE_PANEL = 90; // a selected stock swings to 3 o'clock, toward the panel
const PARTICLES = 16;
const RING_R = R_OUT + 19; // the Speculation risk ring, just outside the pie
const RING_W = 7;

export interface NodeData extends Wedge {
  drillable: boolean;
  /** Wedge size when it differs from value (a trade's slice of Speculation's market value). */
  weight?: number;
  /** Extra tooltip line, e.g. "▲ Over 20% limit · +1.2% today". */
  status?: { text: string; tone: "up" | "down" | "warn" | "muted" };
}

export type Phase = "idle" | "focus" | "expand" | "drilled" | "merge";

/** An arc outside the pie: something measured against the whole account but not part of it. */
export interface Ring {
  node: NodeData; // pct = share of the account the arc sweeps (capped at a full turn)
}

interface Frame {
  nodes: { id: string; data: NodeData; g: Geom }[];
  rot: number;
  morph: number;
  tiltX: number;
  tiltY: number;
  flip: number;
  ring: number; // degrees swept
  t: number;
  deltas: Record<string, number>;
}

function turnTo(from: number, to: number) {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return from + d;
}

function lay<T extends { weight: number }>(items: T[], start: number, total = 360) {
  const sum = items.reduce((s, i) => s + i.weight, 0) || 1;
  const starts = items.reduce<number[]>((acc, it, i) => [...acc, acc[i] + (it.weight / sum) * total], [start]);
  return items.map((it, i) => ({ ...it, a0: starts[i], a1: starts[i + 1] }));
}

function barsFor(items: { id: string; value: number }[]) {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const n = Math.max(1, sorted.length);
  const gap = 10;
  const rowH = Math.min(30, (VB_H - 80 - gap * (n - 1)) / n);
  const top = CY - (n * rowH + (n - 1) * gap) / 2;
  const max = sorted[0]?.value || 1;
  return new Map(sorted.map((it, i) => [it.id, { bx: 170, by: top + i * (rowH + gap), bw: Math.max(3, (it.value / max) * 400), bh: rowH }]));
}

const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—";

/**
 * The animated stage. Runs its own frame loop so only the chart redraws each
 * frame: springs for every wedge, plus always-on motion (wedges breathe, a ring
 * turns, particles drift) so it reads like a live terminal readout.
 */
export function PieStage({
  rootNodes,
  categoryNodes,
  stockNodes,
  level,
  phase,
  levelMid,
  flips,
  selected,
  hovered,
  mode,
  center,
  ring,
  updatedAt,
  onChoose,
  onHover,
  onCenter,
  onRing,
}: {
  rootNodes: NodeData[];
  categoryNodes: NodeData[];
  stockNodes: (slice: Slice) => NodeData[];
  level: Slice | null;
  phase: Phase;
  levelMid: number;
  flips: number;
  selected: string | null;
  hovered: string | null;
  mode: "pie" | "bars";
  center: { label: string; value: number; sub: string };
  ring: Ring | null;
  updatedAt: string | null;
  onChoose: (id: string, data: NodeData, mid: number) => void;
  onHover: (id: string | null) => void;
  onCenter: () => void;
  onRing: () => void;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; w: number } | null>(null);
  const scene = useRef(new Scene<NodeData>());
  const globals = useRef({
    rot: new Spring(0, SPRING.angle),
    morph: new Spring(0, SPRING.morph),
    tiltX: new Spring(0, SPRING.tilt),
    tiltY: new Spring(0, SPRING.tilt),
    flip: new Spring(0, SPRING.flip),
    ring: new Spring(0, SPRING.angle),
  });
  const reduced = useRef(false);
  const visible = useRef(true);
  const box = useRef<HTMLDivElement>(null);
  // Change since the previous live update, per wedge.
  const deltas = useRef(new Map<string, { last: number; delta: number }>());

  // ── Frame loop: always running while on screen (breathing, ring, particles) ──
  useEffect(() => {
    reduced.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const el = box.current;
    const io = el ? new IntersectionObserver(([e]) => (visible.current = e.isIntersecting)) : null;
    if (el && io) io.observe(el);
    let raf = 0;
    let last = performance.now();
    const t0 = last;
    const tick = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      if (visible.current) {
        scene.current.step(dt, reduced.current);
        for (const sp of Object.values(globals.current)) {
          if (reduced.current) sp.snap();
          else sp.step(dt);
        }
        const s = scene.current;
        const g = globals.current;
        setFrame({
          nodes: s.order.flatMap((id) => {
            const n = s.nodes.get(id);
            return n ? [{ id, data: n.data, g: s.current(id)! }] : [];
          }),
          rot: g.rot.x,
          morph: g.morph.x,
          tiltX: g.tiltX.x,
          tiltY: g.tiltY.x,
          flip: g.flip.x,
          ring: g.ring.x,
          t: reduced.current ? 0 : (now - t0) / 1000,
          deltas: Object.fromEntries([...deltas.current].map(([k, v]) => [k, v.delta])),
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      io?.disconnect();
    };
  }, []);

  // ── Aim the springs at the current state ──
  useEffect(() => {
    const s = scene.current;
    const g = globals.current;
    const geomFor = (a0: number, a1: number, bar: { bx: number; by: number; bw: number; bh: number }, extra: Partial<Geom> = {}): Geom => ({
      a0,
      a1,
      r0: R_IN,
      r1: R_OUT,
      pop: 0,
      alpha: 1,
      ...bar,
      ...extra,
    });
    const pops = (id: string) => (id === selected ? 1 : id === hovered ? 0.5 : 0);
    const mid = levelMid;
    let targets: Target<NodeData>[] = [];
    let exit: (id: string, now: Geom) => Partial<Geom> = () => ({});
    const rootLaid = lay(rootNodes.map((d) => ({ d, weight: d.weight ?? d.value })), 0);
    const rootBars = barsFor(rootNodes.map((d) => ({ id: d.key, value: d.value })));
    const parentId = level ? `c:${level}` : null;

    for (const d of rootNodes.concat(level ? stockNodes(level) : [])) {
      const prev = deltas.current.get(d.key);
      if (!prev) deltas.current.set(d.key, { last: d.value, delta: 0 });
      else if (Math.abs(prev.last - d.value) > 0.005) deltas.current.set(d.key, { last: d.value, delta: d.value - prev.last });
    }

    if (!level || phase === "idle") {
      targets = rootLaid.map(({ d, a0, a1 }) => ({
        id: d.key,
        data: d,
        geom: geomFor(a0, a1, rootBars.get(d.key)!, { pop: pops(d.key) }),
        origin: { a0: mid + 180, a1: mid + 180, alpha: 0 },
      }));
      const sel = rootLaid.find((w) => w.d.key === selected);
      g.rot.target = sel && !sel.d.drillable ? turnTo(g.rot.target, FACE_PANEL - (sel.a0 + sel.a1) / 2) : turnTo(g.rot.target, 0);
    } else if (phase === "focus" || phase === "expand") {
      targets = rootLaid.map(({ d, a0, a1 }) => {
        const isParent = d.key === parentId;
        const geom =
          phase === "focus" || isParent
            ? geomFor(
                phase === "expand" ? mid - 179.8 : a0,
                phase === "expand" ? mid + 179.8 : a1,
                rootBars.get(d.key)!,
                isParent ? { pop: phase === "focus" ? 1 : 0, r1: phase === "expand" ? R_ZOOM : R_OUT } : {}
              )
            : geomFor(mid + 180, mid + 180, rootBars.get(d.key)!, { alpha: 0 });
        return { id: d.key, data: d, geom };
      });
      g.rot.target = turnTo(g.rot.target, -mid);
    } else if (phase === "drilled") {
      const kids = stockNodes(level);
      const laid = lay(kids.map((d) => ({ d, weight: d.weight ?? d.value })), mid - 180);
      const bars = barsFor(kids.map((d) => ({ id: d.key, value: d.value })));
      const from = parentId ? s.current(parentId) : null;
      targets = laid.map(({ d, a0, a1 }) => ({
        id: d.key,
        data: d,
        geom: geomFor(a0, a1, bars.get(d.key)!, { pop: pops(d.key) }),
        origin: from ? { ...from, alpha: 1, pop: 0 } : undefined,
      }));
      const sel = laid.find((w) => w.d.key === selected);
      g.rot.target = sel ? turnTo(g.rot.target, FACE_PANEL - (sel.a0 + sel.a1) / 2) : turnTo(g.rot.target, -mid);
    } else if (phase === "merge") {
      const parent = categoryNodes.find((c) => c.key === parentId);
      const bar = barsFor([{ id: "p", value: 1 }]).get("p")!;
      if (parent) {
        targets = [
          {
            id: parent.key,
            data: parent,
            geom: geomFor(mid - 179.8, mid + 179.8, bar, { r1: R_ZOOM }),
            origin: { a0: mid - 179.8, a1: mid + 179.8, r1: R_ZOOM, alpha: 1, ...bar },
          },
        ];
      }
      exit = () => ({ a0: mid - 179.8, a1: mid + 179.8, ...bar });
      g.rot.target = turnTo(g.rot.target, -mid);
    }
    s.set(targets, exit);
    g.morph.target = mode === "bars" ? 1 : 0;
  }, [rootNodes, categoryNodes, stockNodes, level, phase, levelMid, selected, hovered, mode]);

  useEffect(() => {
    globals.current.flip.target = flips * 360;
  }, [flips]);

  // The ring sweeps out at the top level and folds away while a group is open.
  useEffect(() => {
    globals.current.ring.target = ring && !level ? Math.min(ring.node.pct, 1) * 359.9 : 0;
  }, [ring, level]);

  // ── Pointer: tilt toward the cursor, tooltip follows it ──
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    globals.current.tiltY.target = ((e.clientX - r.left) / r.width - 0.5) * 22;
    globals.current.tiltX.target = -((e.clientY - r.top) / r.height - 0.5) * 16;
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width });
  };
  const onLeave = () => {
    globals.current.tiltX.target = 0;
    globals.current.tiltY.target = 0;
    setTip(null);
    onHover(null);
  };
  const choose = useCallback(
    (id: string) => {
      const n = frame?.nodes.find((x) => x.id === id);
      if (n) onChoose(id, n.data, (n.g.a0 + n.g.a1) / 2);
    },
    [frame, onChoose]
  );
  const onKey = (e: KeyboardEvent, id: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(id);
    } else if (e.key === "Escape" || e.key === "Backspace") {
      e.preventDefault();
      onCenter();
    }
  };

  const nodes = frame?.nodes ?? [];
  const morph = frame?.morph ?? 0;
  const rot = frame?.rot ?? 0;
  const t = frame?.t ?? 0;
  const pieAlpha = 1 - morph;
  const tiltX = (frame?.tiltX ?? 0) * (1 - morph * 0.7) + 16 * pieAlpha;
  const tiltY = (frame?.tiltY ?? 0) * (1 - morph * 0.7);
  const breathe = (i: number) => (t === 0 ? 0 : Math.sin(t * 1.7 + i * 1.3) * 1.6 * pieAlpha);
  const deltaOf = (id: string) => frame?.deltas[id] ?? 0;
  const hoverNode = nodes.find((n) => n.id === hovered);
  const sweep = frame?.ring ?? 0;
  // Lit from the ring itself or from Speculation's row in the legend.
  const ringHover = ring != null && (hovered === ring.node.key || hovered === `c:${ring.node.slice}`);

  // Leader-line labels, stacked per side so they never collide.
  const labels = (() => {
    const raw = nodes
      .filter((n) => n.g.alpha > 0.35 && n.g.a1 - n.g.a0 > 3.5)
      .map((n) => {
        const m = (n.g.a0 + n.g.a1) / 2 + rot;
        const popOff = n.g.pop * POP_PX;
        const [ex, ey] = polar(CX, CY, n.g.r1 + popOff + 4, m);
        const [kx, ky] = polar(CX, CY, n.g.r1 + popOff + 28, m);
        const right = Math.sin((m * Math.PI) / 180) >= 0;
        return { n, ex, ey, kx, ky, right, y: ky };
      });
    const placed = new Map<string, number>();
    for (const side of [true, false]) {
      const list = raw.filter((l) => l.right === side).sort((a, b) => a.y - b.y);
      const ys = list.reduce<number[]>((acc, l, i) => [...acc, i === 0 ? Math.max(18, l.y) : Math.max(l.y, acc[i - 1] + 32)], []);
      const overflow = Math.max(0, (ys[ys.length - 1] ?? 0) - (VB_H - 18));
      list.forEach((l, i) => placed.set(l.n.id, ys[i] - overflow));
    }
    return raw.map((l) => ({ ...l, y: placed.get(l.n.id) ?? l.y }));
  })();

  return (
    <div
      ref={box}
      className="relative select-none"
      style={{ perspective: "1100px" }}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
    >
      {/* Floor shadow: the pie sits on a surface and its shadow follows the tilt */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-[60%] h-[44%] w-[44%] rounded-full bg-foreground/20 blur-2xl"
        style={{
          opacity: 0.6 * pieAlpha,
          transform: `translate(calc(-50% + ${tiltY * 1.6}px), calc(-50% + ${-tiltX * 0.6 + 30}px)) scaleY(0.36)`,
        }}
      />
      <div
        style={{
          transform: `rotateX(${tiltX}deg) rotateY(${tiltY + (frame?.flip ?? 0)}deg)`,
          transformStyle: "preserve-3d",
          willChange: "transform",
        }}
      >
        <svg viewBox={`0 0 ${VB_W} ${VB_H}`} className="w-full overflow-visible" role="group" aria-label="Portfolio allocation chart">
          <defs>
            <filter id="pie-glow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="7" />
            </filter>
            <filter id="pie-lift" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#14141e" floodOpacity="0.28" />
              <feComponentTransfer>
                <feFuncR type="linear" slope="1.08" />
                <feFuncG type="linear" slope="1.08" />
                <feFuncB type="linear" slope="1.08" />
              </feComponentTransfer>
            </filter>
            <radialGradient id="pie-sheen" cx="35%" cy="28%" r="80%">
              <stop offset="0%" stopColor="white" stopOpacity="0.35" />
              <stop offset="55%" stopColor="white" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="pie-core" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--card)" />
              <stop offset="100%" stopColor="var(--card-hover)" />
            </radialGradient>
          </defs>

          {/* Energy: a faint turning ring and drifting light particles */}
          <g opacity={pieAlpha} pointerEvents="none">
            <circle
              cx={CX}
              cy={CY}
              r={R_OUT + 46}
              fill="none"
              stroke="var(--pie-growth)"
              strokeOpacity="0.35"
              strokeWidth="1"
              strokeDasharray="2 10"
              transform={`rotate(${t * 9} ${CX} ${CY})`}
            />
            <circle
              cx={CX}
              cy={CY}
              r={R_OUT + 54}
              fill="none"
              stroke="var(--pie-index)"
              strokeOpacity="0.16"
              strokeWidth="1"
              strokeDasharray="40 220"
              transform={`rotate(${-t * 14} ${CX} ${CY})`}
            />
            {Array.from({ length: PARTICLES }, (_, i) => {
              const speed = 6 + ((i * 37) % 11);
              const r = R_OUT + 20 + ((i * 53) % 42);
              const [px, py] = polar(CX, CY, r, i * (360 / PARTICLES) + t * speed * (i % 2 ? 1 : -1));
              const tw = 0.25 + 0.75 * Math.abs(Math.sin(t * 1.3 + i * 2.1));
              return <circle key={i} cx={px} cy={py} r={i % 4 === 0 ? 1.6 : 1} fill="var(--pie-growth)" opacity={0.45 * tw} />;
            })}
          </g>

          {/* Glow layer: blurred copies of the wedges under the real ones, a soft halo on the card */}
          <g filter="url(#pie-glow)" opacity={0.45 * pieAlpha + 0.15} pointerEvents="none">
            {nodes.map(({ id, data, g }, i) => (
              <path
                key={`glow-${id}`}
                d={morphPath({ ...g, r1: g.r1 + breathe(i) }, CX, CY, rot, POP_PX, morph, GAP_DEG)}
                fill={data.color}
                fillOpacity={Math.max(0, g.alpha) * data.opacity * (selected && id !== selected ? 0.1 : id === hovered || id === selected ? 0.8 : 0.4)}
              />
            ))}
          </g>

          {/* Wedges (raised + brighter when hovered) */}
          {nodes.map(({ id, data, g }, i) => {
            const isSel = id === selected;
            const isHover = id === hovered;
            const dim = selected != null && !isSel && !isHover;
            const shape = morphPath({ ...g, r1: g.r1 + breathe(i) }, CX, CY, rot, POP_PX, morph, GAP_DEG);
            return (
              <path
                key={id}
                d={shape}
                fill={data.color}
                fillOpacity={Math.max(0, g.alpha) * data.opacity * (dim ? 0.3 : 1)}
                stroke="var(--card)"
                strokeOpacity={Math.max(0, g.alpha)}
                strokeWidth={isSel || isHover ? 2.5 : 2}
                strokeLinejoin="round"
                filter={isHover || isSel ? "url(#pie-lift)" : undefined}
                tabIndex={g.alpha > 0.5 ? 0 : -1}
                role="button"
                aria-label={`${data.label}: ${money(data.value)}, ${pct(data.pct)} of the account${data.drillable && !level ? ". Press Enter to open." : ""}`}
                aria-pressed={isSel}
                className="cursor-pointer outline-none transition-[fill-opacity] duration-200"
                style={{ pointerEvents: g.alpha > 0.5 ? "auto" : "none" }}
                onClick={() => choose(id)}
                onKeyDown={(e) => onKey(e, id)}
                onPointerEnter={() => onHover(id)}
                onPointerLeave={() => onHover(null)}
              />
            );
          })}

          {/* Speculation risk ring: capital at risk against the whole account, sweeping from 12 o'clock */}
          {ring && sweep > 0.5 && (
            <g opacity={pieAlpha} pointerEvents={pieAlpha > 0.5 ? "auto" : "none"}>
              <circle cx={CX} cy={CY} r={RING_R} fill="none" stroke="var(--border)" strokeWidth={RING_W} opacity={0.6} pointerEvents="none" />
              <path
                d={(() => {
                  const [x0, y0] = polar(CX, CY, RING_R, 0);
                  const [x1, y1] = polar(CX, CY, RING_R, sweep);
                  return `M${x0},${y0} A${RING_R},${RING_R} 0 ${sweep > 180 ? 1 : 0} 1 ${x1},${y1}`;
                })()}
                fill="none"
                stroke={ring.node.color}
                strokeWidth={ringHover ? RING_W + 3 : RING_W}
                strokeLinecap="round"
                filter={ringHover ? "url(#pie-lift)" : undefined}
                tabIndex={0}
                role="button"
                aria-label={`${ring.node.label}: ${money(ring.node.value)} at risk, ${pct(ring.node.pct)} of the account. Press Enter to open.`}
                className="cursor-pointer outline-none"
                style={{ transition: "stroke-width 150ms" }}
                onClick={onRing}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onRing();
                  }
                }}
                onPointerEnter={() => onHover(ring.node.key)}
                onPointerLeave={() => onHover(null)}
              />
            </g>
          )}

          {/* Inner ring, center well and sheen */}
          <g opacity={pieAlpha} pointerEvents="none">
            <circle cx={CX} cy={CY} r={R_IN - 3} fill="url(#pie-core)" />
            <circle cx={CX} cy={CY} r={R_IN - 3} fill="none" stroke="var(--border)" strokeWidth="1" />
            <circle
              cx={CX}
              cy={CY}
              r={R_IN - 9}
              fill="none"
              stroke="var(--muted)"
              strokeOpacity="0.35"
              strokeWidth="1"
              strokeDasharray="1 5"
              transform={`rotate(${-t * 20} ${CX} ${CY})`}
            />
            <circle cx={CX} cy={CY} r={R_OUT} fill="url(#pie-sheen)" opacity="0.5" />
          </g>

          {/* Leader lines + labels; in bar mode they slide to the bars */}
          {labels.map(({ n, ex, ey, kx, ky, right, y }) => {
            const endX = right ? CX + R_OUT + 96 : CX - R_OUT - 96;
            const tx = right ? endX + 6 : endX - 6;
            const barY = n.g.by + n.g.bh / 2;
            const lx = tx + (n.g.bx - 10 - tx) * morph;
            const ly = y + (barY - y) * morph;
            const anchor = morph > 0.5 ? "end" : right ? "start" : "end";
            const isHi = n.id === hovered || n.id === selected;
            const d = deltaOf(n.id);
            return (
              <g key={`l-${n.id}`} pointerEvents="none" opacity={Math.min(1, n.g.alpha) * (selected && !isHi ? 0.45 : 1)} className="font-mono">
                <polyline
                  points={`${ex},${ey} ${kx},${ky} ${right ? kx + 10 : kx - 10},${y} ${endX},${y}`}
                  fill="none"
                  stroke={isHi ? n.data.color : "var(--muted)"}
                  strokeOpacity={(isHi ? 0.95 : 0.45) * pieAlpha}
                  strokeWidth="1"
                />
                <circle cx={ex} cy={ey} r="2.2" fill={n.data.color} opacity={pieAlpha} />
                <text x={lx} y={ly} dy="-0.2em" textAnchor={anchor} fontSize="12.5" fontWeight={700} fill="var(--fg)" letterSpacing="0.04em">
                  {(n.data.short ?? n.data.label).toUpperCase()}
                </text>
                <text x={lx} y={ly} dy="1.05em" textAnchor={anchor} fontSize="11" fill="var(--muted)" opacity={1 - morph}>
                  {pct(n.data.pct)}
                  {d !== 0 && (
                    <tspan fill={d > 0 ? "var(--success)" : "var(--danger)"}>
                      {" "}
                      {d > 0 ? "▲" : "▼"}
                    </tspan>
                  )}
                </text>
                <text x={n.g.bx + n.g.bw + 10} y={barY} dy="0.35em" fontSize="11.5" fill="var(--fg)" opacity={morph}>
                  {pct(n.data.pct)}
                  <tspan fill="var(--muted)"> {money(n.data.value)}</tspan>
                </text>
              </g>
            );
          })}

          {/* Center: live total */}
          <foreignObject
            x={CX - R_IN + 8}
            y={CY - R_IN + 8}
            width={(R_IN - 8) * 2}
            height={(R_IN - 8) * 2}
            opacity={pieAlpha}
            pointerEvents={pieAlpha > 0.5 ? "auto" : "none"}
          >
            <button
              type="button"
              onClick={onCenter}
              className="flex h-full w-full flex-col items-center justify-center rounded-full text-center font-mono"
              aria-label={level ? "Back to all categories" : "Clear selection"}
            >
              <span className="text-[10px] uppercase tracking-[0.16em] text-muted">{center.label}</span>
              <AnimatedNumber value={center.value} format={money} duration={600} className="text-[17px] font-bold text-foreground" />
              <span className="text-[10px] text-muted">{center.sub}</span>
            </button>
          </foreignObject>
        </svg>
      </div>

      {/* LIVE stamp */}
      <div className="pointer-events-none absolute left-1 top-1 flex items-center gap-1.5 font-mono text-[10px] text-muted">
        <span className="relative flex h-2 w-2">
          <span className="absolute inset-0 rounded-full bg-success live-ping" />
          <span className="relative h-2 w-2 rounded-full bg-success" />
        </span>
        LIVE · {clock(updatedAt)}
      </div>

      {/* Rich tooltip */}
      {tip && hoverNode && hoverNode.g.alpha > 0.5 && hoverNode.g.a1 - hoverNode.g.a0 > 0.5 && (
        <Tooltip x={tip.x} y={tip.y} node={hoverNode.data} delta={deltaOf(hoverNode.id)} width={tip.w} />
      )}
      {tip && ring && hovered === ring.node.key && <Tooltip x={tip.x} y={tip.y} node={ring.node} delta={0} width={tip.w} valueLabel="At risk" />}
    </div>
  );
}

function Tooltip({
  x,
  y,
  node,
  delta,
  width,
  valueLabel = "Value",
}: {
  x: number;
  y: number;
  node: NodeData;
  delta: number;
  width: number;
  valueLabel?: string;
}) {
  const left = Math.min(x + 16, width - 220);
  const tone = { up: "text-success", down: "text-danger", warn: "text-warning", muted: "text-muted" } as const;
  return (
    <div
      className="pointer-events-none absolute z-20 w-[204px] rounded-lg border border-border bg-card/95 px-3 py-2 font-mono text-[11px] text-foreground shadow-[0_12px_40px_-12px_rgba(20,20,30,0.35)] backdrop-blur"
      style={{ left, top: Math.max(0, y - 96), transition: "left 90ms linear, top 90ms linear" }}
    >
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-sm" style={{ background: node.color }} />
        <span className="font-bold tracking-wide">{node.label.toUpperCase()}</span>
      </div>
      <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <span className="text-muted">{valueLabel}</span>
        <span className="text-right text-foreground">{money(node.value)}</span>
        <span className="text-muted">Share</span>
        <span className="text-right text-foreground">{pct(node.pct, 2)}</span>
        <span className="text-muted">Δ tick</span>
        <span className={`text-right ${delta > 0 ? "text-success" : delta < 0 ? "text-danger" : "text-muted"}`}>
          {delta === 0 ? "—" : `${delta > 0 ? "+" : "−"}${money(Math.abs(delta))}`}
        </span>
      </div>
      {node.status && <div className={`mt-1.5 border-t border-border pt-1.5 ${tone[node.status.tone]}`}>{node.status.text}</div>}
    </div>
  );
}
