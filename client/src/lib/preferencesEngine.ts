import { preferencesRepository, UserPreferences } from '../repositories/preferencesRepository';

export { type UserPreferences } from '../repositories/preferencesRepository';

export const preferencesEngine = {
  getPreferences(userId: number): UserPreferences {
    return preferencesRepository.getPreferences(userId);
  },

  savePreferences(userId: number, prefs: Partial<UserPreferences>): void {
    preferencesRepository.savePreferences(userId, prefs);
  },
};
