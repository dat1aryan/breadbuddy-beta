import { dailyBudget } from '../../../utils/dateUtils';
import { ShieldCheck, HelpCircle } from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { StatBlock } from '../../../components/ui/StatBlock';
import { AiPulseIndicator, InsightState } from '../../../components/ui/AiPulseIndicator';
import { extractTextSlot, useAmbientInsights } from '../../../hooks/useAmbientInsights';

interface TodaySafeSpendProps {
  userId: number;
  allowance: number;
  remainingCash: number;
  currency: string;
}

export function TodaySafeSpend({ userId, allowance, remainingCash, currency }: TodaySafeSpendProps) {
  const ambient = useAmbientInsights(['safe_spend_nudge']);
  const liveNudge = extractTextSlot(ambient?.slots.safe_spend_nudge);
  const isUpdating = Boolean(ambient?.loadingSlots);

  if (allowance <= 0) {
    return (
      <Card accent="lime" glassy className="p-5 flex flex-col justify-between">
        <div className="space-y-3">
          <div className="flex justify-between items-center">
            <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono">
              Today&apos;s Safe Spend
            </h3>
            <Badge variant="neutral" size="sm">
              <HelpCircle size={10} /> Setup Required
            </Badge>
          </div>

          <div className="py-2 text-center">
            <p className="text-xs text-bb-text-secondary leading-relaxed font-sans max-w-[240px] mx-auto">
              Please configure your monthly allowance to calculate safe daily spending.
            </p>
          </div>
        </div>
      </Card>
    );
  }

  const metrics = ambient?.status?.metrics;
  const { remainingDays, safeSpendAmount } = metrics
    ? {remainingDays:metrics.days, safeSpendAmount:metrics.safeSpend}
    : dailyBudget(userId, remainingCash);

  return (
    <Card accent="lime" glassy className="p-5 flex flex-col justify-between">
      <div className="space-y-3">
        <div className="flex justify-between items-center">
          <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono">
            Today&apos;s Safe Spend
          </h3>
          <Badge variant="violet" size="sm">
            <ShieldCheck size={10} /> Safe Zone
          </Badge>
        </div>

        <StatBlock
          label="Recommended Daily Budget"
          value={`${currency}${safeSpendAmount.toLocaleString('en-IN')}`}
          sub={`${remainingDays} days remaining in current cycle.`}
          accent="lime"
          size="md"
        />

        {liveNudge ? (
          <p className="text-[11px] text-bb-text-secondary leading-relaxed font-sans flex items-start gap-2 pt-1 border-t border-white/5">
            <AiPulseIndicator isUpdating={isUpdating} className="mt-[4px]" />
            <span className="min-w-0 break-words">{liveNudge}</span>
          </p>
        ) : <InsightState slot="safe_spend_nudge" />}
      </div>
    </Card>
  );
}
