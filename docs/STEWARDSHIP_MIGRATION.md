# Stewardship: schema, migration from Foundation, setup and rollback

Stewardship replaces the Foundation section. Budgets replaces Monthly Budget. This note covers what changed in the database, how existing Foundation data is brought across, how to undo it, and how to configure the optional connections.

## 1. Schema changes (additive only)

All changes are new tables, new enums, and new columns that are nullable or have a default. Nothing is renamed or dropped, and every Foundation table (`IncomeSource`, `Bill`, `Debt`, `DebtPayment`, `BusinessMonth`, `BusinessExpense`, `Asset`, `NetWorthSnapshot`) stays exactly as it is.

| New | Purpose |
| --- | --- |
| `Budget` | One budget (Personal or Business, Draft/Active/Archived). Holds `revision` for conflict detection, `carryover`, an optional `cashBalance` for the cash forecast. |
| `BudgetLine`, `BudgetLineOverride` | Plan items (amount per occurrence, schedule, effective months, target, note, lock, inclusion) and per-month overrides. `historicalAvg`/`suggested`/`suggestionReason` hold evidence separately from the user's amount. |
| `BudgetTransaction` | Actuals. Unique on `(budgetId, source, externalId)` so re-imports and re-syncs never duplicate. Splits point to the original via `splitParentId`. |
| `BudgetInvoice` | Invoices (Tillage). Payment comes from matched deposits, never double counted. |
| `BudgetVersion` | Snapshots for version history and restore. |
| `BudgetProposal` | Foresight and history proposals, stored apart from the plan until accepted. |
| `BudgetImportBatch` | Each uploaded spreadsheet, including the original file, its mapping and a summary for rollback. |
| `BudgetReviewItem` | Decisions waiting for the user (ambiguous migrated fields, unplaceable spreadsheet rows). |
| `BudgetNote` | Notes on a budget. |
| `StewardshipConnection`, `BudgetSourceAssignment` | Encrypted read-only provider keys per user, and the accounts or teams explicitly assigned to each budget. |
| `StewardshipMigrationRun`, `StewardshipMigrationRecord` | The migration ledger: one record per source row, keyed by `(sourceTable, sourceId)`, with a hash of the source values. |
| `User.lastBudgetId`, `User.foresightConsentAt` | The budget picker's last selection, and consent to send budget lines to the AI provider. |
| `User.foresightActivityConsentAt` | Separate consent to send a payee summary of bank activity to the AI provider. |
| `BudgetLine.fromSavings` (default `false`) | Paid from savings or another fund (e.g. auto insurance twice a year): listed with its schedule and next due date, left out of monthly totals and the cash forecast. |
| `BudgetProposal.questions` | Foresight's questions with an activity proposal (one per lender or account). |
| `BudgetPayeeNote` | The person's answers and notes about payees, sent with later analyses. |

Debt lines reuse the existing `BudgetLine.debtId`: a linked line shows the Debt section's balance (synced by SimpleFIN when the account is linked there), rate, payment, last payment, interest and payoff date, computed by the same analysis as the Debt page. Only the budget owner's own debts can be linked.

### Applying it

The project uses `prisma db push` (there is no migrations folder). Because every change is additive, a push adds tables and columns without touching existing data.

1. Back up the database first (Prisma Postgres: take a backup or snapshot in the console).
2. Preview the SQL without applying it:
   `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script`
   Check that it contains only `CREATE TYPE`, `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ... ADD COLUMN` and foreign keys. If it shows any `DROP`, stop.
3. Apply it: `npx prisma db push` (never with `--force-reset` or `--accept-data-loss`).
4. `npx prisma generate`, then restart the app.

## 2. Bringing Foundation data across

Migration runs automatically the first time someone opens Stewardship (`GET /api/stewardship/budgets` calls `ensureMigrated`). It always does a dry run first, and applies only if the dry run reconciles. It is also visible and repeatable in **Stewardship → Settings → Data from Foundation**.

### Field mapping

| Foundation source | Stewardship destination | Transformations and exceptions |
| --- | --- | --- |
| `IncomeSource` | `BudgetLine` (INCOME) in the person's **Household** (Personal) budget | Amount = `netAmount` (take-home), per occurrence; schedule = `frequency`; `active=false` becomes "excluded from totals". Gross is kept in the note. **Missing take-home** is not guessed: the line stays unset and a review item offers *use gross*, *enter take-home* or *leave it out*. |
| `Bill` | `BudgetLine` (EXPENSE) | Amount, frequency and due day are copied as they are; category labels are kept; autopay is noted. A bill that names a lender with an open loan and roughly the same payment is **held out of totals** for review (*keep both* or *same as the debt payment*), so a loan payment is never counted twice. |
| `Debt` (open) | Stays in place (Stewardship → Debt) **and** a `BudgetLine` (DEBT_SERVICE) "‹Lender› payment" linked by `debtId` | Payment includes escrow and PMI where recorded. Paid-off debts get no payment line. |
| `DebtPayment` | `BudgetTransaction` on that debt's payment line | Signed as money out; bank-sourced and manual payments both keep their dates and descriptions. |
| `BusinessMonth.revenue` | **Business** budget: a "Revenue" line (amount unset) plus one actual per month | History becomes the line's Historical average; the plan itself isn't invented. |
| `BusinessExpense` | Business budget lines by category (amount unset) plus actuals | One-time items are kept as one-time actuals and left out of the historical average. |
| `Asset`, `NetWorthSnapshot` | Kept in place | Shown in Stewardship → Net Worth. |

People with only personal data get one budget; people with business P&L data also get a Business budget. Each budget starts in the earliest month any of its source records was dated or created (or the current month if there are none). Currency is USD, matching Foundation. Foundation never kept uploaded statement files (the statement reader discarded them after reading), so there are no stored uploads to re-import.

### Safety properties

- **Dry run and reconciliation.** Each run reports per-table counts (source, already migrated, new or changed, needs review, kept in place), monthly totals per budget, group and currency (source vs confirmed vs held for review), per-month actual counts, exceptions and conflicts. Any non-zero difference blocks the run, and nothing is written.
- **Idempotent.** The ledger records each source row's destination and a hash of its values. Running again adds nothing unless a source row changed.
- **Newest edit wins.** If a source row changed after migration but the user edited the destination more recently, the user's version is kept and the conflict is reported.
- **Exceptions stay visible.** Review items show the original value and the proposed destination, stay out of confirmed totals until resolved, and can be resolved later from Review & Customize.
- **Per-client.** Every query is scoped to the signed-in user; no records are merged across people or between personal and business budgets.

### Rollback

- **Undo the data migration:** Stewardship → Settings → Data from Foundation → *Undo the migration* (or `POST /api/stewardship/migration` with `{"action":"rollback","confirm":true}`). It removes what the migration created, except lines and transactions the person has since edited, annotated or used, and budgets that still hold their own data. Foundation tables are never touched, so the migration can run again afterwards.
- **Undo the navigation cutover:** revert the `redirects()` block in `next.config.ts` and restore `FOUNDATION` in `SECTIONS` in `src/lib/sections.ts`. The Foundation pages and API routes were left in place and still work.
- **Undo the schema:** not needed to roll back. The new tables are unused if the feature is off. Dropping them is a manual decision after a backup.

## 3. Optional connections

Connections are read-only and opt-in per budget. Without the settings below, the app shows an honest "unavailable" state and everything else works.

| Setting | Needed for |
| --- | --- |
| `TOKEN_ENCRYPTION_KEY` | Storing any provider key (encrypted with the existing `src/lib/crypto.ts`). Already used for Schwab. |
| `ANTHROPIC_API_KEY` (or a personal key in Settings) | Foresight. Each person must also turn Foresight on, which records consent. |

**Mercury.** In Mercury: Settings → API Tokens → create a **Read Only** token. Paste it in Stewardship → Connections, then add only the accounts that belong to the budget and choose how far back to read. Eloway reads accounts, balances and transactions (`GET /api/v1/accounts`, `GET /api/v1/account/{id}/transactions`).
*Not verified with a live account:* Mercury's docs don't state the sign convention for money out. Eloway treats negative amounts as money out; check the first sync. Webhooks exist but aren't used, so data refreshes on Sync.

**Tillage.** In Tillage: Team Settings → Developers → API Keys → a key with only `invoices:read`. Each key is locked to one team. Eloway reads invoices (`GET /api/v1/invoices`, cursor pagination, about 120 requests a minute).
*Not verified with a live account:* invoice amount field names aren't documented, so totals are read defensively and invoices whose total can't be read are shown as "unreadable" and not counted. Recurring schedules aren't available in Tillage's REST API, so they aren't imported. Tillage's MCP server (`/api/mcp`) is for AI assistants, not used by the app.

Disconnecting erases the stored key and every budget assignment for that provider. Records already imported stay.

## 4. Foresight data handling

With consent, a Foresight request sends the budget type, the current month, and each line's id, name, group, amount, schedule, effective months and lock flag. It never sends transactions, account numbers, balances or personal details. The model has no tools: it can only return a structured change list. That list is validated against the budget (unknown or other-budget line ids are dropped, locked lines are blocked), evaluated by the deterministic calculation layer, and stored as a proposal. Nothing changes until the person accepts specific changes. If the budget changes in the meantime, the proposal is marked stale and must be recalculated.

Recommendations from bank activity need their own consent. They send the lines as above plus a summary per payee for the last 12 months: a short id (`p1`…; the real payee key stays on the server), the payee name and the bank's wording with runs of 4+ digits removed, direction, count, months seen, typical and average amounts, usual day, last date, and the line it's filed under. They also send the person's own notes and answers, and for each open debt in the Debt section its lender, kind, monthly payment and the bank it syncs from, under a short id (`d1`…). Debt balances are not sent. A line Foresight recommends for a debt is linked to it (`BudgetLine.debtId`) only if that debt is still the person's own when the recommendation is applied. Never individual transactions, account names or numbers, or balances. Questions only cover payees seen more than once, never ATM withdrawals, one lender or account per question.

## 5. Tests

- Unit: `npm test` (money, month boundaries, schedules, forecasts, receivables, shortfall, cash events).
- Integration (needs a disposable Postgres whose database name contains `test`):
  `TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/eloway_test npx prisma db push` (with `DATABASE_URL` set to the same URL), then
  `TEST_DATABASE_URL=… npm run test:integration`.
  These cover acceptance cases 1–9 and the integration parts of 10, with provider calls against fixtures only. Live provider calls have not been made.
