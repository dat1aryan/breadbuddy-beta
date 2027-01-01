import { CURRENCY_TARGET_PRESETS } from '../../configs/savingsTargets';
import { validateFinancialInput } from '../../utils/validationUtils';
import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, ArrowRight, Lock, Check } from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../hooks/useToast';
import { getUser, setAuth } from '../../lib/auth';
import { onboardingEngine } from '../../lib/onboardingEngine';
import { formatCurrency } from '../../utils/currencyUtils';
import { getTodayDateString, isFutureDate } from '../../utils/dateUtils';
import { api } from '../../lib/api';

const AVATARS = ['🦊', '🐹', '🐼', '🦁', '🐯', '🐨', '🦄', '🦖', '🐱', '🐶', '🐻', '🦉'];

const CURRENCIES = [
  { symbol: '₹', name: 'Indian Rupee', code: 'INR', flag: '🇮🇳' },
  { symbol: '$', name: 'US Dollar', code: 'USD', flag: '🇺🇸' },
  { symbol: '€', name: 'Euro', code: 'EUR', flag: '🇪🇺' },
  { symbol: '£', name: 'British Pound', code: 'GBP', flag: '🇬🇧' },
  { symbol: '¥', name: 'Japanese Yen', code: 'JPY', flag: '🇯🇵' },
  { symbol: '₩', name: 'Korean Won', code: 'KRW', flag: '🇰🇷' },
];

const CURRENCY_INCOME_PRESETS: Record<string, { label: string; value: number }[]> = {
  '₹': [
    { label: '₹2,000', value: 2000 },
    { label: '₹5,000', value: 5000 },
    { label: '₹10,000', value: 10000 },
    { label: '₹15,000+', value: 15000 },
  ],
  '$': [
    { label: '$100', value: 100 },
    { label: '$250', value: 250 },
    { label: '$500', value: 500 },
    { label: '$1,000+', value: 1000 },
  ],
  '€': [
    { label: '€100', value: 100 },
    { label: '€250', value: 250 },
    { label: '€500', value: 500 },
    { label: '€1,000+', value: 1000 },
  ],
  '£': [
    { label: '£80', value: 80 },
    { label: '£200', value: 200 },
    { label: '£400', value: 400 },
    { label: '£800+', value: 800 },
  ],
  '¥': [
    { label: '¥15,000', value: 15000 },
    { label: '¥30,000', value: 30000 },
    { label: '¥60,000', value: 60000 },
    { label: '¥120,000+', value: 120000 },
  ],
  '₩': [
    { label: '₩150,000', value: 150000 },
    { label: '₩300,000', value: 300000 },
    { label: '₩600,000', value: 600000 },
    { label: '₩1,200,000+', value: 1200000 },
  ],
};

const GOALS_PRESETS = [
  { label: 'Laptop', value: 'Laptop', emoji: '💻' },
  { label: 'Phone', value: 'Phone', emoji: '📱' },
  { label: 'Gaming Setup', value: 'Gaming Setup', emoji: '🎮' },
  { label: 'Travel', value: 'Travel', emoji: '✈️' },
  { label: 'Education', value: 'Education', emoji: '🎓' },
  { label: 'Emergency Fund', value: 'Emergency Fund', emoji: '💰' },
];

const PAYMENT_METHODS = ['UPI', 'Cash', 'Debit Card', 'Credit Card', 'Net Banking', 'Other'];

const PERSONALITIES = [
  {
    id: 'bestie',
    emoji: '💅',
    name: 'Bestie',
    desc: 'Friendly, Gen Z, Supportive, and absolute vibe-check energy.',
  },
  {
    id: 'professional',
    emoji: '💼',
    name: 'Professional',
    desc: 'Minimal, Analytical, Direct, and focus-driven advice.',
  },
  {
    id: 'coach',
    emoji: '🚀',
    name: 'Coach',
    desc: 'Motivational, Disciplined, Goal-focused, and high-energy encouragement.',
  },
  {
    id: 'calm',
    emoji: '🧘',
    name: 'Calm',
    desc: 'Mindful, Gentle, Encouraging, and peaceful financial support.',
  },
];

export default function Onboarding() {
  const [user] = useState(getUser);
  const [draft] = useState(() => user ? onboardingEngine.loadDraft(user.id) : {});
  const answer = (key: string, fallback = '') => typeof draft[key] === 'string' ? draft[key] : fallback;
  const toast = useToast();
  const navigate = useNavigate();
  const customInputRef = useRef<HTMLInputElement>(null);

  // Onboarding step (Step 0 to 12 -> 0-indexed)
  // Step 0: Welcome screen
  // Step 1: Name and avatar (compulsory)
  // Step 2: Country (compulsory)
  // Step 3: Birthday (compulsory)
  // Step 4: College / University / School (compulsory)
  // Step 5: Short Bio (OPTIONAL - with Skip button)
  // Step 6: Currency (compulsory)
  // Step 7: Monthly allowance (compulsory)
  // Step 8: Primary goal (compulsory)
  // Step 9: Target amount (compulsory)
  // Step 10: Payment methods (compulsory)
  // Step 11: AI personality (compulsory)
  // Step 12: Summary breakdown
  const [step, setStep] = useState(typeof draft.step === 'number' && Number.isInteger(draft.step) && draft.step >= 0 && draft.step <= 12 ? draft.step : 0);

  // Onboarding variables
  const [preferredName, setPreferredName] = useState(answer('preferredName', user?.name || ''));
  const [avatar, setAvatar] = useState(answer('avatar', '🦊'));
  const [country, setCountry] = useState(answer('country', ''));
  const [birthday, setBirthday] = useState(answer('birthday', ''));
  const [college, setCollege] = useState(answer('college', ''));
  const [shortBio, setShortBio] = useState(answer('shortBio', ''));
  const [selectedCurrency, setSelectedCurrency] = useState(answer('selectedCurrency', '₹'));
  const [monthlyIncome, setMonthlyIncome] = useState<string>(answer('monthlyIncome', '5000'));
  const [incomeMode, setIncomeMode] = useState<'preset' | 'custom'>(draft.incomeMode === 'custom' ? 'custom' : 'preset');
  const [primaryGoal, setPrimaryGoal] = useState(answer('primaryGoal', ''));
  const [primaryGoalEmoji, setPrimaryGoalEmoji] = useState(answer('primaryGoalEmoji', '🎯'));
  const [customGoalName, setCustomGoalName] = useState(answer('customGoalName', ''));
  const [targetAmount, setTargetAmount] = useState<string>(answer('targetAmount', '10000'));
  const [targetMode, setTargetMode] = useState<'preset' | 'custom'>(draft.targetMode === 'custom' ? 'custom' : 'preset');
  const targetCustomRef = useRef<HTMLInputElement>(null);
  const [preferredPayments, setPreferredPayments] = useState<string[]>(Array.isArray(draft.preferredPayments) ? draft.preferredPayments.filter(v => typeof v === 'string') : []);
  const [aiPersonality, setAiPersonality] = useState<'bestie' | 'professional' | 'coach' | 'calm'>(draft.aiPersonality === 'professional' || draft.aiPersonality === 'coach' || draft.aiPersonality === 'calm' ? draft.aiPersonality : 'bestie');
  const [aiConsent, setAiConsent] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Lists for datalist autocompletes
  const [countriesList, setCountriesList] = useState<string[]>([]);
  const [universitiesList, setUniversitiesList] = useState<string[]>([]);

  const incomePresets = CURRENCY_INCOME_PRESETS[selectedCurrency] || CURRENCY_INCOME_PRESETS['₹'];
  const targetPresets = CURRENCY_TARGET_PRESETS[selectedCurrency] || CURRENCY_TARGET_PRESETS['₹'];

  const draftWarning = useRef(false);
  useEffect(() => {
    if (!user) { navigate('/login'); return; }
    try {
      onboardingEngine.saveDraft(user.id, {
        step, preferredName, avatar, country, birthday, college, shortBio, selectedCurrency, monthlyIncome,
        incomeMode, primaryGoal, primaryGoalEmoji, customGoalName, targetAmount, targetMode, preferredPayments, aiPersonality,
      });
    } catch {
      if (!draftWarning.current) toast.error('Cannot save progress. Check device storage before refreshing.');
      draftWarning.current = true;
    }
  }, [user, navigate, step, preferredName, avatar, country, birthday, college, shortBio, selectedCurrency, monthlyIncome,
    incomeMode, primaryGoal, primaryGoalEmoji, customGoalName, targetAmount, targetMode, preferredPayments, aiPersonality]);

  // Fetch countries on mount
  useEffect(() => {
    api.getCountries()
      .then(({data}) => setCountriesList(data.map(item => item.country).sort()))
      .catch(() => setCountriesList([]));
  }, []);

  useEffect(() => {
    setUniversitiesList([]);
    if (step !== 4 || !country.trim() || college.trim().length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const results = await api.getUniversities(country, college, controller.signal);
        if (!controller.signal.aborted) setUniversitiesList([...new Set(results.map(u => u.name).filter(Boolean))]);
      } catch { /* Manual entry stays available offline. */ }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [country, college, step]);

  const handleCurrencySelect = (sym: string) => {
    setSelectedCurrency(sym);
    const incPresets = CURRENCY_INCOME_PRESETS[sym] || CURRENCY_INCOME_PRESETS['₹'];
    const tgtPresets = CURRENCY_TARGET_PRESETS[sym] || CURRENCY_TARGET_PRESETS['₹'];
    setMonthlyIncome(incPresets[1].value.toString());
    setTargetAmount(tgtPresets[1].toString());
    setIncomeMode('preset');
    setTargetMode('preset');
  };

  const handleNext = () => {
    if (step === 1 && (!preferredName.trim() || preferredName.trim().length > 60)) {
      toast.error('Please tell us your preferred name!');
      return;
    }
    if (step === 2 && !country.trim()) {
      toast.error('Please enter your country!');
      return;
    }
    if (step === 3) {
      if (!birthday.trim()) {
        toast.error('Please select your date of birth!');
        return;
      }
      if (isFutureDate(birthday)) {
        toast.error('Birthday cannot be in the future!');
        return;
      }
    }
    if (step === 4 && !college.trim()) {
      toast.error('Please enter your college, university, or school!');
      return;
    }
    // Step 5: Short Bio is optional!
    if (step === 6 && !selectedCurrency) {
      toast.error('Please pick a currency!');
      return;
    }
    if (step === 7 && (!validateFinancialInput(monthlyIncome).isValid || Number(monthlyIncome) <= 0)) {
      toast.error('Please enter a valid monthly allowance!');
      return;
    }
    if (step === 8 && (!primaryGoal || primaryGoal === 'custom') && !customGoalName.trim()) {
      toast.error('Please select or specify what you are saving for!');
      return;
    }
    if (step === 9) {
      const amt = Number(targetAmount);
      if (!validateFinancialInput(targetAmount).isValid || amt <= 0) {
        toast.error('Please enter a valid target amount greater than zero!');
        return;
      }
    }
    if (step === 10 && preferredPayments.length === 0) {
      toast.error('Please select at least one preferred payment method!');
      return;
    }

    if (step < 12) {
      setStep(step + 1);
    } else {
      handleComplete();
    }
  };

  const handleBack = () => {
    if (step > 0) {
      setStep(step - 1);
    }
  };

  const handlePaymentToggle = (pm: string) => {
    setPreferredPayments((prev) =>
      prev.includes(pm) ? prev.filter((p) => p !== pm) : [...prev, pm]
    );
  };

  const handleComplete = async () => {
    if (!user || isSubmitting) return;
    const goal = (primaryGoal === 'custom' ? customGoalName : primaryGoal).trim();
    const checks = [
      [1, preferredName.trim() && preferredName.trim().length <= 60],
      [2, country.trim()], [3, birthday && !isFutureDate(birthday)], [4, college.trim()],
      [6, CURRENCIES.some(item => item.symbol === selectedCurrency)],
      [7, validateFinancialInput(monthlyIncome).isValid && Number(monthlyIncome) > 0],
      [8, goal], [9, validateFinancialInput(targetAmount).isValid && Number(targetAmount) > 0],
      [10, preferredPayments.length],
    ] as const;
    const invalid = checks.find(([, valid]) => !valid);
    if (invalid) {
      setStep(invalid[0]);
      toast.error('Please check this answer before finishing.');
      return;
    }
    setIsSubmitting(true);
    try {
      const token = localStorage.getItem('breadbuddy_token') || '';
      await api.completeOnboarding({
        name: preferredName.trim(), avatar, country, birthday, college, shortBio,
        monthlyAllowance: Number(monthlyIncome), currency: selectedCurrency,
        primaryGoal: goal, goalEmoji: primaryGoal === 'custom' ? '✨' : primaryGoalEmoji,
        targetAmount: Number(targetAmount), preferredPayments, aiPersonality, aiConsent,
      });
      const updatedUser = await api.me();
      if (updatedUser.id !== user.id || !updatedUser.isOnboarded) throw Error('Setup incomplete');
      setAuth(token, updatedUser);
      onboardingEngine.clearDraft(user.id);
      // Seamless redirect to dashboard without intermediate toast or popup flashes
      window.location.replace('/dashboard');
    } catch (err) {
      toast.error('Error setting up your profile. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!user) return null;

  return (
    <div className="min-h-screen w-full flex flex-col justify-center items-center py-10 px-4 select-none">
      <Card accent="violet" className="w-full max-w-xl p-5 sm:p-8 flex flex-col justify-between min-h-[540px]">
        {/* Step progress dots (13 steps: 0 through 12) */}
        <div className="flex items-center gap-1 mb-6">
          {Array.from({ length: 13 }).map((_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-bb-xs transition-all duration-300 ${
                i <= step ? 'bg-bb-violet flex-1' : 'bg-bb-border w-2'
              }`}
            />
          ))}
        </div>

        {/* Form Screens */}
        <div className="flex-1 flex flex-col justify-center py-4">
          <AnimatePresence mode="wait">
            {/* Step 0: Welcome Screen */}
            {step === 0 && (
              <motion.div
                key="step-0"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-4 text-center"
              >
                <span className="text-5xl block animate-float">🍞</span>
                <h1 className="text-2xl font-black text-bb-text-primary leading-tight">
                  Welcome to BreadBuddy
                </h1>
                <p className="text-xs text-bb-text-muted font-mono uppercase tracking-widest select-none">
                  your money's bestie
                </p>
              </motion.div>
            )}

            {/* Step 1: Name and Avatar */}
            {step === 1 && (
              <motion.div
                key="step-1"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">What should we call you?</h2>
                  <p className="text-xs text-bb-text-muted">Pick a preferred name and avatar for your profile.</p>
                </div>

                <div className="space-y-4">
                  <Input
                    type="text"
                    placeholder="Enter preferred name"
                    value={preferredName}
                    maxLength={60}
                    onChange={(e) => setPreferredName(e.target.value)}
                    required
                  />

                  <div className="space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-bb-text-muted font-mono">
                      Avatar Preview: <span className="text-lg ml-1">{avatar}</span>
                    </label>
                    <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                      {AVATARS.map((av) => (
                        <button
                          key={av}
                          type="button"
                          onClick={() => setAvatar(av)}
                          className={`flex items-center justify-center text-xl sm:text-2xl p-2 rounded-bb-xs border-2 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                            avatar === av
                              ? 'border-bb-violet bg-bb-violet text-bb-violet-fg scale-105'
                              : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                          }`}
                        >
                          {av}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}

            {/* Step 2: Country (Compulsory) */}
            {step === 2 && (
              <motion.div
                key="step-2"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">Where are you based?</h2>
                  <p className="text-xs text-bb-text-muted">Select your home region for local money vibes.</p>
                </div>

                <Input
                  type="text"
                  label="Country"
                  value={country}
                  maxLength={100}
                  onChange={(e) => setCountry(e.target.value)}
                  list="countries-list"
                  required
                />
                <datalist id="countries-list">
                  {countriesList.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </motion.div>
            )}

            {/* Step 3: Birthday (Compulsory) */}
            {step === 3 && (
              <motion.div
                key="step-3"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">When's your birthday?</h2>
                  <p className="text-xs text-bb-text-muted">Lock in your date so we can celebrate you.</p>
                </div>

                <Input
                  type="date"
                  label="Date of Birth"
                  value={birthday}
                  max={getTodayDateString()}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val && isFutureDate(val)) {
                      toast.error('Birthday cannot be in the future!');
                      return;
                    }
                    setBirthday(val);
                  }}
                  required
                />
              </motion.div>
            )}

            {/* Step 4: College / University / School (Compulsory) */}
            {step === 4 && (
              <motion.div
                key="step-4"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">Where do you study?</h2>
                  <p className="text-xs text-bb-text-muted">Type at least two letters to search, or enter your school manually.</p>
                </div>

                <Input
                  type="text"
                  label="College / University / School"
                  value={college}
                  maxLength={256}
                  onChange={(e) => setCollege(e.target.value)}
                  autoComplete="off"
                  required
                />
                {universitiesList.length > 0 && !universitiesList.includes(college) && (
                  <div role="group" aria-label="Campus suggestions" className="max-h-44 overflow-y-auto rounded-xl border border-white/10">
                    {universitiesList.map(name => (
                      <button type="button" key={name} onClick={() => setCollege(name)}
                        className="block w-full text-left text-sm p-3 hover:bg-white/10 focus:bg-white/10">{name}</button>
                    ))}
                  </div>
                )}
              </motion.div>
            )}

            {/* Step 5: Short Bio (OPTIONAL - Skip available) */}
            {step === 5 && (
              <motion.div
                key="step-5"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <h2 className="text-lg font-black text-bb-text-primary">Write a short bio</h2>
                    <span className="text-[10px] font-mono font-bold text-bb-violet uppercase tracking-wider bg-bb-violet/10 px-2 py-0.5 rounded-bb-xs border border-bb-violet/30">
                      Optional
                    </span>
                  </div>
                  <p className="text-xs text-bb-text-muted">Share a quick motto about your main vibe.</p>
                </div>

                <Input
                  type="text"
                  label="Short Bio"
                  value={shortBio}
                  maxLength={2000}
                  onChange={(e) => setShortBio(e.target.value)}
                />

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={handleNext}
                    className="text-xs font-bold text-bb-text-muted hover:text-bb-violet underline transition-colors cursor-pointer"
                  >
                    Skip bio for now →
                  </button>
                </div>
              </motion.div>
            )}

            {/* Step 6: Currency Selection */}
            {step === 6 && (
              <motion.div
                key="step-6"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">What's your currency?</h2>
                  <p className="text-xs text-bb-text-muted">Select the currency you daily use.</p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {CURRENCIES.map((c) => (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => handleCurrencySelect(c.symbol)}
                      className={`p-4 rounded-bb-sm border-2 text-left flex items-center gap-3 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                        selectedCurrency === c.symbol
                          ? 'border-bb-violet bg-bb-violet text-bb-violet-fg'
                          : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                      }`}
                    >
                      <span className="text-2xl">{c.flag}</span>
                      <div>
                        <div className="text-sm font-black font-mono">{c.symbol} {c.code}</div>
                        <div className={`text-[10px] font-semibold mt-0.5 ${
                          selectedCurrency === c.symbol ? 'text-bb-violet-fg/70' : 'text-bb-text-muted'
                        }`}>{c.name}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </motion.div>
            )}

            {/* Step 7: Monthly Allowance (Prices dynamically formatted according to currency) */}
            {step === 7 && (
              <motion.div
                key="step-7"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">What's your monthly allowance?</h2>
                  <p className="text-xs text-bb-text-muted">Pick your monthly cash bracket. We won't tell your parents.</p>
                </div>

                <div className="space-y-5">
                  <div className="flex flex-wrap gap-2">
                    {incomePresets.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => {
                          setMonthlyIncome(preset.value.toString());
                          setIncomeMode('preset');
                        }}
                        className={`px-4 py-2 rounded-bb-xs text-xs font-bold font-mono transition-all duration-150 border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                          incomeMode === 'preset' && monthlyIncome === preset.value.toString()
                            ? 'bg-bb-violet text-bb-violet-fg border-black'
                            : 'bg-bb-surface border-bb-border text-bb-text-secondary hover:border-bb-violet'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setIncomeMode('custom');
                        setTimeout(() => customInputRef.current?.focus(), 50);
                      }}
                      className={`px-4 py-2 rounded-bb-xs text-xs font-bold font-mono transition-all duration-150 border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                        incomeMode === 'custom'
                          ? 'bg-bb-violet text-bb-violet-fg border-black'
                          : 'bg-bb-surface border-bb-border text-bb-text-secondary hover:border-bb-violet'
                      }`}
                    >
                      Custom
                    </button>
                  </div>

                  <div className="relative flex items-center">
                    <span className="absolute left-4 text-bb-text-muted text-xs font-mono font-bold select-none">{selectedCurrency}</span>
                    <input
                      ref={customInputRef}
                      type="number"
                      inputMode="decimal"
                      placeholder="Enter custom amount"
                      value={monthlyIncome}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMonthlyIncome(val);
                        setIncomeMode('custom');
                      }}
                      onKeyDown={(e) => {
                        if (['e', 'E', '+', '-'].includes(e.key)) {
                          e.preventDefault();
                        }
                      }}
                      className="w-full pl-8 pr-4 py-2.5 rounded-bb-sm bg-bb-surface border-2 border-bb-border text-xs text-bb-text-primary placeholder-bb-text-muted focus:outline-none focus:border-bb-violet transition-all font-mono"
                      required
                    />
                  </div>
                </div>
              </motion.div>
            )}

            {/* Step 8: Primary Goal */}
            {step === 8 && (
              <motion.div
                key="step-8"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">What are we saving for?</h2>
                  <p className="text-xs text-bb-text-muted">Select a category. Your goal helps customize your insights.</p>
                </div>

                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    {GOALS_PRESETS.map((g) => (
                      <button
                        key={g.value}
                        type="button"
                        onClick={() => {
                          setPrimaryGoal(g.value);
                          setPrimaryGoalEmoji(g.emoji);
                        }}
                        className={`p-4 rounded-bb-sm border-2 text-left flex items-center gap-3 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                          primaryGoal === g.value
                            ? 'border-bb-violet bg-bb-violet text-bb-violet-fg'
                            : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                        }`}
                      >
                        <span className="text-xl">{g.emoji}</span>
                        <span className="text-xs font-semibold">{g.label}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPrimaryGoal('custom')}
                      className={`p-4 rounded-bb-sm border-2 text-left flex items-center gap-3 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                        primaryGoal === 'custom'
                          ? 'border-bb-violet bg-bb-violet text-bb-violet-fg'
                          : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                      }`}
                    >
                      <span className="text-xl">✨</span>
                      <span className="text-xs font-semibold">Something Else</span>
                    </button>
                  </div>

                  {primaryGoal === 'custom' && (
                    <Input
                      type="text"
                      placeholder="e.g. Save for concert tickets"
                      value={customGoalName}
                      maxLength={256}
                      onChange={(e) => setCustomGoalName(e.target.value)}
                      required
                    />
                  )}
                </div>
              </motion.div>
            )}

            {/* Step 9: Target Amount (Preset prices dynamically formatted according to currency) */}
            {step === 9 && (
              <motion.div
                key="step-9"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">How much cash is required?</h2>
                  <p className="text-xs text-bb-text-muted">Set a target amount for your goal. You can change this anytime.</p>
                </div>

                <div className="space-y-5">
                  <div className="flex flex-wrap gap-2">
                    {targetPresets.map((presetVal) => {
                      const formatted = formatCurrency(presetVal, selectedCurrency, false);
                      return (
                        <button
                          key={presetVal}
                          type="button"
                          onClick={() => {
                            setTargetAmount(presetVal.toString());
                            setTargetMode('preset');
                          }}
                          className={`px-4 py-2 rounded-bb-xs text-xs font-bold font-mono transition-all duration-150 border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                            targetMode === 'preset' && targetAmount === presetVal.toString()
                              ? 'bg-bb-violet text-bb-violet-fg border-black'
                              : 'bg-bb-surface border-bb-border text-bb-text-secondary hover:border-bb-violet'
                          }`}
                        >
                          {formatted}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        setTargetMode('custom');
                        setTimeout(() => targetCustomRef.current?.focus(), 50);
                      }}
                      className={`px-4 py-2 rounded-bb-xs text-xs font-bold font-mono transition-all duration-150 border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                        targetMode === 'custom'
                          ? 'bg-bb-violet text-bb-violet-fg border-black'
                          : 'bg-bb-surface border-bb-border text-bb-text-secondary hover:border-bb-violet'
                      }`}
                    >
                      Custom
                    </button>
                  </div>

                  <div className="relative flex items-center">
                    <span className="absolute left-4 text-bb-text-muted text-xs font-mono font-bold select-none">{selectedCurrency}</span>
                    <input
                      ref={targetCustomRef}
                      type="number"
                      inputMode="decimal"
                      placeholder="Enter custom target"
                      value={targetAmount}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTargetAmount(val);
                        setTargetMode('custom');
                      }}
                      onKeyDown={(e) => {
                        if (['e', 'E', '+', '-'].includes(e.key)) {
                          e.preventDefault();
                        }
                      }}
                      className="w-full pl-8 pr-4 py-2.5 rounded-bb-sm bg-bb-surface border-2 border-bb-border text-xs text-bb-text-primary placeholder-bb-text-muted focus:outline-none focus:border-bb-violet transition-all font-mono"
                      required
                    />
                  </div>

                  {targetAmount !== '' && !isNaN(Number(targetAmount)) && Number(targetAmount) > 0 && (
                    <div className="text-xs text-bb-text-muted font-medium">
                      Target Amount: <span className="text-bb-violet font-bold font-mono">{formatCurrency(Number(targetAmount), selectedCurrency, false)}</span>
                    </div>
                  )}
                </div>
              </motion.div>
            )}

            {/* Step 10: Payment Methods */}
            {step === 10 && (
              <motion.div
                key="step-10"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">How do you usually pay?</h2>
                  <p className="text-xs text-bb-text-muted">Select your primary payment channels.</p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {PAYMENT_METHODS.map((pm) => {
                    const isSelected = preferredPayments.includes(pm);
                    return (
                      <button
                        key={pm}
                        type="button"
                        onClick={() => handlePaymentToggle(pm)}
                        className={`p-4 rounded-bb-sm border-2 flex items-center justify-between transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                          isSelected
                            ? 'border-bb-violet bg-bb-violet text-bb-violet-fg'
                            : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                        }`}
                      >
                        <span className="text-xs font-semibold">{pm}</span>
                        {isSelected && <Check size={12} className="text-bb-violet-fg" />}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            )}

            {/* Step 11: AI Personality */}
            {step === 11 && (
              <motion.div
                key="step-11"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-6"
              >
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-bb-text-primary">Pick your AI Bro's personality.</h2>
                  <p className="text-xs text-bb-text-muted">Choose the response style that fits your vibe best.</p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {PERSONALITIES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setAiPersonality(p.id as any)}
                      className={`p-4 rounded-bb-sm border-2 text-left flex flex-col gap-1 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet cursor-pointer ${
                        aiPersonality === p.id
                          ? 'border-bb-violet bg-bb-violet text-bb-violet-fg'
                          : 'border-bb-border bg-bb-surface text-bb-text-primary hover:border-bb-violet'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xl">{p.emoji}</span>
                        <span className="text-xs font-bold">{p.name}</span>
                      </div>
                      <p className={`text-[10px] leading-normal mt-1 font-semibold ${aiPersonality === p.id ? 'text-bb-violet-fg/70' : 'text-bb-text-muted'}`}>{p.desc}</p>
                    </button>
                  ))}
                </div>
              </motion.div>
            )}

            {/* Step 12: Summary Breakdown */}
            {step === 12 && (
              <motion.div
                key="step-12"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="space-y-5"
              >
                <div className="text-center space-y-1">
                  <span className="text-4xl block">🥖</span>
                  <h2 className="text-lg font-black text-bb-text-primary">Vibe check passed!</h2>
                  <p className="text-xs text-bb-text-muted">Review your profile breakdown before locking it in.</p>
                </div>

                <div className="p-4 rounded-bb-sm bg-bb-surface border-2 border-bb-border space-y-2.5 text-xs leading-normal select-none max-h-[300px] overflow-y-auto">
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Companion Name</span>
                    <span className="font-bold text-bb-text-primary text-right truncate">{preferredName} {avatar}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Country</span>
                    <span className="font-bold text-bb-text-primary text-right truncate">{country}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Birthday</span>
                    <span className="font-bold text-bb-text-primary text-right">{birthday}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">College / School</span>
                    <span className="font-bold text-bb-text-primary text-right truncate max-w-[180px]">{college}</span>
                  </div>
                  {shortBio && (
                    <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                      <span className="text-bb-text-muted font-mono shrink-0">Short Bio</span>
                      <span className="font-bold text-bb-text-primary text-right truncate max-w-[180px]">{shortBio}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Currency</span>
                    <span className="font-bold text-bb-text-primary font-mono text-right">{selectedCurrency}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Monthly Allowance</span>
                    <span className="font-bold text-bb-text-primary font-mono text-right">{selectedCurrency}{Number(monthlyIncome).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Primary Goal</span>
                    <span className="font-bold text-bb-text-primary capitalize text-right truncate">{primaryGoal === 'custom' ? customGoalName : primaryGoal}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Saving Target</span>
                    <span className="font-bold text-bb-text-primary font-mono text-right">{formatCurrency(Number(targetAmount) || 0, selectedCurrency, false)}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-b-2 border-bb-border pb-1.5">
                    <span className="text-bb-text-muted font-mono shrink-0">Payment Channels</span>
                    <span className="font-bold text-bb-text-primary text-right max-w-[180px] truncate">{preferredPayments.join(', ')}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-bb-text-muted font-mono shrink-0">AI Personality</span>
                    <span className="font-bold text-bb-text-primary capitalize text-right">{aiPersonality}</span>
                  </div>
                </div>

                <p className="text-[10px] text-center text-bb-text-muted max-w-xs mx-auto leading-relaxed font-semibold">
                  <span className="block text-left mb-2">By entering BreadBuddy, you agree to use your own records and review financial changes before confirming. AI suggestions may be inaccurate.</span>
                  <label className="flex gap-2 text-left cursor-pointer">
                    <input type="checkbox" checked={aiConsent} onChange={e => setAiConsent(e.target.checked)} />
                    Use AI Bro (optional). Gemini receives relevant account data, chat and voice input to personalize replies.
                  </label>
                </p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer Navigation */}
        <div className="flex justify-between items-center mt-8 border-t-2 border-bb-border pt-5">
          {step > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleBack}
              disabled={isSubmitting}
              className="flex items-center gap-1.5 !text-bb-coral !border-bb-coral !shadow-bb-coral hover:!bg-bb-coral hover:!text-bb-coral-fg hover:!border-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral"
            >
              <ArrowLeft size={14} /> Back
            </Button>
          )}

          <Button
            size="sm"
            onClick={handleNext}
            loading={step === 12 ? isSubmitting : false}
            className="flex items-center gap-1.5 ml-auto"
          >
            {step === 0 ? (
              <>Lock In <Lock size={12} /></>
            ) : step === 12 ? (
              'Enter BreadBuddy →'
            ) : (
              <>Continue <ArrowRight size={14} /></>
            )}
          </Button>
        </div>
      </Card>
    </div>
  );
}
