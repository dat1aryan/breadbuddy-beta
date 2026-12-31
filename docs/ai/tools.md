# BreadBuddy AI Bro — Tool Inventory & Execution Rules

All AI tools are defined and Zod v4-validated in `server/src/ai/tools.ts`, orchestrated via `server/src/ai/agents/actionAgent.ts`, and confirmed via `server/src/ai/actionService.ts`. BreadBuddy implements **23 total tools**: **10 READ tools** (auto-executed safely within verified `userId`) and **13 WRITE tools** (always gated by bound SHA-256 confirmation).

---

## 1. Execution & Safety Rules

1. **Authentication & User Scoping**: Every tool receives `userId` strictly from the verified JWT session—never from model arguments.
2. **Zod v4 Validation**: Every invocation parses raw model arguments through its strict Zod schema (`safeParse`) before running or preparing a write.
3. **Authoritative Services Only**: All financial reads and writes reuse BreadBuddy's authoritative backend modules:
   - `server/src/ledger.ts` (`entries`, `goals`, `summary`, `profile`, `get`, `put`, `validValue`, `cents`, `money`, `positiveMoney`, `newExpense`, `budgetWindow`, `day`, `ledgerKey`, `goalKey`, `cycleKey`)
   - `server/src/subscriptions.ts` (`settleSubscriptions`, `subscriptionKey`)
   - `server/src/recurrence.ts` (`normalizeSubscription`, `validSubscription`, `renew`, `nextOnOrAfter`, `calendarDay`, `validDay`)
   - `server/src/db/database.ts` (`users` table and `ai_*` tables)
4. **Atomic Writes**: Every confirmed write runs inside `db.transaction(...).immediate()`, validates serialized KV payloads with `validValue()` before `put()`, bumps the KV `revision` UUID, returns a `MutationHint` (`{ keys, userProfileChanged, summaryChanged }`), and calls `invalidateUserAmbient(userId)`.
5. **No Auto-Executed Writes**: `isWriteTool(name)` is enforced in `actionAgent.ts` and `tools.ts`. Calling `executeReadTool` on a write tool throws immediately. Write tools always return `kind: "confirmation_required"` with a persisted 10-minute `AiPendingAction` bound by `argsHash = sha256(userId, operation, canonicalArgs)`.
6. **Duplicate Transaction Guard**: `add_transaction` checks `findRecentDuplicateTransaction()` during **both** `prepareWrite` (attaching a `duplicateDetected: true` warning to the preview) and `executeWrite` (blocking execution if an identical `(type, exact cents, date, normalized title)` transaction was logged within the last **120 seconds / 2 minutes**).
7. **Linked Savings Goal & Renewal Invariants**:
   - `fund_goal` caps deposits at `min(requested, goal.target_amount - goal.current_amount)`, verifies `deposit <= summary.remaining`, auto-archives the goal when `current_amount >= target_amount`, and atomically creates a linked `category: 'savings'` expense with `goalId`.
   - `update_transaction` and `delete_transaction` preserve `renewalKey` and enforce the exact linked-goal balance invariants matching `client/src/lib/financeEngine.ts` (reversing or adjusting `goal.current_amount` and `archived` status atomically, and rejecting updates that would push a goal below `0` or above `target_amount`).

---

## 2. READ Tools Inventory (10 Tools — Risk: `read`, Auto-Executed)

| # | Tool Name | Zod Schema / Parameters | Backing Services | Behavior & Output |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `get_financial_summary` | `month?: YYYY-MM` | `settleSubscriptions`, `summary`, `entries`, `budgetWindow` | Active cycle or monthly allowance, extra income, total inflow, spent, remaining, `budgetPctUsed`, `remainingDays`, `elapsedDays`, `safeSpendDaily`, `byCategory`, and `budgetWindow`. |
| 2 | `list_transactions` | `type?: 'all'\|'expense'\|'income'` (def `'all'`), `category?: string(1..40)`, `month?: YYYY-MM`, `search?: string(1..100)`, `limit?: int(1..50)` (def `20`) | `settleSubscriptions`, `entries`, `profile` | Filters and sorts transactions newest-first; includes `goalId` and `isRenewal` flags. |
| 3 | `get_spending_analytics` | `month?: YYYY-MM` | `settleSubscriptions`, `summary`, `entries`, `budgetWindow` | Category breakdown `%`, top 5 merchants, weekend vs weekday daily averages + `weekendSpikeRatio`, 7d vs prior-7d `spendTrendPct`, `dailyBurnRate`, `projectedMonthEndSpend`, `daysUntilZero`, `projectedZeroDate`, `safeSpendDaily`. |
| 4 | `list_goals` | `includeArchived?: boolean` (def `false`) | `goals`, `profile` | Lists goals with `currentAmount`, `targetAmount`, `remainingNeeded`, `progressPct`, `targetDate`, `archived`, `isComplete`, plus aggregate `totalSaved` / `totalTarget`. |
| 5 | `list_subscriptions` | `status?: 'all'\|'active'\|'paused'\|'cancelled'\|'archived'` (def `'all'`) | `settleSubscriptions`, `get(subscriptionKey)`, `normalizeSubscription` | Settles due charges, normalizes schedules, computes `daysUntilDue`, per-item `monthlyEquivalent`, and `totalMonthlyActive`. |
| 6 | `get_profile_and_progress` | `{}` (none) | `users`, KV (`profile`, `prefs`, `xp`, `level`, `streak`, `achievements`) | Non-PII preferences (`aiBroPersonality`, theme, dateFormat), profile highlights (`primaryGoal`, `favoriteGoal`, `country`, `preferredPaymentMethods`), and gamification (`level`, `totalXp`, `currentStreak`, `longestStreak`, unlocked achievements). Never returns email or full name. |
| 7 | `check_affordability` | `amount: positiveMoney` (req), `itemName?: string(1..100)`, `category?: string(1..40)` | `settleSubscriptions`, `summary`, `budgetWindow`, `subscriptions`, `goals` | Deterministic affordability verdict (`comfortable`, `tight`, `risky`, `unaffordable`) accounting for remaining balance, upcoming renewals due before cycle end, before/after daily safe spend, and active goals. |
| 8 | `generate_report` | `period?: 'current_cycle'\|'month'\|'last_30_days'` (def `'current_cycle'`), `month?: YYYY-MM` | `settleSubscriptions`, `entries`, `goals`, `subscriptions`, `profile` | Structured report with inflow, spent, remaining, savings contributions, `savingsRatePct`, top 6 categories, goals summary, and active subscription monthly equivalent. |
| 9 | `export_data_snapshot` | `format?: 'json'\|'csv_summary'` (def `'json'`) | `settleSubscriptions`, `summary`, `entries`, `goals`, `subscriptions` | PII-free downloadable snapshot (`filename`, `mimeType`, `generatedAt`, up to 200 most recent transactions with `truncated` flag) in JSON or RFC-escaped CSV format. |
| 10 | `list_ai_memories` | `{}` (none) | `ai_memories` | Lists up to 50 non-expired user memories (`id`, `category`, `key`, `summary`, `confidence`, `source`, `updatedAt`). |

---

## 3. WRITE Tools Inventory (13 Tools — Always Confirmation-Required)

| # | Tool Name | Risk | Zod Schema / Parameters | Backing Services & Mutated Keys | Key Validation & Invariants |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 11 | `add_transaction` | `medium` | `type: 'expense'\|'income'` (req), `amount: positiveMoney` (req), `category: string(1..40)` (req), `title: string(1..120)` (req), `date?: YYYY-MM-DD`, `paymentMethod?: string(1..40)`, `description?: string(<=200)` | `ledger.ts` (`breadbuddy_transactions_<id>`) | 2-minute duplicate guard on prepare & execute; backdated dates use `12:00`; validated via `validValue()`. |
| 12 | `update_transaction` | `medium` | `transactionId: number` (req), plus at least one of `amount`, `category`, `title`, `date`, `description` | `ledger.ts` (`breadbuddy_transactions_<id>`, optionally `breadbuddy_goals_<id>`) | Preserves `renewalKey`; updates linked savings goal balance & `archived` flag atomically; rejects out-of-range goal balances. |
| 13 | `delete_transaction` | `high` | `transactionId: number` (req) | `ledger.ts` (`breadbuddy_transactions_<id>`, optionally `breadbuddy_goals_<id>`) | Reverses linked savings goal progress & unarchives completed goal if needed; fails if goal balance < entry amount. |
| 14 | `update_allowance` | `high` | `monthlyAllowance: money (>=0)` (req), `currency?: '₹'\|'$'\|'€'\|'£'\|'¥'\|'₩'` | `users` table (`userProfileChanged: true`) + optionally `breadbuddy_prefs_<id>` | Updates `users.monthly_allowance` and `users.currency`; mirrors currency change into `breadbuddy_prefs_<id>`. |
| 15 | `start_new_budget_cycle` | `high` | `{}` (none) | `ledger.ts` (`breadbuddy_cycle_start_<id>`) | Anchors a fresh 30-day cycle to `new Date().toISOString()`; preserves all historical transactions. |
| 16 | `create_goal` | `medium` | `title: string(1..100)` (req), `targetAmount: positiveMoney` (req), `emoji?: string(1..8)`, `targetDate?: YYYY-MM-DD \| null` | `ledger.ts` (`breadbuddy_goals_<id>`) | Creates active goal at `current_amount: 0`, default emoji `🎯`, validated via `validValue()`. |
| 17 | `fund_goal` | `medium` | `goalId?: number`, `goalTitle?: string(1..100)` (at least one req), `amount: positiveMoney` (req) | `ledger.ts` (`breadbuddy_goals_<id>` + `breadbuddy_transactions_<id>`) | Resolves goal by ID or title; caps deposit to remaining target; checks sufficient `summary.remaining`; creates linked `savings` expense with `goalId`; auto-archives on completion. |
| 18 | `update_goal` | `medium` | `goalId: number` (req), plus at least one of `title`, `targetAmount`, `emoji`, `targetDate`, `archived` | `ledger.ts` (`breadbuddy_goals_<id>`) | Rejects `targetAmount < current_amount`; updates `archived` status when target changes. |
| 19 | `delete_goal` | `high` | `goalId: number` (req) | `ledger.ts` (`breadbuddy_goals_<id>`) | Permanently removes goal from `breadbuddy_goals_<id>`. |
| 20 | `create_subscription` | `medium` | `name: string(1..80)` (req), `amount: positiveMoney` (req), `frequency` (req: `weekly`, `every_2_weeks`, `monthly`, `every_2_months`, `quarterly`, `every_6_months`, `yearly`, `custom`), `category?`, `emoji?`, `nextDueDate?`, `interval?` (`1..3650`), `intervalType?` (`days`\|`months`), `reminderEnabled?` (def `true`) | `recurrence.ts` + `subscriptions.ts` (`breadbuddy_subscriptions_<id>`, optionally `breadbuddy_transactions_<id>`) | Custom frequency requires both `interval` and `intervalType`; normalizes and runs `renew()` so immediate due charges settle cleanly. |
| 21 | `update_subscription` | `medium` | `subscriptionId: number` (req), plus at least one of `status` (`active`\|`paused`\|`cancelled`\|`archived`), `amount`, `name`, `reminderEnabled` | `recurrence.ts` + `subscriptions.ts` (`breadbuddy_subscriptions_<id>`) | When resuming (`status -> 'active'` from non-active), recomputes `nextDueDate` via `nextOnOrAfter(next, todayForSub)` so paused periods do not back-charge. |
| 22 | `delete_subscription` | `high` | `subscriptionId: number` (req) | `subscriptions.ts` (`breadbuddy_subscriptions_<id>`) | Removes recurring schedule while preserving past renewal entries in the transaction ledger. |
| 23 | `update_ai_personality` | `low` | `personality: 'bestie'\|'professional'\|'coach'\|'calm'` (req) | `ledger.ts` (`breadbuddy_prefs_<id>`) | Persists `aiBroPersonality` into user preferences KV blob; triggers frontend sync & ambient refresh. |
