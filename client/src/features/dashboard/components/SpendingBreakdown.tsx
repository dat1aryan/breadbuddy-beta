import { useId, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { financeEngine } from '../../../lib/financeEngine';
import { getTodayDateString } from '../../../utils/dateUtils';
import { formatCurrency } from '../../../utils/currencyUtils';

const PERIODS = [7, 30] as const;

export function SpendingBreakdown({ userId, currency }: { userId: number; currency: string }) {
  const [period, setPeriod] = useState<7 | 30>(7);
  const groupId = useId();
  const reducedMotion = useReducedMotion();
  const fillId = groupId.replace(/:/g, '') + '-spending';
  const today = new Date();
  const dateAtOffset = (offset: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() + offset);
    return getTodayDateString(date);
  };
  const end = dateAtOffset(1);
  const start = dateAtOffset(1 - period);
  const previousStart = dateAtOffset(1 - period * 2);

  const daily = new Map<string, number>();
  let previous = 0;
  let total = 0;
  for (const entry of financeEngine.getTransactions(userId)) {
    if (entry.type !== 'expense' || entry.date < previousStart || entry.date >= end) continue;
    const cents = Math.round(entry.amount * 100);
    daily.set(entry.date, (daily.get(entry.date) ?? 0) + cents);
    if (entry.date < start) {
      previous += cents;
    } else {
      total += cents;
    }
  }

  const amount = (cents: number) => formatCurrency(cents / 100, currency, false);

  let runningTotal = 0;
  let previousRunningTotal = 0;
  const timeline = Array.from({ length: period }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() + 1 - period + index);
    const spent = daily.get(getTodayDateString(date)) ?? 0;
    runningTotal += spent;
    previousRunningTotal += daily.get(dateAtOffset(1 - period * 2 + index)) ?? 0;
    return {
      date: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      spent,
      runningTotal,
      previousRunningTotal,
    };
  });

  return (
    <section aria-labelledby={groupId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id={groupId} className="text-xs font-semibold text-white/70">Spending</h3>
          <p className="mt-1 text-xl font-black tabular-nums text-white sm:text-2xl">{amount(total)}</p>
        </div>
        <div role="group" aria-label="Spending period" className="flex gap-1 rounded-xl border border-white/10 bg-black/20 p-1">
          {PERIODS.map(days => (
            <button key={days} type="button" aria-pressed={period === days} onClick={() => setPeriod(days)}
              className="relative isolate rounded-lg px-3 py-2 text-xs font-bold text-white/70 hover:text-white aria-pressed:text-white">
              {period === days && (
                <motion.span layoutId={groupId} className="absolute inset-0 -z-10 rounded-lg bg-bb-violet/25"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }} />
              )}
              {days} days
            </button>
          ))}
        </div>
      </div>

      {(total > 0 || previous > 0) && (
        <div className="mt-2">
          <div className="h-24 min-w-0 overflow-hidden sm:h-28">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart key={period} data={timeline} margin={{ top: 6, right: 14, bottom: 0, left: 14 }} accessibilityLayer>
                <defs>
                  <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#b9ed57" stopOpacity={0.38} />
                    <stop offset="100%" stopColor="#b9ed57" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={28} tick={{ fill: '#d0c8d9', fontSize: 11 }} />
                <Tooltip
                  cursor={{ stroke: '#c6a4fd', strokeDasharray: '4 4' }}
                  content={({ active, payload }) => {
                    const point = payload?.[0]?.payload as (typeof timeline)[number] | undefined;
                    if (!active || !point) return null;
                    return (
                      <div className="space-y-1 rounded-xl border border-white/15 bg-[#1a1723] px-3 py-2 text-xs text-white shadow-lg">
                        <p className="font-bold">{point.date}</p>
                        <p className="text-[#ff8176]">{amount(point.spent)} spent that day</p>
                      </div>
                    );
                  }}
                />
                <Area type="monotone" dataKey="previousRunningTotal" stroke="#bc8aff" strokeDasharray="3 5" strokeOpacity={0.7}
                  strokeWidth={2} fill="none" isAnimationActive={!reducedMotion} animationDuration={550} />
                <Area type="monotone" dataKey="runningTotal" stroke="#b9ed57" strokeWidth={2.5} fill={`url(#${fillId})`}
                  style={{ filter: 'drop-shadow(0 0 5px #b9ed5759)' }}
                  dot={({ cx, cy, payload }: { cx?: number; cy?: number; payload?: (typeof timeline)[number] }) =>
                    cx !== undefined && cy !== undefined && payload && payload.spent > 0 ? (
                      <circle key={payload.date} cx={cx} cy={cy} r={3} fill="#f4ffdc" stroke="#b9ed57" strokeWidth={1.5} />
                    ) : <g />
                  }
                  activeDot={{ r: 5, fill: '#b9ed57', stroke: '#171420', strokeWidth: 2 }}
                  isAnimationActive={!reducedMotion} animationDuration={550} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {total === 0 && previous === 0 && (
        <p className="mt-3 text-xs text-white/65">No expenses recorded in either period.</p>
      )}
    </section>
  );
}
