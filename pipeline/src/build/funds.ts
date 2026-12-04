/**
 * The searchable fund catalogue: every open-ended Growth-option scheme in
 * AMFI's NAVAll list, plus a daily NAV history for each, sharded into
 * FUND_SHARDS files so the browser downloads ~1/128th of the data to show one
 * fund.
 *
 * Histories are maintained incrementally, exactly like the core funds: each
 * run appends today's NAV from NAVAll to the history already on the live
 * site. Histories that are missing (new funds, the first runs) or have a gap
 * are fetched from mfapi.in within a per-run budget, highest-priority first
 * (Direct-plan equity and index funds), so the backlog fills over a few runs
 * without ever bursting the free API.
 */
import {
  FUND_SHARDS,
  decodeHistory,
  encodeHistory,
  fundShard,
  type FundRow,
  type FundShard,
  type HistoryFile,
} from '@frontier/contracts';
import { fromEpochDay, lowerBound, valueAsOf, type Series } from '@frontier/quant';
import { canAppend, type CatalogEntry } from '../sources/amfi';
import { createLimiter } from '../sources/http';

export interface FundBuildOptions {
  catalog: CatalogEntry[];
  /** Previously published shard, or null. */
  previous: (shard: number) => Promise<FundShard | null>;
  fetchHistory: (code: number) => Promise<Series>;
  /** Max histories to download from the source this run. */
  budget: number;
  /** Stop downloading after this many milliseconds. */
  maxMs: number;
  /** First day kept in published histories. */
  start: number;
  log: (msg: string) => void;
  now?: () => number;
}

export interface FundBuildResult {
  rows: FundRow[];
  shards: Map<number, FundShard>;
  fetched: number;
  appended: number;
  pending: number;
}

/** Lower = fetched first. */
export function fundPriority(e: Pick<CatalogEntry, 'category' | 'plan'>): number {
  const c = e.category;
  const rank = /equity|elss/i.test(c)
    ? 0
    : /index|fund of funds|fof/i.test(c)
      ? 1
      : /hybrid/i.test(c)
        ? 2
        : /solution/i.test(c)
          ? 3
          : 4;
  return rank * 2 + (e.plan === 'D' ? 0 : 1);
}

const r6 = (x: number) => Number(x.toPrecision(6));

export async function buildFunds(o: FundBuildOptions): Promise<FundBuildResult> {
  const now = o.now ?? Date.now;
  const limit = createLimiter(8);
  const prevShards = await Promise.all(
    Array.from({ length: FUND_SHARDS }, (_, i) => limit(() => o.previous(i).catch(() => null))),
  );
  const series = new Map<number, Series>();
  let appended = 0;
  const queue: CatalogEntry[] = [];
  for (const e of o.catalog) {
    const file = prevShards[fundShard(e.code)]?.[String(e.code)];
    const prev = file ? decodeHistory(file) : null;
    if (prev && prev.dates.length) {
      const lastDay = prev.dates[prev.dates.length - 1];
      const lastVal = prev.values[prev.values.length - 1];
      if (e.day <= lastDay) {
        series.set(e.code, prev);
        continue;
      }
      if (canAppend(lastDay, e.day) && Math.abs(e.nav / lastVal - 1) < 0.2) {
        series.set(e.code, { dates: [...prev.dates, e.day], values: [...prev.values, e.nav] });
        appended++;
        continue;
      }
      series.set(e.code, prev); // stale but usable until refetched
    }
    queue.push(e);
  }
  queue.sort((a, b) => fundPriority(a) - fundPriority(b) || a.code - b.code);

  const t0 = now();
  let fetched = 0;
  let failuresInARow = 0;
  for (const e of queue) {
    if (fetched >= o.budget || now() - t0 > o.maxMs || failuresInARow >= 3) break;
    try {
      const s = await o.fetchHistory(e.code);
      const i0 = lowerBound(s.dates, o.start);
      let next: Series = { dates: s.dates.slice(i0), values: s.values.slice(i0) };
      const end = next.dates[next.dates.length - 1] ?? -Infinity;
      if (e.day > end) next = { dates: [...next.dates, e.day], values: [...next.values, e.nav] };
      if (next.dates.length) series.set(e.code, next);
      fetched++;
      failuresInARow = 0;
    } catch (err) {
      failuresInARow++;
      o.log(`  ✗ fund ${e.code}: ${(err as Error).message}`);
    }
  }
  const pending = o.catalog.filter((e) => !series.has(e.code)).length;

  const shards = new Map<number, FundShard>();
  const rows: FundRow[] = o.catalog.map((e) => {
    const s = series.get(e.code);
    let prevNav: number | null = null;
    let r1y: number | null = null;
    if (s && s.dates.length) {
      const n = s.dates.length;
      const last = s.dates[n - 1];
      if (last === e.day && n >= 2) prevNav = s.values[n - 2];
      const base = valueAsOf(s, e.day - 365);
      if (s.dates[0] <= e.day - 360 && Number.isFinite(base) && base > 0)
        r1y = Number((e.nav / base - 1).toFixed(4));
      const sh = fundShard(e.code);
      const file: HistoryFile = encodeHistory(String(e.code), 'INR', s.dates, s.values);
      if (!shards.has(sh)) shards.set(sh, {});
      shards.get(sh)![String(e.code)] = file;
    }
    return [
      e.code,
      e.name,
      e.plan,
      e.category,
      e.house,
      r6(e.nav),
      prevNav === null ? null : r6(prevNav),
      fromEpochDay(e.day),
      r1y,
      s && s.dates.length ? 1 : 0,
    ];
  });
  return { rows, shards, fetched, appended, pending };
}
