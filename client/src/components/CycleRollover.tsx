import { useState } from 'react';
import { api, type CycleState } from '../lib/api';

export type RolloverChoice = 'carry' | 'credit' | 'fresh';

export function formatRolloverAmount(cents: number, currency: string): string {
  const formatted = (Math.abs(cents) / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${cents < 0 ? '-' : ''}${currency}${formatted}`;
}

export function buildRolloverOptions(
  closing: number,
  allowance: number,
  currency: string,
  mode: 'cycle' | 'allowance' = 'cycle',
) {
  return [
    {
      id: 'carry' as const,
      title: 'Carry Forward',
      note:
        mode === 'allowance'
          ? 'Recommended · Keep your current balance as-is.'
          : 'Recommended · Add your allowance later as income.',
      value: closing,
    },
    {
      id: 'credit' as const,
      title: 'Carry Forward + Allowance',
      note: 'Credit this cycle’s allowance once.',
      value: closing + allowance,
    },
    {
      id: 'fresh' as const,
      title: 'Start Fresh',
      note: `Record a balance adjustment of ${formatRolloverAmount(allowance - closing, currency)}.`,
      value: allowance,
    },
  ];
}

export function RolloverChoiceList({
  closing,
  allowance,
  currency,
  value,
  onChange,
  disabled = false,
  mode = 'cycle',
  name = 'rollover',
}: {
  closing: number;
  allowance: number;
  currency: string;
  value: RolloverChoice;
  onChange: (next: RolloverChoice) => void;
  disabled?: boolean;
  mode?: 'cycle' | 'allowance';
  name?: string;
}) {
  const options = buildRolloverOptions(closing, allowance, currency, mode);
  return (
    <div className="space-y-2.5">
      {options.map((o) => (
        <label
          key={o.id}
          className={`flex gap-3 p-3 items-center border rounded-xl cursor-pointer transition-colors ${
            value === o.id ? 'border-bb-lime bg-bb-lime/[0.04]' : 'border-bb-border hover:border-white/20'
          } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
        >
          <input
            type="radio"
            name={name}
            checked={value === o.id}
            disabled={disabled}
            onChange={() => onChange(o.id)}
          />
          <span className="text-sm font-bold min-w-0">
            {o.title}
            <span className="block text-bb-lime break-all">
              {formatRolloverAmount(o.value, currency)}
            </span>
            <span className="block text-xs font-normal text-bb-text-secondary">
              {o.note}
            </span>
          </span>
        </label>
      ))}
    </div>
  );
}

export function CycleRollover({ state, currency, onUpdate }: {
  state: CycleState; currency: string; onUpdate: (state: CycleState) => void;
}) {
  const [choice, setChoice] = useState<RolloverChoice>('carry');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isAllowanceChange = state.reason === 'allowance';

  async function submit() {
    setBusy(true);
    try {
      onUpdate(await api.rollover(state, choice));
    } catch {
      setError('Could not confirm this balance. Check your connection and review the amounts before retrying.');
      try { onUpdate(await api.cycleStatus()); } catch { /* Keep the original preview for retry. */ }
    } finally { setBusy(false); }
  }

  return (
    <main className="min-h-dvh flex items-center justify-center bg-bb-bg p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="cycle-title" className="w-full max-w-md rounded-2xl bg-bb-surface border border-bb-border p-5 space-y-4">
        <h1 id="cycle-title" className="font-black text-xl">
          {isAllowanceChange ? 'Your new monthly allowance' : 'Your new budget cycle'}
        </h1>
        <p className="text-sm">
          {isAllowanceChange ? (
            <>
              Current balance <strong>{formatRolloverAmount(state.closing, currency)}</strong>. Your new monthly allowance of{' '}
              <strong>{formatRolloverAmount(state.allowance, currency)}</strong> takes effect
              {state.effectiveDate ? ` on ${state.effectiveDate}` : ''}. Choose how to update your balance.
            </>
          ) : (
            <>
              Closing balance <strong>{formatRolloverAmount(state.closing, currency)}</strong>. Choose your opening balance before this cycle’s activity.
            </>
          )}
        </p>
        <RolloverChoiceList
          closing={state.closing}
          allowance={state.allowance}
          currency={currency}
          value={choice}
          onChange={setChoice}
          disabled={busy}
          mode={isAllowanceChange ? 'allowance' : 'cycle'}
        />
        {error && <p role="alert" className="text-bb-coral text-sm">{error}</p>}
        <button disabled={busy} className="w-full bg-bb-lime text-black rounded-lg font-bold p-3" onClick={submit}>
          {busy ? 'Saving…' : 'Confirm opening balance'}
        </button>
      </section>
    </main>
  );
}
