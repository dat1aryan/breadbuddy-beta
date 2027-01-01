import { InsightState, AiPulseIndicator } from '../../../components/ui/AiPulseIndicator';
import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Sparkles, Trophy, Sun, CloudSun, CloudRain, CloudLightning, ArrowRight, Wallet, Plus, Target, Flame } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';
import { streakEngine } from '../../../engines/streakEngine';
import { savingsEngine } from '../../../lib/savingsEngine';
import { xpEngine } from '../../../engines/xpEngine';
import { financeEngine } from '../../../lib/financeEngine';
import { subscriptionEngine, getDaysUntilDue } from '../../../lib/subscriptionEngine';
import { profileEngine } from '../../../lib/profileEngine';
import { getUser } from '../../../lib/auth';
import { dailyBudget, isBirthdayToday } from '../../../utils/dateUtils';
import { extractDailyBriefSlot, useAmbientInsights } from '../../../hooks/useAmbientInsights';

export interface DailyBreadModalProps {
  userId: number;
  currency: string;
  remainingCash: number;
  /** Callback to tell App that Daily Bread has now been shown. */
  onDailyBreadShown: () => void;
  onAddTransaction: () => void;
  onOpenGoals: () => void;
  onEditAllowance: () => void;
}

export function DailyWelcomeModal({
  userId,
  currency,
  remainingCash,
  onDailyBreadShown,
  onAddTransaction,
  onOpenGoals,
  onEditAllowance
}: DailyBreadModalProps) {
  const user = getUser();
  const userName = user?.name || 'bestie';
  const displayName = userName.includes('@') ? userName.split('@')[0] : userName;
  const fallbackUser = user || { id: userId, email: '', name: userName, monthlyAllowance: 0, currency };

  const [isOpen, setIsOpen] = useState(() => {
    const profile = profileEngine.getProfile(userId, fallbackUser);
    if (!profile.hasSeenWelcome) return true;

    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const isShown = sessionStorage.getItem(`daily_bread_shown_${userId}_${today}`) === 'true';
    return !isShown;
  });
  const [isWelcomeMode] = useState(() => {
    const profile = profileEngine.getProfile(userId, fallbackUser);
    return !profile.hasSeenWelcome;
  });

  // Never blocks modal opening — fetches daily_brief asynchronously only in returning mode
  const ambient = useAmbientInsights(isOpen && !isWelcomeMode ? ['daily_brief'] : undefined);
  const liveBrief = extractDailyBriefSlot(ambient?.slots.daily_brief);

  useEffect(() => {
    if (isOpen) {
      const profile = profileEngine.getProfile(userId, fallbackUser);
      if (profile.hasSeenWelcome) {
        const d = new Date();
        const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        sessionStorage.setItem(`daily_bread_shown_${userId}_${today}`, 'true');
        onDailyBreadShown();
      }
    }
  }, [isOpen, userId]);

  const handleCloseWelcome = () => {
    profileEngine.saveProfileFields(userId, { hasSeenWelcome: true });
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    sessionStorage.setItem(`daily_bread_shown_${userId}_${today}`, 'true');
    onDailyBreadShown();
    setIsOpen(false);
  };

  const handleCloseBread = () => {
    setIsOpen(false);
  };

  if (!isOpen) return null;

  const profile = profileEngine.getProfile(userId, fallbackUser);

  // Fetch state data
  const streak = streakEngine.getStreak(userId);
  const list = financeEngine.getTransactionsForCycle(userId);
  const goals = savingsEngine.getGoals(userId).filter((g) => !g.archived);
  const subs = subscriptionEngine.getSubscriptions(userId).filter((s) => s.status === 'active');
  const xpState = xpEngine.getXPState(userId);

  // Time & Date details
  const now = new Date();
  const hour = now.getHours();

  const isMorning = hour >= 5 && hour < 12;
  const isAfternoon = hour >= 12 && hour < 17;
  const isEvening = hour >= 17 && hour < 21;

  let timeGreeting = '';
  if (isMorning) timeGreeting = 'Good Morning';
  else if (isAfternoon) timeGreeting = 'Good Afternoon';
  else if (isEvening) timeGreeting = 'Good Evening';
  else timeGreeting = 'Good Night';

  let heroGreeting = timeGreeting;
  const isBirthday = isBirthdayToday(profile.birthday);
  if (isBirthday) {
    heroGreeting = "🎂 Happy Birthday! 🎉";
  }
  const selectedTagline = isBirthday
    ? "IT'S YOUR SPECIAL DAY — TAKE A MOMENT TO CELEBRATE! 🍰"
    : liveBrief?.tagline ?? '';

  let activeGoal = null;
  if (goals.length > 0) {
    activeGoal = goals.reduce((acc, current) => {
      const safeAccTarget = Math.max(acc.target_amount || 1, 1);
      const safeCurrTarget = Math.max(current.target_amount || 1, 1);
      return (current.current_amount / safeAccTarget) < (acc.current_amount / safeCurrTarget) ? current : acc;
    });
  }

  const safeSpend = ambient?.status?.metrics?.safeSpend ?? dailyBudget(userId, remainingCash).safeSpendAmount;

  const expenses = list.filter((t) => t.type === 'expense');
  const totalSpent = expenses.reduce((acc, t) => acc + t.amount, 0);
  const allowance = financeEngine.getSummary(userId, user?.monthlyAllowance || 0, currency).allowance;

  let weatherForecast: { icon: typeof Sun; title: string; desc: string; color: string } | null = null;
  if (allowance > 0 && list.length > 0) {
    const pctSpent = (totalSpent / allowance) * 100;
    if (pctSpent <= 50) {
      weatherForecast = {
        icon: Sun,
        title: "☀️ Sunny",
        desc: liveBrief?.forecastDesc ?? '',
        color: "text-amber-400 border-amber-500/20 bg-amber-500/10"
      };
    } else if (pctSpent <= 80) {
      weatherForecast = {
        icon: CloudSun,
        title: "⛅ Partly Cloudy",
        desc: liveBrief?.forecastDesc ?? '',
        color: "text-sky-400 border-sky-500/20 bg-sky-500/10"
      };
    } else if (pctSpent <= 100) {
      weatherForecast = {
        icon: CloudRain,
        title: "🌧️ Rain Ahead",
        desc: liveBrief?.forecastDesc ?? '',
        color: "text-orange-400 border-orange-500/20 bg-orange-500/10"
      };
    } else {
      weatherForecast = {
        icon: CloudLightning,
        title: "⛈️ Storm Warning",
        desc: liveBrief?.forecastDesc ?? '',
        color: "text-rose-400 border-rose-500/20 bg-rose-500/10"
      };
    }
  }


  const selectedSignOff = liveBrief?.signOff || '— AI Bro 🍞';
  const completedGoals = goals.filter((g) => g.current_amount >= g.target_amount);

  return (
    <Modal
      isOpen={isOpen}
      onClose={isWelcomeMode ? handleCloseWelcome : handleCloseBread}
      rawLayout
      className="!p-0 flex flex-col"
      style={{ maxHeight: 'min(85vh, 640px)' } as React.CSSProperties}
    >
      {isWelcomeMode ? (
        <>
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
            className="shrink-0 px-12 sm:px-6 pt-7 pb-6 text-center space-y-1.5 border-b border-white/[0.06]"
          >
            <h1 className="text-lg sm:text-xl font-black text-white tracking-tight leading-snug">
              Welcome to BreadBuddy
            </h1>
            <h2 className="text-2xl sm:text-3xl font-black text-bb-lime tracking-tight leading-snug uppercase [text-shadow:2px_2px_0px_#000] select-none break-words px-2">
              {displayName}
            </h2>
          </motion.div>

          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3, delay: 0.1 }}
            className="flex-1 min-h-0 overflow-y-auto px-6 py-6 space-y-4"
            style={{
              scrollbarWidth: 'thin',
              scrollbarColor: 'rgba(255,255,255,0.1) transparent',
              maskImage: 'linear-gradient(to bottom, transparent 0%, black 6%, black 94%, transparent 100%)',
              WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 6%, black 94%, transparent 100%)',
            } as React.CSSProperties}
          >
            <button
              onClick={() => { handleCloseWelcome(); onEditAllowance(); }}
              className="w-full flex items-center gap-4 p-4 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border hover:border-bb-lime transition-all text-left outline-none group cursor-pointer"
            >
              <div className="w-10 h-10 shrink-0 rounded-bb-xs bg-bb-bg border-2 border-bb-border flex items-center justify-center text-bb-lime group-hover:bg-bb-lime group-hover:text-bb-lime-fg transition-colors">
                <Wallet size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] text-bb-text-muted font-mono font-black uppercase tracking-wider">Monthly Allowance</p>
                <p className="text-sm font-bold text-white/95 mt-0.5">Define your budget</p>
              </div>
              <ArrowRight size={16} className="text-bb-text-muted group-hover:translate-x-0.5 transition-transform" />
            </button>

            <button
              onClick={() => { handleCloseWelcome(); onAddTransaction(); }}
              className="w-full flex items-center gap-4 p-4 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border hover:border-bb-violet transition-all text-left outline-none group cursor-pointer"
            >
              <div className="w-10 h-10 shrink-0 rounded-bb-xs bg-bb-bg border-2 border-bb-border flex items-center justify-center text-bb-violet group-hover:bg-bb-violet group-hover:text-bb-violet-fg transition-colors">
                <Plus size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] text-bb-text-muted font-mono font-black uppercase tracking-wider">Transactions</p>
                <p className="text-sm font-bold text-white/95 mt-0.5">Log a spend</p>
              </div>
              <ArrowRight size={16} className="text-bb-text-muted group-hover:translate-x-0.5 transition-transform" />
            </button>

            <button
              onClick={() => { handleCloseWelcome(); onOpenGoals(); }}
              className="w-full flex items-center gap-4 p-4 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border hover:border-bb-coral transition-all text-left outline-none group cursor-pointer"
            >
              <div className="w-10 h-10 shrink-0 rounded-bb-xs bg-bb-bg border-2 border-bb-border flex items-center justify-center text-bb-coral group-hover:bg-bb-coral group-hover:text-bb-coral-fg transition-colors">
                <Target size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] text-bb-text-muted font-mono font-black uppercase tracking-wider">Savings Goal</p>
                <p className="text-sm font-bold text-white/95 mt-0.5">Target your dreams</p>
              </div>
              <ArrowRight size={16} className="text-bb-text-muted group-hover:translate-x-0.5 transition-transform" />
            </button>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.2 }}
            className="shrink-0 px-6 pb-6 pt-4 border-t border-white/[0.06]"
          >
            <Button
              variant="primary"
              className="w-full text-sm font-black uppercase tracking-wider"
              onClick={handleCloseWelcome}
            >
              Start my journey
            </Button>
          </motion.div>
        </>
      ) : (
        <>
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
            className="shrink-0 px-12 sm:px-6 pt-6 pb-5 text-center space-y-2 border-b border-white/[0.06]"
          >
            <h1 className="text-lg sm:text-xl font-black text-white tracking-tight leading-snug">
              {heroGreeting.replace(/[\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDC00-\uDFFF]/g, '').trim()}
            </h1>
            <h2 className="text-2xl sm:text-3xl font-black text-bb-lime tracking-tight leading-snug uppercase [text-shadow:2px_2px_0px_#000] mt-2.5 select-none break-words px-2">
              {displayName}
            </h2>
            <div className="min-h-[16px] text-[10px] font-mono font-black uppercase tracking-widest text-bb-violet mt-3 flex items-center justify-center break-words text-center leading-relaxed px-2">
              {selectedTagline || <InsightState slot="daily_brief" variant="dots" compact />}
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3, delay: 0.1 }}
            className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-3"
            style={{
              scrollbarWidth: 'thin',
              scrollbarColor: 'rgba(255,255,255,0.1) transparent',
              maskImage: 'linear-gradient(to bottom, transparent 0%, black 6%, black 94%, transparent 100%)',
              WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 6%, black 94%, transparent 100%)',
            } as React.CSSProperties}
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex flex-col items-center justify-center text-center">
                <div className="w-8 h-8 rounded-bb-xs bg-bb-coral/10 border border-bb-coral/30 flex items-center justify-center text-bb-coral shrink-0 mb-1.5">
                  <Flame size={15} />
                </div>
                <p className="text-[9px] text-bb-text-muted font-black uppercase tracking-wider font-mono">Streak</p>
                <p className="text-sm font-black text-white mt-0.5">
                  {streak.currentStreak > 0 ? `${streak.currentStreak} Day${streak.currentStreak > 1 ? 's' : ''}` : 'Day 1'}
                </p>
              </div>

              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex flex-col items-center justify-center text-center">
                <div className="w-8 h-8 rounded-bb-xs bg-bb-violet/10 border border-bb-violet/30 flex items-center justify-center text-bb-violet shrink-0 mb-1.5">
                  <Trophy size={15} />
                </div>
                <p className="text-[9px] text-bb-text-muted font-black uppercase tracking-wider font-mono">{xpState.label}</p>
                <p className="text-sm font-black text-white mt-0.5">Level {xpState.level}</p>
              </div>
            </div>

            {allowance > 0 && (
              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex items-center justify-between">
                <div>
                  <p className="text-[9px] text-bb-text-muted font-black uppercase tracking-wider font-mono">Today&apos;s Safe Spend</p>
                  <p className="text-xs font-semibold text-white/70 mt-1">
                    Spend comfortably up to{' '}
                    <span className="text-sm font-black text-bb-lime font-mono">
                      {currency}{safeSpend.toLocaleString('en-IN')}
                    </span>{' '}
                    today
                  </p>
                </div>
              </div>
            )}

            {weatherForecast && (
              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex items-center gap-3">
                <div className={`w-8 h-8 rounded-bb-xs bg-white/[0.03] border border-white/10 flex items-center justify-center shrink-0 ${weatherForecast.color.split(' ')[2] || 'text-white'}`}>
                  <weatherForecast.icon size={16} />
                </div>
                <div className="min-w-0">
                  <p className="text-[9px] font-black uppercase tracking-wider font-mono text-bb-text-muted">Financial Forecast</p>
                  <p className="text-xs font-bold text-white/90 mt-0.5 break-words leading-relaxed">
                    {weatherForecast.title}{weatherForecast.desc && ' — ' + weatherForecast.desc}
                  </p>
                </div>
              </div>
            )}

            {activeGoal && (
              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border space-y-2.5">
                <div className="flex justify-between items-center text-xs font-bold select-none">
                  <span className="flex items-center gap-1.5 capitalize text-white/90">
                    <span>{activeGoal.emoji}</span>
                    <span>{activeGoal.title}</span>
                  </span>
                  <span className="text-bb-text-muted font-mono">
                    {Math.min(100, Math.round((activeGoal.current_amount / Math.max(activeGoal.target_amount || 1, 1)) * 100))}%
                  </span>
                </div>
                <div className="w-full bg-bb-border h-1.5 rounded-bb-xs overflow-hidden border border-bb-border">
                  <div
                    className="h-full bg-bb-violet transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.round((activeGoal.current_amount / Math.max(activeGoal.target_amount || 1, 1)) * 100))}%` }}
                  />
                </div>
              </div>
            )}

            {subs.length > 0 && (() => {
              const nearest = subs
                .map((s) => ({ sub: s, daysLeft: getDaysUntilDue(s) }))
                .sort((a, b) => a.daysLeft - b.daysLeft)[0];

              if (!nearest) return null;

              const freqLabel = nearest.sub.frequency === 'custom'
                ? `${nearest.sub.interval} ${nearest.sub.intervalType}`
                : nearest.sub.frequency.replace(/_/g, ' ');

              return (
                <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm p-1.5 bg-white/5 rounded-bb-xs border border-white/10">{nearest.sub.emoji}</span>
                    <div>
                      <p className="text-[9px] text-bb-text-muted font-black uppercase tracking-wider font-mono">Upcoming Renewal</p>
                      <p className="text-xs font-bold text-white/90 mt-0.5">{nearest.sub.name}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-black text-bb-coral font-mono">{currency}{nearest.sub.amount || nearest.sub.cost}</p>
                    <p className="text-[8px] text-bb-text-muted mt-0.5 capitalize">
                      {nearest.daysLeft === 0 ? 'Renews today!' : `In ${nearest.daysLeft} day${nearest.daysLeft === 1 ? '' : 's'} (${freqLabel})`}
                    </p>
                  </div>
                </div>
              );
            })()}

            {completedGoals.length > 0 && (
              <div className="p-3.5 rounded-bb-sm bg-white/[0.02] border-2 border-bb-border flex items-center gap-3">
                <div className="w-8 h-8 rounded-bb-xs bg-bb-lime/10 border border-bb-lime/30 flex items-center justify-center text-bb-lime shrink-0">
                  <Trophy size={16} />
                </div>
                <div>
                  <p className="text-[9px] text-bb-text-muted font-black uppercase tracking-wider font-mono">Milestone Unlocked</p>
                  <p className="text-xs font-bold text-white mt-0.5">
                    Saved up completely for {completedGoals[0].title}! 🏆
                  </p>
                </div>
              </div>
            )}

            {/* AI Bro Daily Brief Reflection */}
            <div className="p-3.5 rounded-bb-sm bg-white/[0.01] border-2 border-bb-border border-l-4 border-l-bb-violet flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[9px] leading-none font-mono text-white/40 uppercase font-bold select-none">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles size={10} className="text-bb-violet shrink-0" />
                  <span>AI Bro</span>
                  {liveBrief?.reflection && (
                    <AiPulseIndicator size="xs" isUpdating={Boolean(ambient?.loadingSlots)} />
                  )}
                </span>
              </div>
              <div className={ambient?.consentRequired || ambient?.ambientDisabledByUser ? '' : 'min-h-[3.25rem] flex flex-col justify-between gap-1.5'}>
                {liveBrief?.reflection ? (
                  <>
                    <p className="text-xs font-bold text-white/90 leading-relaxed break-words">
                      &ldquo;{liveBrief.reflection}&rdquo;
                    </p>
                    <p className="text-[8px] font-mono text-white/40 text-right font-semibold select-none">
                      {selectedSignOff}
                    </p>
                  </>
                ) : (
                  <div className="min-h-[1.25rem] flex items-center">
                    <InsightState slot="daily_brief" variant="dots" />
                  </div>
                )}
              </div>
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.2 }}
            className="shrink-0 px-6 pb-6 pt-4 border-t border-white/[0.06]"
          >
            <Button
              variant="primary"
              className="w-full text-sm font-black uppercase tracking-wider"
              onClick={handleCloseBread}
            >
              Continue
            </Button>
          </motion.div>
        </>
      )}
    </Modal>
  );
}

export const DailyBreadModal = DailyWelcomeModal;
