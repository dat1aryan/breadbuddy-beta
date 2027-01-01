import { getToken, clearAuth } from './auth';
import { User, Summary, Expense, ChatMessage, Goal } from './types';

const API_BASE = import.meta.env.VITE_API_URL || '/api';

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE}${path}`;
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  const errorMessage =
    data && typeof data.error === 'string' ? data.error : null;

  if (res.status === 401 && token && token === getToken()) {
    clearAuth();
    window.location.href = '/';
    throw new Error(errorMessage || 'Session expired. Please sign in again.');
  }
  if (token && token !== getToken()) throw new Error('Account changed.');
  if (!res.ok) {
    throw Object.assign(
      new Error(
        errorMessage ||
          (res.status >= 500
            ? 'Unable to reach BreadBuddy server. Please make sure the backend is running.'
            : `Request failed: ${res.status}`)
      ),
      { status: res.status }
    );
  }
  if (data === null) {
    throw new Error('Unexpected empty response from server.');
  }
  return data as T;
}

export interface CycleState {
  anchor: string;
  boundary: number;
  closing: number;
  currentBalance?: number;
  allowance: number;
  offset: number;
  due: boolean;
  reason?: 'cycle' | 'allowance';
  previousAllowance?: number;
  effectiveDate?: string;
  scheduled?: { allowance: number; effectiveDate: string } | null;
}

export const api = {
  cycleStatus: () => request<CycleState>('/expenses/rollover'),
  rollover: (state:CycleState,choice:string) => request<CycleState>('/expenses/rollover',{
    method:'POST', body:JSON.stringify({...state,choice}),
  }),
  updateAllowance: (body: {
    monthlyAllowance: number;
    currency: string;
    effectiveDate: string;
    choice?: 'carry' | 'credit' | 'fresh';
    expectedClosing?: number;
    expectedAllowance?: number;
    requestId?: string;
  }) => request<{ user: User; cycle: CycleState }>('/expenses/allowance', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  signup: (body: { email: string; password: string; name: string; monthlyAllowance?: number }) =>
    request<{ token: string; user: User }>('/auth/signup', { method: 'POST', body: JSON.stringify(body) }),

  login: (body: { email: string; password: string }) =>
    request<{ token: string; user: User }>('/auth/login', { method: 'POST', body: JSON.stringify(body) }),

  me: () => request<User>('/auth/me'),

  updateProfile: (body: Partial<User>) =>
    request<{ ok: boolean }>('/auth/me', { method: 'PATCH', body: JSON.stringify(body) }),

  deleteAccount: () => request<{ ok: boolean }>('/auth/me', { method: 'DELETE' }),

  getSummary: () => request<Summary>('/expenses/summary'),

  getExpenses: (month?: string) =>
    request<{ month: string; expenses: Expense[] }>(`/expenses${month ? `?month=${month}` : ''}`),

  createExpense: (body: { amount: number; category: string; note?: string }) =>
    request<Expense>('/expenses', { method: 'POST', body: JSON.stringify(body) }),

  deleteExpense: (id: number) => request<{ ok: boolean }>(`/expenses/${id}`, { method: 'DELETE' }),


  getChatHistory: () => request<{ messages: ChatMessage[] }>('/chat/history'),

  getPrompts: () => request<{ prompts: string[] }>('/chat/prompts'),

  getCategories: () => request<{ categories: Record<string, string> }>('/categories'),

  getFidgetScore: () => request<{ fidget_score: number }>('/fidget'),

  incrementFidgetScore: (points: number) =>
    request<{ fidget_score: number }>('/fidget', { method: 'POST', body: JSON.stringify({ points }) }),

  getGoals: () => request<Goal[]>('/goals'),

  createGoal: (body: { title: string; target_amount: number; target_date?: string }) =>
    request<Goal>('/goals', { method: 'POST', body: JSON.stringify(body) }),

  deleteGoal: (id: number) => request<{ ok: boolean }>(`/goals/${id}`, { method: 'DELETE' }),

  fundGoal: (id: number, amount: number) =>
    request<Goal>(`/goals/${id}/fund`, { method: 'POST', body: JSON.stringify({ amount }) }),

  validateBackup: (ledger:unknown,goals:unknown,subscriptions?:unknown) =>
    request<{ok:true}>('/kv/validate-backup',{method:'POST',body:JSON.stringify({ledger,goals,subscriptions})}),
  getKVAll: () => request<{ data: Record<string,string>; revisions: Record<string,string> }>('/kv', {signal:AbortSignal.timeout(12000)}),
  syncKV: (data: Record<string,string|null>, revisions: Record<string,string|null>) =>
    request<{ok:boolean; revisions:Record<string,string|null>}>('/kv/sync', {
      method:'POST', body:JSON.stringify({data,revisions}), signal:AbortSignal.timeout(15000),
    }),

  forgotPassword: (email: string) => request<{ ok: boolean, message: string }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token: string, newPassword: string) => request<{ ok: boolean, message: string }>('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword }) }),
  validateResetToken: (token: string) => request<{ valid: boolean, error?: string }>(`/auth/reset-password/${token}`),

  completeOnboarding: (body: object) => request<{ok:boolean}>('/onboarding/complete', {method:'POST',body:JSON.stringify(body)}),
  getUniversities: (country: string, q: string, signal: AbortSignal) =>
    request<{name:string}[]>(`/onboarding/universities?${new URLSearchParams({country,q})}`, {signal}),
  getCountries: () => request<{data:{country:string}[]}>('/onboarding/countries'),

  submitReview: (body: { name?: string; rating: number; message: string; website?: string }) =>
    request<{ ok: boolean; emailed: boolean; message: string }>('/reviews', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
