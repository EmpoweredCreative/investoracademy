"use client";

import { useEffect, useMemo, useState } from "react";
import type { CoreStock, IncomeKind, IncomePoint } from "@/lib/core/summary";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usd0 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const short = (t: number) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
const long = (t: number) => new Date(t).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const DAY = 86_400_000;
const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);

const REASON: Record<string, string> = {
  EXPIRED: "expired",
  CLOSED: "bought back",
  ASSIGNED: "assigned",
  EXERCISED: "exercised",
  ROLLED: "rolled",
};

/** Calls, puts, spreads, dividends: the validated categorical slots 1–4 (light and dark steps in brand-card.css). */
export const KIND: Record<IncomeKind, { label: string; color: string }> = {
  CALL: { label: "Calls", color: "var(--wheel-call)" },
  PUT: { label: "Puts", color: "var(--wheel-put)" },
  SPREAD: { label: "Credit spreads", color: "var(--wheel-spread)" },
  DIVIDEND: { label: "Dividends", color: "var(--wheel-dividend)" },
};
const KINDS = Object.keys(KIND) as IncomeKind[];

type Tab = "cost" | "monthly";

/**
 * How the wheel is working on one stock. "Cost vs price" puts your cost per share
 * (stepping down with every trade) against the stock's daily price and Schwab's basis,
 * all in $/share on one axis. "Monthly income" stacks each month's wheel income by type.
 */
export function WheelChart({ stock: s }: { stock: CoreStock }) {
  const canCost = s.shares > 0 && s.cost.taxBasisPerShare != null && s.cost.yourCostPerShare != null;
  const [tab, setTab] = useState<Tab>(canCost ? "cost" : "monthly");
  if (!s.incomeSeries.length) return null;
  const active = canCost ? tab : "monthly";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1" role="tablist" aria-label={`${s.symbol} charts`}>
        {canCost && <TabButton on={active === "cost"} onClick={() => setTab("cost")} label="Cost vs price" />}
        <TabButton on={active === "monthly"} onClick={() => setTab("monthly")} label="Monthly income" />
      </div>
      {active === "cost" ? <CostVsPrice stock={s} /> : <MonthlyIncome stock={s} />}
    </div>
  );
}

function TabButton({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${on ? "bg-brand-soft text-brand" : "text-muted hover:text-foreground"}`}
    >
      {label}
    </button>
  );
}

// ── Cost vs price ────────────────────────────────────────────────

const W = 640;
const H = 200;
const TOP = 10;
const BOTTOM = 10;

function usePrices(symbol: string, from: string) {
  const [state, setState] = useState<{ key: string; points: { t: number; close: number }[] | null; failed: boolean }>({ key: "", points: null, failed: false });
  const key = `${symbol}:${from}`;
  useEffect(() => {
    let live = true;
    fetch(`/api/market/history/${encodeURIComponent(symbol)}?from=${from}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("history"))))
      .then((d: { points: { t: string; close: number }[] }) => {
        if (live) setState({ key, points: d.points.map((p) => ({ t: new Date(p.t).getTime(), close: p.close })), failed: false });
      })
      .catch(() => live && setState({ key, points: null, failed: true }));
    return () => {
      live = false;
    };
  }, [symbol, from, key]);
  return state.key === key ? state : { key, points: null, failed: false };
}

function CostVsPrice({ stock: s }: { stock: CoreStock }) {
  const series = s.incomeSeries;
  const first = new Date(series[0].date).getTime();
  const from = dayKey(Math.min(first, Date.now() - 90 * DAY) - 14 * DAY);
  const { points, failed } = usePrices(s.symbol, from);
  const [hover, setHover] = useState<number | null>(null);

  const yourCost = s.cost.yourCostPerShare!;
  const basis = s.cost.taxBasisPerShare!;
  const total = s.income.total;

  const model = useMemo(() => {
    if (!points?.length) return null;
    // Your cost on a day = today's cost plus the wheel income still to come, spread over today's shares.
    let i = 0;
    let cum = 0;
    const days = points.map((p) => {
      const end = p.t + DAY;
      while (i < series.length && new Date(series[i].date).getTime() < end) cum += series[i++].amount;
      return { t: p.t, price: p.close, cost: yourCost + (total - cum) / s.shares };
    });
    const lo = Math.min(...days.map((d) => Math.min(d.price, d.cost)), basis);
    const hi = Math.max(...days.map((d) => Math.max(d.price, d.cost)), basis);
    const pad = (hi - lo) * 0.08 || 1;
    const y0 = lo - pad;
    const y1 = hi + pad;
    const t0 = days[0].t;
    const t1 = days.at(-1)!.t;
    const x = (t: number) => ((t - t0) / Math.max(t1 - t0, DAY)) * W;
    const y = (v: number) => TOP + (1 - (v - y0) / (y1 - y0)) * (H - TOP - BOTTOM);

    const pricePath = days.map((d, k) => `${k ? "L" : "M"} ${x(d.t)} ${y(d.price)}`).join(" ");
    let costPath = `M ${x(days[0].t)} ${y(days[0].cost)}`;
    for (const d of days.slice(1)) costPath += ` H ${x(d.t)} V ${y(d.cost)}`;

    // Shade the gap: ahead where the price is over your cost, behind where it's under.
    const bands: { ahead: boolean; d: string }[] = [];
    let run: typeof days = [];
    const flush = () => {
      if (run.length < 2) return;
      const top = run.map((d, k) => `${k ? "L" : "M"} ${x(d.t)} ${y(d.price)}`).join(" ");
      const back = [...run].reverse().map((d) => `L ${x(d.t)} ${y(d.cost)}`).join(" ");
      bands.push({ ahead: run[0].price >= run[0].cost, d: `${top} ${back} Z` });
    };
    for (const d of days) {
      if (run.length && d.price >= d.cost !== run[0].price >= run[0].cost) {
        flush();
        run = [run.at(-1)!];
      }
      run.push(d);
    }
    flush();

    // Trades in the window, one marker per day.
    const byDay = new Map<string, IncomePoint[]>();
    for (const p of series) {
      const t = new Date(p.date).getTime();
      if (t < t0 - DAY) continue;
      const k = dayKey(t);
      byDay.set(k, [...(byDay.get(k) ?? []), p]);
    }
    const markers = [...byDay].map(([k, ps]) => {
      const t = new Date(ps[0].date).getTime();
      const idx = days.findIndex((d) => d.t + DAY > t);
      const d = days[idx === -1 ? days.length - 1 : idx];
      return { key: k, idx: idx === -1 ? days.length - 1 : idx, x: x(d.t), y: y(d.cost), trades: ps };
    });

    const ticks = [y1 - pad, (y0 + y1) / 2, y0 + pad].map((v) => ({ v, y: y(v) }));
    return { days, x, y, pricePath, costPath, bands, markers, ticks, basisY: y(basis) };
  }, [points, series, yourCost, total, s.shares, basis]);

  if (failed) return <p className="py-6 text-center text-xs text-muted">Price history isn&apos;t available right now.</p>;
  if (!model) return <div className="h-[200px] animate-pulse rounded-lg bg-border/30" />;

  const { days, x, y } = model;
  const h = hover != null ? days[hover] : null;
  const hTrades = h ? model.markers.find((m) => m.idx === hover)?.trades ?? [] : [];
  const nearest = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let k = 1; k < days.length; k++) if (Math.abs(x(days[k].t) - px) < Math.abs(x(days[best].t) - px)) best = k;
    return best;
  };
  const now = days.at(-1)!;
  const cushion = now.price - now.cost;
  const leftPct = h ? (x(h.t) / W) * 100 : 0;

  return (
    <div className="space-y-2">
      <p className="text-sm">
        Wheel income took your cost from <span className="font-semibold tabular-nums">{usd(basis)}</span> to{" "}
        <span className="font-semibold tabular-nums text-brand">{usd(yourCost)}</span> a share.{" "}
        <span className={cushion >= 0 ? "text-success" : "text-danger"}>
          The price is {usd(Math.abs(cushion))} {cushion >= 0 ? "above" : "below"} it
        </span>
        <span className="text-muted"> ({cushion >= 0 ? "+" : "−"}{usd0(Math.abs(cushion) * s.shares)} on {s.shares.toLocaleString()} shares).</span>
      </p>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <Key line="var(--fg)" faded label="Price" />
        <Key line="var(--brand)" label="Your cost" />
        <Key line="var(--muted)" dashed label="Tax basis" />
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-sm" style={{ background: "color-mix(in srgb, var(--success) 22%, transparent)" }} /> Price above your cost
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-sm" style={{ background: "color-mix(in srgb, var(--danger) 22%, transparent)" }} /> Below
        </span>
      </div>

      <div
        className="relative h-[200px] cursor-crosshair select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        tabIndex={0}
        role="img"
        aria-label={`${s.symbol}: your cost per share ${usd(yourCost)}, tax basis ${usd(basis)}, price ${usd(now.price)}. Use the arrow keys to step through days.`}
        onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") setHover((k) => Math.min(days.length - 1, (k ?? days.length - 2) + 1));
          else if (e.key === "ArrowLeft") setHover((k) => Math.max(0, (k ?? days.length) - 1));
          else if (e.key === "End") setHover(days.length - 1);
          else if (e.key === "Home") setHover(0);
          else return;
          e.preventDefault();
        }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          {model.ticks.map((t) => (
            <line key={t.v} x1={0} x2={W} y1={t.y} y2={t.y} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {model.bands.map((b, k) => (
            <path key={k} d={b.d} fill={`color-mix(in srgb, var(${b.ahead ? "--success" : "--danger"}) 16%, transparent)`} />
          ))}
          <line x1={0} x2={W} y1={model.basisY} y2={model.basisY} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
          <path d={model.pricePath} fill="none" stroke="var(--fg)" strokeOpacity={0.55} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={model.costPath} fill="none" stroke="var(--brand)" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {h && <line x1={x(h.t)} x2={x(h.t)} y1={0} y2={H} stroke="var(--muted)" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
        </svg>

        {/* Y labels, trade markers and the hover dots live in HTML so they don't stretch with the plot. */}
        {model.ticks.map((t) => (
          <span key={t.v} className="pointer-events-none absolute left-0 -translate-y-full pb-0.5 text-[10px] tabular-nums text-muted" style={{ top: `${(t.y / H) * 100}%` }}>
            {usd0(t.v)}
          </span>
        ))}
        {model.markers.map((m) => (
          <span
            key={m.key}
            className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--card)] transition-transform ${hover === m.idx ? "scale-150" : ""}`}
            style={{
              left: `${(m.x / W) * 100}%`,
              top: `${(m.y / H) * 100}%`,
              width: 10,
              height: 10,
              background: m.trades.some((t) => t.amount < 0) && m.trades.reduce((a, t) => a + t.amount, 0) < 0 ? "var(--danger)" : "var(--brand)",
            }}
          />
        ))}
        {h && (
          <>
            <span className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--fg)]" style={{ left: `${leftPct}%`, top: `${(y(h.price) / H) * 100}%` }} />
            <span className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--brand)]" style={{ left: `${leftPct}%`, top: `${(y(h.cost) / H) * 100}%` }} />
            <Tooltip leftPct={leftPct}>
              <p className="text-[11px] text-muted">{long(h.t)}</p>
              <TipRow color="var(--fg)" label="Price" value={usd(h.price)} />
              <TipRow color="var(--brand)" label="Your cost" value={usd(h.cost)} />
              <TipRow color="var(--muted)" dashed label="Tax basis" value={usd(basis)} />
              <p className={`mt-1 border-t border-border pt-1 text-xs font-medium tabular-nums ${h.price >= h.cost ? "text-success" : "text-danger"}`}>
                {h.price >= h.cost ? "+" : "−"}
                {usd(Math.abs(h.price - h.cost))}/sh · {h.price >= h.cost ? "+" : "−"}
                {usd0(Math.abs(h.price - h.cost) * s.shares)} vs your cost
              </p>
              {hTrades.length > 0 && (
                <ul className="mt-1 space-y-0.5 border-t border-border pt-1">
                  {hTrades.map((t, k) => (
                    <li key={k} className="flex justify-between gap-3 text-xs">
                      <span>
                        {t.label}
                        {t.reason && <span className="text-muted"> · {REASON[t.reason] ?? t.reason.toLowerCase()}</span>}
                      </span>
                      <span className={`font-semibold tabular-nums ${t.amount < 0 ? "text-danger" : "text-success"}`}>
                        {t.amount >= 0 ? "+" : ""}
                        {usd(t.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Tooltip>
          </>
        )}
      </div>
      <div className="flex justify-between text-[10px] tabular-nums text-muted">
        <span>{short(days[0].t)}</span>
        <span>{short(days[Math.floor(days.length / 2)].t)}</span>
        <span>{short(now.t)}</span>
      </div>
    </div>
  );
}

// ── Monthly income ───────────────────────────────────────────────

function MonthlyIncome({ stock: s }: { stock: CoreStock }) {
  const [hover, setHover] = useState<number | null>(null);

  const model = useMemo(() => {
    const series = s.incomeSeries;
    const start = new Date(series[0].date);
    const now = new Date();
    const months: { key: string; t: number; byKind: Record<IncomeKind, number>; net: number; trades: Set<string> }[] = [];
    for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d <= now; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, t: d.getTime(), byKind: { CALL: 0, PUT: 0, SPREAD: 0, DIVIDEND: 0 }, net: 0, trades: new Set() });
    }
    const idx = new Map(months.map((m, i) => [m.key, i]));
    const tradeNet = new Map<string, number>();
    for (const p of series) {
      const d = new Date(p.date);
      const m = months[idx.get(`${d.getFullYear()}-${d.getMonth()}`) ?? -1];
      if (!m) continue;
      m.byKind[p.kind] += p.amount;
      m.net += p.amount;
      if (p.kind !== "DIVIDEND") {
        m.trades.add(p.trade);
        tradeNet.set(p.trade, (tradeNet.get(p.trade) ?? 0) + p.amount);
      }
    }
    const days = Math.max(30, (now.getTime() - start.getTime()) / DAY);
    const perMonth = s.income.total / (days / 30.44);
    const invested = (s.cost.taxBasisPerShare ?? 0) * s.shares;
    const yieldPct = invested > 0 ? (s.income.total / invested) * (365 / days) * 100 : null;
    const trades = [...tradeNet.values()];
    const wins = trades.filter((v) => v > 0).length;
    const best = months.reduce((b, m) => (m.net > b.net ? m : b), months[0]);
    // Scale: positive stacks up, any losing slice hangs below zero.
    const hi = Math.max(...months.map((m) => KINDS.reduce((a, k) => a + Math.max(0, m.byKind[k]), 0)), 1);
    const lo = Math.min(...months.map((m) => KINDS.reduce((a, k) => a + Math.min(0, m.byKind[k]), 0)), 0);
    return { months, perMonth, yieldPct, wins, tradeCount: trades.length, best, hi, lo, present: KINDS.filter((k) => months.some((m) => m.byKind[k] !== 0)) };
  }, [s]);

  const { months, hi, lo } = model;
  const span = hi - lo;
  const zeroPct = (hi / span) * 100;
  const hm = hover != null ? months[hover] : null;
  const monthName = (t: number, opts: Intl.DateTimeFormatOptions = { month: "short" }) => new Date(t).toLocaleDateString([], opts);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label="Per month" value={usd0(model.perMonth)} sub="average since the first trade" />
        <Kpi label="Yield on cost" value={model.yieldPct != null ? `${model.yieldPct.toFixed(1)}%` : "—"} sub="a year, on what you paid" />
        <Kpi label="Winning trades" value={model.tradeCount ? `${model.wins} of ${model.tradeCount}` : "—"} sub={model.tradeCount ? `${Math.round((model.wins / model.tradeCount) * 100)}% closed for a profit` : undefined} />
        <Kpi label="Best month" value={usd0(model.best.net)} sub={monthName(model.best.t, { month: "long", year: "numeric" })} />
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {model.present.map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: KIND[k].color }} />
            {KIND[k].label} <span className="tabular-nums text-foreground">{usd0(months.reduce((a, m) => a + m.byKind[k], 0))}</span>
          </span>
        ))}
      </div>

      <div className="relative" onPointerLeave={() => setHover(null)}>
        <div className="relative flex h-[160px] items-stretch gap-1.5" role="list" aria-label="Wheel income by month">
          <div className="pointer-events-none absolute inset-x-0 border-t border-border" style={{ top: `${zeroPct}%` }} />
          {months.map((m, i) => (
            <button
              key={m.key}
              type="button"
              role="listitem"
              aria-label={`${monthName(m.t, { month: "long", year: "numeric" })}: ${usd(m.net)}`}
              className={`group/bar relative flex-1 rounded-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--brand)] ${hover === i ? "bg-brand-soft" : ""}`}
              onPointerEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              {/* Positive slices stack up from zero, 2px apart; a losing slice hangs below. */}
              <span className="absolute inset-x-[18%] flex flex-col-reverse gap-[2px]" style={{ bottom: `${100 - zeroPct}%`, top: 0 }}>
                {KINDS.filter((k) => m.byKind[k] > 0).map((k, j, arr) => (
                  <span
                    key={k}
                    className={`grow-y w-full ${j === arr.length - 1 ? "rounded-t-[4px]" : ""}`}
                    style={{ height: `${(m.byKind[k] / span) * 100 * (100 / zeroPct)}%`, background: KIND[k].color, animationDelay: `${i * 40}ms` }}
                  />
                ))}
              </span>
              {KINDS.some((k) => m.byKind[k] < 0) && (
                <span className="absolute inset-x-[18%] flex flex-col gap-[2px]" style={{ top: `${zeroPct}%`, bottom: 0 }}>
                  {KINDS.filter((k) => m.byKind[k] < 0).map((k, j, arr) => (
                    <span
                      key={k}
                      className={`w-full opacity-60 ${j === arr.length - 1 ? "rounded-b-[4px]" : ""}`}
                      style={{
                        height: `${(-m.byKind[k] / span) * 100 * (100 / (100 - zeroPct || 1))}%`,
                        background: `repeating-linear-gradient(45deg, ${KIND[k].color} 0 3px, transparent 3px 6px)`,
                      }}
                    />
                  ))}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="mt-1 flex gap-1.5 text-[10px] text-muted">
          {months.map((m, i) => (
            <span key={m.key} className="flex-1 text-center">
              {months.length <= 8 || i % Math.ceil(months.length / 8) === 0 ? monthName(m.t) : ""}
            </span>
          ))}
        </div>

        {hm && (
          <Tooltip leftPct={((hover! + 0.5) / months.length) * 100}>
            <p className="text-[11px] text-muted">{monthName(hm.t, { month: "long", year: "numeric" })}</p>
            <p className="text-sm font-semibold tabular-nums">{usd(hm.net)}</p>
            {KINDS.filter((k) => hm.byKind[k] !== 0).map((k) => (
              <TipRow key={k} color={KIND[k].color} label={KIND[k].label} value={usd(hm.byKind[k])} />
            ))}
            <p className="mt-1 border-t border-border pt-1 text-[11px] text-muted">
              {hm.trades.size ? `${hm.trades.size} trade${hm.trades.size === 1 ? "" : "s"} closed` : "No trades closed"}
            </p>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

// ── Shared bits ──────────────────────────────────────────────────

function Tooltip({ leftPct, children }: { leftPct: number; children: React.ReactNode }) {
  const right = leftPct > 55;
  return (
    <div
      className="pointer-events-none absolute top-2 z-10 min-w-[11rem] max-w-[15rem] rounded-lg border border-border bg-card/95 px-3 py-2 shadow-lg backdrop-blur"
      style={right ? { right: `calc(${100 - leftPct}% + 12px)` } : { left: `calc(${leftPct}% + 12px)` }}
    >
      {children}
    </div>
  );
}

function TipRow({ color, label, value, dashed }: { color: string; label: string; value: string; dashed?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="flex items-center gap-1.5 text-muted">
        <span className="w-3" style={{ borderTop: `2px ${dashed ? "dashed" : "solid"} ${color}` }} />
        {label}
      </span>
      <span className="font-semibold tabular-nums text-foreground">{value}</span>
    </div>
  );
}

function Key({ line, label, dashed, faded }: { line: string; label: string; dashed?: boolean; faded?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="w-4" style={{ borderTop: `2px ${dashed ? "dashed" : "solid"} ${line}`, opacity: faded ? 0.55 : 1 }} />
      {label}
    </span>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card/70 px-3 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="text-base font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] leading-tight text-muted">{sub}</div>}
    </div>
  );
}
