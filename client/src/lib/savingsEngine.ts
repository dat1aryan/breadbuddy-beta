import { saveBatch } from '../repositories/sync';
import { getTodayDateString } from '../utils/dateUtils';
import { validateFinancialInput } from '../utils/validationUtils';
import { savingsRepository } from '../repositories/savingsRepository';
import { financeEngine, Transaction } from './financeEngine';
import { getUser } from './auth';
import { progressionEngine } from '../engines/progressionEngine';
import { notificationEngine } from './notificationEngine';

export interface Goal {
  id: number;
  title: string;
  emoji: string;
  target_amount: number;
  current_amount: number;
  target_date: string | null;
  archived: boolean;
  created_at: string;
}

export const savingsEngine = {
  getGoals(userId: number): Goal[] {
    return savingsRepository.getGoals(userId);
  },

  saveGoals(userId: number, list: Goal[]) {
    savingsRepository.saveGoals(userId, list);
  },

  createGoal(userId: number, title: string, emoji: string, targetAmount: number, targetDate?: string | null, skipEvents = false): Goal {
    const list = this.getGoals(userId);
    if (!title.trim() || targetAmount <= 0 || !validateFinancialInput(targetAmount).isValid) throw new Error('Invalid goal');
    const newGoal: Goal = {
      id: Date.now() + Math.random(),
      title,
      emoji: emoji || '🎯',
      target_amount: targetAmount,
      current_amount: 0,
      target_date: targetDate || null,
      archived: false,
      created_at: new Date().toISOString(),
    };
    list.push(newGoal);
    this.saveGoals(userId, list);

    if (!skipEvents) {
      const user = getUser();
      const currency = user?.currency || '₹';
      notificationEngine.addNotification(userId, {
        title: 'New Goal Created 🎯',
        message: `Targeting ${emoji || '🎯'} ${title} (${currency}${targetAmount.toLocaleString()})!`,
        emoji: emoji || '🎯',
      });

      // Notify progression engine of goal creation
      progressionEngine.record(userId, 'create_goal');
    }

    return newGoal;
  },

  fundGoal(userId: number, id: number, amount: number): Goal | null {
    const list = this.getGoals(userId);
    const idx = list.findIndex((g) => g.id === id);
    if (idx === -1) return null;

    const goal = list[idx];
    if (!validateFinancialInput(amount).isValid || amount <= 0) throw new Error('Invalid deposit');
    const current = Math.round(goal.current_amount * 100);
    const newAmount = Math.min(Math.round(goal.target_amount * 100), current + Math.round(amount * 100));
    const actualFunded = (newAmount - current) / 100;

    if (actualFunded <= 0) return goal;

    goal.current_amount = newAmount / 100;

    // 1. Create Ledger transaction for savings contribution
    const user = getUser();
    const currency = user?.currency || '₹';
    if (!user || actualFunded > financeEngine.getSummary(userId,user.monthlyAllowance,currency).remaining) {
      throw new Error('Insufficient budget balance.');
    }
    const txs = financeEngine.getTransactions(userId);
    const newTx: Transaction = {
      id: Date.now() + Math.random(),
      goalId:goal.id,
      amount: actualFunded,
      currency: currency,
      type: 'expense',
      category: 'savings',
      title: 'Savings Contribution',
      description: `Contribution to "${goal.title}"`,
      date: getTodayDateString(),
      time: new Date().toTimeString().slice(0, 5),
      paymentMethod: 'Other',
      emoji: goal.emoji || '🎯',
      created_at: new Date().toISOString(),
    };
    const isCompletedNow = goal.current_amount >= goal.target_amount;
    if (isCompletedNow) goal.archived = true;
    saveBatch({
      [`breadbuddy_transactions_${userId}`]:JSON.stringify([newTx, ...txs]),
      [`breadbuddy_goals_${userId}`]:JSON.stringify(list),
    });

    // Dispatch event to update other dashboard cards instantly
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('finance-updated'));
    }

    if (isCompletedNow) {
      notificationEngine.addNotification(userId, {
        title: 'Goal Achieved! 🏆',
        message: `Congrats! You completed ${goal.emoji} ${goal.title}!`,
        emoji: '🏆',
      });

      // Notify progression of goal completion
      progressionEngine.record(userId, 'complete_goal');
    } else {

      notificationEngine.addNotification(userId, {
        title: 'Goal Funded 💸',
        message: `Added ${currency}${actualFunded.toLocaleString()} to ${goal.emoji} ${goal.title}.`,
        emoji: '💸',
      });

      // Notify progression of goal funding
      progressionEngine.record(userId, 'fund_goal');
    }

    return goal;
  },

  updateGoal(userId: number, id: number, updates: Partial<Omit<Goal, 'id' | 'created_at'>>): Goal | null {
    const list = this.getGoals(userId);
    const idx = list.findIndex((g) => g.id === id);
    if (idx === -1) return null;
    if (updates.target_amount !== undefined && (!validateFinancialInput(updates.target_amount).isValid ||
        updates.target_amount <= 0 || updates.target_amount < list[idx].current_amount)) throw new Error('Invalid target');
    list[idx] = { ...list[idx], ...updates };
    this.saveGoals(userId, list);
    progressionEngine.record(userId);
    return list[idx];
  },

  deleteGoal(userId: number, id: number): boolean {
    const list = this.getGoals(userId);
    const filtered = list.filter((g) => g.id !== id);
    this.saveGoals(userId, filtered);
    return list.length !== filtered.length;
  },

  archiveGoal(userId: number, id: number): Goal | null {
    return this.updateGoal(userId, id, { archived: true });
  },

  unarchiveGoal(userId: number, id: number): Goal | null {
    return this.updateGoal(userId, id, { archived: false });
  }
};
