import { useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertCircle,
  Clock,
  Loader2,
  ChevronDown,
  ChevronUp,
  Trash2,
  RefreshCw,
  Wallet,
  Sparkles,
  Receipt,
} from 'lucide-react';
import { AiPendingAction } from '../../../lib/aiClient';

interface ActionConfirmCardProps {
  action: AiPendingAction;
  busy?: boolean;
  onConfirm: (action: AiPendingAction) => void;
  onCancel: (action: AiPendingAction) => void;
  compact?: boolean;
  resolveCategoryEmoji?: (category: string) => string | undefined;
}

const OPERATION_LABELS: Record<string, string> = {
  add_transaction: 'Log Transaction',
  update_transaction: 'Update Transaction',
  delete_transaction: 'Delete Transaction',
  update_allowance: 'Update Allowance',
  start_new_budget_cycle: 'New Budget Cycle',
  create_goal: 'Create Goal',
  fund_goal: 'Fund Goal',
  update_goal: 'Update Goal',
  delete_goal: 'Delete Goal',
  create_subscription: 'Add Subscription',
  update_subscription: 'Update Subscription',
  delete_subscription: 'Delete Subscription',
  update_ai_personality: 'AI Personality',
};

function formatPreviewKey(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}

function formatMoney(value: unknown, currency: string): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return String(value ?? '—');
  const formatted = Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currency}${formatted}`;
}

function titleCase(str: string): string {
  if (!str) return '';
  return str
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

interface ReceiptRow {
  label: string;
  value: string;
}

interface ReceiptMeta {
  actionLabel: string;
  primaryTitle: string;
  amountDisplay: string | null;
  emoji: string | null;
  rows: ReceiptRow[];
  warning?: string;
  note?: string;
  failureReason?: string;
}

const SKIPPED_KEYS = new Set([
  'id',
  'currency',
  'previousCurrency',
  'newCurrency',
  'duplicateDetected',
  'warning',
  'note',
  'emoji',
  'linkedGoalId',
  'reversesLinkedGoal',
  'previousCycleStart',
  'newCycleStart',
]);

const MONEY_KEYS = new Set([
  'amount',
  'targetAmount',
  'currentAmount',
  'previousAllowance',
  'newAllowance',
  'depositAmount',
  'requestedAmount',
  'previousSaved',
  'newSaved',
  'remainingBudgetAfter',
  'monthlyEquivalent',
]);

function formatGenericValue(key: string, val: unknown, currency: string): string {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number') {
    return MONEY_KEYS.has(key) ? formatMoney(val, currency) : val.toLocaleString('en-IN');
  }
  if (typeof val === 'string') {
    if (key === 'frequency' || key === 'status' || key === 'type' || key === 'category') {
      return titleCase(val);
    }
    if (key === 'newPersonality' || key === 'previousPersonality') {
      return titleCase(val);
    }
    return val;
  }
  return '';
}

function sanitizeFailureText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Keep failure text concise and free of internal jargon
  const cleaned = trimmed
    .replace(/\b(gemini|api\s*key|sqlite|stack|argsHash|token)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 140 ? `${cleaned.slice(0, 137).trimEnd()}.` : cleaned;
}

function extractCategoryForEmoji(p: Record<string, unknown>): string | undefined {
  if (typeof p.category === 'string' && p.category.trim()) return p.category.trim();
  if (isPlainObject(p.changes) && isPlainObject(p.changes.category)) {
    const to = p.changes.category.to;
    if (typeof to === 'string' && to.trim()) return to.trim();
  }
  if (typeof p.currentCategory === 'string' && p.currentCategory.trim()) {
    return p.currentCategory.trim();
  }
  return undefined;
}

function buildReceiptMeta(
  action: AiPendingAction,
  resolveCategoryEmoji?: (category: string) => string | undefined,
): ReceiptMeta {
  const p = action.preview || {};
  const currency =
    (typeof p.newCurrency === 'string' && p.newCurrency) ||
    (typeof p.currency === 'string' && p.currency) ||
    '₹';
  const rows: ReceiptRow[] = [];
  const warning = typeof p.warning === 'string' && p.warning.trim() ? p.warning.trim() : undefined;
  const note = typeof p.note === 'string' && p.note.trim() ? p.note.trim() : undefined;
  const failureReason =
    action.status === 'failed' ? sanitizeFailureText(action.result?.error) : undefined;

  const push = (label: string, value: string | undefined) => {
    if (value && value.trim()) rows.push({ label, value: value.trim() });
  };

  // Resolve emoji strictly from DB preview or stored user categories — never hardcoded maps
  const previewEmoji = typeof p.emoji === 'string' && p.emoji.trim() ? p.emoji.trim() : undefined;
  const categoryName = extractCategoryForEmoji(p);
  const emoji = previewEmoji || (categoryName ? resolveCategoryEmoji?.(categoryName) : undefined) || null;

  let actionLabel = OPERATION_LABELS[action.operation] || formatPreviewKey(action.operation);
  let primaryTitle = action.summary;
  let amountDisplay: string | null = null;

  switch (action.operation) {
    case 'add_transaction': {
      const isIncome = p.type === 'income';
      actionLabel = isIncome ? 'Log Income' : 'Log Expense';
      primaryTitle = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : action.summary;
      if (p.amount !== undefined) amountDisplay = formatMoney(p.amount, currency);
      push('Category', typeof p.category === 'string' ? titleCase(p.category) : undefined);
      push('Date', typeof p.date === 'string' ? p.date : undefined);
      if (typeof p.paymentMethod === 'string' && p.paymentMethod !== 'Other') {
        push('Payment', p.paymentMethod);
      }
      if (typeof p.description === 'string' && p.description.trim()) {
        push('Note', p.description);
      }
      break;
    }

    case 'update_transaction': {
      primaryTitle =
        typeof p.currentTitle === 'string' && p.currentTitle.trim()
          ? p.currentTitle.trim()
          : 'Transaction';
      if (isPlainObject(p.changes)) {
        if (isPlainObject(p.changes.amount) && p.changes.amount.to !== undefined) {
          amountDisplay = formatMoney(p.changes.amount.to, currency);
        } else if (p.currentAmount !== undefined) {
          amountDisplay = formatMoney(p.currentAmount, currency);
        }
        for (const [field, diff] of Object.entries(p.changes)) {
          if (isPlainObject(diff) && 'from' in diff && 'to' in diff) {
            const fromStr = formatGenericValue(field, diff.from, currency) || '—';
            const toStr = formatGenericValue(field, diff.to, currency) || '—';
            push(formatPreviewKey(field), `${fromStr} → ${toStr}`);
          } else {
            push(formatPreviewKey(field), formatGenericValue(field, diff, currency));
          }
        }
      } else if (p.currentAmount !== undefined) {
        amountDisplay = formatMoney(p.currentAmount, currency);
      }
      break;
    }

    case 'delete_transaction':
      primaryTitle = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : 'Transaction';
      if (p.amount !== undefined) amountDisplay = formatMoney(p.amount, currency);
      push('Category', typeof p.category === 'string' ? titleCase(p.category) : undefined);
      push('Date', typeof p.date === 'string' ? p.date : undefined);
      if (p.reversesLinkedGoal === true) {
        push('Goal Impact', 'Reverses linked goal progress');
      }
      break;

    case 'update_allowance': {
      const prevCur = typeof p.previousCurrency === 'string' ? p.previousCurrency : currency;
      const nextCur = typeof p.newCurrency === 'string' ? p.newCurrency : currency;
      primaryTitle = 'Monthly Allowance';
      if (p.newAllowance !== undefined) amountDisplay = formatMoney(p.newAllowance, nextCur);
      if (p.previousAllowance !== undefined && p.newAllowance !== undefined) {
        push('Previous', formatMoney(p.previousAllowance, prevCur));
        push('Updated', formatMoney(p.newAllowance, nextCur));
      }
      break;
    }

    case 'start_new_budget_cycle':
      primaryTitle = 'Start fresh 30-day cycle';
      push('Schedule', 'Starts today');
      break;

    case 'create_goal':
      primaryTitle = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : 'Savings Goal';
      if (p.targetAmount !== undefined) amountDisplay = formatMoney(p.targetAmount, currency);
      if (typeof p.targetDate === 'string' && p.targetDate) push('Target Date', p.targetDate);
      break;

    case 'fund_goal':
      primaryTitle =
        typeof p.goalTitle === 'string' && p.goalTitle.trim() ? p.goalTitle.trim() : 'Savings Goal';
      if (p.depositAmount !== undefined) amountDisplay = formatMoney(p.depositAmount, currency);
      if (p.previousSaved !== undefined && p.newSaved !== undefined) {
        push('Progress', `${formatMoney(p.previousSaved, currency)} → ${formatMoney(p.newSaved, currency)}`);
      }
      if (p.targetAmount !== undefined) push('Target', formatMoney(p.targetAmount, currency));
      if (p.remainingBudgetAfter !== undefined) {
        push('Budget Left', formatMoney(p.remainingBudgetAfter, currency));
      }
      break;

    case 'update_goal': {
      primaryTitle =
        typeof p.currentTitle === 'string' && p.currentTitle.trim()
          ? p.currentTitle.trim()
          : 'Savings Goal';
      if (isPlainObject(p.updates)) {
        if (p.updates.targetAmount !== undefined) {
          amountDisplay = formatMoney(p.updates.targetAmount, currency);
        }
        for (const [field, val] of Object.entries(p.updates)) {
          const label = field === 'targetAmount' ? 'Target' : formatPreviewKey(field);
          push(label, formatGenericValue(field, val, currency));
        }
      }
      break;
    }

    case 'delete_goal':
      primaryTitle = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : 'Savings Goal';
      if (p.targetAmount !== undefined) amountDisplay = formatMoney(p.targetAmount, currency);
      if (p.currentAmount !== undefined && p.targetAmount !== undefined) {
        push('Saved', `${formatMoney(p.currentAmount, currency)} / ${formatMoney(p.targetAmount, currency)}`);
      }
      break;

    case 'create_subscription':
      primaryTitle = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Subscription';
      if (p.amount !== undefined) {
        const freqShort =
          p.frequency === 'monthly'
            ? '/mo'
            : p.frequency === 'yearly'
            ? '/yr'
            : p.frequency === 'weekly'
            ? '/wk'
            : '';
        amountDisplay = `${formatMoney(p.amount, currency)}${freqShort}`;
      }
      if (typeof p.frequency === 'string') push('Billing', titleCase(p.frequency));
      if (typeof p.nextDueDate === 'string' && p.nextDueDate) push('Next Due', p.nextDueDate);
      break;

    case 'update_subscription': {
      primaryTitle =
        typeof p.currentName === 'string' && p.currentName.trim()
          ? p.currentName.trim()
          : 'Subscription';
      if (isPlainObject(p.updates) && p.updates.amount !== undefined) {
        amountDisplay = formatMoney(p.updates.amount, currency);
      } else if (p.currentAmount !== undefined) {
        amountDisplay = formatMoney(p.currentAmount, currency);
      }
      if (isPlainObject(p.updates)) {
        for (const [field, val] of Object.entries(p.updates)) {
          if (field === 'status' && typeof p.currentStatus === 'string' && typeof val === 'string') {
            push('Status', `${titleCase(p.currentStatus)} → ${titleCase(val)}`);
          } else {
            push(formatPreviewKey(field), formatGenericValue(field, val, currency));
          }
        }
      }
      break;
    }

    case 'delete_subscription':
      primaryTitle = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Subscription';
      if (p.amount !== undefined) amountDisplay = formatMoney(p.amount, currency);
      if (typeof p.frequency === 'string') push('Billing', titleCase(p.frequency));
      break;

    case 'update_ai_personality': {
      const prev = typeof p.previousPersonality === 'string' ? titleCase(p.previousPersonality) : '';
      const next = typeof p.newPersonality === 'string' ? titleCase(p.newPersonality) : '';
      primaryTitle = next ? `Switch to ${next}` : action.summary;
      if (prev && next) push('Vibe', `${prev} → ${next}`);
      break;
    }

    default: {
      for (const [key, value] of Object.entries(p)) {
        if (SKIPPED_KEYS.has(key) || /id$/i.test(key)) continue;
        if (isPlainObject(value)) {
          for (const [subKey, subVal] of Object.entries(value)) {
            if (SKIPPED_KEYS.has(subKey) || /id$/i.test(subKey)) continue;
            push(formatPreviewKey(subKey), formatGenericValue(subKey, subVal, currency));
          }
        } else {
          push(formatPreviewKey(key), formatGenericValue(key, value, currency));
        }
      }
      break;
    }
  }

  return {
    actionLabel,
    primaryTitle,
    amountDisplay,
    emoji,
    rows: rows.slice(0, 6),
    warning,
    note,
    failureReason,
  };
}

function renderLeadingGlyph(operation: string, emoji: string | null, compact: boolean) {
  const iconSize = compact ? 14 : 16;
  if (emoji) {
    return (
      <span className={compact ? 'text-sm leading-none select-none' : 'text-base leading-none select-none'} aria-hidden="true">
        {emoji}
      </span>
    );
  }
  if (operation.startsWith('delete_')) return <Trash2 size={iconSize} className="text-bb-coral" aria-hidden="true" />;
  if (operation === 'start_new_budget_cycle') return <RefreshCw size={iconSize} className="text-bb-coral" aria-hidden="true" />;
  if (operation === 'update_allowance') return <Wallet size={iconSize} className="text-bb-violet" aria-hidden="true" />;
  if (operation === 'update_ai_personality') return <Sparkles size={iconSize} className="text-bb-violet" aria-hidden="true" />;
  return <Receipt size={iconSize} className="text-bb-text-secondary" aria-hidden="true" />;
}

export function ActionConfirmCard({
  action,
  busy = false,
  onConfirm,
  onCancel,
  compact = false,
  resolveCategoryEmoji,
}: ActionConfirmCardProps) {
  const [expanded, setExpanded] = useState(false);

  const isPending = action.status === 'pending';
  const isConfirmed = action.status === 'confirmed';
  const isCancelled = action.status === 'cancelled';
  const isExpired = action.status === 'expired';
  const isFailed = action.status === 'failed';
  const isDeleteOp = action.operation.startsWith('delete_');
  const isDestructive = isDeleteOp || action.operation === 'start_new_budget_cycle';

  const meta = buildReceiptMeta(action, resolveCategoryEmoji);

  // Resolved read-only receipt (compact, in-place, expandable details)
  if (!isPending) {
    const statusConfig = isConfirmed
      ? {
          label: 'Confirmed',
          icon: <CheckCircle2 size={12} aria-hidden="true" />,
          pillClass: 'text-bb-lime',
          borderClass: 'border-white/[0.08]',
          surfaceClass: 'bg-[#1B1826]/65',
          dotBg: 'bg-bb-lime/10 border-bb-lime/25',
        }
      : isCancelled
      ? {
          label: 'Cancelled',
          icon: <XCircle size={12} aria-hidden="true" />,
          pillClass: 'text-bb-text-muted',
          borderClass: 'border-white/[0.06]',
          surfaceClass: 'bg-[#1B1826]/45 opacity-85',
          dotBg: 'bg-white/[0.04] border-white/[0.08]',
        }
      : isExpired
      ? {
          label: 'Expired',
          icon: <Clock size={12} aria-hidden="true" />,
          pillClass: 'text-amber-400',
          borderClass: 'border-amber-400/25',
          surfaceClass: 'bg-[#1B1826]/65',
          dotBg: 'bg-amber-400/10 border-amber-400/25',
        }
      : {
          label: 'Failed',
          icon: <AlertCircle size={12} aria-hidden="true" />,
          pillClass: 'text-bb-coral',
          borderClass: 'border-bb-coral/30',
          surfaceClass: 'bg-bb-coral/[0.06]',
          dotBg: 'bg-bb-coral/10 border-bb-coral/30',
        };

    const hasDetails =
      meta.rows.length > 0 ||
      Boolean(meta.warning) ||
      Boolean(meta.note) ||
      Boolean(meta.failureReason) ||
      isExpired;

    return (
      <div
        data-action-id={action.id}
        data-action-status={action.status}
        className={`rounded-2xl border transition-colors ${statusConfig.borderClass} ${statusConfig.surfaceClass}`}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className={`w-full text-left flex items-center justify-between gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet/60 rounded-2xl ${
            compact ? 'px-3 py-2.5' : 'px-3.5 py-2.5'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${statusConfig.dotBg}`}
            >
              {renderLeadingGlyph(action.operation, meta.emoji, true)}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-semibold text-bb-text-primary truncate max-w-[180px] sm:max-w-[260px]">
                  {meta.primaryTitle}
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[10px] font-mono font-semibold uppercase tracking-wide shrink-0 ${statusConfig.pillClass}`}
                >
                  {statusConfig.icon}
                  <span>{statusConfig.label}</span>
                </span>
              </div>
              {isFailed && meta.failureReason && !expanded && (
                <p className="text-[11px] text-bb-coral/90 truncate mt-0.5">{meta.failureReason}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {meta.amountDisplay && (
              <span
                className={`text-sm font-display font-extrabold tabular-nums ${
                  isCancelled ? 'text-bb-text-muted line-through' : 'text-bb-text-primary'
                }`}
              >
                {meta.amountDisplay}
              </span>
            )}
            {hasDetails && (
              <span className="text-bb-text-muted" aria-hidden="true">
                {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </span>
            )}
          </div>
        </button>

        {expanded && (
          <div
            className={`border-t border-white/[0.06] space-y-2 ${
              compact ? 'px-3 py-2.5' : 'px-3.5 py-3'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-bb-text-muted">
              <span>{meta.actionLabel}</span>
            </div>
            {meta.rows.length > 0 && (
              <div className="space-y-1.5">
                {meta.rows.map((row) => (
                  <div key={row.label} className="flex items-baseline justify-between gap-3 text-xs">
                    <span className="text-bb-text-muted shrink-0">{row.label}</span>
                    <span className="text-bb-text-primary/90 font-medium text-right break-words min-w-0">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {isExpired && (
              <p className="text-[11px] text-amber-300/90 leading-snug pt-0.5">
                This confirmation expired. Ask AI Bro again if you still want to make this change.
              </p>
            )}
            {isFailed && (
              <p className="text-[11px] text-bb-coral leading-snug pt-0.5">
                {meta.failureReason || 'Could not apply this change. Ask AI Bro to try again.'}
              </p>
            )}
            {isCancelled && (
              <p className="text-[11px] text-bb-text-muted leading-snug pt-0.5">
                Cancelled — no changes were made.
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  // Pending receipt card (clean, minimal, prominent amount, lime/red confirm)
  return (
    <div
      data-action-id={action.id}
      data-action-status={action.status}
      className={`rounded-2xl border bg-[#1B1826]/90 transition-colors ${
        isDestructive ? 'border-bb-coral/35' : 'border-white/[0.1]'
      } ${compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'}`}
    >
      {/* Receipt Header: icon/DB-emoji + action label & title | prominent amount */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
              isDestructive
                ? 'bg-bb-coral/10 border-bb-coral/30'
                : 'bg-white/[0.04] border-white/[0.08]'
            }`}
          >
            {renderLeadingGlyph(action.operation, meta.emoji, compact)}
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-mono font-semibold uppercase tracking-wider text-bb-text-muted">
              {meta.actionLabel}
            </p>
            <p className="text-sm font-semibold text-bb-text-primary leading-snug break-words">
              {meta.primaryTitle}
            </p>
          </div>
        </div>

        {meta.amountDisplay && (
          <span
            className={`text-base sm:text-lg font-display font-black tracking-tight tabular-nums shrink-0 ${
              isDestructive ? 'text-bb-coral' : 'text-bb-text-primary'
            }`}
          >
            {meta.amountDisplay}
          </span>
        )}
      </div>

      {/* Receipt Details */}
      {meta.rows.length > 0 && (
        <div className="border-t border-white/[0.06] pt-2.5 space-y-1.5">
          {meta.rows.map((row) => (
            <div key={row.label} className="flex items-baseline justify-between gap-3 text-xs">
              <span className="text-bb-text-muted shrink-0">{row.label}</span>
              <span className="text-bb-text-primary/90 font-medium text-right break-words min-w-0">
                {row.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Optional duplicate warning or note */}
      {meta.warning && (
        <p className="text-[11px] font-medium text-bb-coral leading-snug">{meta.warning}</p>
      )}
      {meta.note && (
        <p className="text-[11px] text-bb-text-muted leading-snug">{meta.note}</p>
      )}

      {/* Footer buttons */}
      <div className="border-t border-white/[0.06] pt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onCancel(action)}
          className="rounded-xl px-3.5 py-2 text-xs font-semibold bg-white/[0.05] border border-white/[0.1] text-bb-text-secondary hover:bg-white/[0.1] hover:text-bb-text-primary transition-colors disabled:opacity-45 disabled:pointer-events-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet/60"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onConfirm(action)}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-all disabled:opacity-50 disabled:pointer-events-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime ${
            isDestructive
              ? 'bg-bb-coral text-white hover:brightness-105'
              : 'bg-bb-lime text-bb-lime-fg hover:brightness-105'
          }`}
        >
          {busy && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
          <span>{busy ? 'Applying…' : isDeleteOp ? 'Delete' : 'Confirm'}</span>
        </button>
      </div>
    </div>
  );
}
