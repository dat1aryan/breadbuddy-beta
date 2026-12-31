import { motion } from 'framer-motion';
import { LayoutDashboard, Receipt, MessageSquare, Gamepad2, Target } from 'lucide-react';

interface BottomNavProps {
  activeTab: 'dashboard' | 'transactions' | 'aibro' | 'chill' | 'goals' | 'profile' | 'settings';
  onChangeTab: (tabId: 'dashboard' | 'transactions' | 'aibro' | 'chill' | 'goals' | 'profile' | 'settings') => void;
}

export function BottomNav({ activeTab, onChangeTab }: BottomNavProps) {
  const items = [
    { id: 'dashboard',    label: 'Home',      icon: <LayoutDashboard size={19} /> },
    { id: 'transactions', label: 'Txns',      icon: <Receipt size={19} /> },
    { id: 'aibro',        label: 'AI Bro',    icon: <MessageSquare size={19} /> },
    { id: 'chill',        label: 'Chill',     icon: <Gamepad2 size={19} /> },
    { id: 'goals',        label: 'Goals',     icon: <Target size={19} /> },
  ] as const;

  return (
    <nav aria-label="Main" className="bb-dock fixed z-40 flex items-center justify-around rounded-[24px] border border-white/15 p-1.5 md:hidden">
      {items.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            onClick={() => onChangeTab(tab.id)}
            aria-current={isActive ? 'page' : undefined}
            aria-label={tab.id === 'transactions' ? 'Transactions' : tab.label}
            className={`relative isolate flex min-h-12 flex-1 flex-col items-center justify-center gap-1 rounded-[18px] text-[10px] font-bold transition-colors ${isActive ? 'text-black' : 'text-bb-text-secondary'}`}
          >
            {isActive && <motion.span layoutId="mobile-selection" className="absolute inset-0 -z-10 rounded-[18px] bg-bb-lime"
              transition={{ type: 'spring', stiffness: 400, damping: 34 }} />}
            {tab.icon}
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}
