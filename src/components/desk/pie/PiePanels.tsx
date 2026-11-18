"use client";

import { X } from "lucide-react";
import type { LiveAccount } from "@/components/live/LiveProvider";
import {
  SLICE_COLOR,
  SLICE_LABEL,
  STYLE_COLOR,
  STYLE_LABEL,
  type AllocationSlice,
  type Slice,
  type SpecTrade,
  type Style,
} from "@/lib/portfolio/allocation";

export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;
export const expiry = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null;

export interface StyleInfo {
  style: Style;
  auto: boolean;
  yield: number | null;
}

/** What the panels need to know about a wedge. */
export interface Wedge {
  key: string;
  label: string;
  value: number;
  pct: number;
  color: string;
  opacity: number;
  slice: Slice;
  underlyingId?: string;
  tradeId?: string;
  style?: Style;
  /** Shorter name for the chart's leader label, e.g. "RUT · IC". */
  short?: string;
  /** What the legend shows when it isn't the wedge's own size (Speculation shows its capital at risk). */
  display?: { value: number; pct: number };
  /** Second line in the legend, e.g. the style mix inside Core investments. */
  note?: string;
}

export function Legend({
  wedges,
  view,
  limit,
  hovered,
  onHover,
  onSelect,
}: {
  wedges: Wedge[];
  view: "categories" | "positions";
  limit: number;
  hovered: string | null;
  onHover: (k: string | null) => void;
  onSelect: (k: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted mb-2">{view === "categories" ? "Click a category to open it" : "Click a position for details"}</p>
      {wedges.map((w, i) => {
        const over = (w.underlyingId || w.tradeId) && w.pct > limit;
        return (
          <button
            key={w.key}
            type="button"
            onClick={() => onSelect(w.key)}
            onPointerEnter={() => onHover(w.key)}
            onPointerLeave={() => onHover(null)}
            className={`rise-in stagger grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-lg px-2 py-1.5 text-left text-sm transition-colors ${hovered === w.key ? "bg-card-hover" : ""}`}
            style={{ ["--i" as string]: i }}
          >
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: w.color, opacity: w.opacity }} />
            <span className="truncate font-medium">
              {w.label}
              {view === "positions" && (w.style || w.tradeId) && (
                <span className="ml-1.5 text-[11px] text-muted font-normal">{w.style ? STYLE_LABEL[w.style] : SLICE_LABEL.SPECULATION}</span>
              )}
            </span>
            <span className="num text-muted text-xs">{money(w.display?.value ?? w.value)}</span>
            <span className={`num min-w-14 whitespace-nowrap text-right font-semibold ${over ? "text-warning" : ""}`}>
              {over && "▲ "}
              {pct(w.display?.pct ?? w.pct)}
            </span>
            {w.note && <span className="col-start-2 col-span-3 truncate text-[11px] text-muted">{w.note}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function StylePicker({ value, auto, onChange }: { value: Style; auto: boolean; onChange: (s: Style | null) => void }) {
  return (
    <select
      value={auto ? "" : value}
      onChange={(e) => onChange(e.target.value ? (e.target.value as Style) : null)}
      onClick={(e) => e.stopPropagation()}
      className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px]"
      aria-label="Category"
    >
      <option value="">Auto ({STYLE_LABEL[value]})</option>
      <option value="CORE">{STYLE_LABEL.CORE}</option>
      <option value="GROWTH">{STYLE_LABEL.GROWTH}</option>
      <option value="DIVIDEND">{STYLE_LABEL.DIVIDEND}</option>
    </select>
  );
}

/** Position size: a bar against the whole account, with the limit marked. */
function SizeBar({ share, max, limit, color, delay }: { share: number; max: number; limit: number; color: string; delay: number }) {
  const over = share > limit;
  return (
    <div className="relative mt-2 h-2 rounded-full bg-border/60">
      <div className="grow-x flex h-2 overflow-hidden rounded-full" style={{ width: `${(share / max) * 100}%`, ["--d" as string]: `${delay}ms` }}>
        {/* Up to the limit: solid. Past it: striped, so "too big" doesn't rely on color. */}
        <div className="h-full" style={{ width: `${(Math.min(share, limit) / share) * 100}%`, background: color }} />
        {over && (
          <div
            className="h-full flex-1"
            style={{ background: `repeating-linear-gradient(135deg, ${color} 0 3px, color-mix(in srgb, ${color} 35%, transparent) 3px 6px)` }}
          />
        )}
      </div>
      <div className="absolute -top-1 h-4 w-px bg-foreground/50" style={{ left: `${(limit / max) * 100}%` }} title={`${pct(limit, 0)} limit`} />
    </div>
  );
}

export function CategoryPanel({
  slice,
  limit,
  styles,
  colors,
  hovered,
  onHover,
  onStyle,
  onClose,
}: {
  slice: AllocationSlice;
  limit: number;
  styles: Record<string, StyleInfo>;
  /** Each row's wedge color, keyed like the hover keys (h:<id>, h:t:<id>), so bar and wedge match. */
  colors: Record<string, string>;
  hovered: string | null;
  onHover: (k: string | null) => void;
  onStyle: (id: string, s: Style | null) => void;
  onClose: () => void;
}) {
  const shares = [...slice.holdings.map((h) => h.pctOfAccount), ...slice.trades.map((t) => t.pctOfAccount)];
  const max = Math.max(...shares, limit);
  const rowClass = (key: string) =>
    `rise-in stagger rounded-lg border px-3 py-2 transition-colors ${hovered === key ? "border-accent/40 bg-card-hover" : "border-border"}`;
  let row = 1;

  return (
    <div key={slice.key} className="slide-in space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 font-semibold">
            <span className="h-3 w-3 rounded-sm" style={{ background: SLICE_COLOR[slice.key] }} />
            {SLICE_LABEL[slice.key]}
            <span className="num text-muted font-normal text-sm">
              {slice.key === "SPECULATION"
                ? `${money(slice.trades.reduce((s, t) => s + t.value, 0))} at risk · ${pct(slice.trades.reduce((s, t) => s + t.pctOfAccount, 0))}`
                : `${money(slice.value)} · ${pct(slice.pct)}`}
            </span>
          </p>
          <p className="text-[11px] text-muted mt-0.5">
            {slice.key === "INVESTMENTS"
              ? `${slice.holdings.length} position${slice.holdings.length === 1 ? "" : "s"} · bars show share of the whole account`
              : `${slice.trades.length} open trade${slice.trades.length === 1 ? "" : "s"} · bars show each one's capital at risk against the account`}
          </p>
        </div>
        <button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close">
          <X className="w-4 h-4" />
        </button>
      </div>

      {slice.styles.map((st) => (
        <div key={st.style} className="space-y-2">
          <div className="rise-in stagger flex items-baseline justify-between gap-2 text-xs" style={{ ["--i" as string]: row++ }}>
            <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wide">
              <span className="h-2 w-2 rounded-sm" style={{ background: STYLE_COLOR[st.style] }} />
              {STYLE_LABEL[st.style]}
            </span>
            <span className="num text-muted">
              {money(st.value)} · {pct(st.pctOfSlice)} of core
            </span>
          </div>
          {slice.holdings
            .filter((h) => h.style === st.style)
            .map((h) => {
              const over = h.pctOfAccount > limit;
              const info = styles[h.underlyingId];
              const key = `h:${h.underlyingId}`;
              const i = row++;
              return (
                <div key={h.underlyingId} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)} className={rowClass(key)} style={{ ["--i" as string]: i }}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-semibold">{h.symbol}</span>
                    <span className="flex items-center gap-2">
                      {info && <StylePicker value={info.style} auto={info.auto} onChange={(s) => onStyle(h.underlyingId, s)} />}
                      <span className="num text-muted text-xs">{money(h.value)}</span>
                    </span>
                  </div>
                  <SizeBar share={h.pctOfAccount} max={max} limit={limit} color={colors[key] ?? STYLE_COLOR[h.style]} delay={200 + i * 60} />
                  <div className="mt-1 flex justify-between text-[11px] text-muted num">
                    <span className={over ? "text-warning font-medium" : ""}>
                      {over && "▲ Over limit · "}
                      {pct(h.pctOfAccount)} of account
                    </span>
                    <span>
                      {pct(h.pctOfSlice)} of core
                      {info?.yield != null && info.yield > 0 ? ` · ${pct(info.yield)} yield` : ""}
                    </span>
                  </div>
                </div>
              );
            })}
        </div>
      ))}

      {slice.trades.length > 0 && (
        <div className="space-y-2">
          {slice.trades.map((t) => {
            const over = t.pctOfAccount > limit;
            const key = `h:t:${t.id}`;
            const i = row++;
            return (
              <div key={t.id} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)} className={rowClass(key)} style={{ ["--i" as string]: i }}>
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate">
                    <span className="font-semibold">{t.symbol}</span> <span className="text-muted">{t.strategy}</span>
                  </span>
                  <span className="num text-muted text-xs">{money(t.value)}</span>
                </div>
                <p className="num mt-0.5 truncate text-[11px] text-muted">
                  {t.legs}
                  {expiry(t.expiration) && ` · exp ${expiry(t.expiration)}`}
                </p>
                <SizeBar share={t.pctOfAccount} max={max} limit={limit} color={colors[key] ?? SLICE_COLOR.SPECULATION} delay={200 + i * 60} />
                <div className="mt-1 flex justify-between text-[11px] text-muted num">
                  <span className={over ? "text-warning font-medium" : ""}>
                    {over && "▲ Over limit · "}
                    {pct(t.pctOfAccount)} of account
                  </span>
                  <span>{t.premium >= 0 ? `${money(t.premium)} credit` : `${money(-t.premium)} paid`}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Details({ rows }: { rows: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([k, v, cls], i) => (
        <div key={k} className="rise-in stagger flex justify-between gap-3" style={{ ["--i" as string]: i }}>
          <dt className="text-muted">{k}</dt>
          <dd className={`num font-medium ${cls ?? ""}`}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function PanelHead({ wedge, title, sub, onClose }: { wedge: Wedge; title: string; sub?: string | null; onClose: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <p className="flex min-w-0 items-center gap-2 font-semibold">
        <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: wedge.color, opacity: wedge.opacity }} />
        {title}
        {sub && <span className="text-muted font-normal text-sm truncate">{sub}</span>}
      </p>
      <button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

export function PositionPanel({
  wedge,
  holding,
  info,
  limit,
  onStyle,
  onClose,
}: {
  wedge: Wedge;
  holding: LiveAccount["holdings"][number];
  info: StyleInfo | undefined;
  limit: number;
  onStyle: (id: string, s: Style | null) => void;
  onClose: () => void;
}) {
  const over = wedge.pct > limit;
  return (
    <div key={wedge.key} className="slide-in space-y-3">
      <PanelHead wedge={wedge} title={holding.symbol} sub={holding.name} onClose={onClose} />
      {over && <p className="text-xs text-warning">▲ Above your {pct(limit, 0)} position limit</p>}
      <Details
        rows={[
          ["Value", money(holding.value)],
          ["Share of account", pct(wedge.pct), over ? "text-warning" : undefined],
          ["Shares", holding.shares.toLocaleString()],
          ["Price", holding.price != null ? `$${holding.price.toFixed(2)}` : "—"],
          ["Today", holding.changePct != null ? `${holding.changePct >= 0 ? "+" : ""}${holding.changePct.toFixed(2)}%` : "—", (holding.changePct ?? 0) >= 0 ? "text-success" : "text-danger"],
          ["Unrealized", holding.unrealized != null ? money(holding.unrealized) : "—", (holding.unrealized ?? 0) >= 0 ? "text-success" : "text-danger"],
          ["Dividend yield", info?.yield ? pct(info.yield, 2) : "None"],
        ]}
      />
      {info && (
        <label className="flex items-center gap-2 text-xs text-muted">
          Category <StylePicker value={info.style} auto={info.auto} onChange={(s) => onStyle(holding.underlyingId, s)} />
        </label>
      )}
    </div>
  );
}

export function TradePanel({ wedge, trade, limit, onClose }: { wedge: Wedge; trade: SpecTrade; limit: number; onClose: () => void }) {
  const over = wedge.pct > limit;
  return (
    <div key={wedge.key} className="slide-in space-y-3">
      <PanelHead wedge={wedge} title={trade.symbol} sub={trade.strategy} onClose={onClose} />
      {over && <p className="text-xs text-warning">▲ Above your {pct(limit, 0)} position limit</p>}
      <Details
        rows={[
          ["Capital committed", money(trade.value)],
          ["Share of account", pct(wedge.pct), over ? "text-warning" : undefined],
          ["Legs", trade.legs],
          ["Expires", expiry(trade.expiration) ?? "—"],
          trade.premium >= 0 ? ["Credit received", money(trade.premium), "text-success"] : ["Premium paid", money(-trade.premium)],
          ["Held from cash", trade.collateral > 0 ? money(trade.collateral) : "None"],
        ]}
      />
      <p className="text-[11px] text-muted">
        {trade.premium >= 0 ? "Credit trade: sized by the reserve held against its max loss." : "Debit trade: sized by the premium paid, its max loss."}
      </p>
    </div>
  );
}
