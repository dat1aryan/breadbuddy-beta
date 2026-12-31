import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  Hand,
  MessageSquare,
  RefreshCw,
  Wrench,
  AlertCircle,
  Sparkles,
} from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';
import { Personality } from '../../../lib/aiClient';
import { useLiveVoice } from '../../../hooks/useLiveVoice';
import { ActionConfirmCard } from './ActionConfirmCard';

interface LiveVoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  personality: Personality;
  conversationId?: string;
  onSwitchToText: () => void;
  onConversationIdChange?: (conversationId: string) => void;
}

const PERSONALITY_META: Record<Personality, { label: string; emoji: string; defaultVoice: string }> = {
  bestie: { label: 'BESTIE', emoji: '💅', defaultVoice: 'Puck' },
  professional: { label: 'PROFESSIONAL', emoji: '💼', defaultVoice: 'Charon' },
  coach: { label: 'COACH', emoji: '🚀', defaultVoice: 'Fenrir' },
  calm: { label: 'CALM', emoji: '🧘', defaultVoice: 'Vindemiatrix' },
};

const TOOL_LABELS: Record<string, string> = {
  get_financial_summary: 'Checking financial summary…',
  list_transactions: 'Checking transactions…',
  get_spending_analytics: 'Analyzing spending trends…',
  list_goals: 'Checking savings goals…',
  list_subscriptions: 'Checking subscriptions…',
  get_profile_and_progress: 'Checking your progress…',
  check_affordability: 'Calculating affordability…',
  generate_report: 'Building report…',
};

export function LiveVoiceModal({
  isOpen,
  onClose,
  personality,
  conversationId,
  onSwitchToText,
  onConversationIdChange,
}: LiveVoiceModalProps) {
  const voice = useLiveVoice();
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false);

  // Start call when modal opens, end when closed
  useEffect(() => {
    if (isOpen && !startedRef.current) {
      startedRef.current = true;
      void voice.startCall({ personality, conversationId });
    }
    if (!isOpen && startedRef.current) {
      startedRef.current = false;
      voice.endCall();
    }
  }, [isOpen, personality, conversationId]);

  useEffect(() => {
    if (voice.sessionMeta?.conversationId && onConversationIdChange) {
      onConversationIdChange(voice.sessionMeta.conversationId);
    }
  }, [voice.sessionMeta?.conversationId, onConversationIdChange]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [voice.transcripts, voice.pendingActions]);

  const handleClose = () => {
    startedRef.current = false;
    voice.endCall();
    onClose();
  };

  const handleSwitchToText = () => {
    startedRef.current = false;
    voice.endCall();
    onSwitchToText();
  };

  const handleReconnect = () => {
    void voice.startCall({
      personality,
      conversationId: voice.sessionMeta?.conversationId || conversationId,
    });
  };

  const pMeta = PERSONALITY_META[personality] || PERSONALITY_META.bestie;
  const activeVoiceName = voice.sessionMeta?.voice || pMeta.defaultVoice;

  const statusLabel: Record<typeof voice.status, string> = {
    idle: 'Ready',
    connecting: 'Connecting to Live Voice…',
    listening: voice.muted ? 'Muted' : 'Listening — speak naturally',
    speaking: 'AI Bro is speaking…',
    thinking: 'Thinking…',
    reconnecting: 'Reconnecting…',
    error: 'Connection issue',
    closed: 'Call ended',
  };

  const orbScale =
    voice.status === 'speaking'
      ? 1.12
      : voice.status === 'listening' && !voice.muted
      ? 1 + voice.inputLevel * 0.22
      : 1;

  const orbColorClass =
    voice.status === 'speaking'
      ? 'from-bb-lime via-emerald-400 to-bb-violet border-bb-lime shadow-[0_0_32px_rgba(168,230,53,0.45)]'
      : voice.status === 'thinking'
      ? 'from-bb-violet via-purple-400 to-indigo-500 border-bb-violet shadow-[0_0_28px_rgba(155,89,245,0.45)]'
      : voice.status === 'error'
      ? 'from-bb-coral to-rose-700 border-bb-coral shadow-[0_0_24px_rgba(248,92,80,0.35)]'
      : voice.muted
      ? 'from-bb-surface to-bb-bg border-bb-border'
      : 'from-bb-violet via-fuchsia-500 to-bb-lime border-bb-violet shadow-[0_0_28px_rgba(155,89,245,0.35)]';

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      rawLayout
      className="!p-0 max-w-xl flex flex-col"
      style={{ maxHeight: 'min(90dvh, 700px)' }}
    >
      {/* Header */}
      <div className="shrink-0 pl-4 sm:pl-6 pr-14 pt-5 pb-4 border-b-2 border-bb-border bg-bb-surface/80 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-bb-sm bg-bb-violet text-bb-violet-fg border-2 border-black flex items-center justify-center shrink-0">
            <Volume2 size={16} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-display font-black text-bb-text-primary tracking-tight leading-none truncate">
              AI Bro Live Voice
            </h2>
            <p className="text-[10px] font-mono text-bb-text-muted mt-1 truncate">
              {statusLabel[voice.status]}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <Badge variant="violet" size="sm">
            {pMeta.emoji} {pMeta.label}
          </Badge>
          <Badge variant="lime" size="sm">
            <Sparkles size={9} /> {activeVoiceName}
          </Badge>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Animated Voice Orb */}
        <div className="flex flex-col items-center justify-center py-3 select-none">
          <div className="relative flex items-center justify-center w-28 h-28 sm:w-32 sm:h-32">
            {(voice.status === 'listening' && !voice.muted) || voice.status === 'speaking' ? (
              <motion.div
                animate={{ scale: [1, 1.32, 1], opacity: [0.35, 0.08, 0.35] }}
                transition={{ duration: voice.status === 'speaking' ? 1.1 : 2, repeat: Infinity, ease: 'easeInOut' }}
                className={`absolute inset-0 rounded-full border-2 ${
                  voice.status === 'speaking' ? 'border-bb-lime bg-bb-lime/15' : 'border-bb-violet bg-bb-violet/15'
                }`}
              />
            ) : null}

            <motion.div
              animate={{ scale: orbScale }}
              transition={{ type: 'spring', stiffness: 260, damping: 20 }}
              className={`relative z-10 w-20 h-20 sm:w-24 sm:h-24 rounded-full border-3 bg-gradient-to-br flex items-center justify-center text-3xl ${orbColorClass}`}
            >
              {voice.status === 'error' ? '⚠️' : voice.muted ? '🔇' : '🍞'}
            </motion.div>
          </div>

          <div className="mt-2 flex items-center gap-2 flex-wrap justify-center">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-bb-text-secondary">
              {statusLabel[voice.status]}
            </span>
          </div>

          {voice.activeTool && (
            <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-bb-xs bg-bb-violet/15 border border-bb-violet/40 text-[10px] font-mono font-bold text-bb-violet">
              <Wrench size={11} className="animate-spin" />
              <span>{TOOL_LABELS[voice.activeTool] || `Running ${voice.activeTool}…`}</span>
            </div>
          )}
        </div>

        {/* Error banner */}
        {voice.error && (
          <div className="p-3 rounded-bb-sm bg-bb-coral/10 border-2 border-bb-coral/50 text-xs text-bb-coral flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span className="font-semibold leading-relaxed">{voice.error}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button size="sm" variant="secondary" onClick={handleReconnect} leftIcon={<RefreshCw size={11} />}>
                Retry
              </Button>
            </div>
          </div>
        )}

        {/* Inline spoken action confirmation cards */}
        {voice.pendingActions.length > 0 && (
          <div className="space-y-2.5">
            {voice.pendingActions.map((action) => (
              <ActionConfirmCard
                key={action.id}
                action={action}
                compact
                onConfirm={(a) => voice.confirmAction(a.id, a.argsHash)}
                onCancel={(a) => voice.cancelAction(a.id)}
              />
            ))}
          </div>
        )}

        {/* Scrolling Live Transcript */}
        <div className="rounded-bb-sm bg-bb-bg border-2 border-bb-border p-3 min-h-[130px] max-h-[210px] overflow-y-auto space-y-2.5">
          {voice.transcripts.length === 0 ? (
            <div className="h-[100px] flex flex-col items-center justify-center text-center text-bb-text-muted px-3">
              <p className="text-xs font-semibold">
                {voice.status === 'connecting'
                  ? 'Opening live audio bridge…'
                  : 'Ask AI Bro anything aloud — like "Can I afford ₹600 for dinner?" or "Log ₹250 coffee."'}
              </p>
              <p className="text-[10px] font-mono mt-1 opacity-80">
                You can interrupt AI Bro anytime just by speaking.
              </p>
            </div>
          ) : (
            voice.transcripts.map((item) => (
              <div
                key={item.id}
                className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] px-3 py-2 rounded-bb-sm text-xs font-semibold leading-relaxed border ${
                    item.role === 'user'
                      ? 'bg-bb-violet/15 border-bb-violet/40 text-bb-text-primary'
                      : 'bg-bb-surface border-bb-border text-bb-text-primary'
                  } ${!item.final ? 'opacity-80 italic' : ''}`}
                >
                  <span className="block text-[9px] font-mono uppercase tracking-wider text-bb-text-muted mb-0.5">
                    {item.role === 'user' ? 'You' : 'AI Bro'}
                  </span>
                  {item.text}
                </div>
              </div>
            ))
          )}
          <div ref={transcriptEndRef} />
        </div>
      </div>

      {/* Controls Footer */}
      <div className="shrink-0 px-4 sm:px-6 py-4 border-t-2 border-bb-border bg-bb-surface/80 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            type="button"
            variant={voice.muted ? 'danger' : 'secondary'}
            size="sm"
            onClick={voice.toggleMute}
            disabled={voice.status === 'error' || voice.status === 'closed'}
            leftIcon={voice.muted ? <MicOff size={14} /> : <Mic size={14} />}
          >
            {voice.muted ? 'Unmute' : 'Mute'}
          </Button>

          {(voice.status === 'speaking' || voice.status === 'thinking') && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={voice.interrupt}
              leftIcon={<Hand size={14} />}
            >
              Interrupt
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleSwitchToText}
            leftIcon={<MessageSquare size={13} />}
          >
            Switch to Text
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={handleClose}
            leftIcon={<PhoneOff size={14} />}
          >
            End Call
          </Button>
        </div>
      </div>
    </Modal>
  );
}
