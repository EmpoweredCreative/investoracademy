"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Pencil, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { CoreStock } from "@/lib/core/summary";
import { useBrand, useCountUp } from "./brand";
import { WheelChart } from "./WheelChart";
import "./brand-card.css";

export const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

const GROUP_BADGE: Record<CoreStock["group"], { label: string; variant: "core" | "success" | "warning" | "default" }> = {
  BUILDING: { label: "Building", variant: "core" },
  GOAL_REACHED: { label: "Goal reached", variant: "success" },
  EXITING: { label: "Exiting", variant: "warning" },
  PAST: { label: "Closed", variant: "default" },
};

type Panel = "cost" | "income" | "spend";

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Something went wrong");
  return res.json();
}

/**
 * One core stock, dressed in its company's logo and brand color: shares toward its
 * goal, what wheel income has done to its cost, and its premium. Each tile opens
 * the detail behind its number.
 */
export function CoreStockCard({ accountId, stock: s, onChange }: { accountId: string; stock: CoreStock; onChange: () => void }) {
  const brand = useBrand(s.symbol);
  const [editing, setEditing] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const badge = GROUP_BADGE[s.group];
  const goalPct = s.goal ? Math.min(100, (s.shares / s.goal.shares) * 100) : null;
  const yourCost = s.cost.yourCostPerShare;
  const lowered = s.cost.taxBasisPerShare != null && yourCost != null ? s.cost.taxBasisPerShare - yourCost : null;

  const costShown = useCountUp(s.shares > 0 ? (yourCost ?? 0) : (s.cost.result ?? 0));
  const incomeShown = useCountUp(s.income.total);
  const availableShown = useCountUp(s.available);

  const style = {
    ...(brand.hue != null ? { "--brand-h": String(brand.hue), "--brand-s": `${brand.sat}%` } : {}),
  } as CSSProperties;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      onChange();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));

  return (
    <div
      className="brand-card space-y-5 rounded-2xl border border-border bg-card p-6 shadow-card"
      style={style}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
      }}
    >
      {brand.logo && !brand.boxed ? (
        // eslint-disable-next-line @next/next/no-img-element -- a decorative watermark from our logo proxy
        <img src={brand.logo} alt="" aria-hidden className="brand-mark" />
      ) : (
        // A logo on its own solid tile would show as a dark block, so the ticker stands in.
        <span aria-hidden className="brand-mark brand-mark-text">
          {s.symbol}
        </span>
      )}

      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <LogoBadge symbol={s.symbol} logo={brand.logo} boxed={brand.boxed} goalPct={s.status === "ACTIVE" ? goalPct : null} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold">{s.symbol}</h2>
              <Badge variant={badge.variant}>{badge.label}</Badge>
            </div>
            <p className="text-sm text-muted tabular-nums">
              {num(s.shares)} shares
              {s.goal ? ` of ${num(s.goal.shares)}` : ""}
              {s.price ? ` · ${usd(s.price)}` : ""}
              {s.openOptions > 0 ? ` · ${s.openOptions} open option${s.openOptions === 1 ? "" : "s"}` : ""}
            </p>
            {s.goal?.pct != null && s.goal.priceAtSet != null && s.goal.setAt && (
              <p className="text-xs text-muted">
                Goal set as {num(s.goal.pct)}% of the account at {usd(s.goal.priceAtSet)} on {day(s.goal.setAt)}
              </p>
            )}
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setEditing((v) => !v)} aria-label={`Edit ${s.symbol}`}>
          <Pencil className="h-3.5 w-3.5" /> {editing ? "Close" : "Edit"}
        </Button>
      </div>

      {editing && (
        <CoreEditor
          accountId={accountId}
          stock={s}
          onSaved={() => {
            setEditing(false);
            onChange();
          }}
        />
      )}

      {s.goal && s.status === "ACTIVE" && <LotBar shares={s.shares} goal={s.goal.shares} />}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile
          label={s.shares > 0 ? "Your cost / share" : "Result"}
          value={usd(costShown)}
          sub={
            s.shares > 0 && s.cost.taxBasisPerShare != null
              ? `Tax basis ${usd(s.cost.taxBasisPerShare)}${lowered != null && lowered > 0.005 ? ` · ${usd(lowered)} lower` : ""}`
              : undefined
          }
          strong
          open={panel === "cost"}
          onClick={() => toggle("cost")}
        />
        <Tile label="Wheel income" value={usd(incomeShown)} sub={`${usd(s.income.thisYear)} this year`} open={panel === "income"} onClick={() => toggle("income")} />
        <Tile
          label="Premium to spend"
          value={usd(availableShown)}
          sub={s.canBuy ? `Buys ${s.canBuy} share${s.canBuy === 1 ? "" : "s"} at ${usd(s.price!)}` : undefined}
          accent={s.available > 0}
          open={panel === "spend"}
          onClick={() => toggle("spend")}
        />
      </div>

      {panel === "cost" && <CostPanel stock={s} />}
      {panel === "income" && <IncomePanel stock={s} />}
      {panel === "spend" && (
        <SpendCashPanel
          stock={s}
          busy={busy}
          onTake={(amount) =>
            run(() => send(`/api/accounts/${accountId}/core/spend`, "POST", { action: "TAKE_AS_CASH", underlyingId: s.underlyingId, amount })).then(
              (ok) => ok && setPanel(null)
            )
          }
        />
      )}

      <WheelChart stock={s} />

      {(s.paidFor.length > 0 || s.fundedBy.length > 0 || s.takenAsCash > 0) && (
        <div className="space-y-0.5 text-sm">
          {s.paidFor.map((p) => (
            <p key={`for-${p.symbol}`} className="text-brand">
              Paid for {num(p.shares)} {p.symbol} shares ({usd(p.amount)})
            </p>
          ))}
          {s.fundedBy.map((p) => (
            <p key={`by-${p.symbol}`} className="text-muted">
              {num(p.shares)} shares paid with {p.symbol} premium ({usd(p.amount)})
            </p>
          ))}
          {s.takenAsCash > 0 && <p className="text-muted">Taken as cash: {usd(s.takenAsCash)}</p>}
        </div>
      )}

      {s.activity.length > 0 && (
        <button type="button" className="text-xs text-muted hover:text-foreground" onClick={() => setShowActivity((v) => !v)}>
          {showActivity ? "Hide activity" : `Show activity (${s.activity.length})`}
        </button>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}

      {showActivity && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card/80 text-sm">
          {s.activity.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 truncate">
                <span className="text-muted tabular-nums">{day(a.date)}</span> · {a.label}
              </span>
              <span className="flex items-center gap-2">
                <span className={`tabular-nums ${a.amount < 0 ? "text-danger" : "text-success"}`}>{usd(a.amount)}</span>
                {a.undoable && (
                  <button
                    type="button"
                    className="text-muted hover:text-foreground"
                    aria-label="Undo"
                    title="Undo"
                    onClick={() => run(() => send(`/api/accounts/${accountId}/core/spend?entryId=${a.id}`, "DELETE"))}
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The company logo in a ring that fills toward the share goal (or a monogram when there's no logo). */
function LogoBadge({ symbol, logo, boxed, goalPct }: { symbol: string; logo: string | null; boxed: boolean; goalPct: number | null }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-16 w-16 shrink-0" title={goalPct == null ? undefined : `${goalPct.toFixed(0)}% of share goal`}>
      <svg width="64" height="64" viewBox="0 0 64 64" className="absolute inset-0" aria-hidden>
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--color-border)" strokeWidth="4" />
        {goalPct != null && (
          <circle
            cx="32"
            cy="32"
            r={r}
            fill="none"
            stroke="var(--brand)"
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={`${(goalPct / 100) * c} ${c}`}
            transform="rotate(-90 32 32)"
            style={{ transition: "stroke-dasharray 700ms ease" }}
          />
        )}
      </svg>
      <div className="absolute inset-[9px] flex items-center justify-center overflow-hidden rounded-full bg-white shadow-sm ring-1 ring-black/5">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- small logo from our proxy
          <img src={logo} alt={`${symbol} logo`} className={boxed ? "h-full w-full object-cover" : "h-7 w-7 object-contain"} />
        ) : (
          <span className="text-sm font-bold text-brand">{symbol.slice(0, 2)}</span>
        )}
      </div>
      {goalPct != null && (
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full border border-border bg-card px-1.5 text-[10px] font-semibold tabular-nums">
          {goalPct.toFixed(0)}%
        </span>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  sub,
  strong,
  accent,
  open,
  onClick,
}: {
  label: string;
  value: string;
  sub?: string;
  strong?: boolean;
  accent?: boolean;
  open: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      className={`tile-press group/tile rounded-lg border p-3 text-left ${accent ? "border-brand bg-brand-soft" : "border-border bg-card/70"}`}
    >
      <div className="flex items-center justify-between text-xs text-muted">
        {label}
        <ChevronDown className={`h-3.5 w-3.5 opacity-40 transition-transform group-hover/tile:opacity-100 ${open ? "rotate-180" : ""}`} />
      </div>
      <div className={`tabular-nums font-semibold ${strong ? "text-xl" : "text-base"} ${accent ? "text-brand" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted tabular-nums">{sub}</div>}
    </button>
  );
}

function PanelBox({ children }: { children: ReactNode }) {
  return <div className="rise-in space-y-3 rounded-lg border border-border bg-card/80 p-4 text-sm">{children}</div>;
}

/** From what Schwab says the shares cost to what they cost you after wheel income. */
function CostPanel({ stock: s }: { stock: CoreStock }) {
  if (s.shares <= 0) {
    return (
      <PanelBox>
        <Row label="Shares bought" value={usd(s.cost.boughtCost)} />
        <Row label="Shares sold" value={`−${usd(s.cost.soldProceeds)}`} />
        <Row label="Wheel income" value={`−${usd(s.income.total)}`} good />
        <Row label="Result" value={usd(s.cost.result ?? 0)} bold />
      </PanelBox>
    );
  }
  const basis = s.cost.taxBasisPerShare ?? 0;
  const mine = s.cost.yourCostPerShare ?? 0;
  const price = s.price ?? 0;
  const top = Math.max(basis, mine, price, 0.01);
  const bars = [
    { label: "Tax basis (Schwab)", value: basis, cls: "bg-[var(--color-muted)]/40" },
    { label: "Your cost", value: mine, cls: "bg-brand" },
    { label: "Price now", value: price, cls: "bg-[var(--color-foreground)]/25" },
  ];
  const cushion = price - mine;
  return (
    <PanelBox>
      <div className="space-y-2">
        {bars.map((b) => (
          <div key={b.label} className="grid grid-cols-[8.5rem_1fr_5.5rem] items-center gap-3">
            <span className="text-xs text-muted">{b.label}</span>
            <div className="h-2.5 rounded-full bg-border/50">
              <div className={`grow-x h-full rounded-full ${b.cls}`} style={{ width: `${(b.value / top) * 100}%` }} />
            </div>
            <span className="text-right tabular-nums">{usd(b.value)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted">
        {usd(s.income.total)} of wheel income spread over {num(s.shares)} shares takes {usd(basis - mine)} off each share.{" "}
        {price > 0 &&
          (cushion >= 0
            ? `The price is ${usd(cushion)} above your cost.`
            : `The price is ${usd(-cushion)} below your cost; it'd take ${usd(-cushion * s.shares)} more wheel income to break even.`)}
      </p>
    </PanelBox>
  );
}

/** Where the wheel income came from. */
function IncomePanel({ stock: s }: { stock: CoreStock }) {
  const parts = [
    { label: "Calls", value: s.income.calls },
    { label: "Puts", value: s.income.puts },
    { label: "Credit spreads", value: s.income.spreads },
    { label: "Dividends", value: s.income.dividends },
  ].filter((p) => p.value !== 0);
  const top = Math.max(...parts.map((p) => Math.abs(p.value)), 0.01);
  return (
    <PanelBox>
      {parts.length === 0 ? (
        <p className="text-muted">No wheel income yet.</p>
      ) : (
        <div className="space-y-2">
          {parts.map((p) => (
            <div key={p.label} className="grid grid-cols-[8.5rem_1fr_5.5rem] items-center gap-3">
              <span className="text-xs text-muted">{p.label}</span>
              <div className="h-2.5 rounded-full bg-border/50">
                <div className={`grow-x h-full rounded-full ${p.value < 0 ? "bg-danger" : "bg-brand"}`} style={{ width: `${(Math.abs(p.value) / top) * 100}%` }} />
              </div>
              <span className="text-right tabular-nums">{usd(p.value)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span>All net of buybacks and fees</span>
        {s.income.losses < 0 && <span className="text-danger">Losing trades {usd(s.income.losses)}</span>}
        {s.lossFromCash > 0 && <span>Losses paid from cash {usd(s.lossFromCash)}</span>}
        {s.countFrom && <span>Counting since {day(s.countFrom)}</span>}
      </div>
    </PanelBox>
  );
}

/** What the premium can do: buy shares at today's price, or come out as cash. */
function SpendCashPanel({ stock: s, busy, onTake }: { stock: CoreStock; busy: boolean; onTake: (amount: number) => void }) {
  const [amount, setAmount] = useState(s.available.toFixed(2));
  if (s.available <= 0) {
    return (
      <PanelBox>
        <p className="text-muted">Nothing to spend yet. Premium from {s.symbol}&apos;s next closed wheel trade lands here.</p>
      </PanelBox>
    );
  }
  return (
    <PanelBox>
      <p>
        <span className="font-semibold text-brand">{usd(s.available)}</span> to spend.
        {s.canBuy ? ` That's ${s.canBuy} share${s.canBuy === 1 ? "" : "s"} of ${s.symbol} at ${usd(s.price!)}, or any other stock.` : " Not quite a share yet."}{" "}
        Buy at Schwab, then tag the buy under Spend premium once it syncs.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-32">
          <Input type="number" min={0.01} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to take as cash" />
        </div>
        <Button size="sm" variant="secondary" loading={busy} onClick={() => onTake(Number(amount))} disabled={!(Number(amount) > 0)}>
          Take {usd(Number(amount) || 0)} as cash
        </Button>
      </div>
    </PanelBox>
  );
}

function Row({ label, value, good, bold }: { label: string; value: string; good?: boolean; bold?: boolean }) {
  return (
    <div className="flex justify-between">
      <span className="text-muted">{label}</span>
      <span className={`tabular-nums ${good ? "text-success" : ""} ${bold ? "font-semibold" : ""}`}>{value}</span>
    </div>
  );
}

/** Shares toward the goal in 100-share lots: covered calls need whole lots. */
function LotBar({ shares, goal }: { shares: number; goal: number }) {
  const lots = Math.max(1, Math.ceil(goal / 100));
  return (
    <div className="space-y-1">
      <div className="flex gap-1" aria-label={`${shares} of ${goal} shares`}>
        {Array.from({ length: lots }, (_, i) => {
          const fill = Math.max(0, Math.min(1, (shares - i * 100) / 100));
          return (
            <div key={i} className="h-2 flex-1 overflow-hidden rounded-full bg-border">
              <div className="grow-x h-full rounded-full bg-brand" style={{ width: `${fill * 100}%`, animationDelay: `${i * 80}ms` }} />
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted">
        {shares < goal
          ? `${Math.floor(shares / 100)} of ${lots} lot${lots === 1 ? "" : "s"} of 100 · ${num(goal - shares)} shares to go`
          : `${Math.floor(shares / 100)} lot${Math.floor(shares / 100) === 1 ? "" : "s"} of 100 held · goal was ${lots}`}
      </p>
    </div>
  );
}

/** Building or exiting, the share goal (shares or % of the account), and when it starts counting. */
function CoreEditor({ accountId, stock: s, onSaved }: { accountId: string; stock: CoreStock; onSaved: () => void }) {
  const [status, setStatus] = useState(s.status);
  const [goalBy, setGoalBy] = useState<"SHARES" | "PCT">(s.goal?.pct != null ? "PCT" : "SHARES");
  const [shares, setShares] = useState(s.goal ? String(s.goal.shares) : "");
  const [pct, setPct] = useState(s.goal?.pct != null ? String(s.goal.pct) : "");
  const [countFrom, setCountFrom] = useState(s.countFrom ? s.countFrom.slice(0, 10) : "");
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const url = `/api/accounts/${accountId}/core/${s.underlyingId}/settings`;

  const save = async (body: Record<string, unknown>) => {
    setSaving(true);
    setError("");
    try {
      await send(url, "PUT", body);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    const body: Record<string, unknown> = { core: true, status, countFrom: countFrom || null };
    if (status === "ACTIVE") {
      // An unchanged % goal keeps the shares it was converted to; only a new % converts again.
      if (goalBy === "PCT" && pct) {
        if (Number(pct) !== s.goal?.pct) body.goalPct = Number(pct);
      } else body.shareGoal = shares ? parseInt(shares, 10) : null;
    }
    return save(body);
  };

  const choice = (on: boolean) =>
    `rounded-lg border px-3 py-1.5 text-sm ${on ? "border-brand bg-brand-soft text-brand font-medium" : "border-border text-muted hover:text-foreground"}`;

  return (
    <div className="space-y-4 rounded-lg border border-border bg-card/80 p-4">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Status">
        <button type="button" role="radio" aria-checked={status === "ACTIVE"} className={choice(status === "ACTIVE")} onClick={() => setStatus("ACTIVE")}>
          Building / holding
        </button>
        <button type="button" role="radio" aria-checked={status === "EXITING"} className={choice(status === "EXITING")} onClick={() => setStatus("EXITING")}>
          Exiting
        </button>
      </div>
      {status === "EXITING" ? (
        <p className="text-xs text-muted">No goal. Premium keeps counting until it&apos;s called away, then it moves to Past positions.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">Share goal in</span>
            <button type="button" className={choice(goalBy === "SHARES")} onClick={() => setGoalBy("SHARES")}>
              Shares
            </button>
            <button type="button" className={choice(goalBy === "PCT")} onClick={() => setGoalBy("PCT")}>
              % of account
            </button>
          </div>
          {goalBy === "SHARES" ? (
            <Input type="number" min={1} step={100} placeholder="e.g. 300" value={shares} onChange={(e) => setShares(e.target.value)} aria-label="Share goal" />
          ) : (
            <Input
              type="number"
              min={0.1}
              max={100}
              step={0.5}
              placeholder="e.g. 10"
              value={pct}
              onChange={(e) => setPct(e.target.value)}
              aria-label="Goal as % of account"
              hint="Converted to shares once, at today's price, rounded up to the next 100. Price moves don't change it."
            />
          )}
        </div>
      )}
      <Input
        type="date"
        label="Count trades from"
        value={countFrom}
        onChange={(e) => setCountFrom(e.target.value)}
        hint="Leave empty to count all of this stock's history, including puts sold before you owned it."
      />
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
          Remove from core
        </Button>
        <Button size="sm" onClick={submit} loading={saving}>
          Save
        </Button>
      </div>
      <ConfirmDialog open={removing} title={`Remove ${s.symbol} from core?`} loading={saving} onConfirm={() => save({ core: false })} onCancel={() => setRemoving(false)}>
        Its trades go back to speculation and its wheel income is no longer counted. Spending you recorded stays. You can mark it core again any time.
      </ConfirmDialog>
    </div>
  );
}
