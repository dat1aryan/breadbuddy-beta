import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import landingPageSs from '../../assets/images/landingpage_ss.jpg';
import { 
  ArrowRight, 
  ChevronDown, 
  Star, 
  Github
} from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { GlowingShadow } from '../../components/ui/GlowingShadow';
import { FeaturesBentoSection } from './FeaturesBentoSection';
import { ReviewSection } from './ReviewSection';


export default function LandingPage() {
  const [activeFaq, setActiveFaq] = useState<number | null>(null);

  const testimonials = [
    {
      name: 'Rohan, 20',
      role: 'Sophomore',
      text: 'Literally saved me from going broke in the middle of the semester. The AI roast is too real 💀',
      avatar: '🍞'
    },
    {
      name: 'Sneha, 21',
      role: 'Senior',
      text: 'Actually fun to budget here, and the Chill Zone Arcade is my go-to break between classes. xoxo',
      avatar: '💅'
    },
    {
      name: 'Aaryan, 19',
      role: 'Freshman',
      text: 'Simple, fast, and does not look like a bank app from 2008. The UI is clean AF.',
      avatar: '🤑'
    }
  ];

  const faqs = [
    {
      q: 'Is BreadBuddy free for students?',
      a: 'Absolutely! BreadBuddy is 100% free and built by students, for students. No subscription fees, ever.'
    },
    {
      q: 'How does the AI Bro work?',
      a: 'Our AI Bro analyzes your spending habits and responds based on your selected vibe (Bestie, Coach, Professional, or Calm).'
    },
    {
      q: 'Can I track goals in different currencies?',
      a: 'Yes! During onboarding, you can select your default currency symbol (₹, $, €, £, etc.) which applies across all features.'
    },
    {
      q: 'Are my financial details safe?',
      a: 'Yes! Your budget records are securely tied to your BreadBuddy account, and we never ask for your bank credentials.'
    }
  ];

  return (
    <div className="min-h-screen bg-warm-dark text-white overflow-x-hidden selection:bg-lavender/30 select-none">
      {/* Navbar */}
      <header className="fixed top-0 left-0 right-0 z-50 glass border-b border-white/5 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-2.5 sm:px-6 h-16 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <span className="text-lg sm:text-2xl">🍞</span>
            <span className="text-[15px] sm:text-xl font-black tracking-tight gradient-text">BreadBuddy</span>
          </div>
          <nav className="flex items-center gap-1.5 sm:gap-6 shrink-0">
            <Link to="/login">
              <Button size="sm" variant="secondary" className="whitespace-nowrap !px-2 sm:!px-3.5 !py-1.5 sm:!py-2 !text-[10px] sm:!text-[11px] !border-2 sm:!border-3">
                sign in
              </Button>
            </Link>
            <Link to="/signup">
              <Button size="sm" className="whitespace-nowrap !px-2 sm:!px-3.5 !py-1.5 sm:!py-2 !text-[10px] sm:!text-[11px] !border-2 sm:!border-3">
                get started
              </Button>
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative pt-32 pb-20 md:pt-40 md:pb-28 flex flex-col items-center text-center px-6">
        <div className="absolute top-[10%] left-[20%] w-72 h-72 bg-lavender/10 rounded-full blur-3xl animate-pulse-slow pointer-events-none" />
        <div className="absolute top-[15%] right-[20%] w-80 h-80 bg-iridescent-pink/10 rounded-full blur-3xl animate-pulse-slow pointer-events-none" />
        
        <div className="max-w-3xl mx-auto space-y-6">
          <motion.h1 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            className="text-4xl sm:text-6xl font-black tracking-tight leading-[1.24] font-sans"
          >
            Stop spending like you're <br className="hidden sm:inline" />
            <span className="gradient-text">doing side quests.</span>
          </motion.h1>

          <motion.p 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.2 }}
            className="text-base sm:text-lg text-white/60 max-w-xl mx-auto font-sans leading-relaxed"
          >
            Track allowance, fund goals, and get roasted by AI. The aesthetic money tracker college students actually look forward to opening.
          </motion.p>

          <motion.div 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.3 }}
            className="flex flex-col sm:flex-row gap-4 justify-center items-center pt-4"
          >
            <Link to="/signup">
              <Button size="lg" className="px-8 flex items-center gap-2">
                start tracking free <ArrowRight size={16} />
              </Button>
            </Link>
            <Link to="/login">
              <Button size="lg" variant="secondary">
                sign in to account
              </Button>
            </Link>
          </motion.div>
        </div>

        {/* Dashboard Preview */}
        <motion.div 
          initial={{ opacity: 0, scale: 0.95, y: 30 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.4 }}
          className="w-full max-w-5xl mt-16 md:mt-24 px-4 md:px-0"
        >
          <GlowingShadow>
            <img
              src={landingPageSs}
              alt="BreadBuddy App Dashboard Preview"
              className="w-full h-auto rounded-xl object-cover block border border-white/5"
            />
          </GlowingShadow>
        </motion.div>
      </section>

      {/* Why Section */}
      <FeaturesBentoSection />

      {/* Testimonials */}
      <section className="py-20 md:py-28 px-6 max-w-7xl mx-auto border-t border-white/5">
        <div className="text-center max-w-xl mx-auto mb-16 space-y-4">
          <h2 className="text-xs font-mono uppercase tracking-wider text-iridescent-pink font-bold">Loved By Students</h2>
          <h3 className="text-3xl sm:text-4xl font-black tracking-tight">Vibes don't lie.</h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {testimonials.map((test, idx) => (
            <Card key={idx} className="p-6 border-white/5 flex flex-col justify-between" glowVariant="lavender">
              <p className="text-sm text-white/70 italic mb-6">
                "{test.text}"
              </p>
              <div className="flex items-center gap-3">
                <span className="text-3xl p-1 rounded-xl bg-white/5 border border-white/5">{test.avatar}</span>
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-1">
                    {test.name}
                    <span className="text-xs font-normal text-white/40">({test.role})</span>
                  </h4>
                  <div className="flex gap-0.5 text-toxic-lime mt-1">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star key={i} size={10} fill="currentColor" />
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      {/* FAQ Section */}
      <section className="py-20 md:py-28 px-6 max-w-3xl mx-auto border-t-2 border-bb-border">
        <div className="text-center mb-14 space-y-4">
          <h2 className="text-[10px] font-mono uppercase tracking-widest text-bb-violet font-black">FAQ</h2>
          <h3 className="text-3xl font-black tracking-tight text-bb-text-primary">Got Questions?</h3>
        </div>

        <div className="space-y-3">
          {faqs.map((faq, idx) => {
            const isOpen = activeFaq === idx;
            return (
              <div key={idx} className="bg-bb-surface border-2 border-bb-border rounded-bb-sm overflow-hidden hover:border-bb-violet transition-colors">
                <button
                  onClick={() => setActiveFaq(isOpen ? null : idx)}
                  className="w-full flex justify-between items-center p-5 text-left text-sm font-bold text-bb-text-primary hover:bg-bb-bg transition-colors"
                >
                  <span>{faq.q}</span>
                  <motion.div
                    animate={{ rotate: isOpen ? 180 : 0 }}
                    transition={{ duration: 0.2 }}
                    className="text-bb-text-muted"
                  >
                    <ChevronDown size={18} />
                  </motion.div>
                </button>
                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: 'auto' }}
                      exit={{ height: 0 }}
                      transition={{ duration: 0.2, ease: 'easeInOut' }}
                      className="overflow-hidden"
                    >
                      <div className="px-5 pb-5 pt-1 text-xs text-bb-text-secondary leading-relaxed font-sans border-t-2 border-bb-border">
                        {faq.a}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </section>

      {/* Review Section */}
      <ReviewSection />

      {/* CTA Banner */}
      <section className="py-20 px-6 max-w-5xl mx-auto text-center relative">
        <GlowingShadow>
          <div className="p-8 md:p-14 flex flex-col items-center">
            <span className="text-5xl mb-6">🍞</span>
            <h2 className="text-3xl sm:text-4xl font-black tracking-tight mb-4">
              Secure the bag, <span className="gradient-text">Save your bread.</span>
            </h2>
            <p className="text-sm text-white/60 max-w-md mx-auto mb-8 leading-relaxed">
              Create an account in 30 seconds and start tracking immediately. No spreadsheets, no stress.
            </p>
            <Link to="/signup">
              <Button size="lg" className="px-10">
                get started bestie ✨
              </Button>
            </Link>
          </div>
        </GlowingShadow>
      </section>

      {/* Footer */}
      <footer className="border-t border-white/5 py-12 px-6 bg-surface-dark/50">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-3 items-center gap-6">
          {/* Left: Logo & version */}
          <div className="flex items-center justify-center md:justify-start gap-2">
            <span className="text-xl">🍞</span>
            <span className="text-sm font-black tracking-tight gradient-text">BreadBuddy</span>
            <span className="text-[10px] font-mono text-white/30">v1.0</span>
          </div>

          {/* Middle: Github link (centered under Get Started button) */}
          <div className="flex items-center justify-center text-xs text-white/40 font-semibold font-mono">
            <a
              href="https://github.com/dat1aryan/breadbuddy-beta"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 hover:text-white/70 transition-colors cursor-pointer"
              title="GitHub Repository"
            >
              <Github size={13} />
              <span>github</span>
            </a>
          </div>

          {/* Right: Copyright */}
          <div className="flex items-center justify-center md:justify-end text-xs text-white/30 font-mono">
            <p>&copy; 2027 BreadBuddy</p>
          </div>
        </div>
      <p className="mt-6 text-center text-sm text-white/70">Founded by Aryan Pankaj Kumar (APK)</p>
      </footer>
    </div>
  );
}
