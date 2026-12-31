import { useState, useEffect } from 'react';
import { Target, ArrowUpRight, Plus, PiggyBank } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Card } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';
import { ProgressBar } from '../../../components/ui/ProgressBar';
import { EmptyState } from '../../../components/feedback/EmptyState';
import { useToast } from '../../../hooks/useToast';
import { Goal, savingsEngine } from '../../../lib/savingsEngine';
import { getUser } from '../../../lib/auth';
import { financeEngine } from '../../../lib/financeEngine';
import { ConfirmModal } from '../../../components/ui/ConfirmModal';

interface SavingsSnapshotProps {
  currency: string;
  onViewGoals: () => void;
  userId: number;
}

export function SavingsSnapshot({ currency, onViewGoals, userId }: SavingsSnapshotProps) {
  const [goal, setGoal] = useState<Goal | null>(null);
  const [amount, setAmount] = useState('');
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  const fetchPrimaryGoal = () => {
    const goals = savingsEngine.getGoals(userId).filter((g) => !g.archived);
    if (goals.length > 0) {
      const sorted = [...goals].sort((a, b) => {
        const aPercent = a.current_amount / a.target_amount;
        const bPercent = b.current_amount / b.target_amount;
        if (aPercent !== bPercent) return aPercent - bPercent;
        
        const aDate = a.target_date ? new Date(a.target_date).getTime() : Infinity;
        const bDate = b.target_date ? new Date(b.target_date).getTime() : Infinity;
        return aDate - bDate;
      });
      setGoal(sorted[0]);
    } else {
      setGoal(null);
    }
  };

  useEffect(() => {
    fetchPrimaryGoal();
  }, [userId]);

  useEffect(() => {
    const handleUpdate = () => {
      fetchPrimaryGoal();
    };
    window.addEventListener('finance-updated', handleUpdate);
    return () => {
      window.removeEventListener('finance-updated', handleUpdate);
    };
  }, [userId]);

  const [isDepositConfirmOpen, setIsDepositConfirmOpen] = useState(false);
  const [pendingDepositAmount, setPendingDepositAmount] = useState<number>(0);
  const [isGlowing, setIsGlowing] = useState(false);
  const [lastDepositedAmount, setLastDepositedAmount] = useState<number>(0);

  const handleFundPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goal || !amount) return;

    const fundVal = Number(amount);
    if (isNaN(fundVal) || fundVal <= 0) {
      toast.error('Please enter a valid deposit amount.');
      return;
    }

    const user = getUser();
    if (!user) return;

    const summary = financeEngine.getSummary(userId, user.monthlyAllowance, user.currency || '₹');
    const availableBalance = summary.remaining;

    if (fundVal > availableBalance) {
      toast.error(`Not enough bread! You only have ${user.currency || '₹'}${availableBalance.toLocaleString('en-IN')} left. 💀`);
      return;
    }

    setPendingDepositAmount(fundVal);
    setIsDepositConfirmOpen(true);
  };

  const executeDeposit = () => {
    if (!goal || pendingDepositAmount <= 0) return;
    setLoading(true);

    try {
      const user = getUser();
      const updated = savingsEngine.fundGoal(userId, goal.id, pendingDepositAmount);
      if (updated) {
        const isCompletedNow = updated.current_amount >= updated.target_amount;

        if (isCompletedNow) {
          toast.success(`Goal 100% completed! ${user?.currency || '₹'}${pendingDepositAmount.toLocaleString('en-IN')} deposited! 🏆`);
          fetchPrimaryGoal();
        } else {
          setGoal(updated);
          toast.success(`Deposited ${user?.currency || '₹'}${pendingDepositAmount.toLocaleString('en-IN')}! ✨`);
        }

        // Trigger appreciation glow animation
        setLastDepositedAmount(pendingDepositAmount);
        setIsGlowing(true);
        setTimeout(() => {
          setIsGlowing(false);
        }, 2600);

        setAmount('');
      }
    } catch {
      toast.error('Failed to update savings goal.');
    } finally {
      setLoading(false);
      setIsDepositConfirmOpen(false);
      setPendingDepositAmount(0);
    }
  };

  const safeTarget = Math.max(goal?.target_amount || 1, 1);
  const progress = goal ? (goal.current_amount / safeTarget) * 100 : 0;

  return (
    <>
      <Card
        accent="violet"
        glassy
        className={`p-5 flex flex-col justify-between h-full transition-all duration-300 ${
          isGlowing
            ? 'ring-2 ring-bb-lime shadow-[0_0_30px_rgba(168,230,53,0.55)] border-bb-lime scale-[1.01]'
            : ''
        }`}
      >
        <div>
        <div className="flex justify-between items-center mb-4 select-none">
          <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
            <Target className="text-bb-violet" size={14} />
            Saving Snapshot
          </h3>
          <button
            onClick={onViewGoals}
            className="flex items-center gap-1 text-label text-bb-violet hover:text-bb-text-primary transition-colors cursor-pointer outline-none"
          >
            Saving Goals <ArrowUpRight size={12} />
          </button>
        </div>

        {!goal ? (
          <EmptyState
            accent="violet"
            title="No active saving goals"
            description="Create a saving goal to start tracking progress."
            icon={<PiggyBank size={32} className="text-bb-violet" />}
            action={
              <Button size="sm" variant="primary" onClick={onViewGoals}>
                <Plus size={14} /> Create Goal
              </Button>
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="flex justify-between items-center text-sm font-bold text-bb-text-primary">
              <span className="flex items-center gap-2">
                <span>{goal.emoji}</span>
                <span className="truncate max-w-[140px]">{goal.title}</span>
              </span>
              <span className="font-mono text-xs text-bb-text-secondary">
                {currency}{goal.current_amount.toLocaleString('en-IN')} / {currency}{goal.target_amount.toLocaleString('en-IN')}
              </span>
            </div>

            <ProgressBar
              percentage={progress}
              color="violet"
              height={14}
              showLabel
              label="Goal Completion"
              valueLabel={`${progress.toFixed(0)}%`}
            />

            {/* Appreciation Glow Banner */}
            <AnimatePresence>
              {isGlowing && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.9, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9, y: -4 }}
                  className="p-2 rounded-bb-sm bg-bb-lime/15 border-2 border-bb-lime text-bb-lime flex items-center justify-center gap-1.5 font-mono font-bold text-xs select-none shadow-bb-lime"
                >
                  <span className="text-sm">✨</span>
                  <span>+{currency}{lastDepositedAmount.toLocaleString('en-IN')} Deposited! Keep it up! 🪙</span>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Quick deposit form */}
            <form onSubmit={handleFundPrompt} className="flex gap-2 pt-2">
              <Input
                type="number"
                min={1}
                step="any"
                placeholder={`Amount (${currency})`}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="flex-1 text-xs"
              />
              <Button type="submit" size="sm" variant="primary" loading={loading}>
                Deposit
              </Button>
            </form>
          </div>
        )}
      </div>
    </Card>

    <ConfirmModal
      isOpen={isDepositConfirmOpen}
      onClose={() => {
        setIsDepositConfirmOpen(false);
        setPendingDepositAmount(0);
      }}
      onConfirm={executeDeposit}
      title="Deposit Funds?"
      message={`Deposit ${currency}${pendingDepositAmount.toLocaleString('en-IN')} into ${goal?.emoji || '🎯'} ${goal?.title || 'Goal'}?`}
      confirmText="Deposit"
      cancelText="Cancel"
      variant="primary"
    />
  </>
  );
}
