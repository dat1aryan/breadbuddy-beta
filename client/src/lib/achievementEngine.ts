import { firstSavingsTarget } from '../configs/savingsTargets';
import { getUser } from './auth';
import { financeEngine } from './financeEngine';
import { savingsEngine } from './savingsEngine';
import { streakEngine } from '../engines/streakEngine';
import { gamificationRepository } from '../repositories/gamificationRepository';
import { notificationEngine } from './notificationEngine';

export interface Achievement {
  id: string;
  title: string;
  description: string;
  emoji: string;
  unlocked: boolean;
  unlockedAt: string | null;
  progress: number;
  target: number;
}

export const achievementEngine = {
  getAchievements(userId: number): Achievement[] {
    const saved = gamificationRepository.getAchievements(userId);
    const currency = getUser()?.currency || '₹';
    const target = firstSavingsTarget(currency);
    const amount = currency + target.toLocaleString('en-US');
    const defaultAchievements: Achievement[] = [
      {
        id: 'first_expense',
        title: 'First Expense 🥖',
        description: 'Record your first expense.',
        emoji: '🥖',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target: 1,
      },
      {
        id: 'streak_7',
        title: '7 Day Streak 🔥',
        description: 'Stay active for seven consecutive days.',
        emoji: '🔥',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target: 7,
      },
      {
        id: 'first_1000_saved',
        title: `First ${amount} Saved 💰`,
        description: `Reach ${amount} in accumulated savings goals.`,
        emoji: '💰',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target,
      },
      {
        id: 'goal_getter',
        title: 'Goal Getter 🎯',
        description: 'Complete your first savings goal.',
        emoji: '🎯',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target: 1,
      },
      {
        id: 'expense_explorer',
        title: 'Expense Explorer 📊',
        description: 'Record 100 expenses.',
        emoji: '📊',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target: 100,
      },
      {
        id: 'saver_30',
        title: 'Saver 🏦',
        description: 'Maintain a 30-day streak or reach 30 active days.',
        emoji: '🏦',
        unlocked: false,
        unlockedAt: null,
        progress: 0,
        target: 30,
      },
    ];

    const baseList = defaultAchievements.map((def) => {
      const earned = Array.isArray(saved) && saved.find((item) => item.id === def.id && item.unlocked);
      return earned ? { ...def, unlocked: true, unlockedAt: earned.unlockedAt, progress: def.target } : def;
    });
    // Savings transfers move money between pockets. Recurring bills are expenses.
    const expenses = financeEngine
      .getTransactions(userId)
      .filter((t) => t.type === 'expense' && t.goalId == null);
    const goals = savingsEngine.getGoals(userId);
    const streakState = streakEngine.getStreak(userId);

    return baseList.map((ach) => {
      if (ach.unlocked) return ach;
      let progress = 0;
      switch (ach.id) {
        case 'first_expense':
          progress = expenses.length;
          break;
        case 'streak_7':
          progress = streakState.longestStreak;
          break;
        case 'first_1000_saved':
          progress = goals.reduce((acc, g) => acc + Math.round(g.current_amount * 100), 0) / 100;
          break;
        case 'goal_getter':
          progress = goals.filter((g) => g.current_amount >= g.target_amount).length;
          break;
        case 'expense_explorer':
          progress = expenses.length;
          break;
        case 'saver_30':
          progress = Math.max(streakState.longestStreak, streakState.activeDays ?? 0);
          break;
      }
      return {
        ...ach,
        progress: Math.min(ach.target, progress),
      };
    });
  },

  saveAchievements(userId: number, list: Achievement[]) {
    gamificationRepository.saveAchievements(userId, list);
  },

  checkAndUnlock(userId: number): { unlockedThisTime: Achievement[] } {
    const list = this.getAchievements(userId);
    const unlockedThisTime = list.filter((ach) => !ach.unlocked && ach.progress >= ach.target);
    if (!unlockedThisTime.length) return { unlockedThisTime };
    for (const ach of unlockedThisTime) {
      ach.unlocked = true;
      ach.unlockedAt = new Date().toISOString();
    }
    this.saveAchievements(userId, list);
    for (const finalAch of unlockedThisTime) {
      notificationEngine.addNotification(userId, {
        title: `🏆 Trophy Unlocked: ${finalAch.title}`,
        message: `Congratulations! You just earned the "${finalAch.title}" trophy! ${finalAch.description}`,
        emoji: finalAch.emoji || '🏆',
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('achievement-unlocked', {
            detail: { userId, achievement: finalAch },
          }),
        );
      }
    }
    return { unlockedThisTime };
  },
};
