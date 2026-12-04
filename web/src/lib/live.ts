/**
 * Real-time crypto prices over WebSocket (Binance public market-data stream).
 *
 * Stocks only update when the pipeline republishes (GitHub Pages is static),
 * but crypto trades 24/7 and Binance offers a free, keyless, CORS-free stream.
 * We try the market-data-only host first (not geo-restricted), fall back to
 * the main host, reconnect with exponential backoff, and pause while the tab
 * is hidden. Subscribers use React's useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';

export interface LiveTick {
  price: number;
  open24h: number;
  changePct24h: number;
  ts: number;
  /** Suffix for the change: ' 24h' for crypto, '' for FX (vs previous fixing). */
  window?: string;
  /** For daily fixings (FX): the fixing date, YYYY-MM-DD. */
  day?: string;
}

/**
 * Price and change to show for an asset with a live tick. Crypto ticks carry
 * their own 24 h change; an FX fixing is compared with the snapshot — against
 * its last close if the fixing is newer, else against the close before.
 */
export function liveChange(
  q: { price: number; previousClose: number; asOf: string },
  t: LiveTick,
): { price: number; changePct: number; change: number } {
  if (Number.isFinite(t.changePct24h))
    return { price: t.price, changePct: t.changePct24h, change: t.price - t.open24h };
  const base = t.day && t.day > q.asOf.slice(0, 10) ? q.price : q.previousClose;
  return { price: t.price, changePct: base > 0 ? t.price / base - 1 : 0, change: t.price - base };
}

const STREAMS: Record<string, string> = {
  'BTC-USD': 'btcusdt',
  'ETH-USD': 'ethusdt',
  'SOL-USD': 'solusdt',
  'GOLD-USD': 'paxgusdt',
};
const HOSTS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:9443/stream'];

type Status = 'idle' | 'connecting' | 'live' | 'offline';
let ticks: Record<string, LiveTick> = {};
let status: Status = 'idle';
const listeners = new Set<() => void>();
let ws: WebSocket | null = null;
let hostIdx = 0;
let attempt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

const emit = () => listeners.forEach((l) => l());
const bySymbol = Object.fromEntries(Object.entries(STREAMS).map(([id, s]) => [s.toUpperCase(), id]));

function connect() {
  if (typeof WebSocket === 'undefined' || ws || document.hidden) return;
  status = 'connecting';
  emit();
  const url = `${HOSTS[hostIdx]}?streams=${Object.values(STREAMS)
    .map((s) => `${s}@miniTicker`)
    .join('/')}`;
  try {
    ws = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }
  ws.onopen = () => {
    attempt = 0;
    status = 'live';
    emit();
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data as string);
      const d = msg.data ?? msg;
      const id = bySymbol[d.s];
      if (!id) return;
      const price = Number(d.c);
      const open = Number(d.o);
      if (!Number.isFinite(price) || price <= 0) return;
      ticks = {
        ...ticks,
        [id]: {
          price,
          open24h: open,
          changePct24h: open > 0 ? price / open - 1 : 0,
          ts: Number(d.E) || Date.now(),
          window: ' 24h',
        },
      };
      emit();
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onclose = () => {
    ws = null;
    if (listeners.size) scheduleReconnect();
  };
  ws.onerror = () => {
    ws?.close();
  };
}

function scheduleReconnect() {
  status = 'offline';
  emit();
  if (timer) clearTimeout(timer);
  attempt++;
  if (attempt % 2 === 0) hostIdx = (hostIdx + 1) % HOSTS.length;
  const delay = Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6)) * (0.5 + Math.random() / 2);
  timer = setTimeout(connect, delay);
}

function disconnect() {
  if (timer) clearTimeout(timer);
  timer = null;
  ws?.close();
  ws = null;
  status = 'idle';
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) disconnect();
    else if (listeners.size) {
      void fetchSnapshotPrices();
      connect();
    }
  });
}

/**
 * Instant prices on page load, before the stream connects or the next
 * pipeline run: Binance's REST ticker (crypto, PAX Gold) and the ECB's latest
 * USD/INR fixing via Frankfurter. Both allow browser requests (CORS).
 */
let snapshotFetchedAt = 0;
async function fetchSnapshotPrices() {
  if (Date.now() - snapshotFetchedAt < 60_000) return;
  snapshotFetchedAt = Date.now();
  const symbols = encodeURIComponent(JSON.stringify(Object.values(STREAMS).map((s) => s.toUpperCase())));
  const crypto = fetch(`https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${symbols}`)
    .then((r) => (r.ok ? r.json() : []))
    .then((rows: { symbol: string; lastPrice: string; openPrice: string; closeTime: number }[]) => {
      const next = { ...ticks };
      for (const row of rows) {
        const id = bySymbol[row.symbol];
        const price = Number(row.lastPrice);
        const open = Number(row.openPrice);
        if (!id || !(price > 0) || next[id]?.ts > row.closeTime) continue;
        next[id] = {
          price,
          open24h: open,
          changePct24h: open > 0 ? price / open - 1 : 0,
          ts: row.closeTime,
          window: ' 24h',
        };
      }
      ticks = next;
      emit();
    })
    .catch(() => {});
  // Only /latest sends CORS headers. Its change is measured against the
  // pipeline's own USD/INR close (see liveChange), so no history call is needed.
  const fx = fetch('https://api.frankfurter.app/latest?from=USD&to=INR')
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { date?: string; rates?: { INR?: number } } | null) => {
      const price = j?.rates?.INR;
      if (!price || !j?.date) return;
      ticks = {
        ...ticks,
        USDINR: {
          price,
          open24h: NaN,
          changePct24h: NaN,
          ts: Date.parse(`${j.date}T14:15:00Z`),
          window: '',
          day: j.date,
        },
      };
      emit();
    })
    .catch(() => {});
  await Promise.all([crypto, fx]);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (listeners.size === 1) {
    void fetchSnapshotPrices();
    connect();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) disconnect();
  };
}

export function useLiveTicks(): Record<string, LiveTick> {
  return useSyncExternalStore(
    subscribe,
    () => ticks,
    () => ticks,
  );
}

export function useLiveStatus(): Status {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => status,
  );
}

export const LIVE_IDS = Object.keys(STREAMS);
