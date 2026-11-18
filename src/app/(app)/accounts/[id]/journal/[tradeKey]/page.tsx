"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Flag, LineChart, Images, Pencil, Receipt, Wrench } from "lucide-react";
import { Badge, wheelCategoryBadgeVariant } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { TradeImageSlot } from "@/components/journal/TradeImageSlot";
import { ImageLightbox } from "@/components/journal/ImageLightbox";
import { TradeNotes } from "@/components/journal/TradeNotes";
import { PlanPanel, type Plan } from "@/components/journal/PlanPanel";
import { imageFiles, uploadImage, type Attachment } from "@/components/journal/attachments";
import { STRATEGY_TYPE_LABELS, type AttachmentKind } from "@/lib/journal/labels";

interface Leg {
  id: string;
  tradeKey: string;
  strike: string | null;
  callPut: string | null;
  longShort: string | null;
  quantity: string | null;
  entryPrice: string | null;
  entryDateTime: string | null;
  exitPrice: string | null;
  exitDateTime: string | null;
  thesisNotes: string | null;
  outcomeRating: string | null;
  effectiveWheelCategory: string;
  underlying: { symbol: string };
  fees?: number;
  premiumReceived?: number;
  premiumPaid?: number;
  nrop?: number | null;
  strategyType?: string | null;
}

const SPOTS: AttachmentKind[] = ["ORDER_ENTRY", "ENTRY_CHART", "EXIT_CHART"];
const money = (n: number) => `${n < 0 ? "-" : "+"}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString([], { dateStyle: "medium" }) : null);

/** A leg's realized P&L once it has an exit, computed the same way as the journal list. */
function legPnl(t: Leg): number | null {
  const isShort = t.longShort === "SHORT";
  const qty = t.quantity ? parseFloat(t.quantity) : 1;
  const entry = t.entryPrice ? parseFloat(t.entryPrice) : null;
  const exit = t.exitPrice ? parseFloat(t.exitPrice) : null;
  if (entry != null && exit != null) {
    return t.callPut ? (isShort ? entry - exit : exit - entry) * qty * 100 - (t.fees ?? 0) : (isShort ? entry - exit : exit - entry) * qty;
  }
  return t.callPut && t.nrop != null ? t.nrop : null;
}

/**
 * One journal trade on its own page: the order ticket, the chart at entry, the
 * chart at exit, and the notes, together. A multi-leg trade (condor, spread) is
 * one page: its legs share a trade key.
 */
export default function JournalTradePage() {
  const params = useParams();
  const router = useRouter();
  const accountId = params.id as string;
  const tradeKey = decodeURIComponent(params.tradeKey as string);

  const [legs, setLegs] = useState<Leg[] | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [missing, setMissing] = useState(false);
  const [images, setImages] = useState<Attachment[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [target, setTarget] = useState<AttachmentKind | null>(null);
  const [uploading, setUploading] = useState<Partial<Record<AttachmentKind, number>>>({});
  const [errors, setErrors] = useState<Partial<Record<AttachmentKind, string>>>({});

  // A trade is its journal legs; a plan that hasn't filled has none yet, only the plan.
  const loadLegs = useCallback(async () => {
    const [legsRes, planRes] = await Promise.all([
      fetch(`/api/accounts/${accountId}/journal?tradeKey=${encodeURIComponent(tradeKey)}`),
      fetch(`/api/accounts/${accountId}/plans/${encodeURIComponent(tradeKey)}`),
    ]);
    const data: Leg[] = legsRes.ok ? await legsRes.json() : [];
    setPlan(planRes.ok ? await planRes.json() : null);
    if (!data.length && !planRes.ok) return setMissing(true);
    // A leg's own id lands here too; move to the trade's shared key so links agree.
    if (data.length && data[0].tradeKey !== tradeKey) router.replace(`/accounts/${accountId}/journal/${encodeURIComponent(data[0].tradeKey)}`);
    setLegs(data);
  }, [accountId, tradeKey, router]);
  const loadImages = useCallback(
    () =>
      fetch(`/api/accounts/${accountId}/journal/attachments?tradeKey=${encodeURIComponent(tradeKey)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then(setImages),
    [accountId, tradeKey]
  );
  useEffect(() => {
    loadLegs();
    loadImages();
  }, [loadLegs, loadImages]);

  const byKind = useMemo(() => {
    const m = new Map<AttachmentKind, Attachment[]>();
    for (const a of images) m.set(a.kind, [...(m.get(a.kind) ?? []), a]);
    return m;
  }, [images]);
  // Lightbox order follows the page: order entry, entry chart, exit chart, others.
  const ordered = useMemo(() => [...SPOTS, "ADJUSTMENT" as const, "OTHER" as const].flatMap((k) => byKind.get(k) ?? []), [byKind]);

  const onFiles = useCallback(
    async (kind: AttachmentKind, files: File[]) => {
      setErrors((e) => ({ ...e, [kind]: undefined }));
      setUploading((u) => ({ ...u, [kind]: (u[kind] ?? 0) + files.length }));
      for (const file of files) {
        try {
          const created = await uploadImage(accountId, tradeKey, kind, file);
          setImages((list) => [...list, created]);
        } catch (err) {
          setErrors((e) => ({ ...e, [kind]: err instanceof Error ? err.message : "Upload failed" }));
        } finally {
          setUploading((u) => ({ ...u, [kind]: Math.max(0, (u[kind] ?? 1) - 1) }));
        }
      }
    },
    [accountId, tradeKey]
  );

  // ⌘V anywhere on the page: the image goes to the spot you last pointed at, else the first empty one.
  const pasteKind: AttachmentKind = target ?? SPOTS.find((k) => !byKind.get(k)?.length) ?? "ADJUSTMENT";
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = imageFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      onFiles(pasteKind, files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [pasteKind, onFiles]);

  /** The order-entry / entry-chart / exit-chart spots and the "other" strip, shared by trades and plans. */
  const renderSpots = (closed: boolean) => {
    const exitHint = closed ? "Add your closing chart" : "Add when you close the trade";
    return (
      <>
        <div className="grid gap-4 md:grid-cols-3">
          {SPOTS.map((kind) => (
            <TradeImageSlot
              key={kind}
              accountId={accountId}
              kind={kind}
              icon={kind === "ORDER_ENTRY" ? <Receipt className="h-4 w-4 text-accent" /> : kind === "ENTRY_CHART" ? <LineChart className="h-4 w-4 text-accent" /> : <Flag className="h-4 w-4 text-accent" />}
              images={byKind.get(kind) ?? []}
              hint={kind === "ORDER_ENTRY" ? "Add the order ticket" : kind === "ENTRY_CHART" ? "Add the chart when you entered" : exitHint}
              highlight={kind === "EXIT_CHART" && closed && !byKind.get(kind)?.length}
              pasteTarget={pasteKind === kind}
              uploading={uploading[kind] ?? 0}
              error={errors[kind] ?? null}
              onFiles={onFiles}
              onTarget={setTarget}
              onOpen={setOpenId}
            />
          ))}
        </div>

        <TradeImageSlot
          accountId={accountId}
          kind="ADJUSTMENT"
          icon={<Wrench className="h-4 w-4 text-accent" />}
          images={byKind.get("ADJUSTMENT") ?? []}
          hint="Rolls, added legs, early closes: good or bad"
          compact
          pasteTarget={pasteKind === "ADJUSTMENT"}
          uploading={uploading.ADJUSTMENT ?? 0}
          error={errors.ADJUSTMENT ?? null}
          onFiles={onFiles}
          onTarget={setTarget}
          onOpen={setOpenId}
        />

        {(byKind.get("OTHER")?.length ?? 0) > 0 && (
          <TradeImageSlot
            accountId={accountId}
            kind="OTHER"
            icon={<Images className="h-4 w-4 text-accent" />}
            images={byKind.get("OTHER") ?? []}
            hint="News, anything else"
            compact
            pasteTarget={pasteKind === "OTHER"}
            uploading={uploading.OTHER ?? 0}
            error={errors.OTHER ?? null}
            onFiles={onFiles}
            onTarget={setTarget}
            onOpen={setOpenId}
          />
        )}
      </>
    );
  };
  const lightbox = openId && (
    <ImageLightbox accountId={accountId} images={ordered} openId={openId} onNavigate={setOpenId} onClose={() => setOpenId(null)} onChanged={loadImages} />
  );

  if (missing) {
    return (
      <div className="space-y-4">
        <Link href={`/accounts/${accountId}/journal`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Journal
        </Link>
        <Card className="py-10 text-center text-muted">This trade isn&apos;t in the journal anymore.</Card>
      </div>
    );
  }
  if (!legs) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-24 rounded-xl bg-card" />
        <div className="grid gap-4 md:grid-cols-3">
          {SPOTS.map((k) => (
            <div key={k} className="h-64 rounded-xl bg-card" />
          ))}
        </div>
      </div>
    );
  }

  if (!legs.length && plan) {
    return (
      <div className="space-y-6">
        <Link href={`/accounts/${accountId}/journal`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Journal
        </Link>
        <PlanPanel accountId={accountId} plan={plan} onChanged={loadLegs} />
        {renderSpots(false)}
        <TradeNotes
          accountId={accountId}
          tradeKey={tradeKey}
          thesis={{
            text: plan.thesis ?? "",
            save: async (text) => {
              await fetch(`/api/accounts/${accountId}/plans/${plan.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ thesis: text }),
              });
              await loadLegs();
            },
          }}
          closed={false}
        />
        {lightbox}
      </div>
    );
  }

  const first = legs[0];
  const symbol = first.underlying.symbol;
  const strategy = first.strategyType ? (STRATEGY_TYPE_LABELS[first.strategyType] ?? first.strategyType) : null;
  const closed = legs.every((l) => l.exitPrice != null || l.exitDateTime != null);
  const opened = legs.map((l) => l.entryDateTime).filter(Boolean).sort()[0] ?? null;
  const exited = closed ? (legs.map((l) => l.exitDateTime).filter(Boolean).sort().at(-1) ?? null) : null;
  const pnls = legs.map(legPnl);
  const pnl = closed && pnls.every((p) => p != null) ? pnls.reduce((s: number, p) => s + (p ?? 0), 0) : null;
  const netCredit = legs.reduce((s, l) => s + (l.premiumReceived ?? 0) - (l.premiumPaid ?? 0) - (l.fees ?? 0), 0);
  const thesisLeg = legs.find((l) => l.thesisNotes) ?? first;
  const legText = legs
    .filter((l) => l.callPut)
    .map((l) => `${l.longShort === "SHORT" ? "−" : "+"}${l.quantity ? parseFloat(l.quantity) : 1} ${l.strike ? parseFloat(l.strike) : ""}${l.callPut === "CALL" ? "C" : "P"}`)
    .join("  ");
  return (
    <div className="space-y-6">
      <Link href={`/accounts/${accountId}/journal`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Journal
      </Link>

      {/* Header */}
      <Card className="!p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold">{symbol}</h1>
              {strategy && <Badge variant="core">{strategy}</Badge>}
              <Badge variant={closed ? "default" : "success"}>{closed ? "Closed" : "Open"}</Badge>
              <Badge variant={wheelCategoryBadgeVariant(first.effectiveWheelCategory)}>{first.effectiveWheelCategory.split("_").join(" ")}</Badge>
              {first.outcomeRating && closed && <Badge>{first.outcomeRating}</Badge>}
            </div>
            {legText && <p className="font-mono text-sm text-muted">{legText}</p>}
            <p className="text-sm text-muted">
              {opened ? `Opened ${day(opened)}` : "No entry date"}
              {exited && ` · Closed ${day(exited)}`}
            </p>
            {plan && (
              <p className="text-xs text-muted">
                Planned {day(plan.createdAt)} at a {Math.abs(plan.limitPrice).toFixed(2)} {plan.limitPrice >= 0 ? "credit" : "debit"} limit
              </p>
            )}
          </div>
          <div className="flex items-start gap-4">
            <div className="text-right">
              {pnl != null ? (
                <>
                  <div className={`text-xl font-semibold ${pnl >= 0 ? "text-success" : "text-danger"}`}>{money(pnl)}</div>
                  <div className="text-[11px] uppercase tracking-wide text-muted">{pnl >= 0 ? "Profit" : "Loss"}</div>
                </>
              ) : first.callPut ? (
                <>
                  <div className={`text-xl font-semibold ${netCredit >= 0 ? "text-success" : "text-danger"}`}>{money(netCredit)}</div>
                  <div className="text-[11px] uppercase tracking-wide text-muted">Net {netCredit >= 0 ? "credit" : "debit"}</div>
                </>
              ) : null}
            </div>
            <Link
              href={`/accounts/${accountId}/journal?edit=${thesisLeg.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-card-hover"
            >
              <Pencil className="h-3.5 w-3.5" /> Edit
            </Link>
          </div>
        </div>
      </Card>

      {renderSpots(closed)}

      <TradeNotes
        accountId={accountId}
        tradeKey={tradeKey}
        thesis={{
          text: thesisLeg.thesisNotes ?? "",
          save: async (text) => {
            await fetch(`/api/accounts/${accountId}/journal`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tradeId: thesisLeg.id, thesisNotes: text }),
            });
            await loadLegs();
          },
        }}
        closed={closed}
      />

      {lightbox}
    </div>
  );
}
