import { savingsRepository } from '../repositories/savingsRepository';
import { saveBatch } from '../repositories/sync';
import { budgetWindow, getTodayDateString } from '../utils/dateUtils';
import { Summary, Expense } from './types';
import { financeRepository } from '../repositories/financeRepository';

export interface Transaction {
  goalId?: number;
  renewalKey?: string;
  id: number;
  amount: number;
  currency: string;
  type: 'income' | 'expense';
  category: string;
  title: string;
  description?: string;
  date: string;
  time: string;
  paymentMethod: string;
  notes?: string;
  emoji: string;
  created_at: string;
}

export interface CategoryInfo {
  value: string;
  label: string;
  emoji: string;
  type: 'income' | 'expense' | 'both';
}

export const DEFAULT_CATEGORIES: CategoryInfo[] = [
  { value: 'food', label: 'Food', emoji: '🍕', type: 'expense' },
  { value: 'transport', label: 'Transport', emoji: '🛺', type: 'expense' },
  { value: 'shopping', label: 'Shopping', emoji: '👟', type: 'expense' },
  { value: 'entertainment', label: 'Entertainment', emoji: '🎉', type: 'expense' },
  { value: 'bills', label: 'Bills', emoji: '📺', type: 'expense' },
  { value: 'healthcare', label: 'Healthcare', emoji: '🏥', type: 'expense' },
  { value: 'education', label: 'Education', emoji: '📚', type: 'expense' },
  { value: 'salary', label: 'Salary', emoji: '💸', type: 'income' },
  { value: 'parents', label: 'Parents', emoji: '🏠', type: 'income' },
  { value: 'freelance', label: 'Freelance', emoji: '💻', type: 'income' },
  { value: 'investment', label: 'Investment', emoji: '📈', type: 'income' },
  { value: 'savings', label: 'Savings', emoji: '🎯', type: 'both' },
  { value: 'miscellaneous', label: 'Miscellaneous', emoji: '✨', type: 'both' }
];

export const PAYMENT_METHODS = ['Cash', 'UPI / Card', 'Bank Transfer', 'Other'];

export const financeEngine = {
  getTransactions(userId: number): Transaction[] {
    return financeRepository.getTransactions(userId);
  },

  getTransactionsForCycle(userId: number): Transaction[] {
    const list = this.getTransactions(userId);
    const cycleStartStr = localStorage.getItem(`breadbuddy_cycle_start_${userId}`);
    if (cycleStartStr && Number.isFinite(Date.parse(cycleStartStr))) {
      const {start,end} = budgetWindow(cycleStartStr);
      return list.filter(t => Date.parse(t.created_at) >= start && Date.parse(t.created_at) < end);
    }

    const currentMonth = getTodayDateString().slice(0, 7); // YYYY-MM
    return list.filter((t) => t.date.startsWith(currentMonth));
  },

  saveTransactions(userId: number, list: Transaction[]): void {
    financeRepository.saveTransactions(userId, list);
  },

  // Keep linked goal deposits and ledger entries together during edits and deletion.
  changeTransaction(userId:number, previous:Transaction, replacement?:Transaction) {
    const rows = this.getTransactions(userId);
    const index = rows.findIndex(t=>t.id === previous.id);
    if (index < 0 || JSON.stringify(rows[index]) !== JSON.stringify(previous)) {
      throw new Error('Transaction changed. Reopen it before editing.');
    }
    if (replacement && previous.renewalKey) replacement.renewalKey=previous.renewalKey;
    if (replacement) rows[index] = replacement;
    else rows.splice(index,1);
    if (previous.goalId !== undefined) {
      const goals = savingsRepository.getGoals(userId);
      const goal = goals.find(g=>g.id === previous.goalId);
      if (goal) {
        const linked = replacement?.type === 'expense' && replacement.category === 'savings';
        if (linked) replacement.goalId = goal.id;
        const balance = Math.round(goal.current_amount*100) - Math.round(previous.amount*100)
          + (linked ? Math.round(replacement.amount*100) : 0);
        if (balance < 0 || balance > Math.round(goal.target_amount*100)) {
          throw new Error('This change would put the goal outside its target range.');
        }
        if (goal.current_amount >= goal.target_amount || balance/100 >= goal.target_amount) {
          goal.archived = balance/100 >= goal.target_amount;
        }
        goal.current_amount = balance/100;
        saveBatch({
          [`breadbuddy_goals_${userId}`]:JSON.stringify(goals),
          [`breadbuddy_transactions_${userId}`]:JSON.stringify(rows),
        });
        return rows;
      }
    }
    this.saveTransactions(userId,rows);
    return rows;
  },

  getCategories(userId: number): CategoryInfo[] {
    return financeRepository.getCategories(userId);
  },

  saveCategories(userId: number, list: CategoryInfo[]): void {
    financeRepository.saveCategories(userId, list);
  },

  getCategoryEmoji(categoryValue: string, userId: number): string {
    const cats = this.getCategories(userId);
    const matched = cats.find((c) => c.value === categoryValue);
    return matched ? matched.emoji : '✨';
  },

  getSummary(userId: number, allowance: number, currency: string): Summary {
    const list = this.getTransactions(userId);
    const cycleList = this.getTransactionsForCycle(userId);

    const expenses = cycleList.filter((t) => t.type === 'expense');
    const incomes = cycleList.filter((t) => t.type === 'income');
    
    const spent = expenses.reduce((acc, t) => acc + Math.round(t.amount * 100), 0);

    const parentIncome = incomes
      .filter((t) => t.category === 'parents')
      .reduce((acc, t) => acc + Math.round(t.amount * 100), 0);
    const otherIncome = incomes
      .filter((t) => t.category !== 'parents')
      .reduce((acc, t) => acc + Math.round(t.amount * 100), 0);

    const anchor = localStorage.getItem(`breadbuddy_cycle_start_${userId}`) || '';
    const offset = Number(localStorage.getItem(`bb_opening_delta_${userId}_${anchor}`)) || 0;
    const effectiveAllowance = Math.round(allowance * 100) + offset + parentIncome;

    const remaining = effectiveAllowance + otherIncome - spent;

    // Group expenses by category
    const byCategoryMap: Record<string, { total: number; count: number; emoji: string }> = Object.create(null);
    expenses.forEach((e) => {
      const catVal = e.category;
      const emoji = e.emoji || this.getCategoryEmoji(catVal, userId);
      if (!byCategoryMap[catVal]) {
        byCategoryMap[catVal] = { total: 0, count: 0, emoji };
      }
      byCategoryMap[catVal].total += Math.round(e.amount * 100);
      byCategoryMap[catVal].count += 1;
    });

    const byCategory = Object.entries(byCategoryMap).map(([category, info]) => {
      const catInfo = DEFAULT_CATEGORIES.find((c) => c.value === category);
      const label = catInfo ? catInfo.label : category;
      return {
        category: label,
        total: info.total / 100,
        count: info.count,
        emoji: info.emoji
      };
    });

    const recent: Expense[] = [...list]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 10)
      .map((t) => ({
        id: t.id,
        amount: t.amount,
        category: t.category,
        note: t.title + (t.description ? ` • ${t.description}` : ''),
        emoji: t.emoji,
        created_at: t.created_at,
        type: t.type,
      }));

    // Group daily burn
    const dailyBurnMap: Record<string, number> = {};
    expenses.forEach((e) => {
      const date = e.date;
      dailyBurnMap[date] = (dailyBurnMap[date] || 0) + Math.round(e.amount * 100);
    });
    const dailyBurn = Object.entries(dailyBurnMap).map(([day, total]) => ({
      day,
      total: total / 100
    }));

    return {
      month: new Date().toLocaleString('default', { month: 'long' }),
      currency,
      allowance: effectiveAllowance / 100, // reflects base + parent top-ups
      spent: spent / 100,
      remaining: remaining / 100,
      byCategory,
      dailyBurn,
      recent
    };
  }
};
