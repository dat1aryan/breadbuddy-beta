import { useId, type ReactNode } from 'react';
import { motion } from 'framer-motion';

interface Segment<T extends string> {
  id: T;
  label: string;
  icon: ReactNode;
  activeClass: string;
}

export function SegmentedSwitch<T extends string>({ label, items, value, onChange }: {
  label: string;
  items: readonly Segment<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const selectionId = useId();

  return (
    <div role="group" aria-label={label} className="flex gap-1 rounded-2xl border border-white/10 bg-black/30 p-1">
      {items.map(item => {
        const selected = item.id === value;
        return (
          <button key={item.id} type="button" onClick={() => onChange(item.id)} aria-pressed={selected}
            className={`relative isolate flex flex-auto items-center justify-center gap-1.5 rounded-xl px-2 py-3 text-[11px] font-bold sm:px-4 sm:text-sm ${selected ? 'text-black' : 'text-bb-text-secondary hover:text-white'}`}>
            {selected && (
              <motion.span layoutId={selectionId} className={`absolute inset-0 -z-10 rounded-xl ${item.activeClass}`}
                transition={{ type: 'spring', stiffness: 380, damping: 32 }} />
            )}
            {item.icon}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
