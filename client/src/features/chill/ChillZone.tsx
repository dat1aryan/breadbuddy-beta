import { SegmentedSwitch } from '../../components/ui/SegmentedSwitch';
import { useState } from 'react';
import { Gamepad2, Hand, Pencil } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { FidgetZone } from './FidgetZone';
import { FlappyBread } from './FlappyBread';
import { DoodleStudio } from './DoodleStudio';

type ChillSection = 'fidgets' | 'flappy' | 'doodle';

const TABS: {
  id: ChillSection;
  label: string;
  icon: React.ReactNode;
  activeClass: string;
  iconColor: string;
}[] = [
  {
    id: 'fidgets',
    label: 'Fidgets',
    icon: <Hand size={14} />,
    activeClass: 'bg-bb-lime',
    iconColor: 'text-bb-lime',
  },
  {
    id: 'flappy',
    label: 'Flappy Bread',
    icon: <Gamepad2 size={14} />,
    activeClass: 'bg-bb-coral',
    iconColor: 'text-bb-coral',
  },
  {
    id: 'doodle',
    label: 'Doodle',
    icon: <Pencil size={14} />,
    activeClass: 'bg-[#c39aff]',
    iconColor: 'text-bb-violet',
  },
];

export function ChillZone() {
  const [active, setActive] = useState<ChillSection>(() => {
    const saved = localStorage.getItem('chill_zone_active_tab') as ChillSection;
    return (saved && TABS.some((t) => t.id === saved)) ? saved : 'fidgets';
  });

  const handleTabChange = (tabId: ChillSection) => {
    setActive(tabId);
    localStorage.setItem('chill_zone_active_tab', tabId);
  };

  const currentTab = TABS.find((t) => t.id === active) || TABS[0];

  return (
    <div className="space-y-6">

      {/* ── Page header ── */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 select-none">
        <div>
          <h2 className="text-lg md:text-xl font-display font-black text-bb-text-primary flex items-center gap-2 tracking-tight">
            <Gamepad2 className={currentTab.iconColor} size={18} />
            Chill Zone
          </h2>
          <p className="text-xs text-bb-text-secondary mt-0.5 hidden sm:block">
            Take a quick break with mini-games and fidgets to destress and lock back in.
          </p>
        </div>

        {/* ── Section switcher — balanced vibrant hero colors ── */}
        <SegmentedSwitch label="Chill Zone activities" items={TABS} value={active} onChange={handleTabChange} />
      </div>

      {/* ── Section content ── */}
      <AnimatePresence mode="wait">
        <motion.div
          key={active}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          className={active === 'flappy' ? 'w-full flex justify-center items-center' : ''}
        >
          {active === 'fidgets' && <FidgetZone />}
          {active === 'flappy'  && <FlappyBread />}
          {active === 'doodle'  && <DoodleStudio />}
        </motion.div>
      </AnimatePresence>

    </div>
  );
}
