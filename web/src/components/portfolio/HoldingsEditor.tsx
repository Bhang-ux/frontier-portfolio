import { Check, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { AssetSnapshot, Currency } from '@frontier/contracts';
import { CURRENCY_SYMBOL, money, pct } from '@/lib/format';
import type { Holding } from '@/lib/store';
import { AssetName, AssetPicker } from '@/components/domain/common';

/**
 * Holdings table, by money: you type how much sits in each holding and the
 * total adds itself up (it cannot be edited directly). Weights are derived.
 * Adding an asset asks for its amount and waits for a confirmation; removing
 * one asks too.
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
  const [pending, setPending] = useState<string | null>(null);
  const [pendingValue, setPendingValue] = useState(0);
  const sym = CURRENCY_SYMBOL[currency];
  const total = holdings.reduce((s, h) => s + h.weight, 0);
  const valueOf = (h: Holding) => (total > 0 ? (h.weight / total) * amount : 0);

  /** Apply new money values; weights and the total follow. */
  const setValues = (values: Map<string, number>, extra?: { id: string; value: number }) => {
    const list = [
      ...holdings.map((h) => ({ id: h.id, value: values.get(h.id) ?? valueOf(h) })),
      ...(extra ? [extra] : []),
    ];
    const sum = list.reduce((s, x) => s + Math.max(0, x.value), 0);
    onChange(list.map((x) => ({ id: x.id, weight: sum > 0 ? Math.max(0, x.value) / sum : 1 / list.length })));
    onAmount(Math.round(sum));
  };

  const startAdd = (id: string) => {
    setPending(id);
    setPendingValue(currency === 'INR' ? 10_000 : 1_000);
  };
  const confirmAdd = () => {
    if (!pending || !(pendingValue > 0)) return;
    setValues(new Map(), { id: pending, value: pendingValue });
    setPending(null);
  };
  const pendingAsset = pending ? assets.get(pending) : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="min-w-[160px] flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-3">
            Total value (adds up from your holdings)
          </span>
          <div
            className="input num flex items-center gap-1 !bg-surface-2 text-ink"
            aria-label="Total portfolio value"
            role="status"
          >
            <span className="text-sm text-ink-3">{sym}</span>
            <span data-testid="portfolio-total">{Math.round(amount).toLocaleString('en-IN')}</span>
          </div>
        </div>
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
            portfolio? How much have you invested in it?
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className="relative w-[160px]">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">
                {sym}
              </span>
              <input
                autoFocus
                className="input num !py-1.5 !pl-7"
                type="number"
                min={0}
                step={500}
                value={pendingValue}
                onChange={(e) => setPendingValue(Math.max(0, Number(e.target.value) || 0))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') confirmAdd();
                  if (e.key === 'Escape') setPending(null);
                }}
                aria-label="Amount invested in the new holding"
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
              <th className="w-[130px] px-2 py-2 text-right font-medium">Amount</th>
              <th className="w-[72px] px-2 py-2 text-right font-medium">Share</th>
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
                  </td>
                  <td className="num px-2 py-2 text-right text-ink-2" aria-label={`Share of ${name}`}>
                    {pct(total > 0 ? h.weight / total : 0, 1)}
                  </td>
                  <td className="pr-2 text-right">
                    <button
                      className="rounded-lg p-1.5 text-ink-3 transition hover:bg-neg-soft hover:text-neg"
                      onClick={() => {
                        if (!window.confirm(`Remove ${name} from this portfolio?`)) return;
                        onChange(holdings.filter((x) => x.id !== h.id));
                        onAmount(Math.max(0, Math.round(amount - valueOf(h))));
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
              <td className="num px-2 py-2 text-right font-semibold text-ink">
                {money(amount, currency, 0)}
              </td>
              <td className="num px-2 py-2 text-right text-ink-2">{holdings.length ? '100%' : '0%'}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
