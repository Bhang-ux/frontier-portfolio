/**
 * SIP (systematic investment plan) accounting from a fund's NAV history.
 *
 * Each installment buys units at the first NAV on or after its date — how
 * mutual funds allot units when the SIP day is a holiday. Installments dated
 * before the history starts, or after the latest NAV, are reported separately
 * rather than guessed. Returns are summarised by XIRR, the annualised rate
 * that makes the dated cash flows net to zero.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { fromEpochDay, lowerBound, toEpochDay, type Series } from '@frontier/quant';

export type SipFrequency = 'monthly' | 'weekly';

export interface Sip {
  id: string;
  /** App asset id: a core fund (e.g. NIFTY50) or a catalogue fund (MF<code>). */
  fundId: string;
  amount: number;
  frequency: SipFrequency;
  /** First installment, YYYY-MM-DD. Monthly SIPs repeat on this day of month. */
  start: string;
  /** Last installment date (inclusive), or null while the SIP is running. */
  end: string | null;
  createdAt: number;
}

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** Installment dates (epoch days) from start to min(end, until), inclusive. */
export function installmentDates(sip: Pick<Sip, 'frequency' | 'start' | 'end'>, until: number): number[] {
  const first = toEpochDay(sip.start);
  const last = Math.min(until, sip.end ? toEpochDay(sip.end) : Infinity);
  const out: number[] = [];
  if (sip.frequency === 'weekly') {
    for (let d = first; d <= last; d += 7) out.push(d);
    return out;
  }
  const s = new Date(first * 86_400_000);
  const dom = s.getUTCDate();
  for (let k = 0; ; k++) {
    const y = s.getUTCFullYear() + Math.floor((s.getUTCMonth() + k) / 12);
    const m = (s.getUTCMonth() + k) % 12;
    const d = Math.floor(Date.UTC(y, m, Math.min(dom, daysInMonth(y, m))) / 86_400_000);
    if (d > last) break;
    out.push(d);
    if (k > 1200) break;
  }
  return out;
}

/** Next installment date after `today`, or null if the SIP has ended. */
export function nextInstallment(sip: Pick<Sip, 'frequency' | 'start' | 'end'>, today: number): number | null {
  const all = installmentDates({ ...sip, end: sip.end }, today + 40);
  const next = all.find((d) => d > today);
  return next ?? null;
}

/** Annualised internal rate of return for dated cash flows (negative = money in). */
export function xirr(flows: { day: number; amount: number }[]): number | null {
  if (flows.length < 2 || !flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return null;
  const t0 = flows[0].day;
  const npv = (r: number) => flows.reduce((s, f) => s + f.amount / Math.pow(1 + r, (f.day - t0) / 365), 0);
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  // very short, very profitable histories annualise to huge rates: widen the bracket
  while (Number.isFinite(fhi) && flo * fhi > 0 && hi < 1e9) {
    hi *= 10;
    fhi = npv(hi);
  }
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-9 || hi - lo < 1e-10) return mid;
    if (fm * flo < 0) hi = mid;
    else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

export interface SipInstallment {
  day: number;
  /** Date of the NAV used (first NAV on or after `day`). */
  navDay: number;
  nav: number;
  units: number;
  amount: number;
}

export interface SipResult {
  installments: SipInstallment[];
  /** Due but not yet allotted (no NAV published yet). */
  pending: number;
  /** Dated before the available NAV history. */
  beforeHistory: number;
  invested: number;
  units: number;
  value: number;
  gain: number;
  gainPct: number | null;
  xirr: number | null;
  nav: number | null;
  navDay: number | null;
  next: number | null;
}

export function computeSip(sip: Sip, nav: Series | undefined, today: number): SipResult {
  const due = installmentDates(sip, today);
  const empty: SipResult = {
    installments: [],
    pending: due.length,
    beforeHistory: 0,
    invested: 0,
    units: 0,
    value: 0,
    gain: 0,
    gainPct: null,
    xirr: null,
    nav: null,
    navDay: null,
    next: nextInstallment(sip, today),
  };
  if (!nav || !nav.dates.length) return empty;
  const installments: SipInstallment[] = [];
  let pending = 0;
  let beforeHistory = 0;
  for (const day of due) {
    if (day < nav.dates[0] - 7) {
      beforeHistory++;
      continue;
    }
    const i = lowerBound(nav.dates, day);
    if (i >= nav.dates.length) {
      pending++;
      continue;
    }
    installments.push({
      day,
      navDay: nav.dates[i],
      nav: nav.values[i],
      units: sip.amount / nav.values[i],
      amount: sip.amount,
    });
  }
  const n = nav.dates.length;
  const lastNav = nav.values[n - 1];
  const lastDay = nav.dates[n - 1];
  const units = installments.reduce((s, x) => s + x.units, 0);
  const invested = installments.reduce((s, x) => s + x.amount, 0);
  const value = units * lastNav;
  const flows = [
    ...installments.map((x) => ({ day: x.navDay, amount: -x.amount })),
    { day: Math.max(lastDay, installments.at(-1)?.navDay ?? lastDay), amount: value },
  ];
  return {
    installments,
    pending,
    beforeHistory,
    invested,
    units,
    value,
    gain: value - invested,
    gainPct: invested > 0 ? value / invested - 1 : null,
    xirr: installments.length ? xirr(flows) : null,
    nav: lastNav,
    navDay: lastDay,
    next: nextInstallment(sip, today),
  };
}

/** Invested vs market value over time for a set of SIPs, sampled weekly. */
export function sipTimeline(items: { sip: Sip; result: SipResult; nav: Series | undefined }[]): {
  dates: number[];
  invested: number[];
  value: number[];
} {
  const starts = items.flatMap((x) => (x.result.installments[0] ? [x.result.installments[0].navDay] : []));
  const ends = items.flatMap((x) => (x.nav?.dates.length ? [x.nav.dates[x.nav.dates.length - 1]] : []));
  if (!starts.length || !ends.length) return { dates: [], invested: [], value: [] };
  const from = Math.min(...starts);
  const to = Math.max(...ends);
  const dates: number[] = [];
  for (let d = from; d < to; d += 7) dates.push(d);
  dates.push(to);
  const invested = dates.map(() => 0);
  const value = dates.map(() => 0);
  for (const { result, nav } of items) {
    if (!nav) continue;
    let k = 0;
    let units = 0;
    let cash = 0;
    let p = 0;
    let px = NaN;
    dates.forEach((d, t) => {
      while (k < result.installments.length && result.installments[k].navDay <= d) {
        units += result.installments[k].units;
        cash += result.installments[k].amount;
        k++;
      }
      while (p < nav.dates.length && nav.dates[p] <= d) px = nav.values[p++];
      invested[t] += cash;
      value[t] += Number.isFinite(px) ? units * px : 0;
    });
  }
  return { dates, invested, value };
}

/** Equivalent monthly outflow (weekly SIPs × 52 / 12). */
export const monthlyOutflow = (sips: Sip[], today: number) =>
  sips
    .filter((s) => !s.end || toEpochDay(s.end) >= today)
    .reduce((t, s) => t + (s.frequency === 'weekly' ? (s.amount * 52) / 12 : s.amount), 0);

const uid = () => Math.random().toString(36).slice(2, 10);

interface SipState {
  sips: Sip[];
  add: (s: Omit<Sip, 'id' | 'createdAt'>) => void;
  update: (id: string, patch: Partial<Omit<Sip, 'id'>>) => void;
  remove: (id: string) => void;
}

export const useSips = create<SipState>()(
  persist(
    (set, get) => ({
      sips: [],
      add: (s) => set({ sips: [...get().sips, { ...s, id: uid(), createdAt: Date.now() }] }),
      update: (id, patch) => set({ sips: get().sips.map((s) => (s.id === id ? { ...s, ...patch } : s)) }),
      remove: (id) => set({ sips: get().sips.filter((s) => s.id !== id) }),
    }),
    { name: 'frontier-sips', version: 1, storage: createJSONStorage(() => localStorage) },
  ),
);

export const todayDay = () => Math.floor(Date.now() / 86_400_000);
export { fromEpochDay };
