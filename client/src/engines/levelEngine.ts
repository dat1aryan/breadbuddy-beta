import { LevelState, XPState } from '../types/progression';
import { calculateXpForLevel, getLevelLabel } from '../configs/progressionConfig';

// v1.3 and older backups omitted the level. Recover it from cumulative XP.
export function restoreProgress(xp: Partial<XPState> = {}, savedLevel?: number) {
  const explicit = savedLevel ?? xp.level ?? 1;
  const total = xp.totalXp ?? explicit * (explicit - 1) * 50 + (xp.currentLevelXp ?? xp.xp ?? 0);
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(explicit) || explicit < 1)
    throw Error('Invalid XP backup');
  const level = Math.floor((1 + Math.sqrt(1 + (8 * total) / 100)) / 2);
  return { level, xp: { totalXp: total, currentLevelXp: total - 50 * level * (level - 1) } };
}

export const levelEngine = {
  calculateLevelState(level: number, xp: XPState): LevelState {
    const xpNeededForNext = calculateXpForLevel(level);
    const progressPercentage =
      xpNeededForNext > 0
        ? Math.min(100, Math.max(0, Math.round((xp.currentLevelXp / xpNeededForNext) * 100)))
        : 0;

    return {
      level,
      xpNeededForNext,
      progressPercentage,
      label: getLevelLabel(level),
    };
  },

  calculateNewLevelAfterXp(
    currentLevel: number,
    currentLevelXp: number,
    xpGained: number,
  ): { newLevel: number; newLevelXp: number; levelUp: boolean } {
    let level = currentLevel;
    let xp = currentLevelXp + xpGained;
    let levelUp = false;

    let needed = calculateXpForLevel(level);
    while (xp >= needed) {
      xp -= needed;
      level += 1;
      needed = calculateXpForLevel(level);
      levelUp = true;
    }

    return {
      newLevel: level,
      newLevelXp: xp,
      levelUp,
    };
  },
};
