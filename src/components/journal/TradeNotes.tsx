"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Pin, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Markdown } from "@/components/fundamentals/Markdown";
import { NOTE_LABEL, type NoteKind } from "@/lib/journal/labels";

interface Note {
  id: string;
  kind: NoteKind;
  body: string;
  occurredAt: string;
}

const KIND_VARIANT: Record<NoteKind, "default" | "core" | "warning" | "success" | "speculation"> = {
  ENTRY: "core",
  ADJUSTMENT: "warning",
  EXIT: "speculation",
  REVIEW: "success",
  NOTE: "default",
};

/** `datetime-local` value for a date, in the viewer's time zone. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/**
 * The trade's notes: the entry thesis pinned on top (edited in place), then a
 * timestamped log of Entry / Adjustment / Exit / Review notes in time order.
 */
export function TradeNotes({
  accountId,
  tradeKey,
  thesis,
  closed,
}: {
  accountId: string;
  tradeKey: string;
  /** The entry thesis, and how to save it (on a journal leg, or on a plan). */
  thesis: { text: string; save: (text: string | null) => Promise<void> };
  closed: boolean;
}) {
  const base = `/api/accounts/${accountId}/journal/notes`;
  const [notes, setNotes] = useState<Note[]>([]);
  const [kind, setKind] = useState<NoteKind>(closed ? "REVIEW" : "NOTE");
  const [body, setBody] = useState("");
  const [when, setWhen] = useState(() => localInput(new Date()));
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [thesisDraft, setThesisDraft] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetch(`${base}?tradeKey=${encodeURIComponent(tradeKey)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then(setNotes),
    [base, tradeKey]
  );
  useEffect(() => {
    load();
  }, [load]);

  const add = async () => {
    if (!body.trim()) return;
    setSaving(true);
    const res = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tradeKey, kind, body, occurredAt: new Date(when).toISOString() }),
    });
    setSaving(false);
    if (res.ok) {
      setBody("");
      setWhen(localInput(new Date()));
      load();
    }
  };
  const saveEdit = async (id: string) => {
    if (!draft.trim()) return;
    await fetch(`${base}/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: draft }) });
    setEditing(null);
    load();
  };
  const remove = async () => {
    if (!deleteId) return;
    await fetch(`${base}/${deleteId}`, { method: "DELETE" });
    setDeleteId(null);
    load();
  };
  const saveThesis = async () => {
    if (thesisDraft == null) return;
    await thesis.save(thesisDraft.trim() || null);
    setThesisDraft(null);
  };

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Notes</h2>

      {/* Entry thesis, pinned */}
      <div className="rounded-xl border border-accent/30 bg-accent/5 p-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-accent">
            <Pin className="h-3.5 w-3.5" /> Entry thesis
          </span>
          {thesisDraft == null && (
            <button type="button" onClick={() => setThesisDraft(thesis.text)} className="text-muted hover:text-foreground" aria-label="Edit thesis">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {thesisDraft != null ? (
          <div className="space-y-2">
            <textarea
              value={thesisDraft}
              onChange={(e) => setThesisDraft(e.target.value)}
              rows={4}
              maxLength={5000}
              autoFocus
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <Button size="sm" onClick={saveThesis}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setThesisDraft(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : thesis.text ? (
          <p className="whitespace-pre-wrap text-sm">{thesis.text}</p>
        ) : (
          <p className="text-sm text-muted">Why did you take this trade? Click the pencil to write it down.</p>
        )}
      </div>

      {/* Composer */}
      <div className="space-y-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as NoteKind)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs"
            aria-label="Note type"
          >
            {(Object.keys(NOTE_LABEL) as NoteKind[]).map((k) => (
              <option key={k} value={k}>
                {NOTE_LABEL[k]}
              </option>
            ))}
          </select>
          <input
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs"
            aria-label="When"
          />
        </div>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              add();
            }
          }}
          rows={3}
          maxLength={10_000}
          placeholder="What happened, what you saw, what you'd do differently… (markdown works; ⌘Enter to save)"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
        />
        <div className="flex justify-end">
          <Button size="sm" onClick={add} loading={saving} disabled={!body.trim()}>
            Add note
          </Button>
        </div>
      </div>

      {/* Timeline */}
      {notes.length > 0 && (
        <ol className="relative space-y-3 border-l-2 border-border pl-5">
          {notes.map((n) => (
            <li key={n.id} className="relative">
              <span className="absolute -left-[27px] top-1.5 h-3 w-3 rounded-full border-2 border-card bg-accent" />
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <Badge variant={KIND_VARIANT[n.kind]}>{NOTE_LABEL[n.kind]}</Badge>
                  <time className="text-xs text-muted" dateTime={n.occurredAt}>
                    {new Date(n.occurredAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                </span>
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(n.id);
                      setDraft(n.body);
                    }}
                    className="rounded p-1 text-muted hover:text-foreground"
                    aria-label="Edit note"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => setDeleteId(n.id)} className="rounded p-1 text-muted hover:text-danger" aria-label="Delete note">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>
              {editing === n.id ? (
                <div className="space-y-2">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={3}
                    autoFocus
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  />
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => saveEdit(n.id)}>
                      Save
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="text-sm">
                  <Markdown text={n.body} />
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      <ConfirmDialog open={deleteId != null} title="Delete this note?" onConfirm={remove} onCancel={() => setDeleteId(null)}>
        It will be removed from this trade for good.
      </ConfirmDialog>
    </section>
  );
}
