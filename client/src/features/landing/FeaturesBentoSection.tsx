import type { ReactNode } from 'react';
import {
  TrendingUp,
  MessageSquare,
  Target,
  Gamepad2,
  Flame,
  ShieldCheck,
} from 'lucide-react';
import { Card } from '../../components/ui/Card';

type Accent = 'lime' | 'violet' | 'coral';

const ICON_ACCENT_CLASSES: Record<Accent, string> = {
  lime: 'text-bb-lime group-hover:border-bb-lime',
  violet: 'text-bb-violet group-hover:border-bb-violet',
  coral: 'text-bb-coral group-hover:border-bb-coral',
};

interface FeatureItem {
  accent: Accent;
  icon: ReactNode;
  title: string;
  description: string;
}

const FEATURES: FeatureItem[] = [
  {
    accent: 'lime',
    icon: <TrendingUp size={18} />,
    title: 'Daily Safe Spend',
    description:
      'Log spends in seconds. Your daily safe limit updates live so you never go broke mid-month.',
  },
  {
    accent: 'coral',
    icon: <Flame size={18} />,
    title: 'Streaks & XP Ranks',
    description:
      'Stack daily streaks, earn XP on every smart save, and level up your rank with unlockable badges.',
  },
  {
    accent: 'lime',
    icon: <ShieldCheck size={18} />,
    title: 'Clean Excel & Sync',
    description:
      'Export styled spreadsheets in one click. Your budget stays synced across sessions automatically.',
  },
  {
    accent: 'violet',
    icon: <MessageSquare size={18} />,
    title: 'AI Bro',
    description:
      'Pick Bestie, Coach, Pro, or Calm. Get cooked for reckless spends or hyped up when you actually lock in.',
  },
  {
    accent: 'coral',
    icon: <Gamepad2 size={18} />,
    title: 'Chill Zone Arcade',
    description:
      'Budget fatigue? Take a quick reset with Flappy Bread, Doodle Studio, and fidgets between classes.',
  },
  {
    accent: 'violet',
    icon: <Target size={18} />,
    title: 'Saving Goals',
    description:
      'Fund trips, concerts, or tech step by step with quick deposits and glow milestones.',
  },
];

export function FeaturesBentoSection() {
  return (
    <section className="py-20 md:py-28 px-6 max-w-7xl mx-auto border-t border-white/5">
      <div className="text-center max-w-xl mx-auto mb-16 space-y-4">
        <h2 className="text-xs font-mono uppercase tracking-wider text-lavender font-bold">
          Why BreadBuddy
        </h2>
        <h3 className="text-3xl sm:text-4xl font-black tracking-tight text-white">
          Finances shouldn&apos;t make you yawn.
        </h3>
        <p className="text-sm sm:text-base text-white/60 font-sans leading-relaxed">
          Bank apps are boring and spreadsheets are exhausting. BreadBuddy gives you student-first features with the aesthetic glow you deserve.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {FEATURES.map((feature) => (
          <Card
            key={feature.title}
            className="group p-6 border-white/5 hover:border-white/15 dark:hover:border-white/15 transition-all duration-200 hover:-translate-y-0.5 flex flex-col gap-4"
          >
            <span
              className={`w-10 h-10 rounded-bb-sm border-3 shadow-bb bg-bb-surface border-bb-border flex items-center justify-center shrink-0 transition-all duration-150 group-hover:translate-x-[2px] group-hover:translate-y-[2px] group-hover:shadow-bb-hover ${ICON_ACCENT_CLASSES[feature.accent]}`}
              aria-hidden="true"
            >
              {feature.icon}
            </span>

            <div className="space-y-1.5">
              <h4 className="text-base font-bold tracking-tight text-white font-sans">
                {feature.title}
              </h4>
              <p className="text-sm text-white/65 leading-relaxed font-sans">
                {feature.description}
              </p>
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}
