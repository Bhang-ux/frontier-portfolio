/**
 * The mutual-fund catalogue: every open-ended Indian fund (Growth option)
 * published by the pipeline as `data/funds.json`, with histories in
 * `data/funds/s<n>.json` shards. Funds that are also core instruments keep
 * their core id (e.g. NIFTY50); every other fund becomes an asset with id
 * `MF<scheme code>`, synthesised here so the rest of the app can treat it like
 * any other instrument.
 */
import {
  computeMetrics,
  periodsPerYearFromDates,
  simpleReturns,
  sliceSeries,
  valueAsOf,
  type Series,
} from '@frontier/quant';
import {
  fundId,
  type AssetClass,
  type AssetSnapshot,
  type AssetStats,
  type FundCatalog,
  type FundRow,
  type Region,
} from '@frontier/contracts';

export const parseFundId = (id: string): number | null => {
  const m = /^MF(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
};

/** "Parag Parikh Flexi Cap Fund - Direct Plan - Growth" → "Parag Parikh Flexi Cap Fund". */
export function shortFundName(name: string): string {
  return name
    .replace(/\s*[-–(]\s*(direct|regular)\b.*$/i, '')
    .replace(/\s*-\s*growth.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fundClass(category: string, name: string): { assetClass: AssetClass; region: Region } {
  const text = `${category} ${name}`;
  const region: Region =
    /overseas|international|global|nasdaq|s&p|u\.?s\.? |world|developed|emerging|china|japan|europe/i.test(
      text,
    )
      ? 'GLOBAL'
      : 'IN';
  if (/gold|silver|precious/i.test(text) && !/equity/i.test(category))
    return { assetClass: 'commodity', region };
  if (/liquid|overnight|money market/i.test(category)) return { assetClass: 'cash', region };
  if (/debt|gilt|bond|duration|credit|banking and psu|floater|target maturity|income/i.test(category))
    return { assetClass: 'bond', region };
  return { assetClass: 'equity', region };
}

const CATEGORY_TAIL = (c: string) =>
  c.replace(/^(Equity|Debt|Hybrid|Other|Solution Oriented) Scheme\s*-\s*/i, '');

/** Build an AssetSnapshot for a catalogue fund (no pre-computed statistics). */
export function catalogAsset(row: FundRow): AssetSnapshot {
  const [code, name, plan, category, house, nav, prevNav, date, r1y, hasHistory] = row;
  const { assetClass, region } = fundClass(category, name);
  const prev = prevNav ?? nav;
  const short = shortFundName(name) + (plan === 'R' ? ' (Regular)' : '');
  const none = {
    d1: null,
    w1: null,
    m1: null,
    m3: null,
    m6: null,
    ytd: null,
    y1: null,
    y3: null,
    y5: null,
    y10: null,
  };
  return {
    meta: {
      id: fundId(code),
      symbol: `MF${code}`,
      name,
      short,
      kind: 'fund',
      assetClass,
      region,
      currency: 'INR',
      sector: CATEGORY_TAIL(category),
      description: `${CATEGORY_TAIL(category).replace(/\s*fund$/i, '')} fund from ${house}. ${
        plan === 'D'
          ? 'Direct plan — bought straight from the fund house, so it carries the lower fee.'
          : 'Regular plan — sold through a distributor; its fee includes their commission.'
      }`,
      investable: true,
      benchmark: 'NIFTY50',
      amfiCode: code,
      tags: ['catalogue'],
      provenance: {
        provider: 'AMFI',
        detail: `Daily NAV of ${name} (AMFI scheme ${code}).${hasHistory ? '' : ' Its full history is still being collected — check back after the next refresh.'}`,
        url: 'https://www.amfiindia.com/net-asset-value',
      },
    },
    quote: {
      price: nav,
      previousClose: prev,
      change: nav - prev,
      changePct: prev > 0 ? nav / prev - 1 : 0,
      asOf: `${date}T00:00:00.000Z`,
    },
    stats: {
      returns: { ...none, d1: prevNav !== null ? nav / prevNav - 1 : null, y1: r1y },
      vol1y: null,
      vol3y: null,
      sharpe1y: null,
      sharpe3y: null,
      sortino3y: null,
      maxDrawdown5y: null,
      maxDrawdownAll: null,
      currentDrawdown: null,
      beta: null,
      correlation: null,
      var95: null,
      cvar95: null,
      high52: null,
      low52: null,
      fromHigh52: null,
    },
    signals: null,
    spark: [],
    summary: '',
    history: { start: '', end: date, points: hasHistory ? 1 : 0, hash: '' },
    source: 'amfi',
  };
}

export interface FundIndex {
  rows: FundRow[];
  /** catalogue assets keyed by id, excluding funds that are core instruments. */
  assets: Map<string, AssetSnapshot>;
  /** scheme code → app asset id (core id or MF<code>). */
  idByCode: Map<number, string>;
}

export function indexCatalog(cat: FundCatalog, core: AssetSnapshot[]): FundIndex {
  const idByCode = new Map<number, string>();
  for (const a of core) if (a.meta.amfiCode) idByCode.set(a.meta.amfiCode, a.meta.id);
  const assets = new Map<string, AssetSnapshot>();
  for (const row of cat.funds) {
    if (idByCode.has(row[0])) continue;
    const a = catalogAsset(row);
    assets.set(a.meta.id, a);
    idByCode.set(row[0], a.meta.id);
  }
  return { rows: cat.funds, assets, idByCode };
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** True if every word of `query` appears in `text` (case- and punctuation-insensitive). */
export function matchesQuery(text: string, query: string): boolean {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = ` ${norm(text)} `;
  return words.every((w) => hay.includes(w));
}

/**
 * Rank catalogue funds for a free-text query: every query word must appear in
 * the name, fund house, category or scheme code. Direct plans and funds with
 * a history rank first; shorter names (closer matches) win ties.
 */
export function searchFunds(rows: FundRow[], query: string, limit = 20): FundRow[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length || norm(query).length < 2) return [];
  const scored: { row: FundRow; score: number }[] = [];
  for (const row of rows) {
    const hay = ` ${norm(`${row[1]} ${row[4]} ${row[3]} ${row[0]}`)} `;
    if (!words.every((w) => hay.includes(w))) continue;
    const name = norm(row[1]);
    let score = 0;
    if (name.startsWith(words[0])) score -= 3;
    if (words.every((w) => name.includes(` ${w}`) || name.startsWith(w))) score -= 2;
    if (row[2] === 'R') score += 1;
    if (!row[9]) score += 1;
    score += name.length / 200;
    scored.push({ row, score });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map((s) => s.row);
}

/**
 * Statistics for a catalogue fund, computed in the browser from its NAV
 * history (the pipeline only pre-computes them for the curated universe).
 * Beta needs a benchmark history, so it stays null here.
 */
export function statsFromSeries(s: Series, base: AssetStats, riskFree: number): AssetStats {
  const n = s.dates.length;
  if (n < 30) return base;
  const end = s.dates[n - 1];
  const last = s.values[n - 1];
  const ret = (days: number, annualise = false): number | null => {
    if (s.dates[0] > end - days + 5) return null;
    const p0 = valueAsOf(s, end - days);
    if (!(p0 > 0)) return null;
    const r = last / p0 - 1;
    return annualise ? Math.pow(1 + r, 365.25 / days) - 1 : r;
  };
  const window = (days: number) => sliceSeries(s, end - days);
  const ppy = periodsPerYearFromDates(window(3 * 365).dates);
  const metrics = (days: number) => {
    const w = simpleReturns(window(days).values);
    return w.length > 100 ? computeMetrics(w, { periodsPerYear: ppy, riskFree }) : null;
  };
  const m1 = metrics(365);
  const m3 = metrics(3 * 365);
  const all = computeMetrics(simpleReturns(s.values), { periodsPerYear: ppy, riskFree });
  const yStart = Math.floor(Date.UTC(new Date(end * 86_400_000).getUTCFullYear(), 0, 1) / 86_400_000);
  const ytdBase = valueAsOf(s, yStart - 1);
  const y52 = window(365).values;
  const peak = Math.max(...s.values);
  return {
    returns: {
      d1: n >= 2 ? last / s.values[n - 2] - 1 : null,
      w1: ret(7),
      m1: ret(30.44),
      m3: ret(91.31),
      m6: ret(182.6),
      ytd: s.dates[0] < yStart && ytdBase > 0 ? last / ytdBase - 1 : null,
      y1: ret(365.25),
      y3: ret(3 * 365.25, true),
      y5: ret(5 * 365.25, true),
      y10: ret(10 * 365.25, true),
    },
    vol1y: m1?.volatility ?? null,
    vol3y: m3?.volatility ?? null,
    sharpe1y: m1?.sharpe ?? null,
    sharpe3y: m3?.sharpe ?? null,
    sortino3y: m3?.sortino ?? null,
    maxDrawdown5y: metrics(5 * 365)?.maxDrawdown ?? null,
    maxDrawdownAll: all.maxDrawdown,
    currentDrawdown: 1 - last / peak,
    beta: null,
    correlation: null,
    var95: m3?.varHistorical ?? m1?.varHistorical ?? null,
    cvar95: m3?.cvarHistorical ?? m1?.cvarHistorical ?? null,
    high52: y52.length ? Math.max(...y52) : null,
    low52: y52.length ? Math.min(...y52) : null,
    fromHigh52: y52.length ? last / Math.max(...y52) - 1 : null,
  };
}
