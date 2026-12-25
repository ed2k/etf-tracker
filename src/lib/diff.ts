import type {
  DiffStatus,
  DiffSummary,
  Holding,
  HoldingDiffRow,
  HoldingSnapshot,
} from '../types/etf.ts';

export interface DiffOptions {
  sharesOnlyMode?: boolean;
}

export interface ComputedDiff {
  rows: HoldingDiffRow[];
  summary: DiffSummary;
  hasBaseline: boolean;
}

function numDelta(curr: number | null, prev: number | null): number | null {
  if (curr === null && prev === null) return null;
  if (curr !== null && prev !== null) return curr - prev;
  if (curr !== null) return curr;
  if (prev !== null) return -prev;
  return null;
}

function pctDelta(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || prev === 0) return null;
  return ((curr - prev) / Math.abs(prev)) * 100;
}

function resolveEffectivePrice(h: Holding): number | null {
  if (h.price !== null && Number.isFinite(h.price) && h.price > 0) {
    return h.price;
  }
  if (
    h.shares !== null &&
    Number.isFinite(h.shares) &&
    h.shares !== 0 &&
    h.marketValue !== null &&
    Number.isFinite(h.marketValue)
  ) {
    const derived = h.marketValue / h.shares;
    if (Number.isFinite(derived) && derived > 0) {
      return Number(derived.toFixed(4));
    }
  }
  return null;
}

function sumMarketValues(holdings: Holding[]): number | null {
  let hasAny = false;
  let total = 0;
  for (const h of holdings) {
    if (h.marketValue !== null && Number.isFinite(h.marketValue)) {
      hasAny = true;
      total += h.marketValue;
    }
  }
  return hasAny ? total : null;
}

function normalizeCompactId(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

function findMatchingHolding(
  target: Holding,
  byKey: Map<string, Holding>,
  byCusip: Map<string, Holding>,
  byCompactTicker: Map<string, Holding>,
  alreadyMatched: Set<string>
): Holding | undefined {
  // 1. Exact key match
  const exact = byKey.get(target.key);
  if (exact && !alreadyMatched.has(exact.key)) return exact;

  // 2. CUSIP match (links SEC N-PORT rows lacking <ticker> to live CSV rows with ticker + CUSIP)
  const normCusip = normalizeCompactId(target.cusip);
  if (normCusip) {
    const viaCusip = byCusip.get(normCusip);
    if (viaCusip && !alreadyMatched.has(viaCusip.key)) return viaCusip;
    const viaTickerAsCusip = byCompactTicker.get(normCusip);
    if (viaTickerAsCusip && !alreadyMatched.has(viaTickerAsCusip.key)) return viaTickerAsCusip;
  }

  // 3. Compact ticker match (handles OCC option spacing differences like "LRCX  261231P00180000" vs "LRCX 261231P00180000")
  const normTicker = normalizeCompactId(target.ticker);
  if (normTicker) {
    const viaCompact = byCompactTicker.get(normTicker);
    if (viaCompact && !alreadyMatched.has(viaCompact.key)) return viaCompact;
    const viaCusipAsTicker = byCusip.get(normTicker);
    if (viaCusipAsTicker && !alreadyMatched.has(viaCusipAsTicker.key)) return viaCusipAsTicker;
  }

  return undefined;
}

export function computeHoldingsDiff(
  baseline: HoldingSnapshot | null,
  current: HoldingSnapshot,
  options: DiffOptions = {}
): ComputedDiff {
  const { sharesOnlyMode = false } = options;

  // Single-snapshot mode (no baseline selected yet)
  if (!baseline) {
    const rows: HoldingDiffRow[] = current.holdings.map((h) => ({
      key: h.key,
      ticker: h.ticker,
      name: h.name,
      cusip: h.cusip,
      status: 'unchanged',
      prevWeight: null,
      currWeight: h.weight,
      deltaWeight: null,
      prevShares: null,
      currShares: h.shares,
      deltaShares: null,
      deltaSharesPct: null,
      prevMarketValue: null,
      currMarketValue: h.marketValue,
      deltaMarketValue: null,
      deltaMarketValuePct: null,
      prevPrice: null,
      currPrice: resolveEffectivePrice(h),
      deltaPrice: null,
      deltaPricePct: null,
      changedFields: [],
    }));

    const totalCurrentMv = current.netAssets ?? sumMarketValues(current.holdings);
    return {
      rows,
      hasBaseline: false,
      summary: {
        totalCurrent: current.holdings.length,
        totalBaseline: 0,
        newCount: 0,
        deletedCount: 0,
        changedCount: 0,
        unchangedCount: current.holdings.length,
        totalCurrentMarketValue: totalCurrentMv,
        totalBaselineMarketValue: null,
        totalDeltaMarketValue: null,
        turnoverWeightPct: 0,
      },
    };
  }

  const baselineByKey = new Map<string, Holding>();
  const baselineByCusip = new Map<string, Holding>();
  const baselineByCompactTicker = new Map<string, Holding>();
  for (const h of baseline.holdings) {
    baselineByKey.set(h.key, h);
    const nc = normalizeCompactId(h.cusip);
    if (nc && !baselineByCusip.has(nc)) baselineByCusip.set(nc, h);
    const nt = normalizeCompactId(h.ticker);
    if (nt && !baselineByCompactTicker.has(nt)) baselineByCompactTicker.set(nt, h);
  }

  const matchedBaselineKeys = new Set<string>();
  const rows: HoldingDiffRow[] = [];

  for (const curr of current.holdings) {
    const prev = findMatchingHolding(
      curr,
      baselineByKey,
      baselineByCusip,
      baselineByCompactTicker,
      matchedBaselineKeys
    );

    const currEffPrice = resolveEffectivePrice(curr);

    if (!prev) {
      rows.push({
        key: curr.key,
        ticker: curr.ticker,
        name: curr.name,
        cusip: curr.cusip,
        status: 'new',
        prevWeight: null,
        currWeight: curr.weight,
        deltaWeight: curr.weight,
        prevShares: null,
        currShares: curr.shares,
        deltaShares: curr.shares,
        deltaSharesPct: null,
        prevMarketValue: null,
        currMarketValue: curr.marketValue,
        deltaMarketValue: curr.marketValue,
        deltaMarketValuePct: null,
        prevPrice: null,
        currPrice: currEffPrice,
        deltaPrice: null,
        deltaPricePct: null,
        changedFields: ['shares', 'weight', 'marketValue'],
      });
      continue;
    }

    matchedBaselineKeys.add(prev.key);

    const prevEffPrice = resolveEffectivePrice(prev);
    const dWeight = numDelta(curr.weight, prev.weight);
    const dShares = numDelta(curr.shares, prev.shares);
    const dMv = numDelta(curr.marketValue, prev.marketValue);
    const dPrice =
      currEffPrice !== null && prevEffPrice !== null ? currEffPrice - prevEffPrice : null;
    const dPricePct = pctDelta(currEffPrice, prevEffPrice);

    const changedFields: HoldingDiffRow['changedFields'] = [];
    if (dShares !== null && Math.abs(dShares) >= 0.0001) changedFields.push('shares');
    if (dWeight !== null && Math.abs(dWeight) >= 0.01) changedFields.push('weight');
    if (dMv !== null && Math.abs(dMv) >= 1) changedFields.push('marketValue');
    if (dPrice !== null && Math.abs(dPrice) >= 0.005) changedFields.push('price');

    const isChanged = sharesOnlyMode
      ? changedFields.includes('shares')
      : changedFields.includes('shares') ||
        changedFields.includes('weight') ||
        changedFields.includes('marketValue');

    const status: DiffStatus = isChanged ? 'changed' : 'unchanged';

    // Prefer human-readable ticker over raw 9-char CUSIP if one side has the real ticker
    const displayTicker =
      curr.ticker && curr.ticker !== curr.cusip
        ? curr.ticker
        : prev.ticker && prev.ticker !== prev.cusip
          ? prev.ticker
          : curr.ticker;

    rows.push({
      key: curr.key,
      ticker: displayTicker,
      name: curr.name || prev.name,
      cusip: curr.cusip || prev.cusip,
      status,
      prevWeight: prev.weight,
      currWeight: curr.weight,
      deltaWeight: dWeight,
      prevShares: prev.shares,
      currShares: curr.shares,
      deltaShares: dShares,
      deltaSharesPct: pctDelta(curr.shares, prev.shares),
      prevMarketValue: prev.marketValue,
      currMarketValue: curr.marketValue,
      deltaMarketValue: dMv,
      deltaMarketValuePct: pctDelta(curr.marketValue, prev.marketValue),
      prevPrice: prevEffPrice,
      currPrice: currEffPrice,
      deltaPrice: dPrice,
      deltaPricePct: dPricePct,
      changedFields,
    });
  }

  // Holdings present in baseline but removed in current
  for (const prev of baseline.holdings) {
    if (matchedBaselineKeys.has(prev.key)) continue;
    rows.push({
      key: prev.key,
      ticker: prev.ticker,
      name: prev.name,
      cusip: prev.cusip,
      status: 'deleted',
      prevWeight: prev.weight,
      currWeight: null,
      deltaWeight: prev.weight !== null ? -prev.weight : null,
      prevShares: prev.shares,
      currShares: null,
      deltaShares: prev.shares !== null ? -prev.shares : null,
      deltaSharesPct: prev.shares ? -100 : null,
      prevMarketValue: prev.marketValue,
      currMarketValue: null,
      deltaMarketValue: prev.marketValue !== null ? -prev.marketValue : null,
      deltaMarketValuePct: prev.marketValue ? -100 : null,
      prevPrice: resolveEffectivePrice(prev),
      currPrice: null,
      deltaPrice: null,
      deltaPricePct: null,
      changedFields: ['shares', 'weight', 'marketValue'],
    });
  }

  let newCount = 0;
  let deletedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let absWeightDeltaSum = 0;

  for (const r of rows) {
    if (r.status === 'new') newCount++;
    else if (r.status === 'deleted') deletedCount++;
    else if (r.status === 'changed') changedCount++;
    else unchangedCount++;

    if (r.deltaWeight !== null) {
      absWeightDeltaSum += Math.abs(r.deltaWeight);
    }
  }

  const totalCurrentMv = current.netAssets ?? sumMarketValues(current.holdings);
  const totalBaselineMv = baseline.netAssets ?? sumMarketValues(baseline.holdings);

  return {
    rows,
    hasBaseline: true,
    summary: {
      totalCurrent: current.holdings.length,
      totalBaseline: baseline.holdings.length,
      newCount,
      deletedCount,
      changedCount,
      unchangedCount,
      totalCurrentMarketValue: totalCurrentMv,
      totalBaselineMarketValue: totalBaselineMv,
      totalDeltaMarketValue:
        totalCurrentMv !== null && totalBaselineMv !== null ? totalCurrentMv - totalBaselineMv : null,
      turnoverWeightPct: absWeightDeltaSum / 2,
    },
  };
}

export interface HoldingHistoryPoint {
  snapshotId: string;
  asOfDate: string;
  fetchedAt: string;
  present: boolean;
  shares: number | null;
  deltaShares: number | null;
  weight: number | null;
  deltaWeight: number | null;
  marketValue: number | null;
  price: number | null;
}

export function buildHoldingTimeline(
  snapshotsNewestFirst: HoldingSnapshot[],
  holdingKey: string,
  cusip?: string,
  ticker?: string
): HoldingHistoryPoint[] {
  const chronological = [...snapshotsNewestFirst].reverse();
  const points: HoldingHistoryPoint[] = [];
  const normCusip = normalizeCompactId(cusip);
  const normTicker = normalizeCompactId(ticker);

  let prevShares: number | null = null;
  let prevWeight: number | null = null;

  for (const snap of chronological) {
    const match = snap.holdings.find((h) => {
      if (h.key === holdingKey) return true;
      const hc = normalizeCompactId(h.cusip);
      const ht = normalizeCompactId(h.ticker);
      if (normCusip && (hc === normCusip || ht === normCusip)) return true;
      if (normTicker && (ht === normTicker || hc === normTicker)) return true;
      return false;
    });

    if (!match) {
      points.push({
        snapshotId: snap.id,
        asOfDate: snap.asOfDate,
        fetchedAt: snap.fetchedAt,
        present: false,
        shares: null,
        deltaShares: prevShares !== null ? -prevShares : null,
        weight: null,
        deltaWeight: prevWeight !== null ? -prevWeight : null,
        marketValue: null,
        price: null,
      });
      prevShares = null;
      prevWeight = null;
      continue;
    }

    points.push({
      snapshotId: snap.id,
      asOfDate: snap.asOfDate,
      fetchedAt: snap.fetchedAt,
      present: true,
      shares: match.shares,
      deltaShares:
        match.shares !== null && prevShares !== null ? match.shares - prevShares : null,
      weight: match.weight,
      deltaWeight:
        match.weight !== null && prevWeight !== null ? match.weight - prevWeight : null,
      marketValue: match.marketValue,
      price: resolveEffectivePrice(match),
    });

    prevShares = match.shares;
    prevWeight = match.weight;
  }

  return points.reverse();
}

export type ComparisonPreset = 'previous' | 'week' | 'month' | 'quarter' | 'custom';

export function daysBetweenIsoDates(olderIso: string, newerIso: string): number | null {
  const t1 = Date.parse(`${olderIso}T00:00:00Z`);
  const t2 = Date.parse(`${newerIso}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.round((t2 - t1) / 86400000);
}

export function subtractDaysIso(isoDate: string, days: number): string {
  const t = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(t)) return isoDate;
  return new Date(t - days * 86400000).toISOString().slice(0, 10);
}

export interface WindowBaselineMatch {
  match: HoldingSnapshot | null;
  closestAny: HoldingSnapshot | null;
  closestDaysApart: number | null;
  targetDateIso: string;
}

export function findBaselineForWindow(
  snapshotsNewestFirst: HoldingSnapshot[],
  current: HoldingSnapshot,
  preset: Exclude<ComparisonPreset, 'custom'>
): WindowBaselineMatch {
  const candidates = snapshotsNewestFirst.filter((s) => s.id !== current.id);
  const strictlyOlder = candidates.filter((s) => s.asOfDate < current.asOfDate);
  const olderOrSame = candidates.filter((s) => s.asOfDate <= current.asOfDate);
  const pool =
    strictlyOlder.length > 0 ? strictlyOlder : olderOrSame.length > 0 ? olderOrSame : candidates;

  if (preset === 'previous') {
    const prev = pool[0] || null;
    return {
      match: prev,
      closestAny: prev,
      closestDaysApart: prev ? daysBetweenIsoDates(prev.asOfDate, current.asOfDate) : null,
      targetDateIso: prev?.asOfDate || subtractDaysIso(current.asOfDate, 1),
    };
  }

  const config: Record<'week' | 'month' | 'quarter', { target: number; min: number; max: number }> =
    {
      week: { target: 7, min: 4, max: 11 },
      month: { target: 30, min: 18, max: 45 },
      quarter: { target: 90, min: 46, max: 140 },
    };

  const { target, min, max } = config[preset];
  const targetDateIso = subtractDaysIso(current.asOfDate, target);

  let bestInRange: HoldingSnapshot | null = null;
  let bestInRangeErr = Infinity;
  let closestAny: HoldingSnapshot | null = null;
  let closestAnyErr = Infinity;

  for (const snap of pool) {
    const diffDays = daysBetweenIsoDates(snap.asOfDate, current.asOfDate);
    if (diffDays === null || diffDays < 1) continue;
    const err = Math.abs(diffDays - target);

    if (err < closestAnyErr) {
      closestAnyErr = err;
      closestAny = snap;
    }
    if (diffDays >= min && diffDays <= max && err < bestInRangeErr) {
      bestInRangeErr = err;
      bestInRange = snap;
    }
  }

  return {
    match: bestInRange,
    closestAny,
    closestDaysApart: closestAny
      ? daysBetweenIsoDates(closestAny.asOfDate, current.asOfDate)
      : null,
    targetDateIso,
  };
}
