import { getTodayDateString } from '../../utils/dateUtils';
import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Landmark, ChevronDown, ChevronUp } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../hooks/useToast';
import { Transaction, financeEngine, PAYMENT_METHODS } from '../../lib/financeEngine';
import { progressionEngine } from '../../engines/progressionEngine';
import { validateFinancialInput } from '../../utils/validationUtils';

interface TransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: number;
  currency: string;
  transactionToEdit?: Transaction | null;
  mode: 'add' | 'edit' | 'duplicate';
  onSuccess: () => void;
}

export function TransactionModal({
  isOpen,
  onClose,
  userId,
  currency,
  transactionToEdit,
  mode,
  onSuccess,
}: TransactionModalProps) {
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<'income' | 'expense'>('expense');
  const [category, setCategory] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('UPI / Card');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);

  const [recentMerchants, setRecentMerchants] = useState<string[]>([]);
  const [showMore, setShowMore] = useState(false);
  
  const toast = useToast();
  const categories = financeEngine.getCategories(userId);

  useEffect(() => {
    if (isOpen) {
      if (transactionToEdit && (mode === 'edit' || mode === 'duplicate')) {
        setAmount(transactionToEdit.amount.toString());
        setType(transactionToEdit.type);
        setCategory(transactionToEdit.category);
        setTitle(transactionToEdit.title);
        setDescription(transactionToEdit.description || '');
        setDate(transactionToEdit.date);
        setTime(transactionToEdit.time);
        setPaymentMethod(transactionToEdit.paymentMethod);
        setNotes(transactionToEdit.notes || '');
        setShowMore(Boolean(transactionToEdit.description || transactionToEdit.notes));
      } else {
        setAmount('');
        setType('expense');
        setCategory('food');
        setTitle('');
        setDescription('');
        setDate(getTodayDateString());
        setTime(new Date().toTimeString().slice(0, 5));
        setNotes('');
        setShowMore(false);
      }

      const txs = financeEngine.getTransactions(userId);
      
      if (txs.length > 0 && (!transactionToEdit || mode === 'add')) {
        setPaymentMethod(txs[0].paymentMethod);
      }

      const uniqueMerchants = Array.from(new Set(txs.map(t => t.title)))
        .filter(t => t && t.trim() !== '')
        .slice(0, 4);
      setRecentMerchants(uniqueMerchants);
    }
  }, [transactionToEdit, mode, isOpen, userId]);

  useEffect(() => {
    const validCats = categories.filter(c => c.type === type || c.type === 'both');
    if (validCats.length > 0 && !validCats.find(c => c.value === category)) {
      setCategory(validCats[0].value);
    }
  }, [type]);

  const numericAmount = parseFloat(amount) || 0;
  const baseSliderMax = type === 'expense' ? 5000 : 20000;
  const sliderMax = Math.max(baseSliderMax, Math.ceil(numericAmount / 1000) * 1000);

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setAmount(val > 0 ? val.toString() : '');
  };

  const handleQuickAdd = (increment: number) => {
    const current = parseFloat(amount) || 0;
    setAmount((current + increment).toString());
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateFinancialInput(amount);
    if (!date || !time || !Number.isFinite(Date.parse(`${date}T${time}`))) {
      toast.error('Choose a valid date and time.');
      return;
    }
    if (!validation.isValid || validation.parsedValue <= 0) {
      toast.error(validation.error || 'Invalid amount.');
      return;
    }

    setLoading(true);

    const emoji = financeEngine.getCategoryEmoji(category, userId);
    const list = financeEngine.getTransactions(userId);

    const now = new Date();
    const dateUnchanged = mode === 'edit' && transactionToEdit?.date === date && transactionToEdit.time === time;
    const currentMinute = date === getTodayDateString(now) && time === now.toTimeString().slice(0,5);
    // Preserve seconds when logging just after a cycle reset.
    const timestamp = currentMinute ? now : new Date(`${date}T${time}`);
    const newTx: Transaction = {
      id: mode === 'edit' && transactionToEdit ? transactionToEdit.id : Date.now() + Math.random(),
      amount: validation.parsedValue,
      currency,
      type,
      category,
      title: title.trim() || `${type === 'income' ? 'Income' : 'Expense'}`,
      description,
      date,
      time,
      paymentMethod,
      notes,
      emoji,
      created_at: dateUnchanged ? transactionToEdit.created_at : timestamp.toISOString(),
    };

    try {
      if (mode === 'edit' && transactionToEdit) {
        financeEngine.changeTransaction(userId,transactionToEdit,newTx);
      } else {
        financeEngine.saveTransactions(userId,[newTx,...list]);
      }
    } catch (error) {
      setLoading(false);
      toast.error(error instanceof Error && !(error instanceof DOMException)
        ? error.message : 'Could not save. Check device storage and try again.');
      return;
    }
    toast.success(mode === 'edit' ? 'Updated.' : mode === 'duplicate' ? 'Duplicated.' : 'Saved.');

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('finance-updated'));
    }

    progressionEngine.recordTransaction(userId, newTx, mode);

    setLoading(false);
    onSuccess();
    onClose();
  };

  const filteredCategories = categories.filter(
    (c) => c.type === type || c.type === 'both'
  );

  const isExpense = type === 'expense';
  const accentHex = isExpense ? '#F85C50' : '#A8E635';
  const sliderPercentage = Math.min(100, Math.max(0, (numericAmount / sliderMax) * 100));

  const modalTitle = mode === 'edit' ? 'Edit' : mode === 'duplicate' ? 'Duplicate' : 'New Entry';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      rawLayout
      className="!p-0 flex flex-col max-h-[90dvh] sm:max-h-[85dvh]"
    >
      <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {/* Fixed Header */}
        <div className="shrink-0 flex items-center justify-between border-b border-white/10 px-4 sm:px-6 py-3.5 sm:py-4 pr-12">
          <h3 className="font-display font-black text-lg sm:text-xl gradient-text tracking-tight leading-tight">
            {modalTitle}
          </h3>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-3.5 space-y-3.5 custom-scrollbar">
          {/* Animated Segmented Switcher */}
          <div className="flex bg-bb-surface/80 border border-white/10 p-1 rounded-xl relative">
            <button
              type="button"
              onClick={() => setType('expense')}
              className="relative flex-1 py-1.5 text-xs font-bold uppercase tracking-wider rounded-lg transition-colors cursor-pointer select-none z-10"
            >
              {isExpense && (
                <motion.div
                  layoutId="modal-type-pill"
                  className="absolute inset-0 bg-bb-coral rounded-lg border-2 border-black shadow-[2px_2px_0px_#000]"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                />
              )}
              <span className={`relative z-20 transition-colors ${isExpense ? 'text-bb-coral-fg font-black' : 'text-bb-text-muted hover:text-bb-text-primary'}`}>
                💸 Expense
              </span>
            </button>
            
            <button
              type="button"
              onClick={() => setType('income')}
              className="relative flex-1 py-1.5 text-xs font-bold uppercase tracking-wider rounded-lg transition-colors cursor-pointer select-none z-10"
            >
              {!isExpense && (
                <motion.div
                  layoutId="modal-type-pill"
                  className="absolute inset-0 bg-bb-lime rounded-lg border-2 border-black shadow-[2px_2px_0px_#000]"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                />
              )}
              <span className={`relative z-20 transition-colors ${!isExpense ? 'text-bb-lime-fg font-black' : 'text-bb-text-muted hover:text-bb-text-primary'}`}>
                💰 Income
              </span>
            </button>
          </div>

          {/* Clean Hero Amount Display */}
          <div className="py-1.5 px-1 space-y-2.5">
            <div className="flex items-baseline justify-between border-b border-white/10 pb-2">
              <div className="flex items-baseline gap-2 flex-1 mr-2">
                <span className="text-2xl font-mono font-bold text-bb-text-muted select-none">
                  {currency}
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  placeholder="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  autoFocus
                  required
                  min={0}
                  step="any"
                  className="w-full text-4xl font-mono font-black text-bb-text-primary bg-transparent outline-none placeholder:text-white/10 leading-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>
            </div>

            {/* Minimal Glide Slider */}
            <div className="space-y-1.5 pt-1">
              <input
                type="range"
                min={0}
                max={sliderMax}
                step={isExpense ? 50 : 100}
                value={Math.min(numericAmount, sliderMax)}
                onChange={handleSliderChange}
                style={{
                  background: `linear-gradient(to right, ${accentHex} 0%, ${accentHex} ${sliderPercentage}%, rgba(255,255,255,0.08) ${sliderPercentage}%, rgba(255,255,255,0.08) 100%)`,
                }}
                className={`w-full h-1.5 rounded-full appearance-none cursor-pointer outline-none transition-all ${
                  isExpense ? 'accent-bb-coral' : 'accent-bb-lime'
                }`}
              />
              <div className="flex justify-between items-center text-[10px] font-mono text-bb-text-muted px-0.5">
                <span>{currency}0</span>
                <span>{currency}{sliderMax.toLocaleString()}</span>
              </div>
            </div>

            {/* Fast Increment Pills */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {[50, 100, 200, 500, 1000].map((inc) => (
                <button
                  key={inc}
                  type="button"
                  onClick={() => handleQuickAdd(inc)}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.03] hover:bg-white/[0.08] border border-white/5 hover:border-white/15 text-xs font-mono font-bold text-bb-text-secondary hover:text-bb-text-primary transition-all active:scale-95 shrink-0 cursor-pointer"
                >
                  +{inc}
                </button>
              ))}
            </div>
          </div>

          {/* Minimal Category Pills */}
          <div className="space-y-1.5 pt-0.5">
            <div className="flex flex-wrap gap-1.5">
              {filteredCategories.map((c) => {
                const isSelected = category === c.value;
                return (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setCategory(c.value)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer select-none active:scale-95 border ${
                      isSelected
                        ? 'bg-bb-violet text-bb-violet-fg border-black shadow-[2px_2px_0px_#000]'
                        : 'bg-white/[0.02] text-bb-text-secondary border-white/5 hover:border-white/20 hover:text-bb-text-primary'
                    }`}
                  >
                    <span>{c.emoji}</span>
                    <span className="text-[11px] font-sans">{c.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Merchant / Note */}
          <div className="space-y-1 pt-0.5">
            <Input
              type="text"
              label="Merchant / Note"
              placeholder={isExpense ? 'e.g. Swiggy, Uber, Zara...' : 'e.g. Allowance, Freelance...'}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />

            {recentMerchants.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {recentMerchants.map((merchant) => (
                  <button
                    key={merchant}
                    type="button"
                    onClick={() => setTitle(merchant)}
                    className="px-2 py-0.5 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/5 text-[10px] text-bb-text-muted hover:text-bb-text-primary transition-all active:scale-95 cursor-pointer"
                  >
                    {merchant}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Smooth Expandable Details */}
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowMore(!showMore)}
              className="flex items-center gap-1 text-[11px] font-mono text-bb-violet hover:text-bb-text-primary transition-colors cursor-pointer outline-none select-none"
            >
              {showMore ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              <span>{showMore ? '− Details' : '+ Details'}</span>
            </button>
          </div>

          <AnimatePresence>
            {showMore && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="space-y-3 overflow-hidden border-t border-white/5 pt-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    type="date"
                    label="Date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                  <Input
                    type="time"
                    label="Time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-white/50 font-mono">
                      Payment Method
                    </label>
                    <div className="relative flex items-center">
                      <Landmark size={14} className="absolute left-3.5 text-white/40 pointer-events-none" />
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.02] border border-white/10 text-bb-text-primary text-xs font-sans outline-none cursor-pointer"
                      >
                        {PAYMENT_METHODS.map((method) => (
                          <option key={method} value={method} className="bg-bb-surface text-bb-text-primary">
                            {method}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <Input
                    type="text"
                    label="Extra Note"
                    placeholder="Optional details"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Fixed Footer */}
        <div className="shrink-0 flex justify-end items-center gap-2.5 px-4 sm:px-6 py-3 border-t border-white/10 bg-[#1C1A24]/95">
          <Button type="button" variant="secondary" onClick={onClose} disabled={loading} size="sm">
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={loading}
            size="sm"
            className={isExpense ? '!bg-bb-coral !text-bb-coral-fg' : '!bg-bb-lime !text-bb-lime-fg'}
          >
            {mode === 'edit' ? 'Update' : mode === 'duplicate' ? 'Duplicate' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}


