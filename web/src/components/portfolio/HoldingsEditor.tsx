import { Check, Trash2, Wand2, X } from 'lucide-react';
import { useState } from 'react';
import type { AssetSnapshot, Currency } from '@frontier/contracts';
import { CURRENCY_SYMBOL, money, pct } from '@/lib/format';
import type { Holding } from '@/lib/store';
import { AssetName, AssetPicker } from '@/components/domain/common';
import { Segmented, cx } from '@/components/ui/primitives';

type Mode = 'amount' | 'weight';

/**
 * Holdings table. In "amount" mode (default) you type how much money sits in
 * each holding and the total adds itself up; in "weight" mode you type
 * percentages of a total you set. Adding an asset always asks for its amount
 * (or weight) and waits for a confirmation.
 */
export function HoldingsEditor({
  holdings,
  assets,
  amount,
  currency,
  onChange,
  onAmount,
}: {
  holdings: Holding[];
  assets: Map<string, AssetSnapshot>;
  amount: number;
  currency: Currency;
  onChange: (h: Holding[]) => void;
  onAmount: (v: number) => void;
}) {
  const [mode, setMode] = useState<Mode>('amount');
  const [pending, setPending] = useState<string | null>(null);
  const [pendingValue, setPendingValue] = useState(0);
  const sym = CURRENCY_SYMBOL[currency];
  const total = holdings.reduce((s, h) => s + h.weight, 0);
  const off = Math.abs(total - 1) > 0.0005;
  const valueOf = (h: Holding) => (total > 0 ? (h.weight / total) * amount : 0);

  /** Set every holding's money value at once; weights and the total follow. */
  const setValues = (values: Map<string, number>, extra?: { id: string; value: number }) => {
    const list = [
      ...holdings.map((h) => ({ id: h.id, value: values.get(h.id) ?? valueOf(h) })),
      ...(extra ? [extra] : []),
    ];
    const sum = list.reduce((s, x) => s + Math.max(0, x.value), 0);
    onChange(list.map((x) => ({ id: x.id, weight: sum > 0 ? Math.max(0, x.value) / sum : 1 / list.length })));
    onAmount(Math.round(sum));
  };
  const setW = (id: string, w: number) =>
    onChange(holdings.map((h) => (h.id === id ? { ...h, weight: Math.max(0, w) } : h)));

  const startAdd = (id: string) => {
    setPending(id);
    setPendingValue(mode === 'amount' ? (currency === 'INR' ? 10_000 : 1_000) : holdings.length ? 5 : 100);
  };
  const confirmAdd = () => {
    if (!pending) return;
    if (mode === 'amount') setValues(new Map(), { id: pending, value: pendingValue });
    else onChange([...holdings, { id: pending, weight: pendingValue / 100 }]);
    setPending(null);
  };
  const pendingAsset = pending ? assets.get(pending) : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <span className="mb-1 block text-xs font-medium text-ink-3">Enter holdings by</span>
          <Segmented
            size="sm"
            label="Enter holdings by"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'amount', label: `${sym} Amount` },
              { value: 'weight', label: '% Weight' },
            ]}
          />
        </div>
        <label className="min-w-[160px] flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-3">
            Total value{mode === 'amount' ? ' (adds up automatically)' : ''}
          </span>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">
              {sym}
            </span>
            <input
              className="input num !pl-7 disabled:opacity-80"
              type="number"
              min={0}
              step={1000}
              value={Math.round(amount)}
              disabled={mode === 'amount'}
              onChange={(e) => onAmount(Math.max(0, Number(e.target.value) || 0))}
              aria-label="Total portfolio value"
            />
          </div>
        </label>
        <AssetPicker
          exclude={[...holdings.map((h) => h.id), ...(pending ? [pending] : [])]}
          onPick={startAdd}
        />
      </div>

      {pending && (
        <div
          role="dialog"
          aria-label="Confirm new holding"
          className="mb-3 rounded-xl border border-[color-mix(in_oklab,var(--accent)_45%,transparent)] bg-[color-mix(in_oklab,var(--accent)_8%,transparent)] p-3"
        >
          <div className="text-[13px] text-ink">
            Add <span className="font-semibold">{pendingAsset?.meta.short ?? pending}</span> to this
            portfolio?
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className="relative w-[160px]">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">
                {mode === 'amount' ? sym : '%'}
              </span>
              <input
                autoFocus
                className="input num !py-1.5 !pl-7"
                type="number"
                min={0}
                step={mode === 'amount' ? 500 : 1}
                value={pendingValue}
                onChange={(e) => setPendingValue(Math.max(0, Number(e.target.value) || 0))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && pendingValue > 0) confirmAdd();
                  if (e.key === 'Escape') setPending(null);
                }}
                aria-label={
                  mode === 'amount' ? 'Amount invested in the new holding' : 'Weight of the new holding'
                }
              />
            </div>
            <button
              type="button"
              className="btn-primary !py-1.5"
              disabled={!(pendingValue > 0)}
              onClick={confirmAdd}
            >
              <Check size={15} /> Confirm & add
            </button>
            <button type="button" className="btn-ghost !py-1.5" onClick={() => setPending(null)}>
              <X size={15} /> Cancel
            </button>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-line">
        <table className="w-full text-[13px]">
          <thead className="bg-surface-2 text-left text-xs text-ink-3">
            <tr>
              <th className="px-3 py-2 font-medium">Holding</th>
              <th className="w-[92px] px-2 py-2 text-right font-medium">Weight</th>
              <th
                className={cx(
                  'w-[130px] px-2 py-2 text-right font-medium',
                  mode === 'weight' && 'hidden sm:table-cell',
                )}
              >
                {mode === 'amount' ? 'Amount invested' : 'Value'}
              </th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => {
              const a = assets.get(h.id);
              const name = a?.meta.short ?? h.id;
              return (
                <tr key={h.id} className="border-t border-line">
                  <td className="max-w-0 px-3 py-2">
                    {a ? <AssetName a={a} /> : <span className="text-ink-3">{h.id} (no data)</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    {mode === 'weight' ? (
                      <div className="relative">
                        <input
                          className="input num !py-1.5 !pr-6 text-right"
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={Number((h.weight * 100).toFixed(1))}
                          onChange={(e) => setW(h.id, (Number(e.target.value) || 0) / 100)}
                          aria-label={`Weight of ${name} in percent`}
                        />
                        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-3">
                          %
                        </span>
                      </div>
                    ) : (
                      <div className="num text-right text-ink-2" aria-label={`Weight of ${name}`}>
                        {pct(total > 0 ? h.weight / total : 0, 1)}
                      </div>
                    )}
                  </td>
                  <td className={cx('px-2 py-1.5', mode === 'weight' && 'hidden sm:table-cell')}>
                    {mode === 'amount' ? (
                      <div className="relative">
                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-3">
                          {sym}
                        </span>
                        <input
                          className="input num !py-1.5 !pl-6 text-right"
                          type="number"
                          min={0}
                          step={500}
                          value={Math.round(valueOf(h))}
                          onChange={(e) =>
                            setValues(new Map([[h.id, Math.max(0, Number(e.target.value) || 0)]]))
                          }
                          aria-label={`Amount in ${name}`}
                        />
                      </div>
                    ) : (
                      <div className="num text-right text-ink-2">{money(valueOf(h), currency, 0)}</div>
                    )}
                  </td>
                  <td className="pr-2 text-right">
                    <button
                      className="rounded-lg p-1.5 text-ink-3 transition hover:bg-neg-soft hover:text-neg"
                      onClick={() => {
                        if (!window.confirm(`Remove ${name} from this portfolio?`)) return;
                        const rest = holdings.filter((x) => x.id !== h.id);
                        onChange(rest);
                        if (mode === 'amount') onAmount(Math.round(amount - valueOf(h)));
                      }}
                      aria-label={`Remove ${name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-line bg-surface-2">
              <td className="px-3 py-2 text-xs text-ink-3">{holdings.length} holdings</td>
              <td
                className={cx(
                  'num px-2 py-2 text-right text-[13px] font-semibold',
                  mode === 'weight' && off ? 'text-[var(--warning)]' : 'text-ink',
                )}
              >
                {pct(mode === 'weight' ? total : holdings.length ? 1 : 0, 1)}
              </td>
              <td
                className={cx(
                  'num px-2 py-2 text-right font-semibold text-ink',
                  mode === 'weight' && 'hidden sm:table-cell',
                )}
              >
                {money(amount, currency, 0)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {mode === 'weight' && off && holdings.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
          <span>Weights add up to {pct(total, 1)}. They are scaled to 100% for analysis.</span>
          <button
            className="btn-quiet !px-2 !py-1 text-xs"
            onClick={() => onChange(holdings.map((h) => ({ ...h, weight: h.weight / (total || 1) })))}
          >
            <Wand2 size={13} /> Make it 100%
          </button>
        </div>
      )}
    </div>
  );
}
