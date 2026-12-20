/**
 * One budget. GET loads it; PATCH changes budget settings; POST runs a named action.
 * Every action goes through a service function that checks this user owns the budget
 * (and that any line, transaction, proposal or import belongs to it).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { readJson, stewardshipError } from "@/lib/stewardship/http";
import * as svc from "@/lib/stewardship/service";
import * as proposals from "@/lib/stewardship/proposals";
import {
  foresightPropose,
  suggestFromHistory,
  foresightAnalyze,
  saveActivityAnswers,
  deleteActivityNote,
  activityState,
  maybeAnalyzeAfterSync,
} from "@/lib/stewardship/foresight";
import {
  commitImport,
  listImports,
  previewImport,
  rollbackImport,
} from "@/lib/stewardship/import/importer";
import {
  assignSource,
  budgetAssignments,
  confirmMatch,
  syncBudget,
  unassignSource,
} from "@/lib/stewardship/connections";

export const dynamic = "force-dynamic";
// Analyzing bank activity with Foresight can take up to a minute or two.
export const maxDuration = 180;

type Ctx = { params: Promise<{ id: string }> };

const ym = z.string().regex(/^\d{4}-\d{2}$/);
const str = z.string().min(1).max(64);
const rev = z.number().int().optional();

export async function GET(req: Request, { params }: Ctx) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    const url = new URL(req.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const data = await svc.loadBudget(userId, id, {
      from: from && ym.safeParse(from).success ? from : undefined,
      to: to && ym.safeParse(to).success ? to : undefined,
    });
    await svc.rememberBudget(userId, id);
    return NextResponse.json(data);
  } catch (e) {
    return stewardshipError(e);
  }
}

export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    return NextResponse.json({
      budget: await svc.updateBudget(
        userId,
        id,
        (await readJson(req)) as never,
      ),
    });
  } catch (e) {
    return stewardshipError(e);
  }
}

export async function POST(req: Request, { params }: Ctx) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    const body = await readJson(req);
    const action = z.string().max(40).parse(body.action);
    const result = await run(userId, id, action, body);
    return NextResponse.json(result ?? { ok: true });
  } catch (e) {
    return stewardshipError(e);
  }
}

async function run(
  userId: string,
  id: string,
  action: string,
  b: Record<string, unknown>,
) {
  switch (action) {
    // Lines
    case "line.create":
      return svc.createLine(
        userId,
        id,
        b.input as never,
        rev.parse(b.revision),
      );
    case "line.update":
      return svc.updateLine(
        userId,
        id,
        str.parse(b.lineId),
        b.patch as never,
        (b.scope ?? {}) as never,
        rev.parse(b.revision),
      );
    case "line.clearOverride":
      return svc.clearOverride(
        userId,
        id,
        str.parse(b.lineId),
        ym.parse(b.month),
        rev.parse(b.revision),
      );
    case "line.delete":
      return svc.deleteLine(
        userId,
        id,
        str.parse(b.lineId),
        { fromMonth: ym.optional().parse(b.fromMonth) },
        rev.parse(b.revision),
      );
    case "line.undelete":
      return svc.undeleteLine(userId, id, str.parse(b.lineId));
    case "category.rename":
      return svc.renameCategory(
        userId,
        id,
        z.string().parse(b.group),
        z.string().max(60).parse(b.from ?? ""),
        z.string().parse(b.to),
        rev.parse(b.revision),
      );
    case "debts.pull":
      return (await import("@/lib/stewardship/debts")).pullDebts(userId, id);
    case "debt.save":
      return (await import("@/lib/stewardship/debts")).saveDebtForLine(userId, id, str.parse(b.lineId), (b.input ?? {}) as Record<string, unknown>);
    case "line.merge":
      return svc.mergeLines(
        userId,
        id,
        str.parse(b.sourceId),
        str.parse(b.targetId),
        rev.parse(b.revision),
      );
    case "activate":
      return svc.activateBudget(userId, id, z.number().int().parse(b.revision));

    // Versions
    case "version.list":
      return { versions: await svc.listVersions(userId, id) };
    case "version.save": {
      await svc.ownedBudget(userId, id);
      await svc.snapshot(
        id,
        z.string().max(40).default("saved").parse(b.reason),
      );
      return { versions: await svc.listVersions(userId, id) };
    }
    case "version.restore":
      return svc.restoreVersion(
        userId,
        id,
        str.parse(b.versionId),
        rev.parse(b.revision),
      );

    // Transactions
    case "txn.create":
      return svc.createTransaction(userId, id, b.input as never);
    case "txn.update":
      return svc.updateTransaction(
        userId,
        id,
        str.parse(b.txnId),
        b.patch as never,
      );
    case "txn.delete":
      return svc.deleteTransaction(userId, id, str.parse(b.txnId));
    case "txn.split":
      return svc.splitTransaction(
        userId,
        id,
        str.parse(b.txnId),
        b.input as never,
      );
    case "txn.unsplit":
      return svc.unsplitTransaction(userId, id, str.parse(b.txnId));

    // Review queue and notes
    case "review.list":
      return {
        items: await svc.listReviewItems(
          userId,
          id,
          b.status === "all" ? "all" : "open",
        ),
      };
    case "review.resolve":
      return svc.resolveReviewItem(
        userId,
        id,
        str.parse(b.itemId),
        z.string().max(40).parse(b.choice),
        z.number().int().optional().parse(b.amount),
      );
    case "note.list":
      return { notes: await svc.listNotes(userId, id) };
    case "note.add":
      return {
        note: await svc.addNote(
          userId,
          id,
          z.string().parse(b.body),
          ym.optional().parse(b.month),
        ),
      };
    case "note.delete":
      await svc.deleteNote(userId, id, str.parse(b.noteId));
      return { ok: true };

    // Proposals (Foresight and history). Nothing applies until proposal.apply.
    case "proposal.foresight":
      return {
        proposal: await foresightPropose(
          userId,
          id,
          z.string().parse(b.prompt),
        ),
      };
    // Recommendations from bank activity. Needs its own permission; nothing applies here.
    case "activity.state":
      return activityState(userId, id);
    case "activity.analyze":
      return b.auto
        ? maybeAnalyzeAfterSync(userId, id)
        : { ran: true, proposal: await foresightAnalyze(userId, id) };
    // Answers to Foresight's questions and notes about payees; optionally re-run with them.
    case "activity.answer": {
      const saved = await saveActivityAnswers(userId, id, {
        proposalId: z.string().optional().parse(b.proposalId),
        answers: b.answers as never,
        context: z.string().optional().parse(b.context),
      });
      return b.reanalyze ? { ...saved, ran: true, proposal: await foresightAnalyze(userId, id) } : saved;
    }
    case "activity.note.delete":
      return deleteActivityNote(userId, id, str.parse(b.noteId));
    case "proposal.history":
      return suggestFromHistory(userId, id, {
        from: ym.parse(b.from),
        to: ym.parse(b.to),
      });
    case "proposal.get": {
      const { budget, proposal } = await proposals.getProposal(
        userId,
        id,
        str.parse(b.proposalId),
      );
      return { proposal: proposals.proposalDTO(proposal, budget.revision) };
    }
    case "proposal.recalculate":
      return {
        proposal: await proposals.recalculateProposal(
          userId,
          id,
          str.parse(b.proposalId),
        ),
      };
    case "proposal.cancel":
      return {
        proposal: await proposals.cancelProposal(
          userId,
          id,
          str.parse(b.proposalId),
          b.reject ? "rejected" : "cancelled",
        ),
      };
    case "proposal.apply":
      return proposals.applyProposal(
        userId,
        id,
        str.parse(b.proposalId),
        z.array(str).max(proposals.MAX_CHANGES).parse(b.acceptedIds),
        z
          .record(
            z.string(),
            z.object({
              amount: z.number().int().optional(),
              startMonth: ym.optional(),
            }),
          )
          .optional()
          .parse(b.edits),
      );

    // Imports (upload is multipart at ./imports)
    case "import.list":
      return { imports: await listImports(userId, id) };
    case "import.preview":
      return previewImport(userId, id, str.parse(b.batchId), b.mapping);
    case "import.commit":
      return commitImport(userId, id, str.parse(b.batchId));
    case "import.rollback":
      return rollbackImport(userId, id, str.parse(b.batchId));

    // Connected sources
    case "sources.list":
      return { assignments: await budgetAssignments(userId, id) };
    case "sources.assign":
      return assignSource(
        userId,
        id,
        z.enum(["mercury", "tillage"]).parse(b.provider),
        z.string().min(1).max(120).parse(b.externalId),
        z.string().min(1).max(120).parse(b.label),
        z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .parse(b.since),
      );
    case "sources.unassign":
      return unassignSource(userId, id, str.parse(b.assignmentId));
    case "sync":
      return syncBudget(userId, id);
    case "match.confirm":
      return confirmMatch(
        userId,
        id,
        str.parse(b.invoiceId),
        b.transactionId == null ? null : str.parse(b.transactionId),
        b.unmatch == null ? undefined : str.parse(b.unmatch),
      );
  }
  throw new svc.StewardshipError(`Unknown action "${action}".`, 400);
}
