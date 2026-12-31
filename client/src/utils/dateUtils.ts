/**
 * Helper to check if a user's birthday matches today's date.
 */
export function isBirthdayToday(birthday?: string): boolean {
  if (!birthday || !birthday.trim()) return false;
  const today = new Date();
  const todayMonth = today.getMonth() + 1; // 1-12
  const todayDay = today.getDate(); // 1-31

  const trimmed = birthday.trim();

  // Format: YYYY-MM-DD (standard HTML date picker)
  if (trimmed.includes('-')) {
    const parts = trimmed.split('-');
    if (parts.length >= 3) {
      const month = parseInt(parts[1], 10);
      const day = parseInt(parts[2], 10);
      return month === todayMonth && day === todayDay;
    }
  }

  // Format: DD/MM/YYYY or MM/DD/YYYY
  if (trimmed.includes('/')) {
    const parts = trimmed.split('/');
    if (parts.length >= 2) {
      const p1 = parseInt(parts[0], 10);
      const p2 = parseInt(parts[1], 10);
      return (p1 === todayDay && p2 === todayMonth) || (p1 === todayMonth && p2 === todayDay);
    }
  }

  return false;
}

/**
 * Helper to get today's date formatted as YYYY-MM-DD in local time.
 */
export function getTodayDateString(today = new Date()): string {
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Helper to check if a date string (YYYY-MM-DD) is in the future compared to today.
 */
export function isFutureDate(dateStr?: string): boolean {
  if (!dateStr || !dateStr.trim()) return false;
  return dateStr.trim() > getTodayDateString();
}

// The first cycle begins at the exact reset instant. Later cycles start at local
// midnight so the safe-spend countdown and ledger roll over together.
export function budgetWindow(reset: string, now = new Date()) {
  const anchor = new Date(reset);
  const calendarDay = (date: Date) => Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / 86400000;
  const elapsed = Math.max(0, calendarDay(now) - calendarDay(anchor));
  const period = Math.floor(elapsed / 30);
  const start = new Date(anchor);
  if (period) {
    start.setHours(0,0,0,0);
    start.setDate(start.getDate() + period * 30);
  }
  const end = new Date(anchor);
  end.setHours(0,0,0,0);
  end.setDate(end.getDate() + (period + 1) * 30);
  return {start:start.getTime(), end:end.getTime(), remaining:30 - elapsed % 30};
}

function getCycleRemainingDays(userId: number): number {
  const cycleStartStr = localStorage.getItem(`breadbuddy_cycle_start_${userId}`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (cycleStartStr && Number.isFinite(Date.parse(cycleStartStr))) {
    return budgetWindow(cycleStartStr).remaining;
  }

  // Fallback: use calendar month end
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  return Math.max(lastDay - today.getDate() + 1, 1);
}

export function dailyBudget(userId:number, remainingCash:number) {
  const remainingDays = getCycleRemainingDays(userId);
  return {remainingDays,safeSpendAmount:Math.max(0, Math.floor(remainingCash/remainingDays))};
}
