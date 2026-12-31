import { STREAK_TIERS } from '../../configs/progressionConfig';
import { Flame } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { useStreakState } from '../../hooks/useStreakState';
import { useProgressionState } from '../../hooks/useProgressionState';
import { Card } from './Card';

const XP_SEGMENTS = 20;

interface JourneyProgressionBarProps {
  userId: number;
  className?: string;
}

export function JourneyProgressionBar({ userId, className = '' }: JourneyProgressionBarProps) {
  const { streakState } = useStreakState(userId);
  const { level, currentLevelXp, xpNeededForNext, progressPercentage, title } = useProgressionState(userId);

  const reducedMotion = useReducedMotion();
  const days = streakState.currentStreak;
  const streakTier = [...STREAK_TIERS].reverse().find(tier => days >= tier.target);
  const [, titleText, titleEmoji] = title.match(/^(.*?)\s+(\p{Extended_Pictographic}\uFE0F?)$/u) ?? ['', title, ''];
  const progress = Math.min(100, Math.max(0,
    xpNeededForNext > 0 ? (currentLevelXp / xpNeededForNext) * 100 : progressPercentage,
  ));

  return (
    <Card
      className={`journey-panel grid gap-3 rounded-2xl px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-4 ${className}`}
    >
      <div className="flex items-center gap-2 border-b border-white/10 pb-2.5 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-4">
        {streakTier ? (
          <span className="shrink-0 text-lg" aria-hidden="true">{streakTier.emoji}</span>
        ) : (
          <Flame size={21} strokeWidth={1.75} className="journey-flame shrink-0 text-bb-coral" aria-hidden="true" />
        )}
        <div>
          <p className="text-[11px] font-medium text-white/65">{streakTier?.title ?? 'Streak'}</p>
          <p className="whitespace-nowrap text-sm font-bold tabular-nums text-white">
            {days} {days === 1 ? 'day' : 'days'}
          </p>
        </div>
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="shrink-0 border-r border-white/15 pr-2 text-xs font-semibold tabular-nums text-white/80">Lvl {level}</span>
            <span className="flex min-w-0 items-center gap-1 font-extrabold" title={title}>
              <span className="truncate text-[#c69aff]">{titleText}</span>
              {titleEmoji && <span className="shrink-0">{titleEmoji}</span>}
            </span>
          </div>
          <span className="shrink-0 text-xs font-semibold tabular-nums text-white/75">
            {currentLevelXp} / {xpNeededForNext} XP
          </span>
        </div>

        <div
          className="mt-2 grid grid-cols-[repeat(20,minmax(0,1fr))] gap-0.5 sm:gap-1"
          role="progressbar"
          aria-label={`XP towards level ${level + 1}`}
          aria-valuenow={Math.round(progress)}
          aria-valuetext={`${currentLevelXp} of ${xpNeededForNext} XP`}
          title={`${Math.max(0, xpNeededForNext - currentLevelXp)} XP to level ${level + 1}`}
        >
          {Array.from({ length: XP_SEGMENTS }, (_, index) => {
            const fill = Math.min(1, Math.max(0, (progress / 100) * XP_SEGMENTS - index));
            return (
              <span key={index} aria-hidden="true" className="h-2 overflow-hidden rounded-sm bg-[#2d243e]">
                <motion.span
                  className="journey-xp-fill block h-full w-full origin-left rounded-sm"
                  initial={false}
                  animate={{ scaleX: fill }}
                  transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 210, damping: 26 }}
                />
              </span>
            );
          })}
        </div>

      </div>
    </Card>
  );
}
