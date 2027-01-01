import { useState, useEffect, useRef, useCallback } from 'react';
import { api, type CycleState } from '../../../lib/api';
import { setAuth, getToken } from '../../../lib/auth';
import { User } from '../../../lib/types';
import { Modal } from '../../../components/ui/Modal';
import { Input } from '../../../components/ui/Input';
import { Button } from '../../../components/ui/Button';
import { useToast } from '../../../hooks/useToast';
import { validateFinancialInput } from '../../../utils/validationUtils';
import { ConfirmModal } from '../../../components/ui/ConfirmModal';
import { notificationEngine } from '../../../lib/notificationEngine';
import { getTodayDateString } from '../../../utils/dateUtils';
import {
  buildRolloverOptions,
  formatRolloverAmount,
  RolloverChoiceList,
  type RolloverChoice,
} from '../../../components/CycleRollover';

interface QuickEditAllowanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  onSuccess: () => void;
  onUpdateUser: (user: User) => void;
  onCycleUpdate?: (cycle: CycleState) => void;
}

export function QuickEditAllowanceModal({
  isOpen,
  onClose,
  user,
  onSuccess,
  onUpdateUser,
  onCycleUpdate,
}: QuickEditAllowanceModalProps) {
  const [allowance, setAllowance] = useState(user.monthlyAllowance.toString());
  const [currency, setCurrency] = useState(user.currency);
  const [effectiveDate, setEffectiveDate] = useState(getTodayDateString());
  const [choice, setChoice] = useState<RolloverChoice>('carry');
  const [cycleState, setCycleState] = useState<CycleState | null>(null);
  const [loadingState, setLoadingState] = useState(false);
  const [stateError, setStateError] = useState('');
  const [loading, setLoading] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const requestIdRef = useRef<string | null>(null);
  const toast = useToast();

  const loadCycleState = useCallback(async () => {
    setLoadingState(true);
    setStateError('');
    try {
      const next = await api.cycleStatus();
      setCycleState(next);
    } catch {
      setStateError('Could not load your current balance. Please try again.');
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setAllowance(user.monthlyAllowance.toString());
    setCurrency(user.currency);
    setEffectiveDate(getTodayDateString());
    setChoice('carry');
    setIsConfirmOpen(false);
    requestIdRef.current = null;
    void loadCycleState();
  }, [user, isOpen, loadCycleState]);

  const validation = validateFinancialInput(allowance);
  const todayStr = getTodayDateString();
  const currentAllowanceCents = cycleState?.allowance ?? Math.round(user.monthlyAllowance * 100);
  const newAllowanceCents = validation.isValid
    ? Math.round(validation.parsedValue * 100)
    : currentAllowanceCents;
  const currentBalanceCents = cycleState?.currentBalance ?? cycleState?.closing ?? 0;

  const allowanceChanged = validation.isValid && newAllowanceCents !== currentAllowanceCents;
  const currencyChanged = currency !== user.currency;
  const isFutureEffective = Boolean(effectiveDate && effectiveDate > todayStr);
  const needsBalanceChoice = allowanceChanged && !isFutureEffective;

  const rolloverOptions = buildRolloverOptions(
    currentBalanceCents,
    newAllowanceCents,
    currency,
    'allowance',
  );
  const selectedOption = rolloverOptions.find((o) => o.id === choice) ?? rolloverOptions[0];

  const resetRequestId = () => {
    requestIdRef.current = null;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!validation.isValid) {
      toast.error(validation.error || 'Invalid financial amount.');
      return;
    }

    if (!allowanceChanged && !currencyChanged) {
      toast.info('No changes to save.');
      return;
    }

    if (needsBalanceChoice && (loadingState || !cycleState || stateError)) {
      toast.error('Please wait for your current balance to load before saving.');
      return;
    }

    if (!requestIdRef.current) {
      requestIdRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    setIsConfirmOpen(true);
  };

  const handleConfirmSubmit = async () => {
    setIsConfirmOpen(false);
    if (!validation.isValid) return;

    setLoading(true);
    try {
      const result = await api.updateAllowance({
        monthlyAllowance: validation.parsedValue,
        currency,
        effectiveDate: effectiveDate || todayStr,
        ...(needsBalanceChoice && cycleState
          ? {
              choice,
              expectedClosing: currentBalanceCents,
              expectedAllowance: currentAllowanceCents,
            }
          : {}),
        requestId: requestIdRef.current || undefined,
      });

      localStorage.removeItem(`budget_cycle_${user.id}`);
      localStorage.setItem(`effective_date_${user.id}`, effectiveDate || todayStr);
      localStorage.setItem(
        `bb_opening_delta_${user.id}_${result.cycle.anchor}`,
        String(result.cycle.offset),
      );

      const token = getToken() || '';
      const updatedUser: User = {
        ...user,
        ...result.user,
      };
      setAuth(token, updatedUser);
      onUpdateUser(updatedUser);
      onCycleUpdate?.(result.cycle);
      window.dispatchEvent(new Event('budget-committed'));

      if (!allowanceChanged && currencyChanged) {
        notificationEngine.addNotification(user.id, {
          title: 'Currency Updated',
          message: `Display currency changed to ${currency}. Your balance and monthly cycle are unchanged.`,
          emoji: '💱',
        });
        toast.success('Currency updated successfully!');
      } else if (isFutureEffective) {
        notificationEngine.addNotification(user.id, {
          title: 'Allowance Scheduled 💰',
          message: `Monthly allowance of ${formatRolloverAmount(newAllowanceCents, currency)} will take effect on ${effectiveDate}.`,
          emoji: '📅',
        });
        toast.success(`New monthly allowance scheduled for ${effectiveDate}.`);
      } else {
        notificationEngine.addNotification(user.id, {
          title: 'Allowance Updated 💰',
          message: `Monthly allowance set to ${formatRolloverAmount(newAllowanceCents, currency)} (${selectedOption.title}). Balance: ${formatRolloverAmount(selectedOption.value, currency)}.`,
          emoji: '💰',
        });
        toast.success('Allowance updated successfully!');
      }

      resetRequestId();
      onSuccess();
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update allowance';
      toast.error(message);
      if (/changed|pending cycle rollover/i.test(message)) {
        resetRequestId();
        void loadCycleState();
      }
    } finally {
      setLoading(false);
    }
  };

  const confirmTitle = !allowanceChanged && currencyChanged
    ? 'Update Currency'
    : isFutureEffective
      ? 'Schedule Allowance Change'
      : 'Confirm Allowance Update';

  const confirmMessage = !allowanceChanged && currencyChanged
    ? `Change your currency symbol to ${currency}? Your balance, transaction history, and monthly cycle will not be changed.`
    : isFutureEffective
      ? `Schedule your monthly allowance to change to ${formatRolloverAmount(newAllowanceCents, currency)} on ${effectiveDate}? Your current balance will remain unchanged today, and you will choose how to apply it when it takes effect.`
      : `Set monthly allowance to ${formatRolloverAmount(newAllowanceCents, currency)} using ${selectedOption.title}? Resulting balance: ${formatRolloverAmount(selectedOption.value, currency)}. Your transaction history will be preserved.`;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Update Allowance & Currency">
      <form onSubmit={handleSubmit} className="space-y-4 pt-1">
        <Input
          type="number"
          label="Monthly Allowance"
          value={allowance}
          onChange={(e) => {
            setAllowance(e.target.value);
            resetRequestId();
          }}
          min={0}
          required
        />

        <div className="flex flex-col gap-1.5">
          <label className="text-label text-bb-text-muted">
            Currency Symbol
          </label>
          <select
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              resetRequestId();
            }}
            className="w-full px-4 py-2.5 rounded-bb-sm bg-bb-surface border-2 border-bb-border text-bb-text-primary text-xs font-mono outline-none"
          >
            <option value="₹" className="bg-bb-surface">₹ Indian Rupee</option>
            <option value="$" className="bg-bb-surface">$ US Dollar</option>
            <option value="€" className="bg-bb-surface">€ Euro</option>
            <option value="£" className="bg-bb-surface">£ Pound Sterling</option>
            <option value="¥" className="bg-bb-surface">¥ Japanese Yen</option>
            <option value="₩" className="bg-bb-surface">₩ Korean Won</option>
          </select>
        </div>

        <Input
          type="date"
          label="Effective Date"
          value={effectiveDate}
          onChange={(e) => {
            setEffectiveDate(e.target.value);
            resetRequestId();
          }}
          required
        />

        {cycleState?.scheduled && (
          <p className="text-xs text-bb-text-secondary rounded-xl border border-bb-border bg-bb-bg/60 px-3 py-2.5 leading-relaxed">
            Scheduled update:{' '}
            <strong className="text-bb-text-primary">
              {formatRolloverAmount(cycleState.scheduled.allowance, currency)}
            </strong>{' '}
            taking effect on{' '}
            <strong className="text-bb-text-primary">
              {cycleState.scheduled.effectiveDate}
            </strong>.
          </p>
        )}

        {!allowanceChanged && currencyChanged && (
          <p className="text-xs text-bb-text-secondary rounded-xl border border-bb-border bg-bb-bg/60 px-3 py-2.5 leading-relaxed">
            Changing currency updates the display symbol only. No balance adjustment or monthly cycle reset will happen.
          </p>
        )}

        {allowanceChanged && isFutureEffective && (
          <p className="text-xs text-bb-text-secondary rounded-xl border border-bb-border bg-bb-bg/60 px-3 py-2.5 leading-relaxed">
            Your new monthly allowance is scheduled for{' '}
            <strong className="text-bb-text-primary">{effectiveDate}</strong>. Your current balance stays unchanged today, and you will pick Carry Forward, Carry Forward + Allowance, or Start Fresh when it takes effect.
          </p>
        )}

        {needsBalanceChoice && (
          <div className="space-y-3 pt-2 border-t border-white/10">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold uppercase tracking-wider text-bb-text-muted font-mono">
                Balance Update
              </span>
              {cycleState && !loadingState && !stateError && (
                <span className="text-bb-text-secondary">
                  Current:{' '}
                  <strong className="text-bb-text-primary font-mono">
                    {formatRolloverAmount(currentBalanceCents, currency)}
                  </strong>
                </span>
              )}
            </div>

            {loadingState ? (
              <p role="status" className="text-xs text-bb-text-muted py-2">
                Fetching current balance…
              </p>
            ) : stateError ? (
              <div className="rounded-xl border border-bb-coral/40 bg-bb-coral/10 p-3 flex items-center justify-between gap-3">
                <p role="alert" className="text-xs text-bb-coral">{stateError}</p>
                <button
                  type="button"
                  onClick={() => void loadCycleState()}
                  className="text-xs font-bold text-bb-text-primary underline shrink-0"
                >
                  Retry
                </button>
              </div>
            ) : cycleState ? (
              <>
                <RolloverChoiceList
                  closing={currentBalanceCents}
                  allowance={newAllowanceCents}
                  currency={currency}
                  value={choice}
                  onChange={(next) => {
                    setChoice(next);
                    resetRequestId();
                  }}
                  disabled={loading}
                  mode="allowance"
                  name="allowance-rollover"
                />
                <div className="rounded-xl border border-bb-border bg-bb-bg/60 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <span className="text-bb-text-secondary font-medium">Resulting balance</span>
                  <span className="font-mono font-black text-bb-lime">
                    {formatRolloverAmount(selectedOption.value, currency)}
                  </span>
                </div>
              </>
            ) : null}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-5 mt-6 border-t border-white/10">
          <Button type="button" variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={loading}
            disabled={loading || (needsBalanceChoice && (loadingState || !cycleState || Boolean(stateError)))}
          >
            Save Changes
          </Button>
        </div>
      </form>

      <ConfirmModal
        isOpen={isConfirmOpen}
        onClose={() => setIsConfirmOpen(false)}
        onConfirm={handleConfirmSubmit}
        title={confirmTitle}
        message={confirmMessage}
        confirmText="Confirm"
        cancelText="Cancel"
      />
    </Modal>
  );
}
