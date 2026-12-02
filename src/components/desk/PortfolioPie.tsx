"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, ChevronRight, PieChart, Rows3 } from "lucide-react";
import { useLive, type LiveAccount } from "@/components/live/LiveProvider";
import {
  SLICE_COLOR,
  SLICE_LABEL,
  STYLE_COLOR,
  STYLE_LABEL,
  STYLES,
  buildAllocation,
  type Slice,
  type SpecTrade,
  type Style,
} from "@/lib/portfolio/allocation";
import { PieStage, type NodeData, type Phase, type Ring } from "./pie/PieStage";
import { CategoryPanel, Legend, PositionPanel, TradePanel, expiry, money, pct, type StyleInfo } from "./pie/PiePanels";

const LIMITS = [0.1, 0.15, 0.2, 0.25];

/**
 * n clearly separate shades of one wedge color: a lightness ramp (deeper → lighter)
 * rather than opacity, which washes every shade toward the card. With `far`, the
 * ramp runs from the color to that one instead (Speculation's navy → slate).
 */
function ramp(color: string, n: number, far?: string) {
  if (n <= 1) return [color];
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    if (far) return `color-mix(in oklab, ${color}, ${far} ${Math.round(t * 100)}%)`;
    const d = t * 2 - 1; // -1 (deepest) … 1 (lightest), the base color in the middle
    return d < 0
      ? `color-mix(in oklab, ${color}, var(--pie-ink) ${Math.round(-d * 45)}%)`
      : `color-mix(in oklab, ${color}, white ${Math.round(d * 55)}%)`;
  });
}

/**
 * Portfolio allocation on an always-moving stage. The top splits the account into
 * Core investments, Speculation and Cash; click one to zoom in (it swings to the top,
 * fills the circle and splits into its stocks by style, or its open trades). Switch
 * to Positions for sizing, or morph the whole thing into ranked bars.
 */
export function PortfolioPie({ account, accountId }: { account: LiveAccount; accountId: string }) {
  const { data: live } = useLive();
  const [styles, setStyles] = useState<Record<string, StyleInfo>>({});
  const [trades, setTrades] = useState<SpecTrade[]>([]);
  const [root, setRoot] = useState<"categories" | "positions">("categories");
  const [mode, setMode] = useState<"pie" | "bars">("pie");
  const [level, setLevel] = useState<Slice | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [levelMid, setLevelMid] = useState(0);
  const [flips, setFlips] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [limit, setLimit] = useState(0.2);

  const load = useCallback(
    () =>
      fetch(`/api/accounts/${accountId}/allocation`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!j) return;
          setStyles(j.styles);
          setTrades(j.trades ?? []);
        })
        .catch(() => {}),
    [accountId]
  );
  useEffect(() => {
    load();
  }, [load]);

  // ── Data ──
  const cash = account.cash + account.reserve;
  const futures = account.futures ?? 0;
  // Options at market: whatever net liq holds beyond stocks, cash and the futures account.
  const optionValue = account.netLiq - account.holdingsValue - cash - futures;
  const allocation = useMemo(
    () =>
      buildAllocation(
        account.holdings
          .filter((h) => h.shares > 0)
          .map((h) => ({ underlyingId: h.underlyingId, symbol: h.symbol, value: h.value, style: styles[h.underlyingId]?.style ?? "GROWTH" })),
        cash,
        optionValue,
        trades
      ),
    [account.holdings, styles, cash, optionValue, trades]
  );
  const byId = useMemo(() => new Map(account.holdings.map((h) => [h.underlyingId, h])), [account.holdings]);
  const tradeById = useMemo(() => new Map(trades.map((t) => [t.id, t])), [trades]);

  const categoryNodes = useMemo<NodeData[]>(
    () =>
      allocation.slices.map((s) => {
        const count = s.holdings.length || s.trades.length;
        const noun = s.key === "SPECULATION" ? "trade" : "position";
        const over = [...s.holdings, ...s.trades].some((x) => x.pctOfAccount > limit);
        return {
          key: `c:${s.key}`,
          label: SLICE_LABEL[s.key],
          value: s.value,
          pct: s.pct,
          color: SLICE_COLOR[s.key],
          opacity: 1,
          slice: s.key,
          drillable: count > 0,
          display: s.key === "SPECULATION" ? { value: allocation.atRisk, pct: allocation.total > 0 ? allocation.atRisk / allocation.total : 0 } : undefined,
          note:
            s.key === "INVESTMENTS"
              ? s.styles.map((st) => `${STYLE_LABEL[st.style]} ${pct(st.pctOfSlice, 0)}`).join(" · ")
              : s.key === "SPECULATION"
                ? `${count} open ${noun}${count === 1 ? "" : "s"} · at risk vs the account (outer ring)`
                : allocation.committed > 0
                  ? `Backs ${money(allocation.committed)} of trade collateral`
                  : "Cash + cashflow reserve",
          status: count
            ? { text: `${count} ${noun}${count === 1 ? "" : "s"} · click to zoom in`, tone: over ? "warn" : "muted" }
            : { text: s.key === "CASH" ? "Cash + cashflow reserve" : "Open options at market", tone: "muted" },
        };
      }),
    [allocation, limit]
  );
  const stockNodes = useCallback(
    (slice: Slice) => {
      const s = allocation.slices.find((x) => x.key === slice);
      if (!s) return [];
      const overText = (share: number, rest: string) =>
        share > limit ? { text: `▲ Over ${pct(limit, 0)} limit${rest ? ` · ${rest}` : ""}`, tone: "warn" as const } : null;
      if (slice === "SPECULATION") {
        const shades = ramp(SLICE_COLOR.SPECULATION, s.trades.length, "var(--pie-spec-far)");
        return s.trades.map<NodeData>((t, i) => {
          const exp = expiry(t.expiration);
          const rest = `${t.legs}${exp ? ` · exp ${exp}` : ""}`;
          return {
            key: `s:t:${t.id}`,
            label: `${t.symbol} ${t.strategy}`,
            // Trader shorthand on the chart (Iron condor → IC); full name in the panel and tooltip.
            short: `${t.symbol} · ${t.strategy.split(" ").map((w) => w[0].toUpperCase()).join("")}`,
            value: t.value,
            pct: t.pctOfAccount,
            color: shades[i],
            opacity: 1,
            slice,
            tradeId: t.id,
            drillable: false,
            status: overText(t.pctOfAccount, rest) ?? { text: rest, tone: "muted" },
          };
        });
      }
      // Core investments: stocks grouped by style, each a distinct shade of its style's color.
      const shades = new Map(STYLES.map((st) => [st, ramp(STYLE_COLOR[st], s.holdings.filter((h) => h.style === st).length)]));
      const seen = new Map<Style, number>();
      return s.holdings.map<NodeData>((h) => {
        const n = seen.get(h.style) ?? 0;
        seen.set(h.style, n + 1);
        const day = byId.get(h.underlyingId)?.changePct ?? null;
        const dayText = day == null ? "" : `${day >= 0 ? "+" : ""}${day.toFixed(2)}% today`;
        return {
          key: `s:${h.underlyingId}`,
          label: h.symbol,
          value: h.value,
          pct: h.pctOfAccount,
          color: shades.get(h.style)![n],
          opacity: 1,
          slice,
          style: h.style,
          underlyingId: h.underlyingId,
          drillable: false,
          status: overText(h.pctOfAccount, dayText) ?? {
            text: `${STYLE_LABEL[h.style]} · within limit${dayText ? ` · ${dayText}` : ""}`,
            tone: day == null ? "muted" : day >= 0 ? "up" : "down",
          },
        };
      });
    },
    [allocation, byId, limit]
  );
  const positionNodes = useMemo<NodeData[]>(
    () =>
      allocation.slices.flatMap((s) => {
        if (!s.holdings.length && !s.trades.length) return categoryNodes.filter((c) => c.slice === s.key);
        // Side by side with stocks, trades share out their group's wedge (in proportion to risk).
        const share = new Map(s.trades.map((t) => [t.id, t.pctOfSlice * s.value]));
        return stockNodes(s.key).map((n) => (n.tradeId ? { ...n, weight: share.get(n.tradeId) ?? 0 } : n));
      }),
    [allocation, stockNodes, categoryNodes]
  );
  const rootNodes = root === "categories" ? categoryNodes : positionNodes;

  // Speculation's capital at risk, drawn as a ring around the pie: it's measured
  // against the account but isn't a piece of net liq (credit trades mark near zero).
  const specNode = categoryNodes.find((c) => c.slice === "SPECULATION");
  const ring = useMemo<Ring | null>(
    () =>
      root === "categories" && specNode && allocation.atRisk > 0
        ? {
            node: {
              ...specNode,
              key: "ring:SPECULATION",
              value: allocation.atRisk,
              pct: allocation.total > 0 ? allocation.atRisk / allocation.total : 0,
              status: { text: `${specNode.status?.text ?? ""} · outer ring = capital at risk`, tone: specNode.status?.tone ?? "muted" },
            },
          }
        : null,
    [root, specNode, allocation.atRisk, allocation.total]
  );

  // ── Choreography ──
  const timers = useRef<number[]>([]);
  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);
  const later = (ms: number, fn: () => void) => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    timers.current.push(window.setTimeout(fn, reduced ? 0 : ms));
  };
  const drill = (slice: Slice, mid: number) => {
    clearTimers();
    setLevelMid(mid);
    setSelected(null);
    setLevel(slice);
    setPhase("focus");
    setFlips((f) => f + 1);
    later(340, () => setPhase("expand"));
    later(720, () => setPhase("drilled"));
  };
  const zoomOut = () => {
    if (!level) return setSelected(null);
    clearTimers();
    setSelected(null);
    setPhase("merge");
    setFlips((f) => f - 1);
    later(420, () => {
      setLevel(null);
      setPhase("idle");
    });
  };
  const onChoose = (id: string, data: NodeData, mid: number) => {
    if (!level && data.drillable && root === "categories") return drill(data.slice, mid);
    setSelected(id); // stays selected until another slice is clicked
  };
  const choose = (id: string) => {
    const n = rootNodes.find((x) => x.key === id);
    if (n?.drillable && root === "categories" && !level) {
      // From the legend: find the wedge's middle the same way the stage lays it out.
      const total = rootNodes.reduce((s, x) => s + x.value, 0) || 1;
      const before = rootNodes.slice(0, rootNodes.indexOf(n)).reduce((s, x) => s + x.value, 0);
      return drill(n.slice, ((before + n.value / 2) / total) * 360);
    }
    setSelected(id);
  };
  const setStyle = async (underlyingId: string, style: Style | null) => {
    setStyles((s) => ({ ...s, [underlyingId]: { ...s[underlyingId], style: style ?? s[underlyingId]?.style ?? "GROWTH", auto: style == null } }));
    await fetch(`/api/accounts/${accountId}/allocation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ underlyingId, style }),
    }).catch(() => {});
    load();
  };

  if (allocation.total <= 0) return null;

  const sized = allocation.slices.flatMap((s) => [...s.holdings, ...s.trades]);
  const largest = [...sized].sort((a, b) => b.pctOfAccount - a.pctOfAccount)[0];
  const over = sized.filter((h) => h.pctOfAccount > limit);
  const allNodes = [...rootNodes, ...(level ? stockNodes(level) : []), ...(ring ? [ring.node] : [])];
  const focus = allNodes.find((n) => n.key === hovered) ?? allNodes.find((n) => n.key === selected) ?? null;
  const levelSlice = level ? allocation.slices.find((s) => s.key === level) ?? null : null;
  const center = focus
    ? { label: focus.label, value: focus.value, sub: pct(focus.pct) }
    : levelSlice
      ? { label: SLICE_LABEL[levelSlice.key], value: levelSlice.value, sub: "tap to zoom out" }
      : { label: "Net liq", value: account.netLiq, sub: `${allocation.slices.length} categories` };
  const selNode = allNodes.find((n) => n.key === selected);
  const openSlice = level && phase === "drilled" ? levelSlice : null;

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border bg-card p-5 text-foreground shadow-card rise-in">
      {/* Backdrop: faint grid and a soft glow behind the pie */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: "linear-gradient(var(--grid-line) 1px, transparent 1px), linear-gradient(90deg, var(--grid-line) 1px, transparent 1px)",
          backgroundSize: "28px 28px",
        }}
      />
      <div aria-hidden className="pointer-events-none absolute -left-20 top-10 h-80 w-80 rounded-full blur-3xl glow-drift"
        style={{ background: "color-mix(in srgb, var(--pie-growth) 12%, transparent)" }}
      />

      <header className="relative flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            <button type="button" onClick={zoomOut} className={level ? "hover:text-foreground" : "cursor-default"}>
              Portfolio allocation
            </button>
            {level && (
              <span className="slide-in flex items-center gap-1.5 text-foreground">
                <ChevronRight className="w-3 h-3" />
                {SLICE_LABEL[level]}
              </span>
            )}
          </div>
          <p className="mt-0.5 font-mono text-xs text-muted">
            {largest ? (
              <>
                MAX <span className="text-foreground">{"strategy" in largest ? `${largest.symbol} ${largest.strategy}` : largest.symbol}</span>{" "}
                <span className={largest.pctOfAccount > limit ? "text-warning" : "text-foreground"}>{pct(largest.pctOfAccount)}</span>
                {over.length > 0 && <span className="text-warning"> · ▲ {over.length} over {pct(limit, 0)}</span>}
              </>
            ) : (
              "No positions"
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono">
          <label className="flex items-center gap-1.5 text-[11px] text-muted">
            LIMIT
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="rounded-md border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
            >
              {LIMITS.map((l) => (
                <option key={l} value={l}>
                  {pct(l, 0)}
                </option>
              ))}
            </select>
          </label>
          <Toggle
            value={root}
            onChange={(v) => {
              clearTimers();
              setLevel(null);
              setPhase("idle");
              setSelected(null);
              setRoot(v);
            }}
            options={[
              ["categories", "Categories", PieChart],
              ["positions", "Positions", Rows3],
            ]}
          />
          <Toggle
            value={mode}
            onChange={setMode}
            options={[
              ["pie", "Pie", PieChart],
              ["bars", "Bars", BarChart3],
            ]}
          />
        </div>
      </header>

      <div className="relative mt-3 grid items-center gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <PieStage
          rootNodes={rootNodes}
          categoryNodes={categoryNodes}
          stockNodes={stockNodes}
          level={level}
          phase={phase}
          levelMid={levelMid}
          flips={flips}
          selected={selected}
          hovered={hovered}
          mode={mode}
          center={center}
          ring={ring}
          onRing={() => choose("c:SPECULATION")}
          updatedAt={live?.serverTime ?? null}
          onChoose={onChoose}
          onHover={setHovered}
          onCenter={zoomOut}
        />

        <div className="min-w-0">
          {selNode?.tradeId && tradeById.get(selNode.tradeId) ? (
            <TradePanel wedge={selNode} trade={tradeById.get(selNode.tradeId)!} limit={limit} onClose={() => setSelected(null)} />
          ) : selNode?.underlyingId && byId.get(selNode.underlyingId) ? (
            <PositionPanel
              wedge={selNode}
              holding={byId.get(selNode.underlyingId)!}
              info={styles[selNode.underlyingId]}
              limit={limit}
              onStyle={setStyle}
              onClose={() => setSelected(null)}
            />
          ) : openSlice ? (
            <CategoryPanel
              slice={openSlice}
              limit={limit}
              styles={styles}
              colors={Object.fromEntries(stockNodes(openSlice.key).map((n) => [n.key.replace(/^s:/, "h:"), n.color]))}
              hovered={hovered?.replace(/^s:/, "h:") ?? null}
              onHover={(k) => setHovered(k ? k.replace(/^h:/, "s:") : null)}
              onStyle={setStyle}
              onClose={zoomOut}
            />
          ) : (
            <Legend wedges={level ? [] : rootNodes} view={root} limit={limit} hovered={hovered} onHover={setHovered} onSelect={choose} />
          )}
          {Math.abs(allocation.optionValue) >= 1 && (
            <p className="mt-3 font-mono text-[11px] text-muted">
              Options {allocation.optionValue < 0 ? "net short " : "+"}
              {money(Math.abs(allocation.optionValue))} at market: in net liq, not drawn. The ring shows their risk.
            </p>
          )}
          {Math.abs(futures) >= 1 && (
            <p className="mt-3 font-mono text-[11px] text-muted">
              Futures account {money(futures)}: in net liq, not drawn.
            </p>
          )}
          <p className="mt-3 font-mono text-[11px] text-muted">
            {level ? "Click the center or the breadcrumb to zoom out." : root === "categories" ? "Click a category to zoom in. Move over the chart to tilt it." : "Click a position for its size against your limit."}
          </p>
        </div>
      </div>
    </section>
  );
}

function Toggle<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, string, typeof PieChart])[];
}) {
  return (
    <div className="flex rounded-lg border border-border bg-background p-0.5 text-xs" role="tablist">
      {options.map(([v, label, Icon]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={value === v}
          onClick={() => onChange(v)}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all duration-200 ${value === v ? "bg-card text-accent shadow-card" : "text-muted hover:text-foreground"}`}
        >
          <Icon className="w-3.5 h-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
}
