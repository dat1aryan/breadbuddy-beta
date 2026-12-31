import { useCallback, useEffect, useRef, useState } from 'react';
import { aiClient, AiApiError, Personality } from '../lib/aiClient';

export type DictationState = 'idle' | 'recording' | 'transcribing' | 'error';

export interface UseVoiceDictationOptions {
  personality?: Personality;
  conversationId?: string;
  onTranscript: (transcript: string) => void;
  onError?: (message: string) => void;
}

function pickSupportedMimeType(): {
  recorderMime: string;
  apiMime: 'audio/webm' | 'audio/mp4' | 'audio/ogg' | 'audio/wav';
} {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return { recorderMime: 'audio/webm', apiMime: 'audio/webm' };
  }
  const candidates: Array<{
    recorderMime: string;
    apiMime: 'audio/webm' | 'audio/mp4' | 'audio/ogg' | 'audio/wav';
  }> = [
    { recorderMime: 'audio/webm;codecs=opus', apiMime: 'audio/webm' },
    { recorderMime: 'audio/webm', apiMime: 'audio/webm' },
    { recorderMime: 'audio/mp4', apiMime: 'audio/mp4' },
    { recorderMime: 'audio/ogg;codecs=opus', apiMime: 'audio/ogg' },
    { recorderMime: 'audio/ogg', apiMime: 'audio/ogg' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(c.recorderMime)) {
      return c;
    }
  }
  return { recorderMime: '', apiMime: 'audio/webm' };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export function useVoiceDictation({
  personality,
  conversationId,
  onTranscript,
  onError,
}: UseVoiceDictationOptions) {
  const [state, setState] = useState<DictationState>('idle');
  const [durationMs, setDurationMs] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const apiMimeRef = useRef<'audio/webm' | 'audio/mp4' | 'audio/ogg' | 'audio/wav'>('audio/webm');

  const isSupported =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const cleanupTracks = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      cleanupTracks();
    };
  }, [cleanupTracks]);

  const reportError = useCallback(
    (msg: string) => {
      setError(msg);
      setState('error');
      onError?.(msg);
    },
    [onError]
  );

  const startRecording = useCallback(async () => {
    if (!isSupported) {
      reportError('Voice recording is not supported in this browser.');
      return;
    }
    if (state === 'recording' || state === 'transcribing') return;

    setError(null);
    cancelledRef.current = false;
    chunksRef.current = [];
    setDurationMs(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const { recorderMime, apiMime } = pickSupportedMimeType();
      apiMimeRef.current = apiMime;

      const recorder = recorderMime
        ? new MediaRecorder(stream, { mimeType: recorderMime })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        cleanupTracks();
        reportError('Microphone recording encountered an error.');
      };

      recorder.onstop = async () => {
        const wasCancelled = cancelledRef.current;
        const elapsed = Date.now() - startedAtRef.current;
        const recordedChunks = chunksRef.current.slice();
        chunksRef.current = [];
        cleanupTracks();

        if (wasCancelled) {
          setState('idle');
          setDurationMs(0);
          return;
        }

        const blob = new Blob(recordedChunks, { type: apiMimeRef.current });
        if (blob.size < 250 || elapsed < 250) {
          reportError('Recording was too short or empty. Hold or speak clearly and try again.');
          return;
        }

        setState('transcribing');
        try {
          const audioBase64 = await blobToBase64(blob);
          const res = await aiClient.transcribeAudio({
            audioBase64,
            mimeType: apiMimeRef.current,
            conversationId,
            personality,
            autoSend: false,
          });
          const cleaned = (res.transcript || '').trim();
          if (!cleaned) {
            reportError("Couldn't catch any speech in that clip. Please try again.");
            return;
          }
          setState('idle');
          setDurationMs(0);
          onTranscript(cleaned);
        } catch (err) {
          const msg =
            err instanceof AiApiError
              ? err.message
              : 'Could not transcribe audio right now. Try typing your message instead.';
          reportError(msg);
        }
      };

      startedAtRef.current = Date.now();
      recorder.start(250);
      setState('recording');

      timerRef.current = window.setInterval(() => {
        const elapsed = Date.now() - startedAtRef.current;
        setDurationMs(elapsed);
        // Auto-stop at 60s to keep inline audio payload well below 20MB limit
        if (elapsed >= 60_000 && mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
      }, 200);
    } catch (err) {
      cleanupTracks();
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        reportError('Microphone permission denied. Allow mic access in your browser settings to dictate.');
      } else if (err instanceof DOMException && err.name === 'NotFoundError') {
        reportError('No microphone found on this device.');
      } else {
        reportError('Could not access microphone. Please check your device settings.');
      }
    }
  }, [isSupported, state, cleanupTracks, reportError, conversationId, personality, onTranscript]);

  const stopAndTranscribe = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      cancelledRef.current = false;
      mediaRecorderRef.current.stop();
    }
  }, []);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupTracks();
      }
    } else {
      cleanupTracks();
    }
    setState('idle');
    setDurationMs(0);
    setError(null);
  }, [cleanupTracks]);

  const clearError = useCallback(() => {
    setError(null);
    if (state === 'error') setState('idle');
  }, [state]);

  return {
    state,
    durationMs,
    error,
    isSupported,
    startRecording,
    stopAndTranscribe,
    cancelRecording,
    clearError,
  };
}
