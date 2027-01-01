import { api } from '../lib/api';
import { getToken, getUser } from '../lib/auth';

const fields = [
  'transactions',
  'goals',
  'cycle_start',
  'subscriptions',
  'categories',
  'prefs',
  'profile',
  'avatar',
  'join_date',
  'settings',
  'xp',
  'level',
  'achievements',
  'streak',
];
const keysFor = (id: number) => fields.map((field) => `breadbuddy_${field}_${id}`);
const marker = (key: string) => 'sync.v1.' + key;
type Meta = { revision: string | null; pending?: boolean };
type Changes = Record<string, string | null>;
type Snapshot = Awaited<ReturnType<typeof api.getKVAll>>;
const metadata = (key: string): Meta | null => JSON.parse(localStorage.getItem(marker(key)) ?? 'null');
const saveMeta = (key: string, meta: Meta) => localStorage.setItem(marker(key), JSON.stringify(meta));
const write = (key: string, value: string | null) =>
  value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);

export type SyncStatus = { message: string; conflicts?: string[] };
export const syncEvent = 'breadbuddy-sync-pending';

// Persist dirty flags before replacing values, so reloads and offline restarts
// cannot accidentally classify a local edit as a clean cache entry.
export function saveBatch(changes: Changes) {
  const id = getUser()?.id;
  if (!id || Object.keys(changes).some((k) => !keysFor(id).includes(k))) throw new Error('Account changed.');
  const before = new Map<string, string | null>();
  try {
    for (const [key, value] of Object.entries(changes)) {
      if (localStorage.getItem(key) === value) continue;
      before.set(marker(key), localStorage.getItem(marker(key)));
      before.set(key, localStorage.getItem(key));
      saveMeta(key, { revision: metadata(key)?.revision ?? null, pending: true });
      write(key, value);
    }
  } catch (error) {
    for (const [key, value] of [...before].reverse()) write(key, value);
    throw error;
  }
  if (before.size) window.dispatchEvent(new Event(syncEvent));
}

export function startSync(id: number, report: (status: SyncStatus) => void, refresh: () => void) {
  const token = getToken();
  const active = () => !stopped && !!token && token === getToken() && getUser()?.id === id;
  const keys = keysFor(id);
  let stopped = false,
    running = false,
    again = false;
  let timer: number,
    attempt = 0;
  let conflict: { remote: Snapshot; keys: string[] } | undefined;

  const schedule = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, ms);
  };
  const pending = () => {
    if (!conflict) report({ message: 'Saved on this device · Sync pending' });
    schedule(250);
  };

  async function reconcile() {
    if (!active()) return;
    const remote = await api.getKVAll();
    if (!active()) return;
    if (!remote.data || !remote.revisions) throw new Error('Invalid server response');
    const changes: Changes = {},
      revisions: Changes = {};
    const conflicts: string[] = [];
    // Deposits and renewals pair a receipt with a goal or billing cursor.
    // Resolve conflicts together to avoid applying only half of a change.
    const financialKeys = [`breadbuddy_transactions_${id}`, `breadbuddy_goals_${id}`, `breadbuddy_subscriptions_${id}`];
    const linkedConflict = financialKeys.some((key) => {
      const local = localStorage.getItem(key);
      const meta = metadata(key);
      return (
        (meta?.pending || (!meta && local !== null)) &&
        local !== (remote.data[key] ?? null) &&
        (meta?.revision ?? null) !== (remote.revisions[key] ?? null)
      );
    });
    let changed = false;
    const touched = new Set<string>();
    for (const key of keys) {
      const meta = metadata(key);
      const local = localStorage.getItem(key);
      const server = remote.data[key] ?? null;
      const revision = remote.revisions[key] ?? null;
      if (linkedConflict && financialKeys.includes(key) && (meta || local !== null) && local !== server) {
        conflicts.push(key);
      } else if (local === server) {
        if (meta?.pending || (meta?.revision ?? null) !== revision) saveMeta(key, { revision });
      } else if (meta?.pending || (!meta && local !== null)) {
        // Legacy caches have no version. Never guess which differing copy is newer.
        if ((meta?.revision ?? null) !== revision) conflicts.push(key);
        else {
          changes[key] = local;
          revisions[key] = revision;
        }
      } else {
        write(key, server);
        saveMeta(key, { revision });
        touched.add(key);
        changed = true;
      }
    }
    if (changed) refresh();
    if (conflicts.length) {
      conflict = { remote, keys: conflicts };
      report({ message: 'Changes on two devices. Choose which copy to keep.', conflicts });
      return;
    }
    conflict = undefined;
    if (Object.keys(changes).length) {
      const result = await api.syncKV(changes, revisions);
      if (!active()) return;
      if (!result.ok || !result.revisions) throw new Error('Missing acknowledgement');
      for (const [key, value] of Object.entries(changes)) {
        // A later edit may have arrived while the network request was in flight.
        const dirty = localStorage.getItem(key) !== value;
        saveMeta(key, { revision: result.revisions[key], pending: dirty });
        if (dirty) again = true;
        else touched.add(key);
      }
    }
    if ([...touched].some(key => /breadbuddy_(transactions|subscriptions|goals|cycle_start)_/.test(key))) {
      window.dispatchEvent(new Event('budget-committed'));
    }
    attempt = 0;
    report({ message: again ? 'Sync pending' : '' });
  }

  async function run() {
    if (!active()) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      if (navigator.locks) await navigator.locks.request('breadbuddy-sync-' + id, reconcile);
      else await reconcile();
    } catch (error) {
      if (!active()) return;
      const status = (error as { status?: number }).status;
      report({
        message:
          status === 400 || status === 413
            ? 'Sync rejected. Keep your local copy and check your data or backup size.'
            : 'Sync paused · Local changes kept on this device. Retrying automatically.',
      });
      schedule(Math.min(60000, 2000 * 2 ** attempt++));
    } finally {
      running = false;
      if (again && active()) {
        again = false;
        schedule(50);
      }
    }
  }

  function resolve(choice: 'local' | 'server') {
    if (!active() || !conflict || running) return;
    const { remote, keys } = conflict;
    if (
      !window.confirm(
        'Replace the conflicting records with the ' +
          choice +
          ' copy? A backup of both copies will download first.',
      )
    )
      return;
    const backup = keys.map((key) => ({ key, local: localStorage.getItem(key), server: remote.data[key] }));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
    link.download = 'BreadBuddy-conflict-' + Date.now() + '.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    for (const key of keys) {
      if (choice === 'server') write(key, remote.data[key] ?? null);
      saveMeta(key, { revision: remote.revisions[key] ?? null, pending: choice === 'local' });
    }
    conflict = undefined;
    refresh();
    void run();
  }
  const storage = (event: StorageEvent) => {
    if (event.key && keys.includes(event.key) && active()) {
      refresh();
      schedule(500);
    }
  };
  window.addEventListener(syncEvent, pending);
  window.addEventListener('online', run);
  window.addEventListener('focus', run);
  window.addEventListener('storage', storage);
  void run();
  return {
    resolve,
    retry: run,
    stop() {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener(syncEvent, pending);
      window.removeEventListener('online', run);
      window.removeEventListener('focus', run);
      window.removeEventListener('storage', storage);
    },
  };
}
