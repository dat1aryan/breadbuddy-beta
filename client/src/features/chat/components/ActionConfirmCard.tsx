import { CheckCircle2, XCircle, AlertTriangle, ShieldAlert, Clock, Loader2 } from 'lucide-react';
import { AiPendingAction } from '../../../lib/aiClient';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';

interface ActionConfirmCardProps {
  action: AiPendingAction;
  busy?: boolean;
  onConfirm: (action: AiPendingAction) => void;
  onCancel: (action: AiPendingAction) => void;
  compact?: boolean;
}

const OPERATION_LABELS: Record<string, string> = {
  add_transaction: 'Add Transaction',
  update_transaction: 'Update Transaction',
  delete_transaction: 'Delete Transaction',
  update_allowance: 'Update Monthly Allowance',
  start_new_budget_cycle: 'Start New Budget Cycle',
  create_goal: 'Create Savings Goal',
  fund_goal: 'Fund Savings Goal',
  update_goal: 'Update Savings Goal',
  delete_goal: 'Delete Savings Goal',
  create_subscription: 'Add Subscription',
  update_subscription: 'Update Subscription',
  delete_subscription: 'Delete Subscription',
  update_ai_personality: 'Change AI Personality',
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

interface CleanRow {
  label: string;
  value: string;
}

const SKIPPED_KEYS = new Set([
  'id',
  'currency',
  'previousCurrency',
  'newCurrency',
  'duplicateDetected',
  'warning',
  'note',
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

function buildCleanPreviewRows(action: AiPendingAction): {
  rows: CleanRow[];
  warning?: string;
  note?: string;
} {
  const p = action.preview || {};
  const currency =
    (typeof p.newCurrency === 'string' && p.newCurrency) ||
    (typeof p.currency === 'string' && p.currency) ||
    '₹';
  const rows: CleanRow[] = [];
  const warning = typeof p.warning === 'string' && p.warning.trim() ? p.warning.trim() : undefined;
  const note = typeof p.note === 'string' && p.note.trim() ? p.note.trim() : undefined;

  const push = (label: string, value: string | undefined) => {
    if (value && value.trim()) rows.push({ label, value: value.trim() });
  };

  switch (action.operation) {
    case 'add_transaction':
      push('Type', typeof p.type === 'string' ? titleCase(p.type) : undefined);
      push('Title', typeof p.title === 'string' ? p.title : undefined);
      if (p.amount !== undefined) push('Amount', formatMoney(p.amount, currency));
      push('Category', typeof p.category === 'string' ? titleCase(p.category) : undefined);
      push('Date', typeof p.date === 'string' ? p.date : undefined);
      if (typeof p.paymentMethod === 'string' && p.paymentMethod !== 'Other') {
        push('Paid With', p.paymentMethod);
      }
      if (typeof p.description === 'string' && p.description.trim()) {
        push('Note', p.description);
      }
      break;

    case 'update_transaction': {
      push('Transaction', typeof p.currentTitle === 'string' ? p.currentTitle : undefined);
      if (isPlainObject(p.changes)) {
        for (const [field, diff] of Object.entries(p.changes)) {
          if (isPlainObject(diff) && 'from' in diff && 'to' in diff) {
            const fromStr = formatGenericValue(field, diff.from, currency) || '—';
            const toStr = formatGenericValue(field, diff.to, currency) || '—';
            push(formatPreviewKey(field), `${fromStr} → ${toStr}`);
          } else {
            push(formatPreviewKey(field), formatGenericValue(field, diff, currency));
          }
        }
      }
      break;
    }

    case 'delete_transaction':
      push('Item', typeof p.title === 'string' ? p.title : undefined);
      if (p.amount !== undefined) push('Amount', formatMoney(p.amount, currency));
      push('Category', typeof p.category === 'string' ? titleCase(p.category) : undefined);
      push('Date', typeof p.date === 'string' ? p.date : undefined);
      if (p.reversesLinkedGoal === true) {
        push('Goal Impact', 'Reverses linked goal progress');
      }
      break;

    case 'update_allowance': {
      const prevCur = typeof p.previousCurrency === 'string' ? p.previousCurrency : currency;
      const nextCur = typeof p.newCurrency === 'string' ? p.newCurrency : currency;
      if (p.previousAllowance !== undefined && p.newAllowance !== undefined) {
        push(
          'Monthly Allowance',
          `${formatMoney(p.previousAllowance, prevCur)} → ${formatMoney(p.newAllowance, nextCur)}`
        );
      } else if (p.newAllowance !== undefined) {
        push('Monthly Allowance', formatMoney(p.newAllowance, nextCur));
      }
      break;
    }

    case 'start_new_budget_cycle':
      push('Cycle', 'Fresh 30-day cycle starting today');
      break;

    case 'create_goal':
      push(
        'Goal',
        `${typeof p.emoji === 'string' ? `${p.emoji} ` : ''}${typeof p.title === 'string' ? p.title : ''}`.trim()
      );
      if (p.targetAmount !== undefined) push('Target', formatMoney(p.targetAmount, currency));
      if (typeof p.targetDate === 'string' && p.targetDate) push('Target Date', p.targetDate);
      break;

    case 'fund_goal':
      push('Goal', typeof p.goalTitle === 'string' ? p.goalTitle : undefined);
      if (p.depositAmount !== undefined) push('Deposit', formatMoney(p.depositAmount, currency));
      if (p.previousSaved !== undefined && p.newSaved !== undefined) {
        push('Progress', `${formatMoney(p.previousSaved, currency)} → ${formatMoney(p.newSaved, currency)}`);
      }
      if (p.targetAmount !== undefined) push('Target', formatMoney(p.targetAmount, currency));
      if (p.remainingBudgetAfter !== undefined) {
        push('Budget Left', formatMoney(p.remainingBudgetAfter, currency));
      }
      break;

    case 'update_goal': {
      push('Goal', typeof p.currentTitle === 'string' ? p.currentTitle : undefined);
      if (isPlainObject(p.updates)) {
        for (const [field, val] of Object.entries(p.updates)) {
          const label = field === 'targetAmount' ? 'Target' : formatPreviewKey(field);
          push(label, formatGenericValue(field, val, currency));
        }
      }
      break;
    }

    case 'delete_goal':
      push('Goal', typeof p.title === 'string' ? p.title : undefined);
      if (p.currentAmount !== undefined && p.targetAmount !== undefined) {
        push(
          'Saved',
          `${formatMoney(p.currentAmount, currency)} / ${formatMoney(p.targetAmount, currency)}`
        );
      }
      break;

    case 'create_subscription':
      push(
        'Subscription',
        `${typeof p.emoji === 'string' ? `${p.emoji} ` : ''}${typeof p.name === 'string' ? p.name : ''}`.trim()
      );
      if (p.amount !== undefined) {
        const freq = typeof p.frequency === 'string' ? ` / ${titleCase(p.frequency)}` : '';
        push('Cost', `${formatMoney(p.amount, currency)}${freq}`);
      }
      if (typeof p.nextDueDate === 'string' && p.nextDueDate) push('Next Due', p.nextDueDate);
      break;

    case 'update_subscription': {
      push('Subscription', typeof p.currentName === 'string' ? p.currentName : undefined);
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
      push('Subscription', typeof p.name === 'string' ? p.name : undefined);
      if (p.amount !== undefined) push('Cost', formatMoney(p.amount, currency));
      if (typeof p.frequency === 'string') push('Billing', titleCase(p.frequency));
      break;

    case 'update_ai_personality': {
      const prev = typeof p.previousPersonality === 'string' ? titleCase(p.previousPersonality) : '';
      const next = typeof p.newPersonality === 'string' ? titleCase(p.newPersonality) : '';
      if (prev && next) push('Vibe', `${prev} → ${next}`);
      else if (next) push('Vibe', next);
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

  return { rows: rows.slice(0, 6), warning, note };
}

export function ActionConfirmCard({
  action,
  busy = false,
  onConfirm,
  onCancel,
  compact = false,
}: ActionConfirmCardProps) {
  const opLabel = OPERATION_LABELS[action.operation] || formatPreviewKey(action.operation);
  const isPending = action.status === 'pending';
  const isConfirmed = action.status === 'confirmed';
  const isCancelled = action.status === 'cancelled';
  const isExpired = action.status === 'expired';
  const isFailed = action.status === 'failed';
  const isDeleteOp = action.operation.startsWith('delete_');

  const riskVariant =
    action.riskLevel === 'high'
      ? 'coral'
      : 'violet';

  const borderAccent = isConfirmed
    ? 'border-bb-lime/60 bg-bb-lime/5'
    : isCancelled
    ? 'border-bb-border bg-bb-bg/60 opacity-80'
    : isExpired || isFailed
    ? 'border-bb-coral/50 bg-bb-coral/5'
    : action.riskLevel === 'high'
    ? 'border-bb-coral/70 bg-bb-surface'
    : 'border-bb-violet/70 bg-bb-surface';

  const { rows: previewRows, warning, note } = buildCleanPreviewRows(action);

  return (
    <div
      className={`rounded-bb-sm border-2 shadow-[3px_3px_0px_0px_#000] transition-colors ${borderAccent} ${
        compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3'
      }`}
    >
      {/* Top row: operation + status badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {action.riskLevel === 'high' ? (
            <ShieldAlert size={14} className="text-bb-coral shrink-0" />
          ) : (
            <AlertTriangle size={14} className="text-bb-violet shrink-0" />
          )}
          <span className="text-[11px] font-mono font-black uppercase tracking-wider text-bb-text-primary truncate">
            {opLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isPending && (
            <Badge variant={riskVariant} size="sm">
              {isDeleteOp ? 'Permanent' : 'Review'}
            </Badge>
          )}
          {isConfirmed && (
            <Badge variant="lime" size="sm">
              <CheckCircle2 size={10} /> Confirmed
            </Badge>
          )}
          {isCancelled && (
            <Badge variant="neutral" size="sm">
              <XCircle size={10} /> Cancelled
            </Badge>
          )}
          {isExpired && (
            <Badge variant="coral" size="sm">
              <Clock size={10} /> Expired
            </Badge>
          )}
          {isFailed && (
            <Badge variant="coral" size="sm">
              Failed
            </Badge>
          )}
        </div>
      </div>

      {/* Summary */}
      <p className="text-xs font-semibold text-bb-text-primary leading-relaxed">
        {action.summary}
      </p>

      {/* Clean human-readable preview details */}
      {previewRows.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2.5 rounded-bb-xs bg-bb-bg border border-bb-border">
          {previewRows.map((row) => (
            <div key={row.label} className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="font-mono text-bb-text-muted uppercase text-[9px] font-bold shrink-0">
                {row.label}
              </span>
              <span className="font-mono font-bold text-bb-text-primary truncate text-right">
                {row.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Optional duplicate warning or note */}
      {warning && isPending && (
        <p className="text-[11px] font-semibold text-bb-coral leading-snug">{warning}</p>
      )}
      {note && isPending && (
        <p className="text-[11px] text-bb-text-muted leading-snug">{note}</p>
      )}

      {/* Action buttons or resolved receipt */}
      {isPending ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => onCancel(action)}
            className="text-[10px] py-1.5 px-3"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={action.riskLevel === 'high' ? 'danger' : 'primary'}
            size="sm"
            disabled={busy}
            onClick={() => onConfirm(action)}
            className="text-[10px] py-1.5 px-3"
            leftIcon={busy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
          >
            {busy ? 'Applying…' : isDeleteOp ? 'Delete' : 'Confirm'}
          </Button>
        </div>
      ) : (
        <div className="text-[10px] font-mono text-bb-text-muted flex items-center gap-1.5 pt-0.5">
          {isConfirmed && <span className="text-bb-lime font-bold">✓ Saved.</span>}
          {isCancelled && <span>Cancelled — nothing changed.</span>}
          {isExpired && (
            <span className="text-bb-coral">
              Expired — ask AI Bro again if you still want to make this change.
            </span>
          )}
          {isFailed && (
            <span className="text-bb-coral">
              Couldn&apos;t apply that change. Please try again.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
