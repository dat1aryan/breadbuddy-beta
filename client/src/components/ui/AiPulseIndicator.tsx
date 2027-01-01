import { Loader2 } from 'lucide-react';
import { useAmbientAI } from '../../hooks/useAmbientInsights';
import type { AmbientSlot } from '../../lib/aiClient';

import { useId, useState } from 'react';

interface AiPulseIndicatorProps {
  pulse?: boolean;
  isUpdating?: boolean;
  size?: 'xs' | 'sm' | 'md';
  tooltip?: string;
  className?: string;
}

export function AiPulseIndicator({
  pulse = true,
  isUpdating = false,
  size = 'md',
  tooltip,
  className = '',
}: AiPulseIndicatorProps) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const sizeClass =
    size === 'xs'
      ? 'h-[5px] w-[5px]'
      : size === 'sm'
        ? 'h-[6px] w-[6px]'
        : 'h-[7px] w-[7px]';
  const dotGlowClass =
    size === 'xs'
      ? 'shadow-[0_0_5px_rgba(240,62,62,0.55)]'
      : 'shadow-[0_0_8px_rgba(240,62,62,0.75)]';
  const ringBgClass = size === 'xs' ? 'bg-[#F03E3E]/60' : 'bg-[#F03E3E]/75';
  const resolvedTooltip =
    tooltip ??
    (isUpdating
      ? 'AI-generated insight · updating now'
      : 'AI-generated insight · dynamically updated');

  return (
    <span
      className={`relative inline-flex ${sizeClass} shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral/70 focus-visible:ring-offset-1 focus-visible:ring-offset-bb-bg ${className}`}
      role="status"
      aria-label={resolvedTooltip}
      aria-describedby={open ? tooltipId : undefined}
      tabIndex={0}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {(pulse || isUpdating) && (
        <span
          aria-hidden="true"
          className={`bb-ai-pulse-ring absolute inset-0 rounded-full ${ringBgClass}`}
        />
      )}
      <span
        aria-hidden="true"
        className={`relative ${sizeClass} rounded-full bg-[#F03E3E] ${dotGlowClass}`}
      />
      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-0 z-50 mb-2 whitespace-nowrap rounded-bb-xs border border-bb-border bg-bb-surface px-2 py-1 text-[10px] font-medium text-bb-text-primary shadow-lg"
        >
          {resolvedTooltip}
        </span>
      )}
    </span>
  );
}

interface LiveStatusProps {
  isUpdating?: boolean;
  pulse?: boolean;
  tooltip?: string;
  className?: string;
}

export function LiveStatus({
  isUpdating = false,
  pulse = true,
  tooltip = 'AI-generated insight · dynamically updated',
  className = '',
}: LiveStatusProps) {
  return (
    <span className={`inline-flex items-center gap-1.5 select-none ${className}`}>
      <AiPulseIndicator pulse={pulse} isUpdating={isUpdating} tooltip={tooltip} />
      <span className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#F03E3E] leading-none">
        LIVE
      </span>
    </span>
  );
}

// One placeholder per empty field. Existing copy stays mounted during revalidation.
export function InsightState({
  slot,
  compact = false,
  variant = 'default',
  className = '',
}: {
  slot: AmbientSlot;
  compact?: boolean;
  variant?: 'default' | 'dots';
  className?: string;
}) {
  const ai = useAmbientAI();
  if (!ai || ai.consentRequired || ai.ambientDisabledByUser) return null;
  const busy = ai.statusLoading || ai.pending.includes(slot);
  if (!busy && (ai.unavailableReason || ai.slots[slot]?.fallbackUsed)) {
    return <button type="button" className="text-xs text-bb-violet underline"
      onClick={() => void ai.refreshAmbient()}>Retry insight</button>;
  }
  if (!busy) return null;
  if (variant === 'dots') {
    return (
      <span
        role="status"
        aria-label="Loading insight"
        className={`inline-flex items-center gap-1 ${className}`}
      >
        <span aria-hidden="true" className="bb-ai-typing-dot h-[4px] w-[4px] rounded-full bg-white/55" />
        <span aria-hidden="true" className="bb-ai-typing-dot bb-ai-typing-dot-2 h-[4px] w-[4px] rounded-full bg-white/55" />
        <span aria-hidden="true" className="bb-ai-typing-dot bb-ai-typing-dot-3 h-[4px] w-[4px] rounded-full bg-white/55" />
      </span>
    );
  }
  return compact || ai.statusLoading
    ? <span role="status" aria-label="Loading insight" className="block h-4 max-w-48 w-full rounded animate-pulse bg-white/10" />
    : <span role="status" className="inline-flex items-center gap-2 text-xs text-bb-text-muted font-mono">
        <Loader2 size={14} className="animate-spin text-bb-violet" /> Generating live insights…
      </span>;
}
