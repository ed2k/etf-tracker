import React from 'react';
import { X } from 'lucide-react';
import {
  formatCurrency,
  formatPrice,
  formatShares,
  formatSignedPrice,
  formatSignedShares,
  formatSignedWeight,
  formatWeight,
} from '../lib/defaults.ts';
import { buildHoldingTimeline } from '../lib/diff.ts';
import type { HoldingDiffRow, HoldingSnapshot } from '../types/etf.ts';

interface HoldingHistoryDrawerProps {
  symbol: string;
  row: HoldingDiffRow | null;
  snapshots: HoldingSnapshot[];
  onClose: () => void;
}

export function HoldingHistoryDrawer({
  symbol,
  row,
  snapshots,
  onClose,
}: HoldingHistoryDrawerProps) {
  if (!row) return null;

  const timeline = buildHoldingTimeline(snapshots, row.key, row.cusip, row.ticker);
  const chronologicalWeights = [...timeline]
    .reverse()
    .map((pt) => (pt.present ? pt.weight ?? 0 : 0));

  const renderSparkline = () => {
    if (chronologicalWeights.length < 2) return null;
    const width = 340;
    const height = 64;
    const pad = 6;
    const min = Math.min(...chronologicalWeights);
    const max = Math.max(...chronologicalWeights);
    const span = max - min || 1;
    const coords = chronologicalWeights.map((val, idx) => {
      const x =
        pad + (idx / Math.max(chronologicalWeights.length - 1, 1)) * (width - pad * 2);
      const y = height - pad - ((val - min) / span) * (height - pad * 2);
      return { x, y };
    });
    const pathD = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    return (
      <div className="mt-4 pt-4 border-t border-[#E2E8F0]">
        <div className="flex items-center justify-between text-xs text-[#64748B] mb-2">
          <span className="font-medium text-[#334155]">Weight History</span>
          <span className="font-mono tabular-nums">
            {min.toFixed(2)}% – {max.toFixed(2)}%
          </span>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-16 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md"
          role="img"
          aria-label={`${row.ticker} weight trend across cached snapshots`}
        >
          <path d={pathD} fill="none" stroke="#1D4ED8" strokeWidth="2" strokeLinejoin="round" />
          {coords.map((c, i) => (
            <circle key={i} cx={c.x} cy={c.y} r="3" fill="#1D4ED8" />
          ))}
        </svg>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-[#0F172A]/25"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-[460px] bg-white h-full border-l border-[#E2E8F0] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[#E2E8F0]">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-[#64748B]">
              <span className="font-mono font-semibold text-[#0F172A]">{symbol}</span>
              <span aria-hidden="true">/</span>
              <span className="font-mono">{row.cusip || 'No CUSIP'}</span>
            </div>
            <h2 className="font-display text-lg font-bold text-[#0F172A] mt-0.5 truncate">
              {row.ticker}
            </h2>
            <p className="text-xs text-[#475569] mt-0.5 leading-relaxed">{row.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded-md cursor-pointer"
            aria-label="Close holding inspector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto sheet-scroll px-5 py-4">
          {/* Current vs Baseline Comparison Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-4 border-b border-[#E2E8F0]">
            <div>
              <div className="text-[11px] text-[#64748B]">Weight</div>
              <div className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums mt-0.5">
                {formatWeight(row.currWeight)}
              </div>
              {row.deltaWeight !== null && (
                <div className="font-mono text-[11px] text-[#475569] tabular-nums">
                  {formatSignedWeight(row.deltaWeight)}
                </div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-[#64748B]">Shares</div>
              <div className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums mt-0.5">
                {formatShares(row.currShares)}
              </div>
              {row.deltaShares !== null && (
                <div className="font-mono text-[11px] text-[#475569] tabular-nums">
                  {formatSignedShares(row.deltaShares)}
                </div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-[#64748B]">Share Price</div>
              <div className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums mt-0.5">
                {formatPrice(row.currPrice)}
              </div>
              {row.deltaPrice !== null && (
                <div
                  className={`font-mono text-[11px] tabular-nums ${
                    Math.abs(row.deltaPrice) < 0.005
                      ? 'text-[#64748B]'
                      : row.deltaPrice > 0
                        ? 'text-[#047857]'
                        : 'text-[#B91C1C]'
                  }`}
                >
                  {formatSignedPrice(row.deltaPrice)}
                  {row.deltaPricePct !== null && Math.abs(row.deltaPricePct) >= 0.05
                    ? ` (${row.deltaPricePct > 0 ? '+' : ''}${row.deltaPricePct.toFixed(1)}%)`
                    : ''}
                </div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-[#64748B]">Market Value</div>
              <div className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums mt-0.5">
                {formatCurrency(row.currMarketValue, true)}
              </div>
              {row.prevPrice !== null && (
                <div className="font-mono text-[11px] text-[#64748B] tabular-nums">
                  Prev Px {formatPrice(row.prevPrice)}
                </div>
              )}
            </div>
          </div>

          {renderSparkline()}

          {/* Historical Snapshots Table for this Holding */}
          <div className="mt-5">
            <h3 className="text-xs font-semibold text-[#334155] mb-2.5">
              Cached Snapshot History ({timeline.length})
            </h3>
            <div className="border border-[#E2E8F0] rounded-md overflow-hidden">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] h-8 text-[#475569]">
                    <th className="px-2.5 font-semibold">Date</th>
                    <th className="px-2 font-semibold text-right">Weight</th>
                    <th className="px-2 font-semibold text-right">Shares</th>
                    <th className="px-2 font-semibold text-right">Price</th>
                    <th className="px-2.5 font-semibold text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {timeline.map((pt) => (
                    <tr key={pt.snapshotId} className="h-9">
                      <td className="px-2.5 font-mono text-[#0F172A] whitespace-nowrap">
                        {pt.asOfDate}
                      </td>
                      {!pt.present ? (
                        <td
                          colSpan={4}
                          className="px-2.5 text-right text-[#B91C1C] font-medium"
                        >
                          Not held in snapshot
                        </td>
                      ) : (
                        <>
                          <td className="px-2 text-right font-mono tabular-nums text-[#0F172A]">
                            {formatWeight(pt.weight)}
                          </td>
                          <td className="px-2 text-right font-mono tabular-nums text-[#0F172A]">
                            {formatShares(pt.shares)}
                          </td>
                          <td className="px-2 text-right font-mono tabular-nums text-[#334155]">
                            {formatPrice(pt.price)}
                          </td>
                          <td className="px-2.5 text-right font-mono tabular-nums text-[#334155]">
                            {formatCurrency(pt.marketValue, true)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
