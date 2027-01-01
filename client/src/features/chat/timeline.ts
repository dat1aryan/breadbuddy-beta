import { AiPendingAction } from '../../lib/aiClient';

export interface TimelineMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  actionIds?: string[];
  streaming?: boolean;
  error?: boolean;
  intent?: string | null;
  route?: string | null;
}

export type ConversationTimelineEntry =
  | { kind: 'message'; id: string; message: TimelineMessage }
  | { kind: 'action'; id: string; action: AiPendingAction };

export interface LiveVoiceTimelineMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
  timestamp: string;
  seq?: number;
}

export type LiveVoiceTimelineEntry =
  | { kind: 'transcript'; id: string; item: LiveVoiceTimelineMessage }
  | { kind: 'action'; id: string; action: AiPendingAction };

const SQLITE_UTC_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

/**
 * Parses both SQLite UTC timestamps ("YYYY-MM-DD HH:MM:SS") and ISO-8601 strings
 * into accurate UTC epoch milliseconds.
 */
export function parseTimestampMs(ts?: string | null): number {
  if (!ts || typeof ts !== 'string') return 0;
  const trimmed = ts.trim();
  if (!trimmed) return 0;
  const normalized = SQLITE_UTC_RE.test(trimmed) ? `${trimmed.replace(' ', 'T')}Z` : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dedupeAndSortActions(actions: AiPendingAction[]): AiPendingAction[] {
  const byId = new Map<string, { action: AiPendingAction; index: number }>();
  for (let i = 0; i < actions.length; i++) {
    const incoming = actions[i];
    if (!incoming?.id) continue;
    const existing = byId.get(incoming.id);
    if (existing) {
      // Never regress a resolved status back to pending on stale duplicate payloads,
      // and preserve original createdAt so status updates never reorder the card.
      const keepExistingStatus =
        existing.action.status !== 'pending' && incoming.status === 'pending';
      byId.set(incoming.id, {
        index: existing.index,
        action: {
          ...existing.action,
          ...incoming,
          status: keepExistingStatus ? existing.action.status : incoming.status,
          resolvedAt: keepExistingStatus
            ? (existing.action.resolvedAt ?? incoming.resolvedAt)
            : (incoming.resolvedAt ?? existing.action.resolvedAt),
          createdAt: existing.action.createdAt || incoming.createdAt,
        },
      });
    } else {
      byId.set(incoming.id, { action: incoming, index: i });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      const diff = parseTimestampMs(a.action.createdAt) - parseTimestampMs(b.action.createdAt);
      if (diff !== 0) return diff;
      return a.index - b.index;
    })
    .map((entry) => entry.action);
}

/**
 * Builds a single chronological conversation timeline interleaving messages and
 * financial actions in their original creation positions. Actions are never pinned
 * to the bottom and never reordered when their status changes.
 */
export function buildConversationTimeline(
  messages: TimelineMessage[],
  actions: AiPendingAction[],
): ConversationTimelineEntry[] {
  const sortedActions = dedupeAndSortActions(actions);
  if (sortedActions.length === 0) {
    return messages.map((message) => ({ kind: 'message', id: `msg-${message.id}`, message }));
  }
  if (messages.length === 0) {
    return sortedActions.map((action) => ({ kind: 'action', id: action.id, action }));
  }

  // Group explicitly linked actions by originating message ID
  const linkedByMsgId = new Map<string, AiPendingAction[]>();
  const linkedActionIds = new Set<string>();

  for (const action of sortedActions) {
    const owner = messages.find((m) => m.actionIds?.includes(action.id));
    if (owner) {
      linkedActionIds.add(action.id);
      const list = linkedByMsgId.get(owner.id) ?? [];
      list.push(action);
      linkedByMsgId.set(owner.id, list);
    }
  }

  // Compute insertion slots (0 = before messages[0], i + 1 = after messages[i]) for unlinked actions
  const msgTimes = messages.map((m) => parseTimestampMs(m.createdAt));
  const streamingIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].streaming) return i;
    }
    return -1;
  })();

  const unlinkedAfterIdx = new Map<number, AiPendingAction[]>();
  const pushAtSlot = (slot: number, action: AiPendingAction) => {
    const list = unlinkedAfterIdx.get(slot) ?? [];
    list.push(action);
    unlinkedAfterIdx.set(slot, list);
  };

  for (const action of sortedActions) {
    if (linkedActionIds.has(action.id)) continue;
    const actionMs = parseTimestampMs(action.createdAt);

    // Mid-stream proposal before onDone links actionIds onto the assistant message
    if (streamingIdx >= 0 && actionMs >= msgTimes[streamingIdx] - 2000) {
      pushAtSlot(streamingIdx + 1, action);
      continue;
    }

    // Place after the last message at or before actionMs, respecting same-second action_resolution ordering
    let insertSlot = 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const mMs = msgTimes[i];
      // Legacy 1-second SQLite UTC precision tie-breaker: an action_resolution
      // message from the same second belongs immediately after the action card.
      if (
        m.route === 'action_resolution' &&
        Math.floor(mMs / 1000) === Math.floor(actionMs / 1000)
      ) {
        break;
      }
      if (mMs <= actionMs) {
        insertSlot = i + 1;
      } else {
        break;
      }
    }
    pushAtSlot(insertSlot, action);
  }

  const timeline: ConversationTimelineEntry[] = [];
  const emittedActionIds = new Set<string>();

  const emitAction = (action: AiPendingAction) => {
    if (emittedActionIds.has(action.id)) return;
    emittedActionIds.add(action.id);
    timeline.push({ kind: 'action', id: action.id, action });
  };

  // Actions before messages[0]
  for (const action of unlinkedAfterIdx.get(0) ?? []) {
    emitAction(action);
  }

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    timeline.push({ kind: 'message', id: `msg-${message.id}`, message });

    // Linked actions stay anchored immediately after their originating message
    for (const action of linkedByMsgId.get(message.id) ?? []) {
      emitAction(action);
    }

    // Unlinked actions chronologically falling after this message
    for (const action of unlinkedAfterIdx.get(i + 1) ?? []) {
      emitAction(action);
    }
  }

  // Defensive fallback — ensure no action is ever dropped
  for (const action of sortedActions) {
    emitAction(action);
  }

  return timeline;
}

/**
 * Builds a single chronological timeline for Live Voice transcripts and action cards.
 * Uses explicit monotonic sequence numbers when available so same-millisecond events
 * stay locked in exact arrival order across status updates.
 */
export function buildLiveVoiceTimeline(
  transcripts: LiveVoiceTimelineMessage[],
  actions: AiPendingAction[],
  actionOrder?: Record<string, number>,
): LiveVoiceTimelineEntry[] {
  const sortedActions = dedupeAndSortActions(actions);

  type Tagged = {
    entry: LiveVoiceTimelineEntry;
    seq?: number;
    tsMs: number;
    tie: number;
  };

  const tagged: Tagged[] = [];
  let tie = 0;

  for (const item of transcripts) {
    tagged.push({
      entry: { kind: 'transcript', id: `tr-${item.id}`, item },
      seq: typeof item.seq === 'number' ? item.seq : undefined,
      tsMs: parseTimestampMs(item.timestamp),
      tie: tie++,
    });
  }

  for (const action of sortedActions) {
    const order = actionOrder && typeof actionOrder[action.id] === 'number'
      ? actionOrder[action.id]
      : undefined;
    tagged.push({
      entry: { kind: 'action', id: action.id, action },
      seq: order,
      tsMs: parseTimestampMs(action.createdAt),
      tie: tie++,
    });
  }

  tagged.sort((a, b) => {
    if (a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    if (a.tsMs !== b.tsMs) {
      return a.tsMs - b.tsMs;
    }
    return a.tie - b.tie;
  });

  return tagged.map((t) => t.entry);
}
