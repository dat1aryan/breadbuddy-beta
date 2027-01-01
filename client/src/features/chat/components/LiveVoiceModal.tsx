import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Mic,
  MicOff,
  PhoneOff,
  AudioLines,
  MessageSquare,
  RefreshCw,
  Wrench,
  AlertCircle,
  ChevronDown,
  Bot,
} from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';
import { AiPendingAction, Personality } from '../../../lib/aiClient';
import { useLiveVoice } from '../../../hooks/useLiveVoice';
import { TimelineMessage } from '../timeline';
import { ActionConfirmCard } from './ActionConfirmCard';

interface LiveVoiceModalProps {
  isOpen: boolean;
  onClose: (activeConversationId?: string) => void;
  personality: Personality;
  conversationId?: string;
  initialMessages?: TimelineMessage[];
  initialActions?: AiPendingAction[];
  resolveCategoryEmoji?: (category: string) => string | undefined;
  onSwitchToText: (activeConversationId?: string) => void;
  onConversationIdChange?: (conversationId: string) => void;
}

const PERSONALITY_META: Record<Personality, { label: string; emoji: string }> = {
  bestie: { label: 'Bestie', emoji: '💅' },
  professional: { label: 'Professional', emoji: '💼' },
  coach: { label: 'Coach', emoji: '🚀' },
  calm: { label: 'Calm', emoji: '🧘' },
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
  initialMessages,
  initialActions,
  resolveCategoryEmoji,
  onSwitchToText,
  onConversationIdChange,
}: LiveVoiceModalProps) {
  const voice = useLiveVoice();
  const [callTone, setCallTone] = useState(personality);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false);

  // Start call when modal opens, end when closed
  useEffect(() => {
    if (isOpen && !startedRef.current) {
      startedRef.current = true;
      setCallTone(personality);
      void voice.startCall({
        personality,
        conversationId,
        initialMessages,
        initialActions,
      });
    }
    if (!isOpen && startedRef.current) {
      startedRef.current = false;
      voice.endCall();
    }
  }, [isOpen, personality, conversationId]);

  useEffect(() => {
    if (isOpen && voice.sessionMeta?.conversationId && onConversationIdChange) {
      onConversationIdChange(voice.sessionMeta.conversationId);
    }
  }, [isOpen, voice.sessionMeta?.conversationId, onConversationIdChange]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [voice.timeline]);

  const handleClose = () => {
    const activeCid = voice.sessionMeta?.conversationId || conversationId;
    startedRef.current = false;
    voice.endCall();
    onClose(activeCid);
  };

  const handleSwitchToText = () => {
    const activeCid = voice.sessionMeta?.conversationId || conversationId;
    startedRef.current = false;
    voice.endCall();
    onSwitchToText(activeCid);
  };

  const handleReconnect = () => {
    void voice.startCall({
      personality: callTone,
      conversationId: voice.sessionMeta?.conversationId || conversationId,
    });
  };

  const switchVoice = (next: Personality) => {
    const id = voice.sessionMeta?.conversationId;
    if (!id || next === callTone) return;
    setCallTone(next);
    voice.endCall();
    void voice.startCall({personality: next, conversationId: id, switching: true});
  };

  useEffect(() => {
    if (isOpen && voice.requestedTone) switchVoice(voice.requestedTone);
  }, [isOpen, voice.requestedTone]);

  const statusLabel: Record<typeof voice.status, string> = {
    idle: 'Ready',
    connecting: 'Connecting',
    listening: voice.muted ? 'Muted' : 'Listening',
    speaking: voice.muted ? 'Speaking · Muted' : 'Speaking',
    thinking: 'Thinking',
    reconnecting: 'Reconnecting',
    error: 'Connection issue',
    closed: 'Call ended',
  };

  const supportingHint = voice.activeTool
    ? null
    : voice.muted && voice.status !== 'error' && voice.status !== 'closed'
      ? 'Microphone is muted.'
      : voice.status === 'listening' || voice.status === 'speaking'
        ? 'Speak naturally. Interrupt anytime.'
        : voice.status === 'connecting' || voice.status === 'reconnecting'
          ? 'Setting up live audio…'
          : '';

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
      ? 'from-bb-surface to-bb-bg border-white/15'
      : 'from-bb-violet via-fuchsia-500 to-bb-lime border-bb-violet shadow-[0_0_28px_rgba(155,89,245,0.35)]';

  const canManualInterrupt = voice.status === 'speaking';
  const controlsDisabled = voice.status === 'error' || voice.status === 'closed';

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      rawLayout
      className="!p-0 max-w-lg flex flex-col bg-[#16141F]/95 border border-white/[0.08] rounded-2xl"
      style={{ height: 'min(88dvh, 640px)' }}
    >
      {/* Header */}
      <div className="shrink-0 pl-5 sm:pl-6 pr-14 py-4 border-b border-white/[0.06] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-bb-violet/15 border border-bb-violet/30 text-bb-violet flex items-center justify-center shrink-0">
            <AudioLines size={17} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-display font-black text-bb-text-primary tracking-tight leading-none truncate">
              AI Bro Live
            </h2>
            <p className="text-[11px] text-bb-text-secondary mt-1 truncate">
              Voice conversation
            </p>
          </div>
        </div>

        <div className="relative inline-flex items-center shrink-0">
          <select
            aria-label="Switch live voice"
            value={callTone}
            disabled={!voice.sessionMeta || !!voice.activeTool || !['listening', 'speaking'].includes(voice.status)}
            className="appearance-none rounded-full bg-white/[0.05] hover:bg-white/[0.08] active:bg-white/[0.1] border border-white/[0.1] hover:border-white/[0.18] focus-visible:border-bb-violet/60 focus-visible:ring-2 focus-visible:ring-bb-violet/50 pl-3.5 pr-9 py-1.5 text-xs font-semibold text-bb-text-primary outline-none transition-colors disabled:opacity-45 cursor-pointer"
            onChange={(event) => switchVoice(event.target.value as Personality)}
          >
            {Object.entries(PERSONALITY_META).map(([key, meta]) => (
              <option key={key} value={key} className="bg-bb-surface text-bb-text-primary">
                {meta.emoji} {meta.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-bb-text-secondary"
          />
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 flex flex-col px-5 sm:px-6 pt-5 pb-3 gap-4 overflow-hidden">
        {/* Centered Animated Voice Orb & Single Status */}
        <div className="shrink-0 flex flex-col items-center justify-center py-2 select-none">
          <div className="relative flex items-center justify-center w-32 h-32 sm:w-36 sm:h-36">
            {(voice.status === 'listening' && !voice.muted) || voice.status === 'speaking' ? (
              <motion.div
                animate={{ scale: [1, 1.28, 1], opacity: [0.35, 0.08, 0.35] }}
                transition={{ duration: voice.status === 'speaking' ? 1.1 : 2, repeat: Infinity, ease: 'easeInOut' }}
                className={`absolute inset-0 rounded-full border-2 ${
                  voice.status === 'speaking' ? 'border-bb-lime bg-bb-lime/15' : 'border-bb-violet bg-bb-violet/15'
                }`}
              />
            ) : null}

            <motion.div
              animate={{ scale: orbScale }}
              transition={{ type: 'spring', stiffness: 260, damping: 20 }}
              role={canManualInterrupt ? 'button' : undefined}
              tabIndex={canManualInterrupt ? 0 : undefined}
              aria-label={canManualInterrupt ? 'Interrupt AI Bro' : undefined}
              title={canManualInterrupt ? 'Tap to interrupt AI Bro' : undefined}
              onClick={canManualInterrupt ? voice.interrupt : undefined}
              onKeyDown={
                canManualInterrupt
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        voice.interrupt();
                      }
                    }
                  : undefined
              }
              className={`relative z-10 w-24 h-24 sm:w-28 sm:h-28 rounded-full border-3 bg-gradient-to-br flex items-center justify-center text-3xl sm:text-4xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime ${
                canManualInterrupt ? 'cursor-pointer' : ''
              } ${orbColorClass}`}
            >
              {voice.status === 'error' ? '⚠️' : voice.muted ? '🔇' : '🍞'}
            </motion.div>
          </div>

          <div className="min-h-[44px] mt-3 flex flex-col items-center justify-start text-center">
            <span className="text-sm font-semibold text-bb-text-primary tracking-tight">
              {statusLabel[voice.status]}
            </span>

            <div className="min-h-[20px] mt-1 flex items-center justify-center">
              {voice.activeTool ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-bb-violet/15 border border-bb-violet/35 text-[11px] font-medium text-bb-violet">
                  <Wrench size={11} className="animate-spin" />
                  <span>{TOOL_LABELS[voice.activeTool] || `Running ${voice.activeTool}…`}</span>
                </span>
              ) : supportingHint ? (
                <span className="text-xs text-bb-text-secondary">
                  {supportingHint}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Scrollable Transcript + Inline Error / Action Cards */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-3 scrollbar-thin pr-0.5">
          {voice.error && (
            <div className="p-3 rounded-xl bg-bb-coral/10 border border-bb-coral/40 text-xs text-bb-coral flex items-center justify-between gap-2.5">
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span className="font-medium leading-relaxed break-words">{voice.error}</span>
              </div>
              <Button size="sm" variant="secondary" onClick={handleReconnect} leftIcon={<RefreshCw size={11} />} className="shrink-0">
                Retry
              </Button>
            </div>
          )}

          <div className="rounded-2xl bg-bb-bg/50 border border-white/[0.06] p-3.5 sm:p-4 min-h-[136px] space-y-2.5">
            {voice.timeline.length === 0 ? (
              <div className="min-h-[104px] flex items-center justify-center text-center text-bb-text-secondary px-3">
                <p className="text-xs leading-relaxed">
                  {voice.status === 'connecting' || voice.status === 'reconnecting'
                    ? 'Connecting your live audio session…'
                    : 'Your live conversation transcript will appear here.'}
                </p>
              </div>
            ) : (
              voice.timeline.map((entry) =>
                entry.kind === 'transcript' ? (
                  entry.item.role === 'user' ? (
                    <div key={entry.id} className="flex justify-end">
                      <div
                        className={`max-w-[82%] rounded-2xl rounded-tr-sm bg-bb-violet/15 border border-bb-violet/25 px-3.5 py-2 text-[13px] leading-relaxed text-bb-text-primary break-words ${!entry.item.final ? 'opacity-80' : ''}`}
                      >
                        {entry.item.text}
                      </div>
                    </div>
                  ) : (
                    <div key={entry.id} className="flex items-start gap-3">
                      <div className="w-7 h-7 rounded-full bg-bb-violet/15 border border-bb-violet/30 flex items-center justify-center shrink-0 mt-0.5 text-bb-violet">
                        <Bot size={14} aria-hidden="true" />
                      </div>
                      <div
                        className={`min-w-0 flex-1 pt-0.5 text-[13px] leading-relaxed text-bb-text-primary/90 break-words ${!entry.item.final ? 'opacity-80' : ''}`}
                      >
                        {entry.item.text}
                      </div>
                    </div>
                  )
                ) : (
                  <div key={entry.id} className="py-0.5">
                    <ActionConfirmCard
                      action={entry.action}
                      compact
                      busy={voice.busyActionId === entry.action.id}
                      resolveCategoryEmoji={resolveCategoryEmoji}
                      onConfirm={(a) => voice.confirmAction(a.id, a.argsHash)}
                      onCancel={(a) => voice.cancelAction(a.id)}
                    />
                  </div>
                )
              )
            )}
            <div ref={transcriptEndRef} />
          </div>
        </div>
      </div>

      {/* Footer — Exact Order: Mute, End Call, Switch to Text */}
      <div className="shrink-0 px-5 sm:px-6 py-4 border-t border-white/[0.06] bg-bb-bg/30">
        <div className="flex items-start justify-center gap-8 sm:gap-10">
          <div className="flex flex-col items-center gap-1.5 w-20">
            <button
              type="button"
              onClick={voice.toggleMute}
              disabled={controlsDisabled}
              aria-label={voice.muted ? 'Unmute' : 'Mute'}
              aria-pressed={voice.muted}
              className={`w-12 h-12 rounded-full flex items-center justify-center border transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime ${
                voice.muted
                  ? 'bg-bb-coral/20 border-bb-coral/50 text-bb-coral hover:bg-bb-coral/30'
                  : 'bg-white/[0.07] border-white/[0.1] text-bb-text-primary hover:bg-white/[0.12]'
              }`}
            >
              {voice.muted ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <span className="text-[11px] font-medium text-bb-text-secondary whitespace-nowrap">
              {voice.muted ? 'Unmute' : 'Mute'}
            </span>
          </div>

          <div className="flex flex-col items-center gap-1.5 w-20 -mt-1">
            <button
              type="button"
              onClick={handleClose}
              aria-label="End Call"
              className="w-14 h-14 rounded-full bg-bb-coral text-white flex items-center justify-center shadow-[0_6px_24px_rgba(248,92,80,0.35)] hover:brightness-105 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime"
            >
              <PhoneOff size={20} />
            </button>
            <span className="text-[11px] font-medium text-bb-text-secondary whitespace-nowrap">
              End Call
            </span>
          </div>

          <div className="flex flex-col items-center gap-1.5 w-20">
            <button
              type="button"
              onClick={handleSwitchToText}
              aria-label="Switch to Text"
              className="w-12 h-12 rounded-full bg-white/[0.07] border border-white/[0.1] text-bb-text-primary flex items-center justify-center hover:bg-white/[0.12] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime"
            >
              <MessageSquare size={18} />
            </button>
            <span className="text-[11px] font-medium text-bb-text-secondary whitespace-nowrap">
              Switch to Text
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
