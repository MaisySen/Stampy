/**
 * Shared Stampies domain types and default constants.
 * No demo/mock business or customer data lives here; all runtime records come
 * from the live PostgreSQL backend via src/lib/api.ts.
 */

export type StampMethod = "NFC" | "QR" | "Staff";

export interface DayStat {
  day: string;
  stamps: number;
}

export interface RecentStamp {
  id: string;
  customer: string;
  method: StampMethod;
  time: string;
}

export interface Customer {
  id: string;
  name: string;
  visits: number;
  lastVisit: string;
  birthdayMonth: number;
  birthdayDay: number;
}

export const STAMPS_TO_REWARD = 8;

export function todayIso(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
