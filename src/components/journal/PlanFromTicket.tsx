"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ImagePlus, LineChart, Loader2, Plus, Receipt, Sparkles, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { prepareImage } from "@/lib/journal/prepareImage";
import { localDateStr } from "@/lib/routineSteps";
import { inferStrategy } from "@/lib/journal/strategy";
import { TREND_ETFS, trendAlignment, tradeDirection, type Bias, type SectorInfo } from "@/lib/journal/trend";
import { imageFiles, uploadImage } from "./attachments";

interface Leg {
  side: "BUY" | "SELL";
  ratio: number;
  callPut: "CALL" | "PUT";
  strike: string;
  expiration: string;
}
interface Shot {
  file: File;
  url: string;
}
type Zone = "chart" | "ticket" | "adjustment";

const blankLeg = (): Leg => ({ side: "SELL", ratio: 1, callPut: "PUT", strike: "", expiration: "" });
const shot = (file: File): Shot => ({ file, url: URL.createObjectURL(file) });

/**
 * "Plan a trade": everything you gather before placing it in thinkorswim, in one
 * place. The chart, the order ticket (Claude reads it to fill in the trade),
 * any adjustment screenshots with a note on why, and your thesis. Saving files
 * each screenshot into its spot on the trade's page; the Schwab fill joins later.
 */
export function PlanFromTicket({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const router = useRouter();
  const [chart, setChart] = useState<Shot | null>(null);
  const [ticket, setTicket] = useState<Shot | null>(null);
  const [adjustments, setAdjustments] = useState<(Shot & { caption: string })[]>([]);
  const [hoverZone, setHoverZone] = useState<Zone | null>(null);
  const [reading, setReading] = useState(false);
  const [readNote, setReadNote] = useState<{ confidence: number; unclear: string[] } | null>(null);
  const [readError, setReadError] = useState("");
  const [thesis, setThesis] = useState("");
  const [symbol, setSymbol] = useState("");
  const [legs, setLegs] = useState<Leg[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [limit, setLimit] = useState("");
  const [credit, setCredit] = useState(true);
  const [target, setTarget] = useState("");
  const [stop, setStop] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState<string | null>(null); // saved, but a screenshot didn't upload
  // The sector (or market) ETF the trade moves with, and its trend: trade with the trend.
  const [sector, setSector] = useState<SectorInfo | null>(null);
  const [sectorLookup, setSectorLookup] = useState<"idle" | "loading" | "done">("idle");
  const [sectorEtf, setSectorEtf] = useState("");
  const [sectorBias, setSectorBias] = useState<Bias | null>(null);
  const [routineBias, setRoutineBias] = useState<{ bias: Bias; date: string } | null>(null);

  // Claude reads the order ticket to fill in the trade.
  const readTicket = async (file: File) => {
    setTicket(shot(file));
    setReadError("");
    setReadNote(null);
    setReading(true);
    try {
      const { full } = await prepareImage(file);
      const form = new FormData();
      form.set("file", full, "ticket");
      const res = await fetch(`/api/accounts/${accountId}/plans/read-ticket`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't read that ticket.");
      const d = data.draft;
      setSymbol(d.symbol);
      setLegs(d.legs.map((l: Leg & { strike: number }) => ({ ...l, strike: String(l.strike) })));
      setQuantity(d.quantity);
      if (d.limitPrice != null) {
        setCredit(d.limitPrice >= 0);
        setLimit(Math.abs(d.limitPrice).toFixed(2));
      }
      setReadNote({ confidence: d.confidence, unclear: d.unclear });
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "Couldn't read that ticket.");
      setLegs((l) => (l.length ? l : [blankLeg()]));
    } finally {
      setReading(false);
    }
  };

  const add = (zone: Zone, files: File[]) => {
    if (!files.length) return;
    if (zone === "chart") setChart(shot(files[0]));
    else if (zone === "ticket") readTicket(files[0]);
    else setAdjustments((a) => [...a, ...files.map((f) => ({ ...shot(f), caption: "" }))]);
  };

  // ⌘V: into the spot you're pointing at, else the next empty one (chart → ticket → adjustment).
  const pasteZone: Zone = hoverZone ?? (!chart ? "chart" : !ticket ? "ticket" : "adjustment");
  const pasteRef = useRef(pasteZone);
  useEffect(() => {
    pasteRef.current = pasteZone;
  });
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = imageFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      addRef.current(pasteRef.current, files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // Look up the sector once the symbol settles; today's routine bias for that ETF pre-selects the trend.
  useEffect(() => {
    const sym = symbol.trim();
    if (!/^[A-Z./]{1,10}$/.test(sym)) return;
    let live = true;
    const t = setTimeout(() => {
      setSectorLookup("loading");
      fetch(`/api/market/sector?symbol=${encodeURIComponent(sym)}&date=${localDateStr()}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!live) return;
          setSectorLookup("done");
          setSector(d?.sector ?? null);
          setSectorEtf(d?.sector?.etf ?? "");
          setRoutineBias(d?.routine ?? null);
          setSectorBias(d?.routine?.bias ?? null);
        })
        .catch(() => live && setSectorLookup("done"));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [symbol]);

  const parsedLegs = legs.filter((l) => Number(l.strike) > 0).map((l) => ({ side: l.side, callPut: l.callPut, strike: Number(l.strike) }));
  const direction = parsedLegs.length
    ? tradeDirection(
        inferStrategy(
          parsedLegs.map((l) => ({ callPut: l.callPut, strike: l.strike, short: l.side === "SELL" })),
          null,
          0
        ),
        parsedLegs
      )
    : null;
  const alignment = direction && sectorBias ? trendAlignment(direction, sectorBias) : null;
  const etfName = sector?.etf === sectorEtf ? sector.name : TREND_ETFS.find((e) => e.etf === sectorEtf)?.name;

  const setLeg = (i: number, patch: Partial<Leg>) => setLegs(legs.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const ready = symbol.trim() && legs.length > 0 && legs.every((l) => Number(l.strike) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(l.expiration)) && limit !== "" && Number(limit) >= 0 && (!sectorEtf || sectorBias != null);

  const save = async () => {
    setSaving(true);
    setError("");
    const res = await fetch(`/api/accounts/${accountId}/plans`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol,
        legs: legs.map((l) => ({ side: l.side, ratio: l.ratio, callPut: l.callPut, strike: Number(l.strike), expiration: l.expiration })),
        quantity,
        limitPrice: (credit ? 1 : -1) * Number(limit),
        thesis: thesis.trim() || null,
        targetPrice: target ? Number(target) : null,
        stopPrice: stop ? Number(stop) : null,
        sectorEtf: sectorEtf || null,
        sectorBias: sectorEtf ? sectorBias : null,
      }),
    });
    const plan = await res.json().catch(() => ({}));
    if (!res.ok) {
      setSaving(false);
      return setError(plan.error ?? "Couldn't save the plan.");
    }
    // Each screenshot goes into its spot on the trade's page.
    const uploads = await Promise.allSettled([
      ...(chart ? [uploadImage(accountId, plan.id, "ENTRY_CHART", chart.file)] : []),
      ...(ticket ? [uploadImage(accountId, plan.id, "ORDER_ENTRY", ticket.file)] : []),
      ...adjustments.map((a) => uploadImage(accountId, plan.id, "ADJUSTMENT", a.file, a.caption)),
    ]);
    const failed = uploads.filter((u) => u.status === "rejected").length;
    if (failed) {
      setSaving(false);
      setSavedId(plan.id);
      return setError(`The plan is saved, but ${failed} screenshot${failed === 1 ? "" : "s"} didn't upload. Open the plan and add ${failed === 1 ? "it" : "them"} there.`);
    }
    router.push(`/accounts/${accountId}/journal/${plan.id}`);
  };

  const field = "rounded-md border border-border bg-background px-2 py-1 text-sm";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Plan a trade">
      <Card className="my-6 w-full max-w-4xl !p-0">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <div>
            <h2 className="text-lg font-semibold">Plan a trade</h2>
            <p className="text-xs text-muted">Drop, paste ⌘V, or click each spot. Paste goes to the spot you&apos;re pointing at.</p>
          </div>
          <button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* The screenshots */}
          <div className="grid gap-3 md:grid-cols-3">
            <DropZone
              title="Chart"
              icon={<LineChart className="h-4 w-4 text-accent" />}
              hint="Your TradingView chart"
              active={pasteZone === "chart"}
              onHover={(on) => setHoverZone(on ? "chart" : null)}
              onFiles={(f) => add("chart", f)}
            >
              {chart ? <Preview shot={chart} onRemove={() => setChart(null)} /> : undefined}
            </DropZone>

            <DropZone
              title="Order entry"
              icon={<Receipt className="h-4 w-4 text-accent" />}
              hint="Your thinkorswim ticket. Claude reads the trade from it"
              active={pasteZone === "ticket"}
              onHover={(on) => setHoverZone(on ? "ticket" : null)}
              onFiles={(f) => add("ticket", f)}
            >
              {ticket ? (
                <Preview shot={ticket} onRemove={() => setTicket(null)}>
                  {reading && (
                    <span className="absolute inset-0 flex items-center justify-center gap-2 bg-card/85 text-sm font-medium">
                      <Loader2 className="h-4 w-4 animate-spin text-accent" /> Reading…
                    </span>
                  )}
                </Preview>
              ) : undefined}
            </DropZone>

            <DropZone
              title="Adjustments"
              icon={<Wrench className="h-4 w-4 text-accent" />}
              hint="Rolls, added legs, early closes: good or bad"
              active={pasteZone === "adjustment"}
              multiple
              onHover={(on) => setHoverZone(on ? "adjustment" : null)}
              onFiles={(f) => add("adjustment", f)}
            >
              {adjustments.length > 0 ? (
                <div className="space-y-2 p-2">
                  {adjustments.map((a, i) => (
                    <div key={a.url} className="flex gap-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={a.url} alt="Adjustment" className="h-14 w-20 shrink-0 rounded border border-border object-cover" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <input
                          value={a.caption}
                          onChange={(e) => setAdjustments(adjustments.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)))}
                          onClick={(e) => e.stopPropagation()}
                          placeholder="Why? e.g. rolled down, tested"
                          className={`${field} w-full text-xs`}
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAdjustments(adjustments.filter((_, j) => j !== i));
                          }}
                          className="text-[11px] text-muted hover:text-danger"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                  <p className="text-center text-[11px] text-muted">Click, drop or paste another</p>
                </div>
              ) : undefined}
            </DropZone>
          </div>

          {/* Thesis */}
          <label className="block text-sm font-semibold">
            Thesis
            <textarea
              value={thesis}
              onChange={(e) => setThesis(e.target.value)}
              rows={4}
              maxLength={5000}
              placeholder="Why this trade? What do you see on the chart, and what has to happen for it to work?"
              className={`${field} mt-1 w-full font-normal`}
            />
          </label>

          {/* The trade, read from the ticket or filled in by hand */}
          <section className="space-y-3 rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">The trade</h3>
              {readNote && (
                <p className={`flex items-center gap-1.5 text-xs ${readNote.confidence < 0.7 || readNote.unclear.length ? "text-warning" : "text-muted"}`}>
                  <Sparkles className="h-3.5 w-3.5" />
                  Read from your ticket ({Math.round(readNote.confidence * 100)}% sure). Check it.
                  {readNote.unclear.length > 0 && ` Unclear: ${readNote.unclear.join("; ")}`}
                </p>
              )}
            </div>
            {readError && <p className="text-xs text-danger">{readError}</p>}

            {legs.length === 0 ? (
              <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
                {reading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-accent" /> Claude is reading your order ticket…
                  </span>
                ) : (
                  <>
                    Add your order ticket above and Claude fills this in.
                    <button type="button" onClick={() => setLegs([blankLeg()])} className="font-medium text-accent hover:underline">
                      Or fill it in by hand
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                <label className="text-xs text-muted">
                  Symbol
                  <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className={`${field} ml-2 w-24 font-semibold uppercase text-foreground`} />
                </label>
                <div className="space-y-1.5">
                  {legs.map((l, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-1.5">
                      <select value={l.side} onChange={(e) => setLeg(i, { side: e.target.value as Leg["side"] })} className={`${field} ${l.side === "SELL" ? "text-danger" : "text-success"}`} aria-label="Side">
                        <option value="SELL">Sell</option>
                        <option value="BUY">Buy</option>
                      </select>
                      <input type="number" min={1} value={l.ratio} onChange={(e) => setLeg(i, { ratio: Math.max(1, Number(e.target.value) || 1) })} className={`${field} w-14`} aria-label="Contracts per unit" />
                      <input value={l.strike} onChange={(e) => setLeg(i, { strike: e.target.value })} inputMode="decimal" placeholder="Strike" className={`${field} w-24`} aria-label="Strike" />
                      <select value={l.callPut} onChange={(e) => setLeg(i, { callPut: e.target.value as Leg["callPut"] })} className={field} aria-label="Call or put">
                        <option value="PUT">Put</option>
                        <option value="CALL">Call</option>
                      </select>
                      <input type="date" value={l.expiration} onChange={(e) => setLeg(i, { expiration: e.target.value })} className={field} aria-label="Expiration" />
                      <button type="button" onClick={() => setLegs(legs.filter((_, j) => j !== i))} className="p-1 text-muted hover:text-danger" aria-label="Remove leg">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  {legs.length < 4 && (
                    <button type="button" onClick={() => setLegs([...legs, blankLeg()])} className="flex items-center gap-1 text-xs text-accent hover:underline">
                      <Plus className="h-3.5 w-3.5" /> Add leg
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="text-xs text-muted">
                    Quantity
                    <input type="number" min={1} value={quantity} onChange={(e) => setQuantity(Math.max(1, Math.round(Number(e.target.value) || 1)))} className={`${field} mt-1 block w-20 text-foreground`} />
                  </label>
                  <label className="text-xs text-muted">
                    Limit
                    <div className="mt-1 flex">
                      <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" placeholder="0.85" className={`${field} w-20 rounded-r-none text-foreground`} />
                      <select value={credit ? "credit" : "debit"} onChange={(e) => setCredit(e.target.value === "credit")} className={`${field} rounded-l-none border-l-0 text-foreground`}>
                        <option value="credit">credit</option>
                        <option value="debit">debit</option>
                      </select>
                    </div>
                  </label>
                  <label className="text-xs text-muted">
                    Profit target
                    <input value={target} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" placeholder="e.g. 0.40" className={`${field} mt-1 block w-24 text-foreground`} />
                  </label>
                  <label className="text-xs text-muted">
                    Stop
                    <input value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" placeholder="e.g. 2.00" className={`${field} mt-1 block w-24 text-foreground`} />
                  </label>
                </div>
              </>
            )}
          </section>

          {symbol.trim() && legs.length > 0 && (
            <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Sector trend">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Sector trend</h3>
                {alignment && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      alignment === "WITH" ? "bg-success/10 text-success" : alignment === "AGAINST" ? "bg-danger/10 text-danger" : "bg-border text-muted"
                    }`}
                  >
                    {alignment === "WITH" ? "With the trend" : alignment === "AGAINST" ? "Against the trend" : "Neutral"}
                    {direction && ` · ${direction.toLowerCase()} trade`}
                  </span>
                )}
              </div>
              {sectorLookup === "loading" ? (
                <p className="flex items-center gap-2 text-sm text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" /> Finding {symbol.trim()}&apos;s sector…
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {sector && sector.etf === sectorEtf ? (
                      <span>
                        {symbol.trim()} trades with <span className="font-semibold">{etfName}</span> ({sectorEtf})
                        {sector.kind === "MARKET" ? ", the market it follows" : ""}.
                      </span>
                    ) : (
                      <span className="text-muted">{sectorLookup === "done" && !sector ? `Couldn't find ${symbol.trim()}'s sector. Pick it:` : "Sector:"}</span>
                    )}
                    <select
                      value={sectorEtf}
                      onChange={(e) => {
                        setSectorEtf(e.target.value);
                        setRoutineBias(null);
                        setSectorBias(null);
                      }}
                      className={`${field} text-xs`}
                      aria-label="Sector ETF"
                    >
                      <option value="">None</option>
                      {TREND_ETFS.map((e) => (
                        <option key={e.etf} value={e.etf}>
                          {e.etf}: {e.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {sectorEtf && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm">Is {sectorEtf} bullish, bearish or neutral?</span>
                      <div className="flex gap-1" role="radiogroup" aria-label={`${sectorEtf} trend`}>
                        {(["BULLISH", "NEUTRAL", "BEARISH"] as Bias[]).map((b) => (
                          <button
                            key={b}
                            type="button"
                            role="radio"
                            aria-checked={sectorBias === b}
                            onClick={() => setSectorBias(b)}
                            className={`rounded-lg border px-3 py-1 text-xs font-semibold transition-colors ${
                              sectorBias === b
                                ? b === "BULLISH"
                                  ? "border-success bg-success text-on-accent"
                                  : b === "BEARISH"
                                    ? "border-danger bg-danger text-on-accent"
                                    : "border-foreground/40 bg-foreground/10"
                                : "border-border hover:border-accent/50"
                            }`}
                          >
                            {b === "BULLISH" ? "Bullish" : b === "BEARISH" ? "Bearish" : "Neutral"}
                          </button>
                        ))}
                      </div>
                      {routineBias && sectorBias === routineBias.bias && (
                        <span className="text-xs text-muted">
                          From your routine{routineBias.date === localDateStr() ? " today" : ` on ${routineBias.date}`}
                        </span>
                      )}
                      {sectorBias == null && <span className="text-xs text-warning">Pick one to save</span>}
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted">Place it in thinkorswim. When Schwab reports the fill, it joins this plan on its own.</p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              {savedId ? (
                <Button onClick={() => router.push(`/accounts/${accountId}/journal/${savedId}`)}>Open plan</Button>
              ) : (
                <Button onClick={save} loading={saving} disabled={!ready}>
                  Save plan
                </Button>
              )}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

/** One screenshot spot in the panel: drop, click to pick, or paste while it's the target. */
function DropZone({
  title,
  icon,
  hint,
  active,
  multiple = false,
  onHover,
  onFiles,
  children,
}: {
  title: string;
  icon: ReactNode;
  hint: string;
  active: boolean;
  multiple?: boolean;
  onHover: (on: boolean) => void;
  onFiles: (files: File[]) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <section className="flex min-w-0 flex-col gap-1.5" onPointerEnter={() => onHover(true)} onPointerLeave={() => onHover(false)} aria-label={title}>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        {icon}
        {title}
      </h3>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple={multiple}
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          onFiles(files);
        }}
      />
      <div
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onFiles(imageFiles(e.dataTransfer));
        }}
        className={`relative flex min-h-40 cursor-pointer flex-col justify-center overflow-hidden rounded-xl border-2 border-dashed transition-colors ${
          dragging ? "border-accent bg-accent/5" : active ? "border-accent/50" : "border-border hover:border-accent/40"
        }`}
      >
        {children ?? (
          <span className="flex flex-col items-center gap-1.5 px-3 py-6 text-center">
            <ImagePlus className="h-6 w-6 text-muted" />
            <span className="text-xs text-muted">{hint}</span>
            {active && <span className="text-[11px] font-medium text-accent">⌘V pastes here</span>}
          </span>
        )}
      </div>
    </section>
  );
}

function Preview({ shot, onRemove, children }: { shot: Shot; onRemove: () => void; children?: ReactNode }) {
  return (
    <div className="relative">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={shot.url} alt="" className="max-h-56 w-full object-contain" />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="absolute right-1.5 top-1.5 rounded-full bg-card/90 p-1 text-muted shadow hover:text-danger"
        aria-label="Remove"
      >
        <X className="h-3.5 w-3.5" />
      </button>
      {children}
    </div>
  );
}
