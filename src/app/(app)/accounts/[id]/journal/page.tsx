"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { Badge, wheelCategoryBadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Tabs } from "@/components/ui/Tabs";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  ArrowLeft,
  PlusCircle,
  TrendingUp,
  TrendingDown,
  Target,
  ShieldAlert,
  X,
  Pencil,
  Trash2,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Receipt,
  LineChart,
  Flag,
  StickyNote,
  Crosshair,
} from "lucide-react";
import Link from "next/link";
import { JournalCsvImport } from "@/components/JournalCsvImport";
import { STRATEGY_TYPE_LABELS } from "@/lib/journal/labels";
import { PlanFromTicket } from "@/components/journal/PlanFromTicket";

interface JournalTrade {
  id: string;
  underlyingId: string;
  strike: string | null;
  callPut: string | null;
  longShort: string | null;
  quantity: string | null;
  entryDelta: string | null;
  entryPrice: string | null;
  entryDateTime: string | null;
  targetPrice: string | null;
  stopPrice: string | null;
  exitPrice: string | null;
  exitDateTime: string | null;
  thesisNotes: string | null;
  outcomeRating: string | null;
  wheelCategoryOverride: string | null;
  effectiveWheelCategory: string;
  underlying: { symbol: string };
  fees?: number;
  premiumReceived?: number;
  premiumPaid?: number;
  nrop?: number | null;
  strategyGroupId?: string | null;
  strategyType?: string | null;
  /** Shared by a multi-leg trade's legs; its page is /journal/[tradeKey]. */
  tradeKey: string;
  /** Which screenshot spots are filled, and how many notes. */
  media?: { kinds: string[]; notes: number };
}

interface PlanCard {
  id: string;
  symbol: string;
  status: "DRAFT" | "FILLED" | "NOT_TAKEN" | "EXPIRED";
  strategyType: string | null;
  legs: { side: string; ratio: number; strike: number; callPut: string; expiration: string }[];
  quantity: number;
  limitPrice: number;
  createdAt: string;
  media?: { kinds: string[]; notes: number };
  suggestion?: { instanceIds?: string[] } | null;
}

/** Icons for a trade's screenshots and notes, filled when present. A closed trade missing its exit chart shows that one in amber. */
function MediaBadges({ media, closed }: { media?: { kinds: string[]; notes: number }; closed: boolean }) {
  const has = (k: string) => media?.kinds.includes(k) ?? false;
  const spot = (k: string, Icon: typeof Receipt, label: string, nudge = false) => (
    <span
      title={has(k) ? label : nudge ? `${label}: missing` : `${label}: none yet`}
      className={has(k) ? "text-accent" : nudge ? "text-warning" : "text-muted/40"}
    >
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
  return (
    <span className="flex items-center gap-1.5" aria-label="Screenshots and notes">
      {spot("ORDER_ENTRY", Receipt, "Order entry")}
      {spot("ENTRY_CHART", LineChart, "Chart at entry")}
      {spot("EXIT_CHART", Flag, "Chart at exit", closed)}
      <span title={`${media?.notes ?? 0} notes`} className={`flex items-center gap-0.5 text-[11px] ${media?.notes ? "text-accent" : "text-muted/40"}`}>
        <StickyNote className="h-3.5 w-3.5" />
        {media?.notes ? media.notes : null}
      </span>
    </span>
  );
}

interface UnderlyingOption {
  id: string;
  symbol: string;
}

interface DeltaBucket {
  label: string;
  totalTrades: number;
  closedTrades: number;
  openTrades: number;
  winners: number;
  losers: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  avgEntryDelta: number;
}

interface TradeTypeInsight {
  callPut: "CALL" | "PUT";
  label: string;
  totalTrades: number;
  closedTrades: number;
  winners: number;
  losers: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  deltaBreakdown: DeltaBucket[];
}

interface InsightsData {
  summary: {
    totalTrades: number;
    totalClosedTrades: number;
    totalPnl: number;
    avgPnl: number;
  };
  byType: TradeTypeInsight[];
}

interface StrategyInsightRow {
  strategyType: string;
  label: string;
  totalTrades: number;
  closedTrades: number;
  openTrades: number;
  winners: number;
  losers: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  rolledTrades?: number;
  totalRolls?: number;
}

interface StrategyInsightsData {
  summary: {
    totalStrategies: number;
    totalClosed: number;
    totalPnl: number;
    avgPnl: number;
  };
  byStrategy: StrategyInsightRow[];
}

type JournalEntryType = "LONG_STOCK" | "COVERED_CALL" | "SHORT_PUT" | "LONG_PUT" | "LONG_CALL";

const ENTRY_TYPE_OPTIONS: { value: JournalEntryType; label: string }[] = [
  { value: "LONG_STOCK", label: "Bought long stock" },
  { value: "COVERED_CALL", label: "Sold covered call" },
  { value: "SHORT_PUT", label: "Sold put" },
  { value: "LONG_PUT", label: "Bought long put" },
  { value: "LONG_CALL", label: "Bought long call" },
];

function toLocalDatetime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function deriveEntryType(trade: JournalTrade): JournalEntryType {
  if (trade.longShort === "SHORT" && trade.callPut === "CALL") return "COVERED_CALL";
  if (trade.longShort === "SHORT" && trade.callPut === "PUT") return "SHORT_PUT";
  if (trade.longShort === "LONG" && trade.callPut === "PUT") return "LONG_PUT";
  if (trade.longShort === "LONG" && trade.callPut === "CALL") return "LONG_CALL";
  return "LONG_STOCK";
}

export default function JournalPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const accountId = params.id as string;
  const tradeHref = (t: JournalTrade) => `/accounts/${accountId}/journal/${encodeURIComponent(t.tradeKey)}`;

  // Trade plans from the Trading Desk that haven't filled (drafts, plus not-taken/expired for review).
  const [plans, setPlans] = useState<PlanCard[]>([]);
  const [showClosedPlans, setShowClosedPlans] = useState(false);
  const [planning, setPlanning] = useState(false);
  useEffect(() => {
    fetch(`/api/accounts/${accountId}/plans`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: PlanCard[]) => setPlans(list.filter((p) => p.status !== "FILLED")))
      .catch(() => {});
  }, [accountId]);

  // Set when an edit closes a trade: offer to add the closing chart.
  const [closedNudge, setClosedNudge] = useState<JournalTrade | null>(null);
  const [trades, setTrades] = useState<JournalTrade[]>([]);
  const [loading, setLoading] = useState(true);
  const [underlyings, setUnderlyings] = useState<UnderlyingOption[]>([]);

  // Modal state — shared between create and edit
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingTradeId, setEditingTradeId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Expanded strategy group (multi-leg) in journal list
  const [expandedJournalGroupId, setExpandedJournalGroupId] = useState<string | null>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<JournalTrade | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Symbol filter (underlyingId or "" for all)
  const [symbolFilter, setSymbolFilter] = useState("");

  // Insights state
  const [showInsights, setShowInsights] = useState(false);
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [showStrategyInsights, setShowStrategyInsights] = useState(false);
  const [strategyInsights, setStrategyInsights] = useState<StrategyInsightsData | null>(null);
  const [strategyInsightsLoading, setStrategyInsightsLoading] = useState(false);
  const [form, setForm] = useState({
    entryType: "LONG_STOCK" as JournalEntryType,
    underlyingId: "",
    strike: "",
    quantity: "1",
    entryDelta: "",
    entryPrice: "",
    entryDateTime: "",
    targetPrice: "",
    stopPrice: "",
    exitPrice: "",
    exitDateTime: "",
    fees: "",
    thesisNotes: "",
    outcomeRating: "NEUTRAL" as "EXCELLENT" | "GOOD" | "NEUTRAL" | "POOR" | "TERRIBLE",
  });

  // ── Data fetching ──────────────────────────────────────────

  const fetchTrades = (type?: string) => {
    const url = type
      ? `/api/accounts/${accountId}/journal?type=${type}`
      : `/api/accounts/${accountId}/journal`;
    fetch(url)
      .then((r) => r.json())
      .then((data) => {
        setTrades(Array.isArray(data) ? data : []);
        setLoading(false);
      });
  };

  const fetchInsights = () => {
    setInsightsLoading(true);
    fetch(`/api/accounts/${accountId}/journal/insights`)
      .then((r) => r.json())
      .then((data) => {
        setInsights(data);
        setInsightsLoading(false);
      })
      .catch(() => setInsightsLoading(false));
  };

  const toggleInsights = () => {
    if (!showInsights && !insights) {
      fetchInsights();
    }
    setShowInsights((prev) => !prev);
  };

  const fetchStrategyInsights = () => {
    setStrategyInsightsLoading(true);
    fetch(`/api/accounts/${accountId}/journal/insights/strategies`)
      .then((r) => r.json())
      .then((data) => {
        setStrategyInsights(data);
        setStrategyInsightsLoading(false);
      })
      .catch(() => setStrategyInsightsLoading(false));
  };

  const toggleStrategyInsights = () => {
    if (!showStrategyInsights && !strategyInsights) {
      fetchStrategyInsights();
    }
    setShowStrategyInsights((prev) => !prev);
  };

  const fetchUnderlyings = () => {
    fetch(`/api/accounts/${accountId}`)
      .then((r) => r.json())
      .then((data) => {
        if (data?.underlyings) setUnderlyings(data.underlyings);
      });
  };

  useEffect(() => {
    fetchTrades();
    fetchUnderlyings();
  }, [accountId]);

  // ?edit=<tradeId> (the Edit button on a trade's page) opens that trade's edit form once trades load.
  const editFromUrl = searchParams.get("edit");
  useEffect(() => {
    if (!editFromUrl || loading) return;
    const trade = trades.find((t) => t.id === editFromUrl);
    if (trade) openEditModal(trade);
    router.replace(`/accounts/${accountId}/journal`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editFromUrl, loading, trades]);

  // Apply ?symbol= from URL (e.g. after adding a trade) once we can resolve it
  const symbolFromUrl = searchParams.get("symbol");
  useEffect(() => {
    if (!symbolFromUrl?.trim()) return;
    const sym = symbolFromUrl.trim().toUpperCase();
    const fromUnderlyings = underlyings.find((u) => u.symbol === sym);
    if (fromUnderlyings) {
      setSymbolFilter(fromUnderlyings.id);
      return;
    }
    const fromTrades = trades.find((t) => t.underlying.symbol === sym);
    if (fromTrades) setSymbolFilter(fromTrades.underlyingId);
  }, [symbolFromUrl, underlyings, trades]);

  // ── Open create modal ──────────────────────────────────────

  const openCreateModal = (entryType: JournalEntryType) => {
    setSubmitError("");
    setEditingTradeId(null);
    setForm({
      entryType,
      underlyingId: underlyings[0]?.id ?? "",
      strike: "",
      quantity: "1",
      entryDelta: "",
      entryPrice: "",
      entryDateTime: "",
      targetPrice: "",
      stopPrice: "",
      exitPrice: "",
      exitDateTime: "",
      fees: "",
      thesisNotes: "",
      outcomeRating: "NEUTRAL",
    });
    setModalMode("create");
  };

  // ── Open edit modal ────────────────────────────────────────

  const openEditModal = (trade: JournalTrade) => {
    setSubmitError("");
    setEditingTradeId(trade.id);

    // Ensure the trade's underlying is in the dropdown list
    if (!underlyings.some((u) => u.id === trade.underlyingId)) {
      setUnderlyings((prev) => [
        ...prev,
        { id: trade.underlyingId, symbol: trade.underlying.symbol },
      ]);
    }

    setForm({
      entryType: deriveEntryType(trade),
      underlyingId: trade.underlyingId,
      strike: trade.strike ? parseFloat(trade.strike).toString() : "",
      quantity: trade.quantity ? parseFloat(trade.quantity).toString() : "1",
      entryDelta: trade.entryDelta ? parseFloat(trade.entryDelta).toString() : "",
      entryPrice: trade.entryPrice ? parseFloat(trade.entryPrice).toString() : "",
      entryDateTime: toLocalDatetime(trade.entryDateTime),
      targetPrice: trade.targetPrice ? parseFloat(trade.targetPrice).toString() : "",
      stopPrice: trade.stopPrice ? parseFloat(trade.stopPrice).toString() : "",
      exitPrice: trade.exitPrice ? parseFloat(trade.exitPrice).toString() : "",
      exitDateTime: toLocalDatetime(trade.exitDateTime),
      fees: trade.fees != null && trade.fees > 0 ? trade.fees.toString() : "",
      thesisNotes: trade.thesisNotes ?? "",
      outcomeRating: (trade.outcomeRating as typeof form.outcomeRating) ?? "NEUTRAL",
    });
    setModalMode("edit");
  };

  // ── Submit (create or edit) ────────────────────────────────

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError("");
    try {
      const isEdit = modalMode === "edit";
      const body: Record<string, unknown> = {
        underlyingId: form.underlyingId,
        outcomeRating: form.outcomeRating,
      };
      if (form.entryType === "LONG_STOCK") {
        body.longShort = "LONG";
      } else {
        body.longShort = form.entryType === "COVERED_CALL" || form.entryType === "SHORT_PUT" ? "SHORT" : "LONG";
        body.callPut = form.entryType === "COVERED_CALL" || form.entryType === "LONG_CALL" ? "CALL" : "PUT";
        if (form.strike) body.strike = parseFloat(form.strike);
        if (form.entryDelta) body.entryDelta = parseFloat(form.entryDelta);
        else if (isEdit) body.entryDelta = null;
        const isOption =
          form.entryType === "COVERED_CALL" ||
          form.entryType === "SHORT_PUT" ||
          form.entryType === "LONG_PUT" ||
          form.entryType === "LONG_CALL";
        if (isOption) {
          const feesNum = parseFloat(String(form.fees || "0").trim());
          body.fees = Number.isNaN(feesNum) ? 0 : feesNum;
        }
      }
      if (form.quantity) body.quantity = parseInt(form.quantity, 10);
      if (form.entryPrice) body.entryPrice = parseFloat(form.entryPrice);
      if (form.entryDateTime) body.entryDateTime = new Date(form.entryDateTime).toISOString();
      if (form.targetPrice) body.targetPrice = parseFloat(form.targetPrice);
      else if (isEdit) body.targetPrice = null;
      if (form.stopPrice) body.stopPrice = parseFloat(form.stopPrice);
      else if (isEdit) body.stopPrice = null;
      if (form.exitPrice) body.exitPrice = parseFloat(form.exitPrice);
      else if (isEdit) body.exitPrice = null;
      if (form.exitDateTime) body.exitDateTime = new Date(form.exitDateTime).toISOString();
      else if (isEdit) body.exitDateTime = null;
      if (form.thesisNotes) body.thesisNotes = form.thesisNotes;
      else if (isEdit) body.thesisNotes = null;

      if (isEdit && editingTradeId) {
        body.tradeId = editingTradeId;
      }

      const res = await fetch(`/api/accounts/${accountId}/journal`, {
        method: modalMode === "edit" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitError(data.error || "Something went wrong");
        setSubmitting(false);
        return;
      }
      // An edit that gives an open trade its exit closes it: offer the closing chart.
      const before = isEdit ? trades.find((t) => t.id === editingTradeId) : undefined;
      if (before && before.exitPrice == null && before.exitDateTime == null && (form.exitPrice || form.exitDateTime)) {
        setClosedNudge(before);
      }
      setModalMode(null);
      fetchTrades();
    } catch {
      setSubmitError("Something went wrong");
    }
    setSubmitting(false);
  };

  // ── Delete ─────────────────────────────────────────────────

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(
        `/api/accounts/${accountId}/journal?tradeId=${deleteTarget.id}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setDeleteTarget(null);
        fetchTrades();
      }
    } catch {
      // silently fail — modal stays open so user can retry
    }
    setDeleting(false);
  };

  // ── Tabs ───────────────────────────────────────────────────

  const tabFromUrl = searchParams.get("tab") === "import" ? "import" : undefined;
  const tabs = [
    { id: "all", label: "All Trades" },
    { id: "stock", label: "Stock" },
    { id: "options", label: "Options" },
    { id: "import", label: "Import" },
  ];

  const handleTabChange = (tabId: string) => {
    if (tabId === "import") return;
    setLoading(true);
    fetchTrades(tabId === "all" ? undefined : tabId);
  };

  // ── Symbol filter (client-side) ───────────────────────────

  const symbolsInJournal = useMemo(() => {
    const seen = new Set<string>();
    return trades
      .filter((t) => {
        if (seen.has(t.underlyingId)) return false;
        seen.add(t.underlyingId);
        return true;
      })
      .map((t) => ({ id: t.underlyingId, symbol: t.underlying.symbol }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
  }, [trades]);

  const filteredTrades = useMemo(() => {
    if (!symbolFilter) return trades;
    return trades.filter((t) => t.underlyingId === symbolFilter);
  }, [trades, symbolFilter]);

  // ── Metrics (based on filtered trades) ─────────────────────

  const winners = filteredTrades.filter((t) => {
    if (!t.entryPrice || !t.exitPrice) return false;
    // Option trades: use nrop when available (includes fees)
    if (t.callPut && t.nrop != null) return t.nrop > 0;
    // Stock/simple: premium diff
    const isShort = t.longShort === "SHORT";
    return isShort
      ? parseFloat(t.exitPrice) < parseFloat(t.entryPrice)
      : parseFloat(t.exitPrice) > parseFloat(t.entryPrice);
  });
  const winRate = filteredTrades.length > 0 ? (winners.length / filteredTrades.length) * 100 : 0;

  // ── Modal title ────────────────────────────────────────────

  const modalTitle = modalMode === "edit" ? "Edit Journal Entry" : "New Journal Entry";
  const modalSubmitLabel = modalMode === "edit" ? "Save Changes" : "Create Entry";

  return (
    <div className="space-y-8">
      {/* Header with +Stock and +Option buttons */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href={`/accounts/${accountId}`}>
            <Button variant="ghost" size="sm">
              <ArrowLeft className="w-4 h-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold">Trade Journal</h1>
            <p className="text-muted text-sm">Track and review your trades</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => setPlanning(true)}>
            <Crosshair className="w-4 h-4" />
            Plan a trade
          </Button>
          <Link href={`/accounts/${accountId}/add/stock`}>
            <Button variant="secondary" size="sm">
              <PlusCircle className="w-4 h-4" />
              Stock
            </Button>
          </Link>
          <Link href={`/accounts/${accountId}/add/option`}>
            <Button size="sm">
              <PlusCircle className="w-4 h-4" />
              Option
            </Button>
          </Link>
        </div>
      </div>

      {/* Create / Edit modal */}
      {modalMode !== null ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <Card className="w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h2 className="text-lg font-semibold">{modalTitle}</h2>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="text-muted hover:text-foreground p-1"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              {submitError && (
                <div className="p-3 rounded-lg bg-danger/10 border border-danger/20 text-danger text-sm">
                  {submitError}
                </div>
              )}
              {modalMode === "create" && (
                <div className="p-3 rounded-lg bg-muted/30 border border-border text-sm text-muted">
                  Record the day&apos;s Market Environment in{" "}
                  <Link href={`/accounts/${accountId}/market-command`} className="text-accent hover:underline">
                    Market Command
                  </Link>{" "}
                  for the entry date so this trade is tagged with the current environment.
                </div>
              )}
              <Select
                label="Entry type"
                value={form.entryType}
                onChange={(e) => setForm((f) => ({ ...f, entryType: e.target.value as JournalEntryType }))}
                options={ENTRY_TYPE_OPTIONS}
                required
              />
              <Select
                label="Underlying"
                value={form.underlyingId}
                onChange={(e) => setForm((f) => ({ ...f, underlyingId: e.target.value }))}
                options={[
                  { value: "", label: "Select symbol..." },
                  ...underlyings.map((u) => ({ value: u.id, label: u.symbol })),
                ]}
                required
              />
              {(form.entryType === "COVERED_CALL" ||
                form.entryType === "SHORT_PUT" ||
                form.entryType === "LONG_PUT" ||
                form.entryType === "LONG_CALL") && (
                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="Strike"
                    type="number"
                    step="0.01"
                    placeholder="e.g. 180"
                    value={form.strike}
                    onChange={(e) => setForm((f) => ({ ...f, strike: e.target.value }))}
                    required
                  />
                  <Input
                    label="Delta"
                    type="number"
                    step="0.01"
                    min="-1"
                    max="1"
                    placeholder="e.g. 0.30"
                    value={form.entryDelta}
                    onChange={(e) => setForm((f) => ({ ...f, entryDelta: e.target.value }))}
                  />
                </div>
              )}
              <Input
                label="Quantity"
                type="number"
                min="1"
                value={form.quantity}
                onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))}
              />
              <div className="grid grid-cols-2 gap-4">
                <Input
                  label="Entry price"
                  type="number"
                  step="0.01"
                  placeholder="e.g. 2.80"
                  value={form.entryPrice}
                  onChange={(e) => setForm((f) => ({ ...f, entryPrice: e.target.value }))}
                />
                <Input
                  label="Entry date"
                  type="datetime-local"
                  value={form.entryDateTime}
                  onChange={(e) => setForm((f) => ({ ...f, entryDateTime: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Input
                  label="Target price"
                  type="number"
                  step="0.01"
                  placeholder="e.g. 15.00"
                  value={form.targetPrice}
                  onChange={(e) => setForm((f) => ({ ...f, targetPrice: e.target.value }))}
                />
                <Input
                  label="Stop loss"
                  type="number"
                  step="0.01"
                  placeholder="e.g. 10.00"
                  value={form.stopPrice}
                  onChange={(e) => setForm((f) => ({ ...f, stopPrice: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Input
                  label="Exit price"
                  type="number"
                  step="0.01"
                  placeholder="e.g. 0"
                  value={form.exitPrice}
                  onChange={(e) => setForm((f) => ({ ...f, exitPrice: e.target.value }))}
                />
                <Input
                  label="Exit date"
                  type="datetime-local"
                  value={form.exitDateTime}
                  onChange={(e) => setForm((f) => ({ ...f, exitDateTime: e.target.value }))}
                />
              </div>
              {(form.entryType === "COVERED_CALL" ||
                form.entryType === "SHORT_PUT" ||
                form.entryType === "LONG_PUT" ||
                form.entryType === "LONG_CALL") && (
                <Input
                  label="Total fees"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="e.g. 0.65"
                  value={form.fees}
                  onChange={(e) => setForm((f) => ({ ...f, fees: e.target.value }))}
                />
              )}
              <Select
                label="Outcome rating"
                value={form.outcomeRating}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    outcomeRating: e.target.value as typeof form.outcomeRating,
                  }))
                }
                options={[
                  { value: "EXCELLENT", label: "Excellent" },
                  { value: "GOOD", label: "Good" },
                  { value: "NEUTRAL", label: "Neutral" },
                  { value: "POOR", label: "Poor" },
                  { value: "TERRIBLE", label: "Terrible" },
                ]}
              />
              <Input
                label="Thesis notes"
                placeholder="Trade thesis and notes..."
                value={form.thesisNotes}
                onChange={(e) => setForm((f) => ({ ...f, thesisNotes: e.target.value }))}
              />
              <div className="flex gap-3 pt-2">
                <Button type="submit" loading={submitting}>
                  {modalSubmitLabel}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setModalMode(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete journal entry?"
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      >
        <p>
          This will permanently delete the{" "}
          <span className="font-medium text-foreground">
            {deleteTarget?.underlying.symbol}
          </span>
          {deleteTarget?.strike
            ? ` $${parseFloat(deleteTarget.strike).toFixed(2)} ${deleteTarget.callPut}`
            : " stock"}{" "}
          journal entry. This cannot be undone.
        </p>
      </ConfirmDialog>

      {/* Metrics (reflect symbol filter) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <p className="text-2xl font-bold">{filteredTrades.length}</p>
          <p className="text-xs text-muted">Total Trades</p>
        </Card>
        <Card>
          <p className="text-2xl font-bold">{winners.length}</p>
          <p className="text-xs text-muted">Winners</p>
        </Card>
        <Card>
          <p className="text-2xl font-bold text-success">{winRate.toFixed(1)}%</p>
          <p className="text-xs text-muted">Win Rate</p>
        </Card>
        <Card>
          <p className="text-2xl font-bold">{filteredTrades.length - winners.length}</p>
          <p className="text-xs text-muted">Losers</p>
        </Card>
      </div>

      {/* Option Performance Insights */}
      <Card>
        <button
          type="button"
          onClick={toggleInsights}
          className="w-full flex items-center justify-between p-0"
        >
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-accent" />
            <span className="font-semibold">Option Performance by Delta</span>
          </div>
          {showInsights ? (
            <ChevronDown className="w-5 h-5 text-muted" />
          ) : (
            <ChevronRight className="w-5 h-5 text-muted" />
          )}
        </button>

        {showInsights && (
          <div className="mt-4 space-y-6">
            {insightsLoading ? (
              <div className="animate-pulse space-y-3">
                <div className="h-8 bg-card rounded" />
                <div className="h-32 bg-card rounded" />
              </div>
            ) : !insights || insights.summary.totalTrades === 0 ? (
              <p className="text-muted text-sm py-4">
                No option trades with delta recorded yet. Add delta when entering option trades to see performance insights here.
              </p>
            ) : (
              <>
                {/* Summary row */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-lg bg-background p-3">
                    <p className="text-lg font-bold">{insights.summary.totalTrades}</p>
                    <p className="text-xs text-muted">Trades with Delta</p>
                  </div>
                  <div className="rounded-lg bg-background p-3">
                    <p className={`text-lg font-bold ${insights.summary.totalPnl >= 0 ? "text-success" : "text-danger"}`}>
                      {insights.summary.totalPnl >= 0 ? "+" : "-"}$
                      {Math.abs(insights.summary.totalPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    <p className="text-xs text-muted">Total Option P/L</p>
                  </div>
                  <div className="rounded-lg bg-background p-3">
                    <p className={`text-lg font-bold ${insights.summary.avgPnl >= 0 ? "text-success" : "text-danger"}`}>
                      {insights.summary.avgPnl >= 0 ? "+" : "-"}$
                      {Math.abs(insights.summary.avgPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    <p className="text-xs text-muted">Avg P/L per Trade</p>
                  </div>
                </div>

                {/* By trade type */}
                {insights.byType.map((typeInsight) => (
                  <div key={typeInsight.callPut} className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="font-semibold text-sm">{typeInsight.label}</h3>
                      <div className="flex items-center gap-3 text-xs text-muted">
                        <span>{typeInsight.totalTrades} trades</span>
                        <span className="text-success">{typeInsight.winRate}% win rate</span>
                        <span className={typeInsight.totalPnl >= 0 ? "text-success" : "text-danger"}>
                          {typeInsight.totalPnl >= 0 ? "+" : "-"}$
                          {Math.abs(typeInsight.totalPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>

                    {typeInsight.deltaBreakdown.length === 0 ? (
                      <p className="text-xs text-muted">No delta data recorded for these trades yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-border text-xs text-muted">
                              <th className="py-2 px-3 text-left font-medium">Delta Range</th>
                              <th className="py-2 px-3 text-right font-medium">Trades</th>
                              <th className="py-2 px-3 text-right font-medium">Win Rate</th>
                              <th className="py-2 px-3 text-right font-medium">Avg P/L</th>
                              <th className="py-2 px-3 text-right font-medium">Total P/L</th>
                              <th className="py-2 px-3 text-right font-medium">W / L</th>
                            </tr>
                          </thead>
                          <tbody>
                            {typeInsight.deltaBreakdown.map((bucket) => (
                              <tr
                                key={bucket.label}
                                className="border-b border-border/50 hover:bg-card-hover transition-colors"
                              >
                                <td className="py-2 px-3 font-medium">{bucket.label}</td>
                                <td className="py-2 px-3 text-right">
                                  {bucket.totalTrades}
                                  {bucket.openTrades > 0 && (
                                    <span className="text-muted text-xs ml-1">
                                      ({bucket.openTrades} open)
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {bucket.closedTrades > 0 ? (
                                    <span className={bucket.winRate >= 50 ? "text-success" : "text-danger"}>
                                      {bucket.winRate}%
                                    </span>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {bucket.closedTrades > 0 ? (
                                    <span className={bucket.avgPnl >= 0 ? "text-success" : "text-danger"}>
                                      {bucket.avgPnl >= 0 ? "+" : "-"}$
                                      {Math.abs(bucket.avgPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {bucket.closedTrades > 0 ? (
                                    <span className={bucket.totalPnl >= 0 ? "text-success font-medium" : "text-danger font-medium"}>
                                      {bucket.totalPnl >= 0 ? "+" : "-"}$
                                      {Math.abs(bucket.totalPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right text-xs">
                                  <span className="text-success">{bucket.winners}W</span>
                                  {" / "}
                                  <span className="text-danger">{bucket.losers}L</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}

              </>
            )}
          </div>
        )}
      </Card>

      {/* Option Performance by Strategy */}
      <Card>
        <button
          type="button"
          onClick={toggleStrategyInsights}
          className="w-full flex items-center justify-between p-0"
        >
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-accent" />
            <span className="font-semibold">Option Performance by Strategy</span>
          </div>
          {showStrategyInsights ? (
            <ChevronDown className="w-5 h-5 text-muted" />
          ) : (
            <ChevronRight className="w-5 h-5 text-muted" />
          )}
        </button>

        {showStrategyInsights && (
          <div className="mt-4 space-y-6">
            {strategyInsightsLoading ? (
              <div className="animate-pulse space-y-3">
                <div className="h-8 bg-card rounded" />
                <div className="h-32 bg-card rounded" />
              </div>
            ) : !strategyInsights || strategyInsights.summary.totalStrategies === 0 ? (
              <p className="text-muted text-sm py-4">
                No option trades recorded yet. Add option trades (single-leg or multi-leg strategies) to see performance by strategy here.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-lg bg-background p-3">
                    <p className="text-lg font-bold">{strategyInsights.summary.totalStrategies}</p>
                    <p className="text-xs text-muted">Trades (rolls count as one)</p>
                  </div>
                  <div className="rounded-lg bg-background p-3">
                    <p className={`text-lg font-bold ${strategyInsights.summary.totalPnl >= 0 ? "text-success" : "text-danger"}`}>
                      {strategyInsights.summary.totalPnl >= 0 ? "+" : "-"}$
                      {Math.abs(strategyInsights.summary.totalPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    <p className="text-xs text-muted">Total P/L</p>
                  </div>
                  <div className="rounded-lg bg-background p-3">
                    <p className={`text-lg font-bold ${strategyInsights.summary.avgPnl >= 0 ? "text-success" : "text-danger"}`}>
                      {strategyInsights.summary.avgPnl >= 0 ? "+" : "-"}$
                      {Math.abs(strategyInsights.summary.avgPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    <p className="text-xs text-muted">Avg P/L per Closed</p>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs text-muted">
                        <th className="py-2 px-3 text-left font-medium">Strategy</th>
                        <th className="py-2 px-3 text-right font-medium">Trades</th>
                        <th className="py-2 px-3 text-right font-medium">Closed</th>
                        <th className="py-2 px-3 text-right font-medium">Win Rate</th>
                        <th className="py-2 px-3 text-right font-medium">Avg P/L</th>
                        <th className="py-2 px-3 text-right font-medium">Total P/L</th>
                        <th className="py-2 px-3 text-right font-medium">W / L</th>
                        <th className="py-2 px-3 text-right font-medium">Rolled</th>
                      </tr>
                    </thead>
                    <tbody>
                      {strategyInsights.byStrategy.map((row) => (
                        <tr
                          key={row.strategyType}
                          className="border-b border-border/50 hover:bg-card-hover transition-colors"
                        >
                          <td className="py-2 px-3 font-medium">{row.label}</td>
                          <td className="py-2 px-3 text-right">
                            {row.totalTrades}
                            {row.openTrades > 0 && (
                              <span className="text-muted text-xs ml-1">
                                ({row.openTrades} open)
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">{row.closedTrades}</td>
                          <td className="py-2 px-3 text-right">
                            {row.closedTrades > 0 ? (
                              <span className={row.winRate >= 50 ? "text-success" : "text-danger"}>
                                {row.winRate}%
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {row.closedTrades > 0 ? (
                              <span className={row.avgPnl >= 0 ? "text-success" : "text-danger"}>
                                {row.avgPnl >= 0 ? "+" : "-"}$
                                {Math.abs(row.avgPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {row.closedTrades > 0 ? (
                              <span className={row.totalPnl >= 0 ? "text-success font-medium" : "text-danger font-medium"}>
                                {row.totalPnl >= 0 ? "+" : "-"}$
                                {Math.abs(row.totalPnl).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right text-xs">
                            <span className="text-success">{row.winners}W</span>
                            {" / "}
                            <span className="text-danger">{row.losers}L</span>
                          </td>
                          <td className="py-2 px-3 text-right text-xs text-muted">
                            {row.rolledTrades ? (
                              <span title="Trades rolled at least once · total rolls">
                                {row.rolledTrades} · {row.totalRolls} roll{row.totalRolls === 1 ? "" : "s"}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="text-[11px] text-muted mt-2 px-3">
                    A trade runs from first open to final close. Legs opened together, condors legged in as two spreads,
                    and rolls all count as one trade, with P/L summed across every leg.
                  </p>
                </div>
              </>
            )}
          </div>
        )}
      </Card>

      {/* Symbol filter */}
      {symbolsInJournal.length > 0 && (
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted">Symbol:</span>
          <Select
            label=""
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            options={[
              { value: "", label: "All symbols" },
              ...symbolsInJournal.map((u) => ({ value: u.id, label: u.symbol })),
            ]}
            className="w-[180px]"
          />
        </div>
      )}

      {planning && <PlanFromTicket accountId={accountId} onClose={() => setPlanning(false)} />}

      {plans.length > 0 && (
        <section className="space-y-2" aria-label="Planned trades">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Crosshair className="h-4 w-4 text-accent" /> Planned
            </h2>
            {plans.some((p) => p.status !== "DRAFT") && (
              <button type="button" onClick={() => setShowClosedPlans((v) => !v)} className="text-xs text-muted hover:text-foreground">
                {showClosedPlans ? "Hide" : "Show"} not taken &amp; expired ({plans.filter((p) => p.status !== "DRAFT").length})
              </button>
            )}
          </div>
          {plans
            .filter((p) => p.status === "DRAFT" || showClosedPlans)
            .map((p) => {
              const draft = p.status === "DRAFT";
              const exp = [...new Set(p.legs.map((l) => l.expiration))].sort()[0];
              return (
                <Card
                  key={p.id}
                  className={`!p-4 cursor-pointer transition-colors hover:border-accent/40 ${draft ? "border-dashed border-accent/40" : "opacity-60"}`}
                  onClick={() => router.push(`/accounts/${accountId}/journal/${p.id}`)}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{p.symbol}</span>
                      <Badge variant="core">{p.strategyType ? (STRATEGY_TYPE_LABELS[p.strategyType] ?? p.strategyType) : "Custom"}</Badge>
                      <Badge variant={draft ? "speculation" : "default"}>{draft ? "Planned" : p.status === "EXPIRED" ? "Expired" : "Not taken"}</Badge>
                      {draft && p.suggestion?.instanceIds?.length ? <Badge variant="core">Possible fill: confirm</Badge> : null}
                      <MediaBadges media={p.media} closed={false} />
                      <span className="font-mono text-xs text-muted">
                        {p.legs.map((l) => `${l.side === "SELL" ? "−" : "+"}${l.ratio} ${l.strike}${l.callPut === "CALL" ? "C" : "P"}`).join("  ")}
                      </span>
                      {exp && <span className="text-xs text-muted">exp {new Date(`${exp}T12:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" })}</span>}
                    </div>
                    <div className="text-right">
                      <div className="num text-sm font-semibold">
                        {p.quantity} × {Math.abs(p.limitPrice).toFixed(2)}
                      </div>
                      <div className="text-[10px] text-muted">{p.limitPrice >= 0 ? "Credit limit" : "Debit limit"}</div>
                    </div>
                  </div>
                </Card>
              );
            })}
        </section>
      )}

      {closedNudge && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <span className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-warning" />
            {closedNudge.underlying.symbol} is closed. Add the chart at exit while it&apos;s fresh.
          </span>
          <span className="flex items-center gap-3">
            <Link href={tradeHref(closedNudge)} className="font-medium text-accent hover:underline">
              Add closing chart →
            </Link>
            <button type="button" onClick={() => setClosedNudge(null)} className="text-muted hover:text-foreground" aria-label="Dismiss">
              <X className="h-4 w-4" />
            </button>
          </span>
        </div>
      )}

      {/* Tabs + Trades / Import */}
      <Tabs tabs={tabs} defaultTab={tabFromUrl} onChange={handleTabChange}>
          {(activeTab) =>
            activeTab === "import" ? (
              <JournalCsvImport accountId={accountId} onCommitted={() => fetchTrades()} />
            ) : loading ? (
              <div className="animate-pulse space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-20 bg-card rounded-lg" />
                ))}
              </div>
            ) : filteredTrades.length === 0 ? (
              <Card className="text-center py-8">
                <p className="text-muted">
                  {symbolFilter
                    ? "No journal entries for this symbol in this category."
                    : "No journal entries in this category."}
                </p>
              </Card>
            ) : (() => {
              type DisplayItem =
                | { type: "single"; trade: JournalTrade }
                | { type: "group"; strategyGroupId: string; strategyType: string; trades: JournalTrade[] };
              const groupMap = new Map<string, JournalTrade[]>();
              const singles: JournalTrade[] = [];
              for (const t of filteredTrades) {
              const gid = t.strategyGroupId;
              if (gid) {
                if (!groupMap.has(gid)) groupMap.set(gid, []);
                groupMap.get(gid)!.push(t);
              } else {
                singles.push(t);
              }
            }
            const displayList: DisplayItem[] = [
              ...Array.from(groupMap.entries()).map(([strategyGroupId, groupTrades]) => ({
                type: "group" as const,
                strategyGroupId,
                strategyType: groupTrades[0]?.strategyType ?? "MULTI_LEG",
                trades: groupTrades.sort(
                  (a, b) =>
                    new Date(b.entryDateTime ?? 0).getTime() - new Date(a.entryDateTime ?? 0).getTime()
                ),
              })),
              ...singles.map((trade) => ({ type: "single" as const, trade })),
            ];
            displayList.sort((a, b) => {
              const dateA = a.type === "group" ? a.trades[0]?.entryDateTime : a.trade.entryDateTime;
              const dateB = b.type === "group" ? b.trades[0]?.entryDateTime : b.trade.entryDateTime;
              return new Date(dateB ?? 0).getTime() - new Date(dateA ?? 0).getTime();
            });

            const fmtDollars = (v: number) =>
              Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            const isClosed = (legs: JournalTrade[]) => legs.every((l) => l.exitPrice != null || l.exitDateTime != null);
            const open = (t: JournalTrade) => router.push(tradeHref(t));

            /** A leg inside a group card shares the group's page and badges, so `inGroup` leaves the badges off. */
            const renderTradeCard = (trade: JournalTrade, inGroup = false) => {
              const isShort = trade.longShort === "SHORT";
              const isOption = !!trade.callPut;
              const qty = trade.quantity ? parseFloat(trade.quantity) : 1;
              const entry = trade.entryPrice ? parseFloat(trade.entryPrice) : null;
              const exit = trade.exitPrice ? parseFloat(trade.exitPrice) : null;
              const target = trade.targetPrice ? parseFloat(trade.targetPrice) : null;
              const stop = trade.stopPrice ? parseFloat(trade.stopPrice) : null;
              let pnl: number | null = null;
              if (entry !== null && exit !== null) {
                if (isOption) {
                  const premiumPnl = (isShort ? entry - exit : exit - entry) * qty * 100;
                  const fees = trade.fees ?? 0;
                  pnl = premiumPnl - fees;
                } else {
                  pnl = (isShort ? -(exit - entry) : exit - entry) * qty;
                }
              } else if (isOption && trade.nrop != null) {
                pnl = trade.nrop;
              }
              const isProfit = pnl !== null && pnl > 0;
              const potentialProfit =
                entry !== null && target !== null
                  ? (isShort ? -(target - entry) : target - entry) * qty
                  : null;
              const maxRisk =
                entry !== null && stop !== null
                  ? (isShort ? stop - entry : entry - stop) * qty
                  : null;

              return (
                <Card key={trade.id} className="!p-4 cursor-pointer transition-colors hover:border-accent/40" onClick={() => open(trade)}>
                  <div className="flex items-start justify-between">
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold">{trade.underlying.symbol}</span>
                        {!inGroup && <MediaBadges media={trade.media} closed={isClosed([trade])} />}
                        {trade.strike && (
                          <span className="text-muted text-sm">
                            ${parseFloat(trade.strike).toFixed(2)} {trade.callPut}
                          </span>
                        )}
                        {trade.longShort && (
                          <Badge variant={trade.longShort === "SHORT" ? "warning" : "core"}>
                            {trade.longShort}
                          </Badge>
                        )}
                        <Badge variant={wheelCategoryBadgeVariant(trade.effectiveWheelCategory)}>
                          {trade.effectiveWheelCategory.split("_").join(" ")}
                        </Badge>
                        {trade.outcomeRating && (
                          <Badge
                            variant={
                              trade.outcomeRating === "EXCELLENT" || trade.outcomeRating === "GOOD"
                                ? "success"
                                : trade.outcomeRating === "POOR" || trade.outcomeRating === "TERRIBLE"
                                ? "danger"
                                : "default"
                            }
                          >
                            {trade.outcomeRating}
                          </Badge>
                        )}
                      </div>
                      {trade.thesisNotes && (
                        <p className="text-sm text-muted line-clamp-2">{trade.thesisNotes}</p>
                      )}
                      <div className="flex items-center gap-4 text-xs text-muted flex-wrap">
                        {entry !== null && <span>Entry: ${entry.toFixed(2)}</span>}
                        {trade.entryDelta && (
                          <span>Delta: {parseFloat(trade.entryDelta).toFixed(2)}</span>
                        )}
                        {target !== null && (
                          <span className="flex items-center gap-1">
                            <Target className="w-3 h-3" />
                            Target: ${target.toFixed(2)}
                          </span>
                        )}
                        {stop !== null && (
                          <span className="flex items-center gap-1">
                            <ShieldAlert className="w-3 h-3" />
                            Stop: ${stop.toFixed(2)}
                          </span>
                        )}
                        {exit !== null && <span>Exit: ${exit.toFixed(2)}</span>}
                        {trade.fees != null && trade.fees > 0 && (
                          <span>Fees: ${trade.fees.toFixed(2)}</span>
                        )}
                        {trade.quantity && <span>Qty: {parseFloat(trade.quantity)}</span>}
                        {trade.entryDateTime && (
                          <span>{new Date(trade.entryDateTime).toLocaleDateString()}</span>
                        )}
                      </div>
                      {(potentialProfit !== null || maxRisk !== null) && pnl === null && (
                        <div className="flex items-center gap-4 text-xs flex-wrap">
                          {potentialProfit !== null && (
                            <span className="text-success flex items-center gap-1">
                              <Target className="w-3 h-3" />
                              Potential profit: +${fmtDollars(potentialProfit)}
                            </span>
                          )}
                          {maxRisk !== null && (
                            <span className="text-danger flex items-center gap-1">
                              <ShieldAlert className="w-3 h-3" />
                              Max risk: -${fmtDollars(maxRisk)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 ml-3 shrink-0">
                      {pnl !== null ? (
                        <div className={`flex flex-col items-end text-right ${isProfit ? "text-success" : "text-danger"}`}>
                          <div className="flex items-center gap-1 font-semibold text-sm">
                            {isProfit ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                            {isProfit ? "+" : "-"}${fmtDollars(pnl)}
                          </div>
                          <span className="text-[10px] font-medium opacity-75">
                            {isProfit ? "PROFIT" : "LOSS"}
                          </span>
                        </div>
                      ) : potentialProfit !== null ? (
                        <div className="flex flex-col items-end text-right text-muted">
                          <div className="flex items-center gap-1 font-medium text-xs">
                            <Target className="w-3.5 h-3.5" />
                            +${fmtDollars(potentialProfit)}
                          </div>
                          <span className="text-[10px] opacity-75">POTENTIAL</span>
                        </div>
                      ) : null}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditModal(trade);
                        }}
                        className="p-1.5 rounded-lg text-muted hover:text-foreground hover:bg-card-hover transition-colors"
                        aria-label="Edit entry"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(trade);
                        }}
                        className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-card-hover transition-colors"
                        aria-label="Delete entry"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </Card>
              );
            };

            return (
              <div className="space-y-3">
                {displayList.map((item) => {
                  if (item.type === "single") {
                    return renderTradeCard(item.trade);
                  }
                  const label = STRATEGY_TYPE_LABELS[item.strategyType] ?? item.strategyType;
                  const symbol = item.trades[0]?.underlying.symbol ?? "";
                  const netCredit = item.trades.reduce(
                    (s, t) =>
                      s +
                      (t.nrop ??
                        ((t.premiumReceived ?? 0) - (t.premiumPaid ?? 0) - (t.fees ?? 0))),
                    0
                  );
                  const isGroupExpanded = expandedJournalGroupId === item.strategyGroupId;
                  return (
                    <Card
                      key={item.strategyGroupId}
                      className="!p-4 cursor-pointer transition-colors hover:border-accent/40"
                      onClick={() => open(item.trades[0])}
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedJournalGroupId(isGroupExpanded ? null : item.strategyGroupId);
                            }}
                            aria-label={isGroupExpanded ? "Hide legs" : "Show legs"}
                            className="p-0.5 rounded text-muted hover:text-foreground"
                          >
                            {isGroupExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold">{symbol}</span>
                            <Badge variant="core">{label}</Badge>
                            <MediaBadges media={item.trades[0]?.media} closed={isClosed(item.trades)} />
                            {item.trades[0]?.effectiveWheelCategory && (
                              <Badge variant={wheelCategoryBadgeVariant(item.trades[0].effectiveWheelCategory)}>
                                {item.trades[0].effectiveWheelCategory.split("_").join(" ")}
                              </Badge>
                            )}
                            {item.trades[0]?.entryDateTime && (
                              <span className="text-xs text-muted">
                                {new Date(item.trades[0].entryDateTime).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-col items-end text-right">
                          <span className={netCredit >= 0 ? "text-success font-semibold" : "text-danger font-semibold"}>
                            {netCredit >= 0 ? "+" : "-"}${fmtDollars(netCredit)}
                          </span>
                          <span className="text-[10px] text-muted">{netCredit >= 0 ? "Net credit" : "Net debit"}</span>
                        </div>
                      </div>
                      {isGroupExpanded && (
                        <div className="mt-4 pl-6 space-y-3 border-l-2 border-border">
                          {item.trades.map((leg) => renderTradeCard(leg, true))}
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            );
          })()
        }
      </Tabs>
    </div>
  );
}

