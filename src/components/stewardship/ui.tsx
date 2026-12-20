"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import { formatMoney, parseMinor, minorToInput, type Minor } from "@/lib/stewardship/money";
import { addMonthsYm, formatMonth, type Ym } from "@/lib/stewardship/months";
import type { SaveState } from "./BudgetContext";

export function Money({ value, currency = "USD", sign, cents, className = "" }: { value: Minor | null | undefined; currency?: string; sign?: boolean; cents?: boolean; className?: string }) {
  return <span className={`el-amount ${className}`}>{formatMoney(value, { currency, sign, cents })}</span>;
}

/** Amount with a word, so meaning never depends on color alone. */
export function Signed({ value, positive = "under", negative = "over", currency }: { value: Minor; positive?: string; negative?: string; currency?: string }) {
  if (value === 0) return <span className="el-amount el-muted">on plan</span>;
  return (
    <span className={`el-amount ${value > 0 ? "el-gain" : "el-loss"}`}>
      {formatMoney(Math.abs(value), { currency })} {value > 0 ? positive : negative}
    </span>
  );
}

export function SaveStatus({ save }: { save: SaveState }) {
  let text = "";
  if (save.state === "saving") text = "Saving…";
  else if (save.state === "saved") {
    text = save.at ? `All changes saved · ${new Date(save.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "All changes saved";
  } else if (save.state === "failed") text = `Not saved: ${save.message ?? "try again"}`;
  return (
    <span role="status" aria-live="polite" className={`text-xs ${save.state === "failed" ? "el-loss" : "el-muted"}`}>
      {text}
    </span>
  );
}

export function Notice({ tone = "notice", children, className = "" }: { tone?: "notice" | "info" | "error"; children: ReactNode; className?: string }) {
  return (
    <div className={`${tone === "error" ? "el-error" : tone === "info" ? "el-info" : "el-notice"} text-sm ${className}`} role={tone === "error" ? "alert" : undefined}>
      {children}
    </div>
  );
}

export function LoadingBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="el-skeleton h-10" />
      ))}
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Notice tone="error">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span>{message}</span>
        {onRetry && (
          <button className="el-btn small secondary" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    </Notice>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="el-card text-center py-10">
      <p className="el-h2">{title}</p>
      {body && <div className="el-muted mt-1 max-w-md mx-auto text-sm">{body}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Month and year as two dropdowns. The browser's own month input varies by
 * browser and in some only scrolls through one year, so it isn't used.
 */
export function MonthPicker({
  value,
  onChange,
  min,
  max,
  compact,
  labelledBy,
  label,
}: {
  value: Ym;
  onChange: (m: Ym) => void;
  min?: Ym;
  max?: Ym;
  compact?: boolean;
  labelledBy?: string;
  label?: string;
}) {
  const year = Number(value.slice(0, 4));
  const mon = Number(value.slice(5, 7));
  const now = new Date().getFullYear();
  const lo = min ? Number(min.slice(0, 4)) : Math.min(year, now) - 5;
  const hi = max ? Number(max.slice(0, 4)) : Math.max(year, now) + 5;
  const years: number[] = [];
  for (let y = lo; y <= hi; y++) years.push(y);
  const ym = (y: number, m: number): Ym => `${y}-${String(m).padStart(2, "0")}`;
  const clamp = (m: Ym): Ym => (min && m < min ? min : max && m > max ? max : m);
  const cls = `el-select${compact ? " compact" : ""}`;
  return (
    <div className="inline-flex flex-wrap max-w-full items-center gap-2" role="group" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label ?? "Month"}>
      <select className={cls} style={{ width: "auto" }} aria-label="Month" value={mon} onChange={(e) => onChange(clamp(ym(year, Number(e.target.value))))}>
        {MONTH_NAMES.map((n, i) => (
          <option key={n} value={i + 1} disabled={(!!min && ym(year, i + 1) < min) || (!!max && ym(year, i + 1) > max)}>
            {n}
          </option>
        ))}
      </select>
      <select className={cls} style={{ width: "auto" }} aria-label="Year" value={year} onChange={(e) => onChange(clamp(ym(Number(e.target.value), mon)))}>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}

export function MonthSelect({ month, onChange, min, max }: { month: Ym; onChange: (m: Ym) => void; min?: Ym; max?: Ym }) {
  return (
    <div className="inline-flex items-center gap-1" role="group" aria-label="Month">
      <button className="el-btn ghost small" aria-label="Previous month" disabled={!!min && month <= min} onClick={() => onChange(addMonthsYm(month, -1))}>
        <ChevronLeft size={16} />
      </button>
      <MonthPicker value={month} onChange={onChange} min={min} max={max} compact label="Choose month" />
      <button className="el-btn ghost small" aria-label="Next month" disabled={!!max && month >= max} onClick={() => onChange(addMonthsYm(month, 1))}>
        <ChevronRight size={16} />
      </button>
      <span className="el-sr" aria-live="polite">
        {formatMonth(month)}
      </span>
    </div>
  );
}

/** A native modal dialog: focus moves in, Escape closes, focus returns on close. */
export function Dialog({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="el-dialog el" aria-labelledby={id} onClose={onClose} onCancel={onClose}>
      {open && (
        <div className="flex flex-col max-h-[85vh]">
          <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
            <h2 id={id} className="el-h2">
              {title}
            </h2>
            <button className="el-btn ghost small" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
          <div className="px-5 pb-4 overflow-y-auto">{children}</div>
          {footer && <div className="px-5 py-3 border-t flex flex-wrap justify-end gap-2" style={{ borderColor: "var(--el-line)" }}>{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export interface MenuItem {
  label: string;
  onSelect: () => void;
  hidden?: boolean;
  danger?: boolean;
}

/** A row-actions menu: arrow keys move, Escape closes and returns focus. */
export function Menu({ label, items, align = "right" }: { label: string; items: MenuItem[]; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const visible = items.filter((i) => !i.hidden);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onDoc = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      buttons[(i + 1) % buttons.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };
  return (
    <div className="relative inline-block">
      <button ref={btn} className="el-btn ghost small" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div ref={menu} role="menu" className={`el-menu ${align === "right" ? "right-0" : "left-0"} top-full mt-1`} onKeyDown={onKey}>
          {visible.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={it.danger ? "el-loss" : ""}
              onClick={() => {
                setOpen(false);
                btn.current?.focus();
                it.onSelect();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A money field that commits on Enter or blur and reverts on Escape. Empty means "not
 * set" (distinct from zero). Invalid text is flagged inline and never saved.
 */
export function MoneyInput({
  value,
  onCommit,
  label,
  allowEmpty = true,
  allowNegative = false,
  className = "",
  onKeyNav,
  inputRef,
  id,
}: {
  value: Minor | null;
  onCommit: (v: Minor | null) => void;
  label: string;
  allowEmpty?: boolean;
  allowNegative?: boolean;
  className?: string;
  onKeyNav?: (dir: 1 | -1, e: React.KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: (el: HTMLInputElement | null) => void;
  id?: string;
}) {
  const [text, setText] = useState(minorToInput(value));
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const shown = focused ? text : minorToInput(value);
  const errId = useId();
  const commit = () => {
    const t = text.trim();
    if (t === "") {
      if (!allowEmpty) {
        setInvalid("Enter an amount (0 is fine).");
        return false;
      }
      setInvalid(null);
      if (value !== null) onCommit(null);
      return true;
    }
    const v = parseMinor(t);
    if (v == null) {
      setInvalid("Use a number like 1250 or 1,250.00");
      return false;
    }
    if (!allowNegative && v < 0) {
      setInvalid("Enter a positive amount.");
      return false;
    }
    setInvalid(null);
    if (v !== value) onCommit(v);
    return true;
  };
  return (
    <span className="block">
      <input
        id={id}
        ref={inputRef}
        className={`el-input compact el-amount ${className}`}
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? errId : undefined}
        placeholder="—"
        value={shown}
        onFocus={(e) => {
          setText(minorToInput(value));
          setFocused(true);
          requestAnimationFrame(() => e.target.select());
        }}
        onChange={(e) => {
          setText(e.target.value);
          if (invalid) setInvalid(null);
        }}
        onBlur={() => {
          if (commit()) setFocused(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (commit()) onKeyNav?.(e.shiftKey ? -1 : 1, e);
          } else if (e.key === "Escape") {
            setText(minorToInput(value));
            setInvalid(null);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (commit()) onKeyNav?.(e.key === "ArrowDown" ? 1 : -1, e);
          }
        }}
      />
      {invalid && (
        <span id={errId} className="block text-xs el-loss mt-1" role="alert">
          {invalid}
        </span>
      )}
    </span>
  );
}

/** A text field that commits on Enter or blur. */
export function TextCommit({ value, onCommit, label, className = "", required = true, maxLength = 80 }: { value: string; onCommit: (v: string) => void; label: string; className?: string; required?: boolean; maxLength?: number }) {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : value;
  const commit = () => {
    const t = text.trim();
    if (!t && required) {
      setText(value);
      return;
    }
    if (t !== value) onCommit(t);
  };
  return (
    <input
      className={`el-input compact ${className}`}
      aria-label={label}
      maxLength={maxLength}
      value={shown}
      onFocus={() => {
        setText(value);
        setFocused(true);
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        commit();
        setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setText(value);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "gain" | "loss" }) {
  return (
    <div className="el-card" style={{ padding: 16 }}>
      <div className="text-xs el-muted font-bold">{label}</div>
      <div className={`text-xl mt-1 el-num ${tone === "gain" ? "el-gain" : tone === "loss" ? "el-loss" : ""}`}>{value}</div>
      {hint && <div className="text-xs el-muted mt-1">{hint}</div>}
    </div>
  );
}
