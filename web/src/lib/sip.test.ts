import { describe, expect, it } from 'vitest';
import { fromEpochDay, toEpochDay } from '@frontier/quant';
import { computeSip, installmentDates, monthlyOutflow, xirr, type Sip } from './sip';
import { searchFunds, shortFundName, fundClass } from './funds';
import type { FundRow } from '@frontier/contracts';

const d = toEpochDay;
const sip = (p: Partial<Sip>): Sip => ({
  id: 'x',
  fundId: 'F',
  amount: 1000,
  frequency: 'monthly',
  start: '2024-01-31',
  end: null,
  createdAt: 0,
  ...p,
});

describe('SIP schedule', () => {
  it('repeats monthly on the same day, clamped to short months', () => {
    expect(installmentDates(sip({}), d('2024-04-30')).map(fromEpochDay)).toEqual([
      '2024-01-31',
      '2024-02-29',
      '2024-03-31',
      '2024-04-30',
    ]);
  });
  it('repeats weekly and stops at the end date', () => {
    const w = installmentDates(
      sip({ frequency: 'weekly', start: '2024-01-01', end: '2024-01-29' }),
      d('2025-01-01'),
    );
    expect(w.map(fromEpochDay)).toEqual([
      '2024-01-01',
      '2024-01-08',
      '2024-01-15',
      '2024-01-22',
      '2024-01-29',
    ]);
  });
  it('converts weekly SIPs to a monthly outflow', () => {
    expect(
      monthlyOutflow([sip({ frequency: 'weekly', amount: 600 }), sip({ amount: 1000 })], d('2024-06-01')),
    ).toBe(3600);
  });
});

describe('SIP accounting', () => {
  it('buys units at the first NAV on or after each date and values them at the latest NAV', () => {
    // NAV: 10 on Jan 1-2, holiday Feb 1 → next NAV Feb 2 at 12.5, latest 20
    const nav = {
      dates: [d('2024-01-01'), d('2024-01-02'), d('2024-02-02'), d('2024-03-01')],
      values: [10, 10, 12.5, 20],
    };
    const r = computeSip(sip({ start: '2024-01-01' }), nav, d('2024-03-05'));
    expect(r.installments.map((x) => fromEpochDay(x.navDay))).toEqual([
      '2024-01-01',
      '2024-02-02',
      '2024-03-01',
    ]);
    expect(r.units).toBeCloseTo(100 + 80 + 50, 10);
    expect(r.invested).toBe(3000);
    expect(r.value).toBeCloseTo(230 * 20, 10);
    expect(r.pending).toBe(0);
    expect(r.xirr!).toBeGreaterThan(1);
  });
  it('reports installments without a NAV yet as pending', () => {
    const nav = { dates: [d('2024-01-01')], values: [10] };
    const r = computeSip(sip({ start: '2024-01-01' }), nav, d('2024-02-03'));
    expect(r.installments).toHaveLength(1);
    expect(r.pending).toBe(1);
  });
  it('XIRR of a 10 % a year single investment is 10 %', () => {
    expect(
      xirr([
        { day: 0, amount: -100 },
        { day: 365, amount: 110 },
      ])!,
    ).toBeCloseTo(0.1, 8);
    expect(xirr([{ day: 0, amount: -100 }])).toBeNull();
  });
});

describe('fund catalogue', () => {
  const rows: FundRow[] = [
    [
      122639,
      'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
      'D',
      'Equity Scheme - Flexi Cap Fund',
      'PPFAS Mutual Fund',
      90,
      89,
      '2026-12-03',
      0.2,
      1,
    ],
    [
      122640,
      'Parag Parikh Flexi Cap Fund - Regular Plan - Growth',
      'R',
      'Equity Scheme - Flexi Cap Fund',
      'PPFAS Mutual Fund',
      80,
      79,
      '2026-12-03',
      0.19,
      1,
    ],
    [
      119800,
      'SBI Liquid Fund - Direct Plan - Growth',
      'D',
      'Debt Scheme - Liquid Fund',
      'SBI Mutual Fund',
      4000,
      3999,
      '2026-12-03',
      0.065,
      1,
    ],
  ];
  it('finds funds by any words of name or fund house, Direct first', () => {
    expect(searchFunds(rows, 'parag flexi').map((r) => r[0])).toEqual([122639, 122640]);
    expect(searchFunds(rows, 'ppfas').map((r) => r[0])).toEqual([122639, 122640]);
    expect(searchFunds(rows, 'p')).toEqual([]);
  });
  it('cleans names and classifies categories', () => {
    expect(shortFundName(rows[0][1])).toBe('Parag Parikh Flexi Cap Fund');
    expect(fundClass(rows[2][3], rows[2][1]).assetClass).toBe('cash');
    expect(fundClass('Other Scheme - FoF Overseas', 'Motilal Oswal Nasdaq 100 FoF').region).toBe('GLOBAL');
  });
});
