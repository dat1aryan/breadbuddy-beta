import { achievementEngine } from '../lib/achievementEngine';
import { saveBatch } from '../repositories/sync';
import { getTodayDateString } from '../utils/dateUtils';
import { ProgressionEvent, ProgressionResult, ProgressionState } from '../types/progression';
import { progressionRepository, ProgressionRepository } from '../repositories/progressionRepository';
import { streakEngine, StreakEngine } from './streakEngine';
import { xpEngine, XPEngine } from './xpEngine';
import { XP_REWARDS } from '../configs/progressionConfig';

export class ProgressionEngine {
  constructor(
    private repository: ProgressionRepository = progressionRepository,
    private streakEng: StreakEngine = streakEngine,
    private xpEng: XPEngine = xpEngine,
  ) {}

  getFullState(userId: number): ProgressionState {
    return this.repository.getFullState(userId);
  }

  recordTransaction(
    userId: number,
    entry: { type: 'income' | 'expense'; goalId?: number },
    mode: 'add' | 'edit' | 'duplicate',
  ) {
    return this.record(
      userId,
      mode === 'add' && entry.type === 'expense' && entry.goalId == null ? 'log_expense' : undefined,
    );
  }

  // Rewards are secondary to an already committed financial operation.
  record(userId: number, type?: ProgressionEvent['type']) {
    try {
      if (type) return this.processEvent({ userId, type, timestamp: new Date().toISOString() });
      achievementEngine.checkAndUnlock(userId);
    } catch (error) {
      console.warn('Could not update rewards', error);
    }
  }

  processEvent(event: ProgressionEvent): ProgressionResult {
    const { userId, type } = event;

    const today = getTodayDateString();
    const streak = this.streakEng.previewAction(userId);
    const { streakState, milestoneUnlocked, streakUpdated } = streak;
    const dailyRewardDateKey =
      type === 'daily_login' ? 'lastLoginDate' : type === 'chat_with_bro' ? 'lastChatRewardDate' : null;
    if (dailyRewardDateKey) {
      const lastRewardDate = streakState[dailyRewardDateKey];
      if (lastRewardDate && lastRewardDate >= today) {
        const state = this.getFullState(userId);
        return {
          xpGained: 0,
          xpState: state.xp,
          levelState: state.level,
          levelUp: false,
          oldLevel: state.level.level,
          newLevel: state.level.level,
          streakUpdated: false,
          streakState: state.streak,
          milestoneUnlocked: null,
        };
      }
      streakState[dailyRewardDateKey] = today;
    }
    const bonus =
      milestoneUnlocked === 7 ? XP_REWARDS.streak_7 : milestoneUnlocked === 30 ? XP_REWARDS.streak_30 : 0;
    // The daily reward marker, streak and XP must survive a failed write together.
    const xp = this.xpEng.addXP(userId, XP_REWARDS[type] + bonus, (state, level) => {
      saveBatch({
        [`breadbuddy_streak_${userId}`]: JSON.stringify(streakState),
        [`breadbuddy_xp_${userId}`]: JSON.stringify(state),
        [`breadbuddy_level_${userId}`]: String(level),
      });
    });
    const result = {
      xpGained: xp.xpGained,
      xpState: xp.newXpState,
      levelState: xp.levelState,
      levelUp: xp.levelUp,
      oldLevel: xp.oldLevel,
      newLevel: xp.newLevel,
      streakUpdated,
      streakState,
      milestoneUnlocked,
    };
    this.streakEng.notify(userId, streak);
    achievementEngine.checkAndUnlock(userId);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('progression-updated', {
          detail: { userId, result },
        }),
      );
    }

    return result;
  }
}

export const progressionEngine = new ProgressionEngine();
