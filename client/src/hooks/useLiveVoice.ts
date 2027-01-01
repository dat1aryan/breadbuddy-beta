import { useCallback, useEffect, useRef, useState } from 'react';
import { aiClient, AiPendingAction, MutationHint, Personality } from '../lib/aiClient';
import { getToken } from '../lib/auth';
import { AI_MUTATED_EVENT } from './useAmbientInsights';
import {
  buildConversationTimeline,
  buildLiveVoiceTimeline,
  TimelineMessage,
} from '../features/chat/timeline';

export type LiveVoiceStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'thinking'
  | 'reconnecting'
  | 'error'
  | 'closed';

export interface LiveTranscriptItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
  timestamp: string;
  seq?: number;
}

export interface LiveVoiceSessionMeta {
  sessionId: string;
  conversationId: string;
  voice: string;
  model: string;
}

const WORKLET_PROCESSOR_CODE = `
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.muted = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'set_muted') {
        this.muted = Boolean(event.data.muted);
      }
    };
  }
  process(inputs) {
    if (this.muted) return true;
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('bb-pcm16-capture', Pcm16CaptureProcessor);
`;

const UNMUTE_DRAIN_MS = 140;
const BARGE_IN_RMS_THRESHOLD = 0.055;
const BARGE_IN_REQUIRED_FRAMES = 2;
const INTERRUPT_SUPPRESS_MS = 900;

function downsampleTo16kPcm16(input: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / targetRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      sum += input[i];
      count++;
    }
    const sample = count > 0 ? sum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToFloat32FromPcm16(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 / 32768;
  }
  return out;
}

export interface StartLiveCallOptions {
  switching?: boolean;
  personality: Personality;
  conversationId?: string;
  initialMessages?: TimelineMessage[];
  initialActions?: AiPendingAction[];
}

export function useLiveVoice() {
  const [status, setStatus] = useState<LiveVoiceStatus>('idle');
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestedTone, requestTone] = useState<Personality | null>(null);
  const [sessionMeta, setSessionMeta] = useState<LiveVoiceSessionMeta | null>(null);
  const [transcripts, setTranscripts] = useState<LiveTranscriptItem[]>([]);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<AiPendingAction[]>([]);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [inputLevel, setInputLevel] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const mutedRef = useRef(false);
  const statusRef = useRef<LiveVoiceStatus>('idle');
  const activeToolRef = useRef<string | null>(null);
  const busyActionIdRef = useRef<string | null>(null);
  const pendingActionsRef = useRef<AiPendingAction[]>([]);
  const timelineSeqRef = useRef(0);
  const actionOrderRef = useRef<Record<string, number>>({});
  const unmuteReadyAtRef = useRef(0);
  const bargeInFramesRef = useRef(0);
  const suppressPlaybackUntilRef = useRef(0);
  const closingIntentionallyRef = useRef(false);
  const lastOptsRef = useRef<StartLiveCallOptions | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);

  useEffect(() => {
    busyActionIdRef.current = busyActionId;
  }, [busyActionId]);

  useEffect(() => {
    pendingActionsRef.current = pendingActions;
  }, [pendingActions]);

  // Capture audio refs
  const captureCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const scriptNodeRef = useRef<ScriptProcessorNode | null>(null);
  const workletUrlRef = useRef<string | null>(null);
  const pcmBufferRef = useRef<number[]>([]);

  // Playback audio refs
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const flushPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
  }, []);

  const stopAudioCapture = useCallback(() => {
    pcmBufferRef.current = [];
    setInputLevel(0);
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      workletNodeRef.current = null;
    }
    if (scriptNodeRef.current) {
      try {
        scriptNodeRef.current.onaudioprocess = null;
        scriptNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      scriptNodeRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      micStreamRef.current = null;
    }
    if (captureCtxRef.current) {
      captureCtxRef.current.close().catch(() => {});
      captureCtxRef.current = null;
    }
    if (workletUrlRef.current) {
      URL.revokeObjectURL(workletUrlRef.current);
      workletUrlRef.current = null;
    }
  }, []);

  const stopPlaybackContext = useCallback(() => {
    flushPlaybackQueue();
    if (playbackCtxRef.current) {
      playbackCtxRef.current.close().catch(() => {});
      playbackCtxRef.current = null;
    }
  }, [flushPlaybackQueue]);

  const sendFrame = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const enqueuePlaybackPcm16 = useCallback((pcm16Base64: string, sampleRate = 24000) => {
    try {
      let ctx = playbackCtxRef.current;
      if (!ctx || ctx.state === 'closed') {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AudioCtx({ sampleRate });
        playbackCtxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const float32 = base64ToFloat32FromPcm16(pcm16Base64);
      if (float32.length === 0) return;

      const audioBuffer = ctx.createBuffer(1, float32.length, sampleRate);
      audioBuffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startTime = Math.max(now + 0.015, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startTime + audioBuffer.duration;

      activeSourcesRef.current.add(source);
      setStatus('speaking');

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0) {
          setStatus((cur) => (cur === 'speaking' ? 'listening' : cur));
        }
      };

      source.start(startTime);
    } catch {
      // Ignore transient decode glitch
    }
  }, []);

  const startAudioCapture = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    micStreamRef.current = stream;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !mutedRef.current;
    });

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    captureCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const CHUNK_SAMPLES = 1600; // 100ms at 16kHz

    const handleFloatChunk = (floatData: Float32Array) => {
      // Strictly discard any frame captured while muted or during post-unmute drain window
      if (mutedRef.current || performance.now() < unmuteReadyAtRef.current) {
        pcmBufferRef.current = [];
        bargeInFramesRef.current = 0;
        setInputLevel(0);
        return;
      }

      // Compute RMS level for orb visualizer & natural voice interruption detection
      let sumSq = 0;
      for (let i = 0; i < floatData.length; i++) {
        sumSq += floatData[i] * floatData[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, floatData.length));
      setInputLevel(Math.min(1, rms * 5.5));

      // Natural voice interruption (barge-in): cut AI playback immediately on sustained user speech
      if ((activeSourcesRef.current.size > 0 || statusRef.current === 'speaking') && !activeToolRef.current) {
        if (rms >= BARGE_IN_RMS_THRESHOLD) {
          bargeInFramesRef.current += 1;
          if (bargeInFramesRef.current >= BARGE_IN_REQUIRED_FRAMES) {
            bargeInFramesRef.current = 0;
            flushPlaybackQueue();
            suppressPlaybackUntilRef.current = performance.now() + INTERRUPT_SUPPRESS_MS;
            statusRef.current = 'listening';
            setStatus('listening');
          }
        } else {
          bargeInFramesRef.current = 0;
        }
      } else {
        bargeInFramesRef.current = 0;
      }

      const pcm16 = downsampleTo16kPcm16(floatData, ctx.sampleRate);
      for (let i = 0; i < pcm16.length; i++) {
        pcmBufferRef.current.push(pcm16[i]);
      }

      while (pcmBufferRef.current.length >= CHUNK_SAMPLES) {
        const slice = new Int16Array(pcmBufferRef.current.splice(0, CHUNK_SAMPLES));
        const pcm16Base64 = int16ToBase64(slice);
        sendFrame({
          type: 'audio_chunk',
          pcm16Base64,
          sampleRate: 16000,
        });
      }
    };

    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        workletUrlRef.current = url;
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, 'bb-pcm16-capture');
        workletNodeRef.current = node;
        node.port.postMessage({ type: 'set_muted', muted: mutedRef.current });
        node.port.onmessage = (event) => {
          if (event.data instanceof Float32Array) {
            handleFloatChunk(event.data);
          }
        };
        source.connect(node);
        // Connect to a muted gain node so Chrome keeps processing the graph without echoing mic
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        node.connect(silentGain);
        silentGain.connect(ctx.destination);
        return;
      } catch {
        // Fallback to ScriptProcessorNode below
      }
    }

    const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
    scriptNodeRef.current = scriptNode;
    scriptNode.onaudioprocess = (event) => {
      const channelData = event.inputBuffer.getChannelData(0);
      handleFloatChunk(channelData);
    };
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    source.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(ctx.destination);
  }, [flushPlaybackQueue, sendFrame]);

  const upsertTranscript = useCallback((role: 'user' | 'assistant', text: string, final: boolean) => {
    if (!text) return;
    // Capture sequence synchronously so React 18 batched state updaters preserve exact
    // arrival order relative to interleaved action_proposed / action_resolved frames.
    const arrivalSeq = ++timelineSeqRef.current;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role && !last.final) {
        const updated = [...prev];
        const merged = text.startsWith(last.text) ? text : `${last.text}${text}`;
        updated[updated.length - 1] = {
          ...last,
          text: merged,
          final,
        };
        return updated;
      }
      const trimmedStart = text.trimStart();
      if (!trimmedStart) return prev;
      return [
        ...prev.slice(-39),
        {
          id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role,
          text: trimmedStart,
          final,
          timestamp: new Date().toISOString(),
          seq: arrivalSeq,
        },
      ];
    });
  }, []);

  const connectSocket = useCallback(
    async (opts: StartLiveCallOptions, isReconnect = false) => {
      const token = getToken();
      if (!token) {
        setError('Please sign in again to start a Live Voice call.');
        setStatus('error');
        return;
      }

      closingIntentionallyRef.current = false;
      setError(null);
      setStatus(isReconnect ? 'reconnecting' : 'connecting');

      try {
        await startAudioCapture();
        if (closingIntentionallyRef.current) { stopAudioCapture(); return; }
      } catch (err) {
        stopAudioCapture();
        if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          setError('Microphone permission denied. Allow mic access to talk with AI Bro.');
        } else if (err instanceof DOMException && err.name === 'NotFoundError') {
          setError('No microphone detected on this device.');
        } else {
          setError('Could not initialize microphone audio.');
        }
        setStatus('error');
        return;
      }

      const wsUrl = aiClient.getLiveVoiceWsUrl();
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(
          JSON.stringify({
            type: 'auth',
            token,
            personality: opts.personality,
            switching: opts.switching,
            conversationId: opts.conversationId,
            muted: mutedRef.current,
          })
        );
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type || '');

        switch (type) {
          case 'switch_voice':
            if (['coach','professional','calm','bestie'].includes(String(msg.personality))) {
              requestTone(msg.personality as Personality);
            }
            break;
          case 'ready':
            reconnectAttemptsRef.current = 0;
            if (typeof msg.conversationId === 'string') {
              lastOptsRef.current = { ...opts, conversationId: msg.conversationId };
            }
            setSessionMeta({
              sessionId: String(msg.sessionId || ''),
              conversationId: String(msg.conversationId || opts.conversationId || ''),
              voice: String(msg.voice || ''),
              model: String(msg.model || ''),
            });
            setStatus('listening');
            break;

          case 'audio_chunk':
            if (performance.now() < suppressPlaybackUntilRef.current) {
              break;
            }
            if (typeof msg.pcm16Base64 === 'string') {
              enqueuePlaybackPcm16(
                msg.pcm16Base64,
                typeof msg.sampleRate === 'number' ? msg.sampleRate : 24000
              );
            }
            break;

          case 'transcript_in':
            if (typeof msg.text === 'string') {
              upsertTranscript('user', msg.text, Boolean(msg.final));
            }
            break;

          case 'transcript_out':
            if (typeof msg.text === 'string') {
              upsertTranscript('assistant', msg.text, Boolean(msg.final));
            }
            break;

          case 'interrupted':
            suppressPlaybackUntilRef.current = 0;
            bargeInFramesRef.current = 0;
            flushPlaybackQueue();
            setActiveTool(null);
            setStatus('listening');
            break;

          case 'tool_status': {
            const toolName = typeof msg.tool === 'string' ? msg.tool : '';
            const toolState = typeof msg.status === 'string' ? msg.status : '';
            if (toolState === 'running' || toolState === 'started' || toolState === 'start') {
              setActiveTool(toolName || 'Checking finances');
              setStatus('thinking');
            } else {
              setActiveTool(null);
              setStatus((cur) => (cur === 'thinking' ? 'listening' : cur));
            }
            break;
          }

          case 'action_proposed':
            if (msg.action && typeof msg.action === 'object') {
              const action = msg.action as AiPendingAction;
              if (action.id && actionOrderRef.current[action.id] === undefined) {
                actionOrderRef.current[action.id] = ++timelineSeqRef.current;
              }
              setPendingActions((prev) => {
                const idx = prev.findIndex((a) => a.id === action.id);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = {
                    ...prev[idx],
                    ...action,
                    createdAt: prev[idx].createdAt || action.createdAt,
                  };
                  return next;
                }
                return [...prev, action];
              });
            }
            break;

          case 'action_resolved':
            if (msg.action && typeof msg.action === 'object') {
              const resolved = msg.action as AiPendingAction;
              if (busyActionIdRef.current === resolved.id) {
                setBusyActionId(null);
              }
              if (resolved.id && actionOrderRef.current[resolved.id] === undefined) {
                actionOrderRef.current[resolved.id] = ++timelineSeqRef.current;
              }
              setPendingActions((prev) => {
                const idx = prev.findIndex((a) => a.id === resolved.id);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = {
                    ...prev[idx],
                    ...resolved,
                    createdAt: prev[idx].createdAt || resolved.createdAt,
                  };
                  return next;
                }
                return [...prev, resolved];
              });
            }
            if (typeof msg.error === 'string' && msg.error.trim()) {
              setError(msg.error.trim());
            }
            if (msg.mutated && typeof msg.mutated === 'object') {
              window.dispatchEvent(
                new CustomEvent<MutationHint>(AI_MUTATED_EVENT, {
                  detail: msg.mutated as MutationHint,
                })
              );
            }
            break;

          case 'error': {
            setBusyActionId(null);
            const errMsg = typeof msg.message === 'string' ? msg.message : 'Live voice connection error.';
            setError(errMsg);
            const code = typeof msg.code === 'string' ? msg.code : '';
            if (code === 'CONSENT_REQUIRED' || code === 'AUTH_FAILED' || code === 'NOT_CONFIGURED' || code === 'RATE_LIMITED') {
              closingIntentionallyRef.current = true;
              setStatus('error');
            }
            break;
          }

          case 'closed': {
            setBusyActionId(null);
            closingIntentionallyRef.current = true;
            const reason = typeof msg.reason === 'string' ? msg.reason : '';
            if (reason && reason !== 'client_ended' && reason !== 'normal') {
              setError(reason);
            }
            setStatus('closed');
            break;
          }

          default:
            break;
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        if (!closingIntentionallyRef.current) {
          setError('Live voice connection was interrupted.');
        }
      };

      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        stopAudioCapture();
        flushPlaybackQueue();
        setBusyActionId(null);
        wsRef.current = null;

        if (closingIntentionallyRef.current || ev.code === 1000 || ev.code === 4001 || ev.code === 4003) {
          setStatus((cur) => (cur === 'error' ? 'error' : 'closed'));
          return;
        }

        // Attempt one graceful recovery on unexpected drop
        if (reconnectAttemptsRef.current < 1 && lastOptsRef.current) {
          reconnectAttemptsRef.current += 1;
          setStatus('reconnecting');
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            if (lastOptsRef.current && !closingIntentionallyRef.current) {
              void connectSocket(lastOptsRef.current, true);
            }
          }, 1200);
        } else {
          setError('Voice call disconnected. You can reconnect or switch to Text Chat.');
          setStatus('error');
        }
      };
    },
    [startAudioCapture, stopAudioCapture, enqueuePlaybackPcm16, upsertTranscript, flushPlaybackQueue]
  );

  const applyMicMuteState = useCallback(
    (nextMuted: boolean, notifyServer = true) => {
      mutedRef.current = nextMuted;
      pcmBufferRef.current = [];
      bargeInFramesRef.current = 0;
      setMuted(nextMuted);
      if (nextMuted) {
        setInputLevel(0);
      } else {
        unmuteReadyAtRef.current = performance.now() + UNMUTE_DRAIN_MS;
      }
      if (micStreamRef.current) {
        micStreamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = !nextMuted;
        });
      }
      if (workletNodeRef.current) {
        try {
          workletNodeRef.current.port.postMessage({ type: 'set_muted', muted: nextMuted });
        } catch {
          // ignore if port already closed
        }
      }
      if (notifyServer) {
        sendFrame({ type: 'mute_state', muted: nextMuted });
      }
    },
    [sendFrame]
  );

  const startCall = useCallback(
    async (opts: StartLiveCallOptions) => {
      requestTone(null);
      lastOptsRef.current = opts;
      reconnectAttemptsRef.current = 0;
      suppressPlaybackUntilRef.current = 0;
      bargeInFramesRef.current = 0;
      if (!opts.switching) {
        timelineSeqRef.current = 0;
        actionOrderRef.current = {};
        if (
          opts.conversationId &&
          ((opts.initialMessages && opts.initialMessages.length > 0) ||
            (opts.initialActions && opts.initialActions.length > 0))
        ) {
          const seeded = buildConversationTimeline(
            opts.initialMessages ?? [],
            opts.initialActions ?? [],
          );
          const seededTranscripts: LiveTranscriptItem[] = [];
          const seededActions: AiPendingAction[] = [];
          for (const entry of seeded) {
            const seq = ++timelineSeqRef.current;
            if (entry.kind === 'message') {
              seededTranscripts.push({
                id: entry.message.id,
                role: entry.message.role,
                text: entry.message.content,
                final: true,
                timestamp: entry.message.createdAt,
                seq,
              });
            } else {
              actionOrderRef.current[entry.action.id] = seq;
              seededActions.push(entry.action);
            }
          }
          setTranscripts(seededTranscripts.slice(-40));
          setPendingActions(seededActions);
        } else {
          setTranscripts([]);
          setPendingActions([]);
        }
      }
      setBusyActionId(null);
      setActiveTool(null);
      setSessionMeta(null);
      if (!opts.switching) {
        unmuteReadyAtRef.current = 0;
        applyMicMuteState(false, false);
      }
      await connectSocket(opts, false);
    },
    [applyMicMuteState, connectSocket]
  );

  const endCall = useCallback(() => {
    closingIntentionallyRef.current = true;
    suppressPlaybackUntilRef.current = 0;
    bargeInFramesRef.current = 0;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    sendFrame({ type: 'end' });
    if (wsRef.current) {
      try {
        wsRef.current.close(1000, 'user_ended');
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    stopAudioCapture();
    stopPlaybackContext();
    setBusyActionId(null);
    setActiveTool(null);
    setSessionMeta(null);
    setStatus('closed');
  }, [sendFrame, stopAudioCapture, stopPlaybackContext]);

  const toggleMute = useCallback(() => {
    applyMicMuteState(!mutedRef.current, true);
  }, [applyMicMuteState]);

  const interrupt = useCallback(() => {
    bargeInFramesRef.current = 0;
    suppressPlaybackUntilRef.current = performance.now() + INTERRUPT_SUPPRESS_MS;
    flushPlaybackQueue();
    sendFrame({ type: 'interrupt' });
    setStatus((cur) => (cur === 'speaking' || cur === 'thinking' ? 'listening' : cur));
  }, [flushPlaybackQueue, sendFrame]);

  const sendTextTurn = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      upsertTranscript('user', trimmed, true);
      sendFrame({ type: 'text_turn', text: trimmed });
      setStatus('thinking');
    },
    [sendFrame, upsertTranscript]
  );

  const confirmAction = useCallback(
    (actionId: string, argsHash: string) => {
      if (busyActionIdRef.current) return;
      const target = pendingActionsRef.current.find((a) => a.id === actionId);
      if (target && target.status !== 'pending') return;
      setBusyActionId(actionId);
      sendFrame({ type: 'confirm_action', actionId, argsHash });
    },
    [sendFrame]
  );

  const cancelAction = useCallback(
    (actionId: string) => {
      if (busyActionIdRef.current) return;
      const target = pendingActionsRef.current.find((a) => a.id === actionId);
      if (target && target.status !== 'pending') return;
      setBusyActionId(actionId);
      sendFrame({ type: 'cancel_action', actionId });
    },
    [sendFrame]
  );

  useEffect(() => {
    return () => {
      closingIntentionallyRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, 'unmount');
        } catch {
          // ignore
        }
      }
      stopAudioCapture();
      stopPlaybackContext();
    };
  }, [stopAudioCapture, stopPlaybackContext]);

  const timeline = buildLiveVoiceTimeline(transcripts, pendingActions, actionOrderRef.current);

  return {
    status,
    muted,
    error,
    requestedTone,
    sessionMeta,
    transcripts,
    timeline,
    activeTool,
    pendingActions,
    busyActionId,
    inputLevel,
    startCall,
    endCall,
    toggleMute,
    interrupt,
    sendTextTurn,
    confirmAction,
    cancelAction,
  };
}
