import { User } from './types';

export const onboardingEngine = {
  isCompleted(userId: number, user?: User | null): boolean {
    if (user?.isOnboarded || (user?.monthlyAllowance !== undefined && user.monthlyAllowance > 0)) {
      localStorage.setItem(`breadbuddy_onboarded_${userId}`, 'true');
      return true;
    }
    return localStorage.getItem(`breadbuddy_onboarded_${userId}`) === 'true';
  },

  setCompleted(userId: number, completed: boolean): void {
    localStorage.setItem(`breadbuddy_onboarded_${userId}`, completed ? 'true' : 'false');
  },

  loadDraft(userId: number): Record<string, unknown> {
    try {
      const draft = JSON.parse(localStorage.getItem(`breadbuddy_onboarding_draft_${userId}`) || '{}');
      return draft && typeof draft === 'object' ? draft : {};
    } catch { return {}; }
  },

  saveDraft(userId: number, draft: object) {
    localStorage.setItem(`breadbuddy_onboarding_draft_${userId}`, JSON.stringify(draft));
  },

  clearDraft(userId: number) {
    localStorage.removeItem(`breadbuddy_onboarding_draft_${userId}`);
    localStorage.removeItem(`breadbuddy_onboarding_step_${userId}`);
  },

  clearUserData(userId: number, targetEmail?: string): void {
    if (targetEmail) {
      try {
        const rawSavedUser = localStorage.getItem('breadbuddy_user');
        if (rawSavedUser) {
          const savedUser = JSON.parse(rawSavedUser);
          if (savedUser && savedUser.email && savedUser.email.toLowerCase() === targetEmail.toLowerCase()) {
            // Same user account being synced/re-registered across devices: preserve their data!
            return;
          }
        }
      } catch {
        // If parsing fails, fall through to safe clearing
      }
    }

    const keysToRemove = [
      `breadbuddy_onboarded_${userId}`,
      `breadbuddy_onboarding_draft_${userId}`,
      `doodle_studio_started_${userId}`,
      `doodle_studio_temp_dims_${userId}`,
      `breadbuddy_onboarding_step_${userId}`,
      `onboarded_${userId}`,
      `breadbuddy_transactions_${userId}`,
      `breadbuddy_categories_${userId}`,
      `breadbuddy_goals_${userId}`,
      `breadbuddy_xp_${userId}`,
      `breadbuddy_level_${userId}`,
      `breadbuddy_achievements_${userId}`,
      `breadbuddy_streak_${userId}`,
      `breadbuddy_subscriptions_${userId}`,
      `breadbuddy_renewal_notices_${userId}`,
      `breadbuddy_settings_${userId}`,
      `breadbuddy_prefs_${userId}`,
      `breadbuddy_profile_${userId}`,
      `breadbuddy_avatar_${userId}`,
      `breadbuddy_join_date_${userId}`,
      `breadbuddy_cycle_start_${userId}`,
      `breadbuddy_notifications_${userId}`,
      `flappy_bread_hs_v8_${userId}`,
      `flappy_bread_muted_${userId}`,
      `doodle_studio_canvas_${userId}`,
      `breadbuddy_doodle_draft_${userId}`,
      `breadbuddy_doodle_dims_${userId}`,
      `breadbuddy_chat_history_${userId}`,
      `breadbuddy_aibro_history_${userId}`,
      `budget_cycle_${userId}`,
      `effective_date_${userId}`,
      // Also purge legacy un-scoped game and chill zone keys
      'flappy_bread_hs_v8',
      'flappy_bread_muted',
      'doodle_studio_canvas',
      'doodle_studio_started',
      'doodle_studio_temp_dims',
      'breadbuddy_doodle_draft',
      'breadbuddy_doodle_dims',
      'chill_zone_active_tab',
      'fidget_zone_active_subtab',
    ];

    keysToRemove.forEach((key) => {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        console.error(`Failed to remove key ${key}:`, e);
      }
    });

    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && (key.startsWith(`breadbuddy_bday_notif_${userId}_`) ||
          (key.startsWith('sync.v1.breadbuddy_') && key.endsWith(`_${userId}`)))) {
        try {
          localStorage.removeItem(key);
        } catch (e) {
          console.error(`Failed to remove dynamic key ${key}:`, e);
        }
      }
    }
  }
};


