/**
 * My SIPs — track monthly or weekly SIPs in any Indian mutual fund: units
 * bought at each installment's NAV, money invested vs today's value, gain and
 * XIRR, plus a one-click portfolio built from what the SIPs hold.
 */
import { CalendarClock, PieChart, Plus, Trash2, Wallet } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import type { AssetSnapshot } from '@frontier/contracts';
import { toEpochDay, type Series } from '@frontier/quant';
import { useHistories, useMarketData, type MarketData } from '@/lib/data';
import { fmtDate, money, pct, signedPct } from '@/lib/format';
import {
  computeSip,
  fromEpochDay,
  monthlyOutflow,
  sipTimeline,
  todayDay,
  useSips,
  xirr as xirrOf,
  type Sip,
  type SipFrequency,
} from '@/lib/sip';
import { usePortfolios } from '@/lib/store';
import { AssetPicker, DataState } from '@/components/domain/common';
import { ChartCard } from '@/components/charts/charts';
import { TimeSeriesChart } from '@/components/charts/TimeSeriesChart';
import { Card, CardHeader, EmptyState, PageHeader, Segmented, Stat, cx } from '@/components/ui/primitives';

const inr = (x: number) => money(x, 'INR');
const isInrFund = (a: AssetSnapshot) => a.meta.currency === 'INR' && a.meta.kind !== 'index';

export default function SipsPage() {
  const md = useMarketData();
  return (
    <div>
      <PageHeader
        eyebrow="Track"
        title="My SIPs"
        subtitle="Add your monthly or weekly SIPs in any Indian mutual fund. Frontier buys units at each installment's NAV, so you see exactly what you've put in, what it's worth today, and your XIRR."
      />
      <DataState isLoading={md.isLoading} error={md.error}>
        {md.data && <SipTracker data={md.data} />}
      </DataState>
    </div>
  );
}

function AddSipForm({ data }: { data: MarketData }) {
  const add = useSips((s) => s.add);
  const [fundId, setFundId] = useState<string | null>(null);
  const [amount, setAmount] = useState(5000);
  const [frequency, setFrequency] = useState<SipFrequency>('monthly');
  const [start, setStart] = useState(() => fromEpochDay(todayDay() - 365));
  const [end, setEnd] = useState('');
  const fund = fundId ? data.assets.get(fundId) : undefined;
  const valid = !!fund && amount > 0 && /^\d{4}-\d{2}-\d{2}$/.test(start) && (!end || end >= start);
  const submit = () => {
    if (!valid) return;
    add({ fundId: fundId!, amount, frequency, start, end: end || null });
    toast.success(`SIP added: ${inr(amount)} ${frequency} in ${fund!.meta.short}`);
    setFundId(null);
  };
  return (
    <Card className="card-pad">
      <CardHeader
        title="Add a SIP"
        subtitle="Search any mutual fund by name, fund house or AMFI scheme code. Pick the same plan you hold (Direct or Regular)."
      />
      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1.6fr)_repeat(2,minmax(0,1fr))]">
        <div>
          <span className="mb-1 block text-xs font-medium text-ink-3">Fund</span>
          <div className="flex min-h-[42px] items-center gap-2 rounded-xl border border-line px-3">
            <span className={cx('min-w-0 flex-1 truncate text-sm', fund ? 'text-ink' : 'text-ink-3')}>
              {fund ? fund.meta.short : 'No fund chosen'}
            </span>
            <AssetPicker label={fund ? 'Change' : 'Choose fund'} filter={isInrFund} onPick={setFundId} />
          </div>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-3">Amount per installment</span>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">
              ₹
            </span>
            <input
              aria-label="SIP amount in rupees"
              className="input num !pl-7"
              type="number"
              min={100}
              step={100}
              value={amount}
              onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
        </label>
        <div>
          <span className="mb-1 block text-xs font-medium text-ink-3">Frequency</span>
          <Segmented
            label="SIP frequency"
            value={frequency}
            onChange={setFrequency}
            options={[
              { value: 'monthly', label: 'Monthly' },
              { value: 'weekly', label: 'Weekly' },
            ]}
          />
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-3">
            First installment{' '}
            {frequency === 'monthly' ? '(repeats on this day each month)' : '(repeats every 7 days)'}
          </span>
          <input
            aria-label="First installment date"
            className="input"
            type="date"
            value={start}
            max={fromEpochDay(todayDay() + 60)}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-3">
            Stopped on (leave empty if still running)
          </span>
          <input
            aria-label="Last installment date"
            className="input"
            type="date"
            value={end}
            min={start}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
        <div className="flex items-end">
          <button type="button" className="btn-primary w-full" disabled={!valid} onClick={submit}>
            <Plus size={16} /> Add SIP
          </button>
        </div>
      </div>
    </Card>
  );
}

function SipTracker({ data }: { data: MarketData }) {
  const sips = useSips((s) => s.sips);
  const update = useSips((s) => s.update);
  const remove = useSips((s) => s.remove);
  const createPortfolio = usePortfolios((s) => s.create);
  const portfolios = usePortfolios((s) => s.portfolios);
  const setHoldings = usePortfolios((s) => s.setHoldings);
  const updatePortfolio = usePortfolios((s) => s.update);
  const nav = useNavigate();
  const ids = useMemo(() => [...new Set(sips.map((s) => s.fundId))], [sips]);
  const h = useHistories(ids);
  const today = todayDay();

  const rows = useMemo(
    () =>
      sips.map((sip) => {
        const series = h.data[sip.fundId] as Series | undefined;
        return {
          sip,
          asset: data.assets.get(sip.fundId),
          nav: series,
          result: computeSip(sip, series, today),
        };
      }),
    [sips, h.data, data.assets, today],
  );
  const totals = useMemo(() => {
    const invested = rows.reduce((s, r) => s + r.result.invested, 0);
    const value = rows.reduce((s, r) => s + r.result.value, 0);
    const flows = rows.flatMap((r) =>
      r.result.installments.map((x) => ({ day: x.navDay, amount: -x.amount })),
    );
    return { invested, value, gain: value - invested, flows };
  }, [rows]);
  const allXirr = useMemo(() => {
    const lastDay = Math.max(...rows.map((r) => r.result.navDay ?? 0));
    if (!totals.flows.length) return null;
    const flows = [...totals.flows].sort((a, b) => a.day - b.day);
    return xirrOf([...flows, { day: lastDay, amount: totals.value }]);
  }, [rows, totals]);
  const timeline = useMemo(() => sipTimeline(rows), [rows]);
  const firstDay = Math.min(
    ...rows.flatMap((r) => (r.result.installments[0] ? [r.result.installments[0].navDay] : [today])),
  );
  const underAYear = today - firstDay < 365;

  const toPortfolio = () => {
    const held = rows.filter((r) => r.result.value > 0);
    const total = held.reduce((s, r) => s + r.result.value, 0);
    if (!total) return;
    const byFund = new Map<string, number>();
    for (const r of held) byFund.set(r.sip.fundId, (byFund.get(r.sip.fundId) ?? 0) + r.result.value / total);
    const holdings = [...byFund.entries()].map(([id, weight]) => ({ id, weight }));
    const existing = portfolios.find((p) => p.name === 'My SIPs');
    if (existing) {
      setHoldings(existing.id, holdings);
      updatePortfolio(existing.id, { amount: Math.round(total), currency: 'INR' });
      usePortfolios.getState().select(existing.id);
    } else {
      createPortfolio({
        name: 'My SIPs',
        currency: 'INR',
        amount: Math.round(total),
        holdings,
        origin: 'custom',
      });
    }
    toast.success('Portfolio “My SIPs” updated from your SIP values');
    nav('/portfolio');
  };

  return (
    <div className="space-y-4">
      <AddSipForm data={data} />
      {!sips.length ? (
        <Card>
          <EmptyState icon={<CalendarClock size={28} />} title="No SIPs yet">
            Add your first SIP above — for example ₹5,000 every month into a Nifty 50 index fund since last
            year.
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat
              label="Going in each month"
              value={inr(monthlyOutflow(sips, today))}
              sub={`${sips.filter((s) => !s.end).length} active SIPs`}
            />
            <Stat label="Invested so far" value={inr(totals.invested)} />
            <Stat label="Worth today" value={inr(totals.value)} />
            <Stat
              label="Gain"
              value={`${totals.gain >= 0 ? '+' : '−'}${inr(Math.abs(totals.gain))}`}
              tone={totals.gain >= 0 ? 'pos' : 'neg'}
              sub={totals.invested ? signedPct(totals.gain / totals.invested) : undefined}
            />
            <Stat
              label="XIRR"
              value={allXirr === null ? '—' : signedPct(allXirr)}
              tone={allXirr !== null ? (allXirr >= 0 ? 'pos' : 'neg') : undefined}
              sub={
                underAYear
                  ? 'annualised — under a year, so it swings a lot'
                  : 'annualised return on your actual cash flows'
              }
              explain="XIRR is the yearly return that accounts for when each installment went in — the right way to judge a SIP."
            />
          </div>

          {timeline.dates.length > 2 && (
            <ChartCard
              title="Invested vs worth"
              subtitle="Your cumulative installments against their market value, all SIPs combined."
            >
              <TimeSeriesChart
                ariaLabel="SIP invested amount versus market value"
                dates={timeline.dates}
                height={260}
                yFormat={(v) => money(v, 'INR', 0)}
                series={[
                  { key: 'value', label: 'Worth', values: timeline.value, color: 'var(--s1)', area: true },
                  { key: 'invested', label: 'Invested', values: timeline.invested, color: 'var(--s3)' },
                ]}
              />
            </ChartCard>
          )}

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <CardHeader
                title="Your SIPs"
                subtitle={
                  h.isLoading
                    ? 'Loading NAV histories…'
                    : 'Units are bought at the first NAV on or after each installment date.'
                }
              />
              <button type="button" className="btn-ghost" onClick={toPortfolio} disabled={!totals.value}>
                <PieChart size={16} /> Analyse as a portfolio
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[13px]">
                <thead>
                  <tr className="text-left text-xs text-ink-3">
                    <th className="px-5 py-2 font-medium">Fund</th>
                    <th className="px-3 py-2 font-medium">SIP</th>
                    <th className="px-3 py-2 text-right font-medium">Invested</th>
                    <th className="px-3 py-2 text-right font-medium">Worth</th>
                    <th className="px-3 py-2 text-right font-medium">Gain</th>
                    <th className="px-3 py-2 text-right font-medium">XIRR</th>
                    <th className="px-3 py-2 font-medium">Next</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ sip, asset, result }) => (
                    <SipRow
                      key={sip.id}
                      sip={sip}
                      asset={asset}
                      result={result}
                      loading={h.isLoading}
                      onStop={() => update(sip.id, { end: fromEpochDay(today) })}
                      onRemove={() => remove(sip.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <p className="text-xs text-ink-3">
            NAVs are end-of-day figures from AMFI. Stamp duty (0.005 %) and exit loads are not deducted, so
            values can differ from your statement by a few rupees. Your SIPs are saved only in this browser.
          </p>
        </>
      )}
    </div>
  );
}

function SipRow({
  sip,
  asset,
  result,
  loading,
  onStop,
  onRemove,
}: {
  sip: Sip;
  asset: AssetSnapshot | undefined;
  result: ReturnType<typeof computeSip>;
  loading: boolean;
  onStop: () => void;
  onRemove: () => void;
}) {
  const noHistory = !loading && !result.installments.length && !result.pending && !result.beforeHistory;
  return (
    <tr className="border-t border-line align-top">
      <td className="px-5 py-3">
        {asset ? (
          <Link
            to={`/asset/${encodeURIComponent(asset.meta.id)}`}
            className="font-medium text-ink hover:underline"
          >
            {asset.meta.short}
          </Link>
        ) : (
          <span className="text-ink-3">Unknown fund ({sip.fundId})</span>
        )}
        <div className="mt-0.5 text-xs text-ink-3">
          {result.units > 0 && `${result.units.toFixed(3)} units`}
          {result.nav !== null && ` · NAV ₹${result.nav.toFixed(2)} (${fmtDate(result.navDay!)})`}
          {result.pending > 0 && ` · ${result.pending} awaiting NAV`}
          {result.beforeHistory > 0 && ` · ${result.beforeHistory} before available history`}
          {noHistory && 'History still being collected — check back after the next refresh'}
        </div>
      </td>
      <td className="px-3 py-3">
        <div className="text-ink">
          {inr(sip.amount)} {sip.frequency}
        </div>
        <div className="text-xs text-ink-3">
          since {fmtDate(toEpochDay(sip.start))}
          {sip.end ? ` · stopped ${fmtDate(toEpochDay(sip.end))}` : ''} · {result.installments.length} paid
        </div>
      </td>
      <td className="num px-3 py-3 text-right">{inr(result.invested)}</td>
      <td className="num px-3 py-3 text-right">{inr(result.value)}</td>
      <td className={cx('num px-3 py-3 text-right', result.gain >= 0 ? 'text-pos' : 'text-neg')}>
        {result.gainPct !== null ? signedPct(result.gainPct) : '—'}
      </td>
      <td className="num px-3 py-3 text-right">{result.xirr !== null ? pct(result.xirr) : '—'}</td>
      <td className="px-3 py-3 text-ink-2">{result.next !== null ? fmtDate(result.next) : 'Ended'}</td>
      <td className="whitespace-nowrap px-3 py-3 text-right">
        {!sip.end && (
          <button
            type="button"
            className="btn-ghost !px-2 !py-1 text-xs"
            onClick={onStop}
            title="Stop this SIP today"
          >
            <Wallet size={14} /> Stop
          </button>
        )}
        <button
          type="button"
          className="btn-ghost !px-2 !py-1 text-xs"
          onClick={onRemove}
          aria-label={`Remove SIP in ${asset?.meta.short ?? sip.fundId}`}
        >
          <Trash2 size={14} />
        </button>
      </td>
    </tr>
  );
}
