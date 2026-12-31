import { motion } from 'framer-motion';

interface BudgetRingProps {
  percentage: number;
  size?: number;
  strokeWidth?: number;
}

export function BudgetRing({ percentage, size = 110, strokeWidth = 10 }: BudgetRingProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  
  const cappedPercentage = Math.min(percentage, 100);
  const strokeDashoffset = circumference - (cappedPercentage / 100) * circumference;

  const isOver = percentage > 100;
  const strokeTokenClass = isOver 
    ? 'stroke-bb-coral' 
    : percentage > 85 
      ? 'stroke-bb-coral'
      : 'stroke-bb-lime';

  return (
    <div className="relative flex items-center justify-center select-none" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="transform -rotate-90">
        {/* Background track ring */}
        <circle
          className="stroke-[#d0adff]/25"
          fill="transparent"
          strokeWidth={strokeWidth}
          r={radius}
          cx={size / 2}
          cy={size / 2}
        />
        {/* Foreground animated indicator ring */}
        <motion.circle
          className={strokeTokenClass}
          transition={{ duration: 0.55, ease: 'easeOut' }}
          fill="transparent"
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset }}
          strokeLinecap="round"
          r={radius}
          cx={size / 2}
          cy={size / 2}
        />
      </svg>

      {/* Inside Text Label */}
      <div className="absolute flex flex-col items-center justify-center text-center">
        <span className={`text-base font-mono font-black ${
          isOver ? 'text-[#ff8c80]' : 'text-bb-lime'
        }`}>
          {percentage.toFixed(0)}%
        </span>
        <span className="text-[10px] font-semibold text-white/80">
          {isOver ? 'over limit' : 'spent'}
        </span>
      </div>
    </div>
  );
}
