"use client";

/**
 * The selected budget and everything the budget views share: its data, the month
 * being viewed, save status, undo, and conflict detection. Edits run one at a time and
 * carry the revision this tab last saw, so a change made in another tab is reported
 * instead of overwritten.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { BudgetDTO, LoadedBudget } from "@/lib/stewardship/service";
import type { Ym } from "@/lib/stewardship/months";
import { ApiError, budgetAction, request } from "./api";

export type SaveState = { state: "idle" | "saving" | "saved" | "failed"; message?: string; at?: number };
interface UndoEntry {
  label: string;
  run: () => Promise<unknown>;
}
interface RunOptions {
  /** Send the revision this tab last saw (plan edits). */
  revision?: boolean;
  /** How to reverse this change. */
  undo?: UndoEntry;
  /** Rethrow errors to the caller (forms that show their own message). */
  throws?: boolean;
  /** Skip reloading afterwards. */
  noReload?: boolean;
}

interface Ctx {
  budgets: BudgetDTO[] | null;
  budgetsError: string | null;
  migration: { status: string; blockers: string[]; exceptions: number } | null;
  refreshBudgets: () => Promise<BudgetDTO[] | null>;
  budgetId: string | null;
  select: (id: string) => void;
  data: LoadedBudget | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  month: Ym;
  setMonth: (m: Ym) => void;
  save: SaveState;
  conflict: boolean;
  run: <T = Record<string, unknown>>(action: string, body?: Record<string, unknown>, opts?: RunOptions) => Promise<T | null>;
  undo: () => Promise<void>;
  undoLabel: string | null;
  patchBudget: (patch: Record<string, unknown>) => Promise<boolean>;
}

const BudgetCtx = createContext<Ctx | null>(null);

export function useBudget() {
  const c = useContext(BudgetCtx);
  if (!c) throw new Error("useBudget must be used inside BudgetProvider");
  return c;
}

const thisMonth = () => new Date().toLocaleDateString("en-CA").slice(0, 7);

export function BudgetProvider({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  const [budgets, setBudgets] = useState<BudgetDTO[] | null>(null);
  const [budgetsError, setBudgetsError] = useState<string | null>(null);
  const [migration, setMigration] = useState<Ctx["migration"]>(null);
  const [budgetId, setBudgetId] = useState<string | null>(null);
  const [data, setData] = useState<LoadedBudget | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState<Ym>(thisMonth);
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const [conflict, setConflict] = useState(false);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const revision = useRef<number | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const loadSeq = useRef(0);

  const load = useCallback(async (id: string) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const d = await request<LoadedBudget>(`/api/stewardship/budgets/${id}`);
      if (seq !== loadSeq.current) return;
      setData(d);
      revision.current = d.budget.revision;
      setError(null);
      setConflict(false);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setError(e instanceof Error ? e.message : "Couldn't load this budget.");
      if (e instanceof ApiError && e.status === 404) setData(null);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  const refreshBudgets = useCallback(async () => {
    try {
      const r = await request<{ budgets: BudgetDTO[]; lastBudgetId: string | null; migration: Ctx["migration"] }>("/api/stewardship/budgets");
      setBudgets(r.budgets);
      setMigration(r.migration);
      setBudgetsError(null);
      return r.budgets;
    } catch (e) {
      setBudgetsError(e instanceof Error ? e.message : "Couldn't load your budgets.");
      return null;
    }
  }, []);

  // First load: budgets list, then the budget to open (link → kind → last used).
  const wantId = params.get("b");
  const wantKind = params.get("kind");
  const wantMonth = params.get("month");
  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const r = await request<{ budgets: BudgetDTO[]; lastBudgetId: string | null; migration: Ctx["migration"] }>("/api/stewardship/budgets");
        if (off) return;
        setBudgets(r.budgets);
        setMigration(r.migration);
        const byKind = wantKind ? r.budgets.find((b) => b.kind === wantKind.toUpperCase() && b.status === "ACTIVE") ?? r.budgets.find((b) => b.kind === wantKind.toUpperCase()) : undefined;
        const pick = (wantId && r.budgets.find((b) => b.id === wantId)?.id) || byKind?.id || r.lastBudgetId;
        if (wantMonth && /^\d{4}-\d{2}$/.test(wantMonth)) setMonth(wantMonth);
        if (pick) {
          setBudgetId(pick);
          await load(pick);
        }
      } catch (e) {
        if (!off) setBudgetsError(e instanceof Error ? e.message : "Couldn't load your budgets.");
      }
    })();
    return () => {
      off = true;
    };
    // Only on first mount; later changes go through select().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const select = useCallback(
    (id: string) => {
      if (id === budgetId) return;
      setBudgetId(id);
      setData(null);
      setUndoStack([]);
      setSave({ state: "idle" });
      void load(id);
    },
    [budgetId, load]
  );

  const reload = useCallback(async () => {
    if (budgetId) await load(budgetId);
  }, [budgetId, load]);

  // Another tab may have changed this budget: refresh when we come back, if nothing is mid-save.
  useEffect(() => {
    if (!budgetId) return;
    const onFocus = () => {
      if (pending.current === 0) void load(budgetId);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [budgetId, load]);

  // Don't let someone close the tab mid-save.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (pending.current > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  const run = useCallback(
    async <T,>(action: string, body: Record<string, unknown> = {}, opts: RunOptions = {}): Promise<T | null> => {
      if (!budgetId) return null;
      const id = budgetId;
      pending.current++;
      setSave({ state: "saving" });
      const job = queue.current.then(async () => {
        try {
          const res = await budgetAction<T & { revision?: number }>(id, action, opts.revision ? { ...body, revision: revision.current ?? undefined } : body);
          if (res && typeof res === "object" && typeof (res as { revision?: number }).revision === "number") {
            revision.current = (res as { revision: number }).revision;
          }
          if (opts.undo) setUndoStack((s) => [...s.slice(-19), opts.undo!]);
          setSave({ state: "saved", at: Date.now() });
          if (!opts.noReload) await load(id);
          return res as T;
        } catch (e) {
          const err = e as ApiError;
          if (err.status === 409 && err.code === "CONFLICT") setConflict(true);
          setSave({ state: "failed", message: err.message });
          if (opts.throws) throw e;
          return null;
        } finally {
          pending.current--;
        }
      });
      queue.current = job.catch(() => undefined);
      return job;
    },
    [budgetId, load]
  );

  const undo = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((s) => s.slice(0, -1));
    setSave({ state: "saving" });
    try {
      await last.run();
      setSave({ state: "saved", at: Date.now() });
    } catch (e) {
      setSave({ state: "failed", message: e instanceof Error ? e.message : "Undo failed." });
    }
    await reload();
  }, [undoStack, reload]);

  const patchBudget = useCallback(
    async (patch: Record<string, unknown>) => {
      if (!budgetId) return false;
      setSave({ state: "saving" });
      try {
        await request(`/api/stewardship/budgets/${budgetId}`, { method: "PATCH", body: JSON.stringify(patch) });
        setSave({ state: "saved", at: Date.now() });
        await Promise.all([load(budgetId), refreshBudgets()]);
        return true;
      } catch (e) {
        setSave({ state: "failed", message: e instanceof Error ? e.message : "Couldn't save." });
        return false;
      }
    },
    [budgetId, load, refreshBudgets]
  );

  const value = useMemo<Ctx>(
    () => ({
      budgets,
      budgetsError,
      migration,
      refreshBudgets,
      budgetId,
      select,
      data,
      loading,
      error,
      reload,
      month,
      setMonth,
      save,
      conflict,
      run,
      undo,
      undoLabel: undoStack[undoStack.length - 1]?.label ?? null,
      patchBudget,
    }),
    [budgets, budgetsError, migration, refreshBudgets, budgetId, select, data, loading, error, reload, month, save, conflict, run, undo, undoStack, patchBudget]
  );

  return <BudgetCtx.Provider value={value}>{children}</BudgetCtx.Provider>;
}
