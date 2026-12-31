import { BookOpen, WifiOff, Loader2 } from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { LiveStatus } from '../../../components/ui/AiPulseIndicator';
import { EmptyState } from '../../../components/feedback/EmptyState';
import { financeEngine } from '../../../lib/financeEngine';
import { extractMoneyStorySlot, useAmbientInsights } from '../../../hooks/useAmbientInsights';

interface MoneyStoryProps {
  userId: number;
  allowance: number;
}

export function MoneyStory({ userId, allowance }: MoneyStoryProps) {
  const ambient = useAmbientInsights(['money_story']);
  const liveStoryPoints = extractMoneyStorySlot(ambient?.slots.money_story);
  const transactions = financeEngine.getTransactionsForCycle(userId);
  const isOffline = Boolean(
    ambient && !ambient.statusLoading && (!ambient.status || !ambient.status.configured || !ambient.status.enabled)
  );

  if (transactions.length === 0) {
    return (
      <Card accent="violet" glassy className="p-5 flex flex-col justify-between h-full">
        <div>
          <div className="flex justify-between items-center mb-4 select-none">
            <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
              <BookOpen className="text-bb-lime" size={14} />
              Money Story
            </h3>
            <span className="text-label text-bb-violet font-mono uppercase tracking-wider font-bold">Summary</span>
          </div>
          <EmptyState
            accent="violet"
            title="No story yet bestie"
            description="Your Money Story will begin after you log a few transactions."
            icon={<BookOpen size={32} className="text-bb-lime" />}
          />
        </div>
      </Card>
    );
  }

  const expenses = transactions.filter((t) => t.type === 'expense');
  const totalSpent = expenses.reduce((acc, t) => acc + t.amount, 0);
  const spentPercent = allowance > 0 ? Math.round((totalSpent / allowance) * 100) : 0;

  return (
    <Card accent="violet" glassy className="p-5 flex flex-col justify-between h-full">
      <div>
        <div className="flex justify-between items-center mb-4 select-none gap-2">
          <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
            <BookOpen className="text-bb-lime" size={14} />
            Money Story
          </h3>
          {liveStoryPoints ? (
            <LiveStatus isUpdating={Boolean(ambient?.loadingSlots)} />
          ) : ambient?.consentRequired ? (
            <Badge variant="violet" size="sm">Opt-In</Badge>
          ) : isOffline ? (
            <Badge variant="coral" size="sm">Offline</Badge>
          ) : (
            <span className="text-label text-bb-violet font-mono uppercase tracking-wider font-bold">Summary</span>
          )}
        </div>

        {liveStoryPoints && liveStoryPoints.length > 0 ? (
          <div className="space-y-3">
            {liveStoryPoints.slice(0, 3).map((pt, idx) => (
              <div key={idx} className="flex items-start gap-3 p-3 rounded-bb-sm bg-bb-bg border-2 border-bb-border">
                <span className="text-xl select-none flex-shrink-0">{pt.emoji}</span>
                <p className="text-xs text-bb-text-secondary leading-relaxed font-sans font-medium">
                  {pt.text}
                </p>
              </div>
            ))}
          </div>
        ) : ambient?.consentRequired ? (
          <div className="p-4 rounded-bb-sm bg-bb-bg border-2 border-bb-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-bold text-bb-text-primary">
                Personalized AI Money Story is paused
              </p>
              <p className="text-xs text-bb-text-secondary leading-relaxed">
                {transactions.length} transactions logged this cycle ({spentPercent}% of allowance used). Enable AI Bro to generate your custom narrative.
              </p>
            </div>
            <Button size="sm" variant="primary" onClick={() => ambient.openConsentModal()} className="shrink-0 self-start sm:self-center">
              Enable AI Bro
            </Button>
          </div>
        ) : isOffline ? (
          <div className="p-4 rounded-bb-sm bg-bb-bg border-2 border-bb-border space-y-2">
            <p className="text-xs font-bold text-bb-coral flex items-center gap-1.5">
              <WifiOff size={13} /> AI Bro is offline right now
            </p>
            <p className="text-xs text-bb-text-secondary leading-relaxed">
              AI Bro is temporarily unavailable right now. Meanwhile, your cycle has {transactions.length} logged transactions ({spentPercent}% of allowance used).
            </p>
          </div>
        ) : ambient?.ambientDisabledByUser ? (
          <div className="p-4 rounded-bb-sm bg-bb-bg border-2 border-bb-border text-xs text-bb-text-muted font-semibold">
            Ambient insights are disabled in Settings &rarr; AI Bro &amp; Privacy. ({transactions.length} transactions logged this cycle.)
          </div>
        ) : (
          <div className="py-8 flex items-center justify-center gap-2 text-xs font-mono text-bb-text-muted">
            <Loader2 size={14} className="animate-spin text-bb-violet" />
            <span>Writing your Money Story…</span>
          </div>
        )}
      </div>
    </Card>
  );
}
