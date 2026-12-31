import { useState } from 'react';
import { ShieldCheck, Sparkles, Lock, EyeOff, CheckCircle2 } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';

interface AiConsentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAccept: () => Promise<boolean>;
  tier?: 'free' | 'paid';
  configured?: boolean;
}

export function AiConsentModal({
  isOpen,
  onClose,
  onAccept,
  configured = true,
}: AiConsentModalProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleAccept = async () => {
    setSubmitting(true);
    try {
      await onAccept();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          <Sparkles size={18} className="text-bb-violet" />
          Enable AI Bro
        </span>
      }
      className="max-w-lg"
    >
      <div className="space-y-4 font-sans">
        {/* Intro */}
        <div className="p-3.5 rounded-bb-sm bg-bb-surface border-2 border-bb-border space-y-2">
          <span className="text-xs font-mono font-black uppercase tracking-wider text-bb-text-primary block">
            Turn On AI Bro
          </span>
          <p className="text-xs text-bb-text-secondary leading-relaxed">
            Enable AI Bro to unlock personalized chat, voice dictation, live voice calls, and tailored budget insights using anonymized summaries of your spending and goals.
          </p>
        </div>

        {/* Built-in Safeguards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="p-3 rounded-bb-sm bg-bb-surface/70 border-2 border-bb-border space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-mono font-black uppercase text-bb-lime">
              <EyeOff size={13} /> Privacy First
            </div>
            <p className="text-[11px] text-bb-text-secondary leading-relaxed">
              Personal identifiers like email and full name are stripped before processing.
            </p>
          </div>
          <div className="p-3 rounded-bb-sm bg-bb-surface/70 border-2 border-bb-border space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-mono font-black uppercase text-bb-violet">
              <Lock size={13} /> Confirm Before Changes
            </div>
            <p className="text-[11px] text-bb-text-secondary leading-relaxed">
              AI Bro never adds, edits, or deletes transactions, goals, allowance, or subscriptions without your confirmation.
            </p>
          </div>
        </div>

        {!configured && (
          <div className="p-3 rounded-bb-sm bg-bb-coral/10 border-2 border-bb-coral/40 text-xs text-bb-coral font-semibold">
            AI Bro is temporarily unavailable right now. Saving your choice will enable it as soon as service is ready.
          </div>
        )}

        <p className="text-[11px] text-bb-text-muted leading-relaxed">
          You can inspect or delete saved AI memories, toggle features, or turn AI Bro off anytime in{' '}
          <span className="text-bb-text-primary font-semibold">Settings &rarr; AI Bro &amp; Privacy</span>.
        </p>

        {/* Actions */}
        <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2 border-t border-white/10">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={submitting}>
            Not Now
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitting}
            onClick={handleAccept}
            leftIcon={<CheckCircle2 size={14} />}
          >
            Enable AI Bro
          </Button>
        </div>

        <div className="flex items-center justify-center gap-1.5 text-[10px] font-mono text-bb-text-muted pt-1">
          <ShieldCheck size={12} className="text-bb-lime" />
          <span>Core BreadBuddy budgeting works fully without AI Bro. Change this anytime in Settings.</span>
        </div>
      </div>
    </Modal>
  );
}
