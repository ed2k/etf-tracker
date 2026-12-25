import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight } from 'lucide-react';
import {
  formatCurrency,
  formatPrice,
  formatShares,
  formatSignedCurrency,
  formatSignedPrice,
  formatSignedShares,
  formatSignedWeight,
  formatWeight,
} from '../lib/defaults.ts';
import {
  buildCompanyGroups,
  instrumentKindLabel,
  type ClassifiedHoldingRow,
  type CompanyGroup,
  type InstrumentKind,
} from '../lib/grouping.ts';
import type { DiffStatus, HoldingDiffRow } from '../types/etf.ts';

export type SortColumn =
  | 'status'
  | 'ticker'
  | 'name'
  | 'currWeight'
  | 'deltaWeight'
  | 'currShares'
  | 'deltaShares'
  | 'currPrice'
  | 'deltaPrice'
  | 'currMarketValue'
  | 'deltaMarketValue';

export type SortDirection = 'asc' | 'desc';

export type ColumnDensity = 'compact' | 'full';

interface HoldingsSpreadsheetProps {
  rows: HoldingDiffRow[];
  hasBaseline: boolean;
  loading: boolean;
  density: ColumnDensity;
  grouped: boolean;
  collapsedGroups: Set<string>;
  sortCol: SortColumn;
  sortDir: SortDirection;
  selectedRowKey: string | null;
  onSort: (col: SortColumn) => void;
  onToggleGroup: (groupId: string) => void;
  onSelectRow: (row: HoldingDiffRow) => void;
}

const STATUS_LABEL: Record<DiffStatus, string> = {
  new: 'New',
  deleted: 'Deleted',
  changed: 'Changed',
  unchanged: 'Unchanged',
};

const STATUS_SORT_RANK: Record<DiffStatus, number> = {
  new: 0,
  deleted: 1,
  changed: 2,
  unchanged: 3,
};

function statusTextClass(status: DiffStatus): string {
  switch (status) {
    case 'new':
      return 'text-[#047857] font-semibold';
    case 'deleted':
      return 'text-[#B91C1C] font-semibold';
    case 'changed':
      return 'text-[#B45309] font-semibold';
    default:
      return 'text-[#64748B] font-normal';
  }
}

function rowBackgroundClass(status: DiffStatus, isSelected: boolean): string {
  if (isSelected) return 'bg-[#EFF6FF]';
  switch (status) {
    case 'new':
      return 'bg-[#ECFDF5]/60 hover:bg-[#ECFDF5]';
    case 'deleted':
      return 'bg-[#FEF2F2]/65 hover:bg-[#FEF2F2]';
    case 'changed':
      return 'bg-[#FFFBEB]/55 hover:bg-[#FEF3C7]/45';
    default:
      return 'bg-white hover:bg-[#F8FAFC]';
  }
}

function deltaToneClass(val: number | null, threshold = 0.0001): string {
  if (val === null || Math.abs(val) < threshold) return 'text-[#94A3B8]';
  return val > 0 ? 'text-[#047857] font-medium' : 'text-[#B91C1C] font-medium';
}

function kindTextClass(kind: InstrumentKind): string {
  switch (kind) {
    case 'call':
      return 'text-[#1D4ED8]';
    case 'put':
      return 'text-[#7C3AED]';
    case 'option':
      return 'text-[#475569]';
    case 'stock':
      return 'text-[#475569]';
    default:
      return 'text-[#64748B]';
  }
}

function compareNullable(a: number | null, b: number | null, dir: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === 'asc' ? a - b : b - a;
}

function formatGroupComposition(group: CompanyGroup): string {
  const parts: string[] = [];
  if (group.stockCount > 0) {
    parts.push(group.stockCount === 1 ? 'Stock' : `${group.stockCount} Stocks`);
  }
  const totalOpts = group.callCount + group.putCount + group.otherOptionCount;
  if (totalOpts > 0) {
    if (group.callCount > 0 && group.putCount === 0 && group.otherOptionCount === 0) {
      parts.push(group.callCount === 1 ? '1 Call' : `${group.callCount} Calls`);
    } else if (group.putCount > 0 && group.callCount === 0 && group.otherOptionCount === 0) {
      parts.push(group.putCount === 1 ? '1 Put' : `${group.putCount} Puts`);
    } else {
      const optParts: string[] = [];
      if (group.callCount > 0) optParts.push(`${group.callCount}C`);
      if (group.putCount > 0) optParts.push(`${group.putCount}P`);
      if (group.otherOptionCount > 0) optParts.push(`${group.otherOptionCount} Opt`);
      parts.push(`${totalOpts} Options (${optParts.join('/')})`);
    }
  }
  return parts.join(' + ');
}

function renderGroupStatusSummary(group: CompanyGroup): React.ReactNode {
  if (group.newCount > 0 && group.deletedCount > 0) {
    return (
      <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
        <span className="text-[#047857] font-semibold">+{group.newCount}</span>
        <span className="text-[#94A3B8] mx-0.5">/</span>
        <span className="text-[#B91C1C] font-semibold">-{group.deletedCount}</span>
      </span>
    );
  }
  if (group.newCount > 0 && group.changedCount > 0) {
    return (
      <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
        <span className="text-[#047857] font-semibold">+{group.newCount}</span>
        <span className="text-[#94A3B8] mx-1">·</span>
        <span className="text-[#B45309] font-semibold">{group.changedCount} chg</span>
      </span>
    );
  }
  if (group.deletedCount > 0 && group.changedCount > 0) {
    return (
      <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
        <span className="text-[#B91C1C] font-semibold">-{group.deletedCount}</span>
        <span className="text-[#94A3B8] mx-1">·</span>
        <span className="text-[#B45309] font-semibold">{group.changedCount} chg</span>
      </span>
    );
  }
  return (
    <span className={`text-xs ${statusTextClass(group.dominantStatus)}`}>
      {STATUS_LABEL[group.dominantStatus]}
    </span>
  );
}

function SortIcon({ active, dir }: { active: boolean; dir: SortDirection }) {
  if (!active) return <ArrowUpDown className="w-3 h-3 text-[#94A3B8]" />;
  return dir === 'asc' ? (
    <ArrowUp className="w-3 h-3 text-[#1D4ED8]" />
  ) : (
    <ArrowDown className="w-3 h-3 text-[#1D4ED8]" />
  );
}

export function HoldingsSpreadsheet({
  rows,
  hasBaseline,
  loading,
  density,
  grouped,
  collapsedGroups,
  sortCol,
  sortDir,
  selectedRowKey,
  onSort,
  onToggleGroup,
  onSelectRow,
}: HoldingsSpreadsheetProps) {
  const sortedGroups = React.useMemo(() => {
    if (!grouped) return [];
    const rawGroups = buildCompanyGroups(rows);
    return [...rawGroups].sort((a, b) => {
      switch (sortCol) {
        case 'status': {
          const d = STATUS_SORT_RANK[a.dominantStatus] - STATUS_SORT_RANK[b.dominantStatus];
          if (d !== 0) return sortDir === 'asc' ? d : -d;
          return (b.currWeight ?? -999) - (a.currWeight ?? -999);
        }
        case 'ticker':
          return sortDir === 'asc'
            ? a.underlyingTicker.localeCompare(b.underlyingTicker)
            : b.underlyingTicker.localeCompare(a.underlyingTicker);
        case 'name':
          return sortDir === 'asc'
            ? a.companyName.localeCompare(b.companyName)
            : b.companyName.localeCompare(a.companyName);
        case 'currWeight':
          return compareNullable(a.currWeight, b.currWeight, sortDir);
        case 'deltaWeight':
          return compareNullable(a.deltaWeight, b.deltaWeight, sortDir);
        case 'currShares':
          return compareNullable(a.equityCurrShares, b.equityCurrShares, sortDir);
        case 'deltaShares':
          return compareNullable(a.equityDeltaShares, b.equityDeltaShares, sortDir);
        case 'currPrice':
          return compareNullable(a.equityCurrPrice, b.equityCurrPrice, sortDir);
        case 'deltaPrice':
          return compareNullable(
            a.equityDeltaPricePct ?? a.equityDeltaPrice,
            b.equityDeltaPricePct ?? b.equityDeltaPrice,
            sortDir
          );
        case 'currMarketValue':
          return compareNullable(a.currMarketValue, b.currMarketValue, sortDir);
        case 'deltaMarketValue':
          return compareNullable(a.deltaMarketValue, b.deltaMarketValue, sortDir);
        default:
          return 0;
      }
    });
  }, [rows, grouped, sortCol, sortDir]);

  const thBtn = (label: string, col: SortColumn, align: 'left' | 'right' = 'left') => (
    <button
      type="button"
      onClick={() => onSort(col)}
      className={`inline-flex items-center gap-1 text-xs font-semibold text-[#475569] hover:text-[#0F172A] transition-colors whitespace-nowrap cursor-pointer ${
        align === 'right' ? 'justify-end ml-auto' : 'justify-start'
      }`}
    >
      <span>{label}</span>
      <SortIcon active={sortCol === col} dir={sortDir} />
    </button>
  );

  const renderHoldingRow = (
    row: HoldingDiffRow,
    options: { indented?: boolean; kind?: InstrumentKind } = {}
  ) => {
    const isSelected = row.key === selectedRowKey;
    const isDeleted = row.status === 'deleted';
    const { indented = false, kind } = options;

    return (
      <tr
        key={row.key}
        onClick={() => onSelectRow(row)}
        className={`h-[39px] cursor-pointer transition-colors ${rowBackgroundClass(
          row.status,
          isSelected
        )}`}
      >
        {hasBaseline && (
          <td className="px-3 py-1.5 border-r border-[#F1F5F9] whitespace-nowrap">
            <span className={`text-xs ${statusTextClass(row.status)}`}>
              {STATUS_LABEL[row.status]}
            </span>
          </td>
        )}

        <td
          className={`py-1.5 pr-3 border-r border-[#F1F5F9] whitespace-nowrap ${
            indented ? 'pl-7' : 'px-3'
          }`}
        >
          <div
            className={`flex items-center gap-2 ${
              indented ? 'border-l border-[#CBD5E1] pl-2.5' : ''
            }`}
          >
            {kind && (indented || kind === 'call' || kind === 'put' || kind === 'option') && (
              <span
                className={`font-mono text-[10.5px] font-medium uppercase tracking-wide shrink-0 w-10 ${kindTextClass(
                  kind
                )}`}
              >
                {instrumentKindLabel(kind)}
              </span>
            )}
            <span
              className={`font-mono text-[12.5px] font-semibold ${
                isDeleted ? 'line-through text-[#991B1B]' : 'text-[#0F172A]'
              }`}
            >
              {row.ticker}
            </span>
          </div>
        </td>

        <td
          className="px-3 py-1.5 border-r border-[#F1F5F9] max-w-[300px] truncate"
          title={row.name}
        >
          <span className={isDeleted ? 'text-[#64748B] line-through' : 'text-[#334155]'}>
            {row.name}
          </span>
        </td>

        {density === 'full' && (
          <td className="px-3 py-1.5 border-r border-[#F1F5F9] font-mono text-xs text-[#64748B] whitespace-nowrap">
            {row.cusip || '—'}
          </td>
        )}

        {/* Weight */}
        {density === 'full' && hasBaseline && (
          <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
            {formatWeight(row.prevWeight)}
          </td>
        )}
        <td className="px-3 py-1.5 text-right font-mono text-xs text-[#0F172A] tabular-nums whitespace-nowrap">
          {formatWeight(row.currWeight)}
        </td>
        {hasBaseline && (
          <td
            className={`px-3 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap border-r border-[#F1F5F9] ${deltaToneClass(
              row.deltaWeight,
              0.005
            )}`}
          >
            {formatSignedWeight(row.deltaWeight)}
          </td>
        )}

        {/* Shares */}
        {density === 'full' && hasBaseline && (
          <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
            {formatShares(row.prevShares)}
          </td>
        )}
        <td className="px-3 py-1.5 text-right font-mono text-xs text-[#0F172A] tabular-nums whitespace-nowrap">
          {formatShares(row.currShares)}
        </td>
        {hasBaseline && (
          <td
            className={`px-3 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap border-r border-[#F1F5F9] ${deltaToneClass(
              row.deltaShares,
              0.0001
            )}`}
          >
            <span>{formatSignedShares(row.deltaShares)}</span>
            {row.deltaSharesPct !== null &&
              row.status === 'changed' &&
              Math.abs(row.deltaSharesPct) >= 0.05 && (
                <span className="ml-1.5 text-[11px] opacity-80">
                  ({row.deltaSharesPct > 0 ? '+' : ''}
                  {row.deltaSharesPct.toFixed(1)}%)
                </span>
              )}
          </td>
        )}

        {/* Share Price */}
        {density === 'full' && hasBaseline && (
          <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
            {formatPrice(row.prevPrice)}
          </td>
        )}
        <td className="px-3 py-1.5 text-right font-mono text-xs text-[#0F172A] tabular-nums whitespace-nowrap">
          {formatPrice(row.currPrice)}
        </td>
        {hasBaseline && (
          <td
            className={`px-3 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap border-r border-[#F1F5F9] ${deltaToneClass(
              row.deltaPrice,
              0.005
            )}`}
          >
            <span>{formatSignedPrice(row.deltaPrice)}</span>
            {row.deltaPricePct !== null && Math.abs(row.deltaPricePct) >= 0.05 && (
              <span className="ml-1.5 text-[11px] opacity-80">
                ({row.deltaPricePct > 0 ? '+' : ''}
                {row.deltaPricePct.toFixed(1)}%)
              </span>
            )}
          </td>
        )}

        {/* Market Value */}
        {density === 'full' && hasBaseline && (
          <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
            {formatCurrency(row.prevMarketValue)}
          </td>
        )}
        <td className="px-3 py-1.5 text-right font-mono text-xs text-[#0F172A] tabular-nums whitespace-nowrap">
          {formatCurrency(row.currMarketValue)}
        </td>
        {hasBaseline && (
          <td
            className={`px-3 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap ${deltaToneClass(
              row.deltaMarketValue,
              0.01
            )}`}
          >
            {formatSignedCurrency(row.deltaMarketValue)}
          </td>
        )}

        <td className="px-2 py-1.5 text-right text-[#94A3B8]">
          <ChevronRight className="w-3.5 h-3.5 inline-block" />
        </td>
      </tr>
    );
  };

  const renderGroupBlock = (group: CompanyGroup) => {
    // Standalone holdings (Cash, Treasuries, or single positions with no options) render directly
    if (!group.isMultiLeg) {
      const solo: ClassifiedHoldingRow = group.rows[0];
      return renderHoldingRow(solo.row, { indented: false, kind: solo.kind });
    }

    const isCollapsed = collapsedGroups.has(group.id);
    const composition = formatGroupComposition(group);

    return (
      <React.Fragment key={group.id}>
        <tr
          onClick={() => onToggleGroup(group.id)}
          className="h-[40px] bg-[#F8FAFC] hover:bg-[#F1F5F9]/90 border-t border-[#E2E8F0] cursor-pointer transition-colors"
        >
          {hasBaseline && (
            <td className="px-3 py-1.5 border-r border-[#E2E8F0]/70 whitespace-nowrap">
              {renderGroupStatusSummary(group)}
            </td>
          )}

          <td className="px-3 py-1.5 border-r border-[#E2E8F0]/70 whitespace-nowrap">
            <div className="flex items-center gap-1.5">
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5 text-[#475569] shrink-0" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[#475569] shrink-0" />
              )}
              <span className="font-mono text-[13px] font-bold text-[#0F172A]">
                {group.underlyingTicker}
              </span>
            </div>
          </td>

          <td
            className="px-3 py-1.5 border-r border-[#E2E8F0]/70 max-w-[300px]"
            title={`${group.companyName} — ${composition}`}
          >
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-semibold text-[#0F172A] truncate">{group.companyName}</span>
              <span className="text-[11px] font-mono text-[#64748B] whitespace-nowrap shrink-0">
                {composition}
              </span>
            </div>
          </td>

          {density === 'full' && (
            <td className="px-3 py-1.5 border-r border-[#E2E8F0]/70 font-mono text-[11px] text-[#64748B] whitespace-nowrap">
              {group.rows.length} legs
            </td>
          )}

          {/* Net Weight */}
          {density === 'full' && hasBaseline && (
            <td className="px-3 py-1.5 text-right font-mono text-xs font-medium text-[#64748B] tabular-nums whitespace-nowrap">
              {formatWeight(group.prevWeight)}
            </td>
          )}
          <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
            {formatWeight(group.currWeight)}
          </td>
          {hasBaseline && (
            <td
              className={`px-3 py-1.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap border-r border-[#E2E8F0]/70 ${deltaToneClass(
                group.deltaWeight,
                0.005
              )}`}
            >
              {formatSignedWeight(group.deltaWeight)}
            </td>
          )}

          {/* Equity Shares (or total option contracts for option-only groups) */}
          {density === 'full' && hasBaseline && (
            <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
              {formatShares(group.equityPrevShares)}
            </td>
          )}
          <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
            {formatShares(group.equityCurrShares)}
          </td>
          {hasBaseline && (
            <td
              className={`px-3 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap border-r border-[#E2E8F0]/70 ${deltaToneClass(
                group.equityDeltaShares,
                0.0001
              )}`}
            >
              {formatSignedShares(group.equityDeltaShares)}
            </td>
          )}

          {/* Equity Share Price */}
          {density === 'full' && hasBaseline && (
            <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
              {formatPrice(group.equityPrevPrice)}
            </td>
          )}
          <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
            {formatPrice(group.equityCurrPrice)}
          </td>
          {hasBaseline && (
            <td
              className={`px-3 py-1.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap border-r border-[#E2E8F0]/70 ${deltaToneClass(
                group.equityDeltaPrice,
                0.005
              )}`}
            >
              <span>{formatSignedPrice(group.equityDeltaPrice)}</span>
              {group.equityDeltaPricePct !== null &&
                Math.abs(group.equityDeltaPricePct) >= 0.05 && (
                  <span className="ml-1.5 text-[11px] opacity-80">
                    ({group.equityDeltaPricePct > 0 ? '+' : ''}
                    {group.equityDeltaPricePct.toFixed(1)}%)
                  </span>
                )}
            </td>
          )}

          {/* Net Market Value */}
          {density === 'full' && hasBaseline && (
            <td className="px-3 py-1.5 text-right font-mono text-xs text-[#64748B] tabular-nums whitespace-nowrap">
              {formatCurrency(group.prevMarketValue)}
            </td>
          )}
          <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
            {formatCurrency(group.currMarketValue)}
          </td>
          {hasBaseline && (
            <td
              className={`px-3 py-1.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${deltaToneClass(
                group.deltaMarketValue,
                0.01
              )}`}
            >
              {formatSignedCurrency(group.deltaMarketValue)}
            </td>
          )}

          <td className="px-2 py-1.5 text-right text-[#64748B] font-mono text-[11px] tabular-nums">
            {group.rows.length}
          </td>
        </tr>

        {!isCollapsed &&
          group.rows.map((leg) =>
            renderHoldingRow(leg.row, { indented: true, kind: leg.kind })
          )}
      </React.Fragment>
    );
  };

  if (loading) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="overflow-x-auto sheet-scroll">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] h-10">
                <th className="px-3 text-xs font-semibold text-[#475569] w-24">Status</th>
                <th className="px-3 text-xs font-semibold text-[#475569] w-36">Ticker</th>
                <th className="px-3 text-xs font-semibold text-[#475569]">Security Name</th>
                <th className="px-3 text-xs font-semibold text-[#475569] text-right w-32">Weight</th>
                <th className="px-3 text-xs font-semibold text-[#475569] text-right w-36">Shares</th>
                <th className="px-3 text-xs font-semibold text-[#475569] text-right w-40">Market Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {Array.from({ length: 12 }).map((_, idx) => (
                <tr key={idx} className="h-[42px]">
                  <td className="px-3"><div className="h-3.5 w-14 bg-[#E2E8F0] rounded animate-pulse" /></td>
                  <td className="px-3"><div className="h-3.5 w-20 bg-[#E2E8F0] rounded animate-pulse" /></td>
                  <td className="px-3"><div className="h-3.5 w-52 bg-[#F1F5F9] rounded animate-pulse" /></td>
                  <td className="px-3"><div className="h-3.5 w-14 bg-[#F1F5F9] rounded ml-auto animate-pulse" /></td>
                  <td className="px-3"><div className="h-3.5 w-20 bg-[#F1F5F9] rounded ml-auto animate-pulse" /></td>
                  <td className="px-3"><div className="h-3.5 w-24 bg-[#F1F5F9] rounded ml-auto animate-pulse" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
      <div className="overflow-x-auto sheet-scroll max-h-[calc(100vh-310px)] min-h-[360px]">
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 z-10 bg-[#F8FAFC] border-b border-[#E2E8F0]">
            <tr className="h-10">
              {hasBaseline && (
                <th className="px-3 py-2 w-[96px] border-r border-[#F1F5F9]">
                  {thBtn('Status', 'status', 'left')}
                </th>
              )}
              <th className="px-3 py-2 min-w-[165px] border-r border-[#F1F5F9]">
                {thBtn(grouped ? 'Company / Leg' : 'Ticker', 'ticker', 'left')}
              </th>
              <th className="px-3 py-2 min-w-[230px] border-r border-[#F1F5F9]">
                {thBtn('Security Name', 'name', 'left')}
              </th>

              {density === 'full' && (
                <th className="px-3 py-2 min-w-[110px] text-xs font-semibold text-[#475569] border-r border-[#F1F5F9] whitespace-nowrap">
                  CUSIP / ID
                </th>
              )}

              {/* Weight columns */}
              {density === 'full' && hasBaseline && (
                <th className="px-3 py-2 text-right text-xs font-semibold text-[#475569] whitespace-nowrap">
                  Prev Weight
                </th>
              )}
              <th className="px-3 py-2 text-right whitespace-nowrap">
                {thBtn(hasBaseline ? 'Curr Weight' : 'Weight', 'currWeight', 'right')}
              </th>
              {hasBaseline && (
                <th className="px-3 py-2 text-right whitespace-nowrap border-r border-[#F1F5F9]">
                  {thBtn('Δ Weight', 'deltaWeight', 'right')}
                </th>
              )}

              {/* Shares columns */}
              {density === 'full' && hasBaseline && (
                <th className="px-3 py-2 text-right text-xs font-semibold text-[#475569] whitespace-nowrap">
                  Prev Shares
                </th>
              )}
              <th className="px-3 py-2 text-right whitespace-nowrap">
                {thBtn(hasBaseline ? 'Curr Shares' : 'Shares', 'currShares', 'right')}
              </th>
              {hasBaseline && (
                <th className="px-3 py-2 text-right whitespace-nowrap border-r border-[#F1F5F9]">
                  {thBtn('Δ Shares', 'deltaShares', 'right')}
                </th>
              )}

              {/* Share Price columns */}
              {density === 'full' && hasBaseline && (
                <th className="px-3 py-2 text-right text-xs font-semibold text-[#475569] whitespace-nowrap">
                  Prev Price
                </th>
              )}
              <th className="px-3 py-2 text-right whitespace-nowrap">
                {thBtn(hasBaseline ? 'Curr Price' : 'Price', 'currPrice', 'right')}
              </th>
              {hasBaseline && (
                <th className="px-3 py-2 text-right whitespace-nowrap border-r border-[#F1F5F9]">
                  {thBtn('Δ Price', 'deltaPrice', 'right')}
                </th>
              )}

              {/* Market Value columns */}
              {density === 'full' && hasBaseline && (
                <th className="px-3 py-2 text-right text-xs font-semibold text-[#475569] whitespace-nowrap">
                  Prev Value
                </th>
              )}
              <th className="px-3 py-2 text-right whitespace-nowrap">
                {thBtn(hasBaseline ? 'Curr Value' : 'Market Value', 'currMarketValue', 'right')}
              </th>
              {hasBaseline && (
                <th className="px-3 py-2 text-right whitespace-nowrap">
                  {thBtn('Δ Value', 'deltaMarketValue', 'right')}
                </th>
              )}
              <th className="w-8 px-2" aria-label="Inspect history" />
            </tr>
          </thead>

          <tbody className="divide-y divide-[#F1F5F9] text-[13px]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={18} className="py-16 text-center text-sm text-[#64748B]">
                  No holdings match the active filter or search term.
                </td>
              </tr>
            ) : grouped ? (
              sortedGroups.map((group) => renderGroupBlock(group))
            ) : (
              rows.map((row) => renderHoldingRow(row))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
