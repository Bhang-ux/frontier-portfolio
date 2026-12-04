/**
 * Data access: a static JSON "API" on the same origin, versioned by content
 * hash. The tiny manifest is polled; everything else is immutable per hash,
 * so it can be cached forever (HTTP cache, service worker and React Query).
 */
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import {
  SCHEMA_VERSION,
  decodeHistory,
  fundShard,
  type AssetSnapshot,
  type FundCatalog,
  type FundShard,
  type HistoryFile,
  type IntradayFile,
  type Manifest,
  type Snapshot,
} from '@frontier/contracts';
import type { Series } from '@frontier/quant';
import { indexCatalog, parseFundId, type FundIndex } from './funds';

const BASE = import.meta.env.BASE_URL;
export const dataUrl = (path: string) => `${BASE}data/${path}`;

export class DataError extends Error {}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new DataError(`${res.status} ${res.statusText} — ${url}`);
  return (await res.json()) as T;
}

export const MANIFEST_POLL_MS = 120_000;

export function useManifest() {
  return useQuery({
    queryKey: ['manifest'],
    queryFn: () => fetchJson<Manifest>(dataUrl('manifest.json'), { cache: 'no-cache' }),
    refetchInterval: MANIFEST_POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    retry: 3,
  });
}

export function useSnapshot() {
  const manifest = useManifest();
  const hash = manifest.data?.snapshot.hash;
  const snap = useQuery({
    queryKey: ['snapshot', hash],
    queryFn: async () => {
      const s = await fetchJson<Snapshot>(dataUrl(`${manifest.data!.snapshot.file}?v=${hash}`));
      if (s.schemaVersion !== SCHEMA_VERSION)
        throw new DataError('The data format changed — please reload the page.');
      return s;
    },
    enabled: !!hash,
    staleTime: Infinity,
    gcTime: Infinity,
    placeholderData: keepPreviousData,
  });
  return { manifest, snapshot: snap };
}

export interface MarketData {
  snapshot: Snapshot;
  manifest: Manifest;
  /** Every instrument, including catalogue mutual funds (MF<code>). */
  assets: Map<string, AssetSnapshot>;
  /** Curated instruments with statistics (the screener universe). */
  investable: AssetSnapshot[];
  /** The full mutual-fund catalogue, once loaded. */
  funds?: FundIndex;
}

/** The searchable catalogue of every Indian mutual fund (~100 KB gzip). */
export function useFundCatalog() {
  const manifest = useManifest();
  const meta = manifest.data?.funds;
  return useQuery({
    queryKey: ['funds', meta?.hash],
    queryFn: () => fetchJson<FundCatalog>(dataUrl(`${meta!.file}?v=${meta!.hash}`)),
    enabled: !!meta,
    staleTime: Infinity,
    gcTime: Infinity,
    placeholderData: keepPreviousData,
  });
}

/** Snapshot plus convenient lookups; `data` is undefined while loading. */
export function useMarketData(): {
  data?: MarketData;
  isLoading: boolean;
  error: Error | null;
  isFetching: boolean;
} {
  const { manifest, snapshot } = useSnapshot();
  const catalog = useFundCatalog();
  const data = useMemo<MarketData | undefined>(() => {
    if (!snapshot.data || !manifest.data) return undefined;
    const assets = new Map(snapshot.data.assets.map((a) => [a.meta.id, a]));
    const funds = catalog.data ? indexCatalog(catalog.data, snapshot.data.assets) : undefined;
    funds?.assets.forEach((a, id) => assets.set(id, a));
    return {
      snapshot: snapshot.data,
      manifest: manifest.data,
      assets,
      investable: snapshot.data.assets.filter((a) => a.meta.investable),
      funds,
    };
  }, [snapshot.data, manifest.data, catalog.data]);
  return {
    data,
    isLoading: manifest.isLoading || snapshot.isLoading,
    error: (manifest.error as Error | null) ?? (snapshot.error as Error | null),
    isFetching: manifest.isFetching || snapshot.isFetching,
  };
}

/**
 * Lazily load full daily histories for a set of instruments. Core instruments
 * have one file each; catalogue funds (MF<code>) live in shared shards.
 */
export function useHistories(ids: string[]): {
  data: Record<string, Series>;
  isLoading: boolean;
  error: Error | null;
} {
  const manifest = useManifest();
  const uniq = useMemo(() => [...new Set(ids)].sort(), [ids]);
  const core = useMemo(() => uniq.filter((id) => parseFundId(id) === null), [uniq]);
  const shardIds = useMemo(
    () =>
      [
        ...new Set(
          uniq
            .map(parseFundId)
            .filter((c): c is number => c !== null)
            .map(fundShard),
        ),
      ].sort((a, b) => a - b),
    [uniq],
  );
  const coreState = useQueries({
    queries: core.map((id) => {
      const hash = manifest.data?.histories[id]?.hash;
      return {
        queryKey: ['history', id, hash],
        queryFn: async () =>
          decodeHistory(
            await fetchJson<HistoryFile>(dataUrl(`history/${encodeURIComponent(id)}.json?v=${hash}`)),
          ),
        enabled: !!hash,
        staleTime: Infinity,
        gcTime: 30 * 60_000,
      };
    }),
    combine: (results) => ({
      data: results.map((r) => r.data),
      isLoading: results.some((r) => r.isLoading),
      error: (results.find((r) => r.error)?.error as Error | undefined) ?? null,
    }),
  });
  const shardState = useQueries({
    queries: shardIds.map((i) => {
      const hash = manifest.data?.funds?.shards[String(i)];
      return {
        queryKey: ['fund-shard', i, hash],
        queryFn: () => fetchJson<FundShard>(dataUrl(`funds/s${i}.json?v=${hash}`)),
        enabled: !!hash,
        staleTime: Infinity,
        gcTime: 30 * 60_000,
      };
    }),
    combine: (results) => ({
      data: results.map((r) => r.data),
      isLoading: results.some((r) => r.isLoading),
      error: (results.find((r) => r.error)?.error as Error | undefined) ?? null,
    }),
  });
  return useMemo(() => {
    const data: Record<string, Series> = {};
    coreState.data.forEach((d, i) => {
      if (d) data[core[i]] = d;
    });
    const shards = new Map(shardIds.map((s, i) => [s, shardState.data[i]]));
    const missing: string[] = [];
    for (const id of uniq) {
      const code = parseFundId(id);
      if (code === null) {
        if (manifest.data && !manifest.data.histories[id]) missing.push(id);
        continue;
      }
      const shard = shards.get(fundShard(code));
      const file = shard?.[String(code)];
      if (file) data[id] = decodeHistory(file);
      else if (manifest.data && (shard || !manifest.data.funds?.shards[String(fundShard(code))]))
        missing.push(id);
    }
    return {
      data,
      isLoading: !manifest.data || coreState.isLoading || shardState.isLoading,
      error:
        coreState.error ??
        shardState.error ??
        (missing.length ? new DataError(`No history yet for ${missing.join(', ')}`) : null),
    };
  }, [manifest.data, uniq, core, shardIds, coreState, shardState]);
}

export function useIntraday() {
  const manifest = useManifest();
  const meta = manifest.data?.intraday;
  return useQuery({
    queryKey: ['intraday', meta?.hash],
    queryFn: () => fetchJson<IntradayFile>(dataUrl(`${meta!.file}?v=${meta!.hash}`)),
    enabled: !!meta,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
}
