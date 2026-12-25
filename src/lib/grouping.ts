import type { DiffStatus, HoldingDiffRow } from '../types/etf.ts';

export type InstrumentKind = 'stock' | 'call' | 'put' | 'option' | 'treasury' | 'cash';

export interface ClassifiedHoldingRow {
  row: HoldingDiffRow;
  kind: InstrumentKind;
  underlyingKey: string;
  underlyingTicker: string;
  companyName: string;
  contractSummary?: string; // e.g. "01/15/27 C135"
}

export interface CompanyGroup {
  id: string;
  underlyingTicker: string;
  companyName: string;
  isMultiLeg: boolean;
  rows: ClassifiedHoldingRow[];
  stockCount: number;
  callCount: number;
  putCount: number;
  otherOptionCount: number;
  newCount: number;
  deletedCount: number;
  changedCount: number;
  unchangedCount: number;
  dominantStatus: DiffStatus;
  prevWeight: number | null;
  currWeight: number | null;
  deltaWeight: number | null;
  equityPrevShares: number | null;
  equityCurrShares: number | null;
  equityDeltaShares: number | null;
  equityPrevPrice: number | null;
  equityCurrPrice: number | null;
  equityDeltaPrice: number | null;
  equityDeltaPricePct: number | null;
  prevMarketValue: number | null;
  currMarketValue: number | null;
  deltaMarketValue: number | null;
}

const INDEX_WEEKLY_ALIASES: Record<string, string> = {
  SPXW: 'SPX',
  NDXW: 'NDX',
  RUTW: 'RUT',
};

const COMPANY_NOISE_WORDS = new Set([
  'INC',
  'INCORPORATED',
  'CORP',
  'CORPORATION',
  'CO',
  'COMPANY',
  'LTD',
  'LIMITED',
  'PLC',
  'LLC',
  'LP',
  'NV',
  'SA',
  'AG',
  'GROUP',
  'HOLDINGS',
  'HOLDING',
  'DE',
  'DEL',
  'CLASS',
  'CL',
  'A',
  'B',
  'C',
  'ORDINARY',
  'SHARES',
  'SHARE',
  'COMMON',
  'STOCK',
  'COM',
  'ADR',
  'ADS',
  'THE',
  'TRUST',
  'ETF',
]);

export function normalizeCompanyName(raw: string): string {
  const tokens = raw
    .toUpperCase()
    .replace(/\.COM\b/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const filtered = tokens.filter((t) => !COMPANY_NOISE_WORDS.has(t));
  // Drop trailing duplicate ticker token (e.g. "MARVELL TECHNOLOGY MRVL" or "SANDISK SNDKV")
  if (filtered.length >= 2) {
    const last = filtered[filtered.length - 1];
    if (/^[A-Z]{2,5}$/.test(last) && last !== 'INC' && last !== 'US') {
      // Only drop if it looks like an appended ticker symbol (all caps short token after full words)
      const prev = filtered[filtered.length - 2];
      if (prev.length >= 4 && !/^(MICRO|DEVICES|SYSTEMS|MOTORS|ENERGY|BANK|TECH|DATA|LABS|BIOS)$/.test(last)) {
        // Keep genuine second words like "MICRO DEVICES"; drop ticker-like codes such as MRVL / SNDKV
        const hasVowel = /[AEIOU]/.test(last);
        if (!hasVowel || last.endsWith('V')) {
          filtered.pop();
        }
      }
    }
  }

  return filtered.join(' ').trim();
}

function normalizeUnderlyingTicker(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9.]/g, '');
  return INDEX_WEEKLY_ALIASES[clean] || clean;
}

function isCashRow(ticker: string, name: string): boolean {
  const hay = `${ticker} ${name}`.toUpperCase();
  return (
    /\bCASH\b/.test(hay) ||
    /CASH&OTHER/.test(hay) ||
    /OTHER ASSETS AND LIABILITIES/.test(hay) ||
    /MONEY MARKET/.test(hay) ||
    /GOVERNMENT OBLIG/.test(hay) ||
    /^(FGXXX|SPAXX|VMFXX|SWVXX|FDRXX|USD|CASH)$/.test(ticker.trim().toUpperCase())
  );
}

function isTreasuryOrBondRow(ticker: string, name: string): boolean {
  const t = ticker.trim().toUpperCase();
  const n = name.toUpperCase();
  return (
    /TREASURY/.test(n) ||
    /\bT-?BILL\b/.test(n) ||
    /\bGOVT\s+(?:BILL|NOTE|BOND)\b/.test(n) ||
    /^(?:TBILL|WIB\s|B[\s.]0\b|T[\s.]\d)/.test(t) ||
    /^912(?:79|82|81)[A-Z0-9]{4}$/.test(t)
  );
}

interface RawClassification {
  kind: InstrumentKind;
  underlyingTicker?: string;
  underlyingName?: string;
  contractSummary?: string;
}

function classifySingleRow(row: HoldingDiffRow): RawClassification {
  const ticker = (row.ticker || '').trim();
  const name = (row.name || '').trim();
  const upperTicker = ticker.toUpperCase();
  const upperName = name.toUpperCase();

  if (isCashRow(ticker, name)) {
    return { kind: 'cash' };
  }
  if (isTreasuryOrBondRow(ticker, name)) {
    return { kind: 'treasury' };
  }

  // Pattern A1: Bloomberg / REX / Tidal / StockAnalysis style in name or ticker
  // e.g. "AAPL US 01/15/27 C370", "SPXW US 12/31/26 P7175", "SNDK US 01/15/27 C92.5"
  for (const text of [upperName, upperTicker]) {
    const m = text.match(
      /^([A-Z]{1,6})\s+(?:US\s+)?(\d{1,2}\/\d{1,2}\/\d{2,4})\s+([CP])\s*(\d+(?:\.\d+)?)\b/
    );
    if (m) {
      return {
        kind: m[3] === 'P' ? 'put' : 'call',
        underlyingTicker: normalizeUnderlyingTicker(m[1]),
        contractSummary: `${m[2]} ${m[3]}${m[4]}`,
      };
    }
  }

  // Pattern A2: "QQQ 03/31/2027 640.01 C"
  for (const text of [upperName, upperTicker]) {
    const m = text.match(
      /^([A-Z]{1,6})\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(\d+(?:\.\d+)?)\s+([CP])\b/
    );
    if (m) {
      return {
        kind: m[4] === 'P' ? 'put' : 'call',
        underlyingTicker: normalizeUnderlyingTicker(m[1]),
        contractSummary: `${m[2]} ${m[4]}${m[3]}`,
      };
    }
  }

  // Pattern B: Standard OCC option ticker (including flex digit prefix like "1QQQ 270331C00640010")
  const occMatch = upperTicker.match(/^(?:\d)?([A-Z]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (occMatch) {
    const strikeNum = Number(occMatch[6]) / 1000;
    const strikeStr = Number.isInteger(strikeNum) ? String(strikeNum) : strikeNum.toFixed(2).replace(/\.?0+$/, '');
    return {
      kind: occMatch[5] === 'P' ? 'put' : 'call',
      underlyingTicker: normalizeUnderlyingTicker(occMatch[1]),
      contractSummary: `${occMatch[3]}/${occMatch[4]}/${occMatch[2]} ${occMatch[5]}${strikeStr}`,
    };
  }

  // Pattern C1: Truncated Bloomberg ticker like "AAPL US 01/15/27" or "GOOGL US 01/15/2"
  const truncMatch = upperTicker.match(/^([A-Z]{1,6})\s+US\s+\d{1,2}\/\d{1,2}/);
  if (truncMatch) {
    const kind: InstrumentKind = /\bP\d|\bPUT\b/.test(upperName)
      ? 'put'
      : /\bC\d|\bCALL\b/.test(upperName)
        ? 'call'
        : 'option';
    return {
      kind,
      underlyingTicker: normalizeUnderlyingTicker(truncMatch[1]),
    };
  }

  // Pattern C2: Compact broker option code like "NFLX1C067" or "TSLA1C410"
  const compactOptMatch = upperTicker.match(/^([A-Z]{1,5})\d([CP])(\d{2,5})$/);
  if (compactOptMatch) {
    return {
      kind: compactOptMatch[2] === 'P' ? 'put' : 'call',
      underlyingTicker: normalizeUnderlyingTicker(compactOptMatch[1]),
      contractSummary: `${compactOptMatch[2]}${Number(compactOptMatch[3])}`,
    };
  }

  // Pattern D1: SEC EDGAR Form N-PORT descriptive option name
  // e.g. "ADVANCED MICRO DEVICES INC CALL OPTION", "NVIDIA CORP PUT OPTION"
  const nportOptMatch = upperName.match(/^(.+?)\s+(CALL|PUT)\s+OPTION\b/);
  if (nportOptMatch) {
    return {
      kind: nportOptMatch[2] === 'PUT' ? 'put' : 'call',
      underlyingName: nportOptMatch[1].trim(),
      contractSummary: nportOptMatch[2] === 'PUT' ? 'Put Option' : 'Call Option',
    };
  }

  // Pattern D2: "OPTION ON INVESCO QQQ TRUST MAR27"
  const optionOnMatch = upperName.match(
    /^OPTION\s+ON\s+(.+?)(?:\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}|\s+\d{1,2}\/\d{1,2}|$)/
  );
  if (optionOnMatch) {
    const target = optionOnMatch[1].trim();
    const qqqMatch = target.match(/\b(QQQ|SPY|IWM|DIA|SPX|SMH)\b/);
    return {
      kind: /\bPUT\b/.test(upperName) ? 'put' : /\bCALL\b/.test(upperName) ? 'call' : 'option',
      underlyingTicker: qqqMatch ? qqqMatch[1] : undefined,
      underlyingName: target,
    };
  }

  // Default: Equity / Stock / ETF position
  const isCusipLike = /^[0-9A-Z]{9}$/.test(upperTicker) && /\d/.test(upperTicker);
  return {
    kind: 'stock',
    underlyingTicker: isCusipLike ? undefined : normalizeUnderlyingTicker(upperTicker),
    underlyingName: name || upperTicker,
  };
}

function sumNullable(values: Array<number | null>): number | null {
  let hasAny = false;
  let sum = 0;
  for (const v of values) {
    if (v !== null && Number.isFinite(v)) {
      hasAny = true;
      sum += v;
    }
  }
  return hasAny ? sum : null;
}

function legSortRank(kind: InstrumentKind): number {
  switch (kind) {
    case 'stock':
      return 0;
    case 'call':
      return 1;
    case 'put':
      return 2;
    case 'option':
      return 3;
    case 'treasury':
      return 4;
    case 'cash':
      return 5;
  }
}

export function instrumentKindLabel(kind: InstrumentKind): string {
  switch (kind) {
    case 'stock':
      return 'Stock';
    case 'call':
      return 'Call';
    case 'put':
      return 'Put';
    case 'option':
      return 'Option';
    case 'treasury':
      return 'Treasury';
    case 'cash':
      return 'Cash';
  }
}

export function buildCompanyGroups(rows: HoldingDiffRow[]): CompanyGroup[] {
  // Pass 1: Classify all rows & build companyName -> ticker dictionary from stock rows
  const classifiedRaw = rows.map((row) => ({
    row,
    raw: classifySingleRow(row),
  }));

  const nameToTicker = new Map<string, { ticker: string; displayName: string }>();
  const tickerToDisplayName = new Map<string, string>();

  for (const { row, raw } of classifiedRaw) {
    if (raw.kind === 'stock') {
      const normName = normalizeCompanyName(row.name || row.ticker);
      if (raw.underlyingTicker) {
        if (!tickerToDisplayName.has(raw.underlyingTicker) && row.name) {
          tickerToDisplayName.set(raw.underlyingTicker, row.name);
        }
        if (normName && !nameToTicker.has(normName)) {
          nameToTicker.set(normName, {
            ticker: raw.underlyingTicker,
            displayName: row.name || raw.underlyingTicker,
          });
        }
      }
    }
  }

  // Pass 2: Assign final underlyingKey to every row so stock + options (including SEC N-PORT descriptive options) coalesce
  const groupedMap = new Map<string, ClassifiedHoldingRow[]>();

  for (const { row, raw } of classifiedRaw) {
    // Cash & Treasuries stay individual ungrouped rows so distinct T-bills / money markets aren't merged blindly
    if (raw.kind === 'cash' || raw.kind === 'treasury') {
      const soloKey = `solo::${row.key}`;
      groupedMap.set(soloKey, [
        {
          row,
          kind: raw.kind,
          underlyingKey: soloKey,
          underlyingTicker: row.ticker,
          companyName: row.name,
        },
      ]);
      continue;
    }

    let resolvedTicker = raw.underlyingTicker;
    let resolvedName = raw.underlyingName || row.name;

    if (!resolvedTicker && raw.underlyingName) {
      const norm = normalizeCompanyName(raw.underlyingName);
      // Exact normalized name match
      const exact = nameToTicker.get(norm);
      if (exact) {
        resolvedTicker = exact.ticker;
        resolvedName = exact.displayName;
      } else if (norm.length >= 4) {
        // Prefix / token match (e.g. "ALPHABET" matches "ALPHABET CL A", "MARVELL TECHNOLOGY" matches "MARVELL TECHNOLOGY GROUP")
        for (const [knownNorm, info] of nameToTicker.entries()) {
          if (
            knownNorm === norm ||
            (knownNorm.length >= 4 && (knownNorm.startsWith(norm) || norm.startsWith(knownNorm)))
          ) {
            resolvedTicker = info.ticker;
            resolvedName = info.displayName;
            break;
          }
        }
        // Fallback: unique leading brand word match (catches filing typos like "META PLATEFORM" -> "META PLATFORMS")
        if (!resolvedTicker) {
          const firstWord = norm.split(' ')[0];
          if (firstWord && firstWord.length >= 4) {
            const matches = [...nameToTicker.entries()].filter(
              ([knownNorm]) => knownNorm.split(' ')[0] === firstWord
            );
            if (matches.length === 1) {
              resolvedTicker = matches[0][1].ticker;
              resolvedName = matches[0][1].displayName;
            }
          }
        }
      }
    }

    if (resolvedTicker && tickerToDisplayName.has(resolvedTicker)) {
      resolvedName = tickerToDisplayName.get(resolvedTicker)!;
    }

    const underlyingKey = resolvedTicker
      ? `sym::${resolvedTicker}`
      : `name::${normalizeCompanyName(resolvedName) || row.key}`;

    const item: ClassifiedHoldingRow = {
      row,
      kind: raw.kind,
      underlyingKey,
      underlyingTicker: resolvedTicker || row.ticker,
      companyName: resolvedName || row.name,
      contractSummary: raw.contractSummary,
    };

    const list = groupedMap.get(underlyingKey);
    if (list) {
      list.push(item);
    } else {
      groupedMap.set(underlyingKey, [item]);
    }
  }

  // Pass 3: Build CompanyGroup aggregates
  const groups: CompanyGroup[] = [];

  for (const [id, items] of groupedMap.entries()) {
    // Sort legs inside each group: Stock first, then Calls, then Puts, then by status/weight
    const sortedLegs = [...items].sort((a, b) => {
      const kindDiff = legSortRank(a.kind) - legSortRank(b.kind);
      if (kindDiff !== 0) return kindDiff;
      const wDiff = Math.abs(b.row.currWeight ?? 0) - Math.abs(a.row.currWeight ?? 0);
      if (Math.abs(wDiff) > 0.0001) return wDiff;
      return a.row.ticker.localeCompare(b.row.ticker);
    });

    const stockLeg = sortedLegs.find((l) => l.kind === 'stock');
    const stockCount = sortedLegs.filter((l) => l.kind === 'stock').length;
    const callCount = sortedLegs.filter((l) => l.kind === 'call').length;
    const putCount = sortedLegs.filter((l) => l.kind === 'put').length;
    const otherOptionCount = sortedLegs.filter((l) => l.kind === 'option').length;

    let newCount = 0;
    let deletedCount = 0;
    let changedCount = 0;
    let unchangedCount = 0;

    for (const leg of sortedLegs) {
      if (leg.row.status === 'new') newCount++;
      else if (leg.row.status === 'deleted') deletedCount++;
      else if (leg.row.status === 'changed') changedCount++;
      else unchangedCount++;
    }

    let dominantStatus: DiffStatus = 'unchanged';
    if (newCount > 0 && deletedCount === 0 && changedCount === 0 && unchangedCount === 0) {
      dominantStatus = 'new';
    } else if (deletedCount > 0 && newCount === 0 && changedCount === 0 && unchangedCount === 0) {
      dominantStatus = 'deleted';
    } else if (newCount > 0 || deletedCount > 0 || changedCount > 0) {
      dominantStatus = 'changed';
    }

    const prevWeight = sumNullable(sortedLegs.map((l) => l.row.prevWeight));
    const currWeight = sumNullable(sortedLegs.map((l) => l.row.currWeight));
    const deltaWeight = sumNullable(sortedLegs.map((l) => l.row.deltaWeight));

    const prevMarketValue = sumNullable(sortedLegs.map((l) => l.row.prevMarketValue));
    const currMarketValue = sumNullable(sortedLegs.map((l) => l.row.currMarketValue));
    const deltaMarketValue = sumNullable(sortedLegs.map((l) => l.row.deltaMarketValue));

    // For shares: if there is an equity stock leg, show equity shares cleanly (don't add raw stock shares + option contracts together!)
    const equityPrevShares = stockLeg
      ? sumNullable(sortedLegs.filter((l) => l.kind === 'stock').map((l) => l.row.prevShares))
      : sumNullable(sortedLegs.map((l) => l.row.prevShares));
    const equityCurrShares = stockLeg
      ? sumNullable(sortedLegs.filter((l) => l.kind === 'stock').map((l) => l.row.currShares))
      : sumNullable(sortedLegs.map((l) => l.row.currShares));
    const equityDeltaShares = stockLeg
      ? sumNullable(sortedLegs.filter((l) => l.kind === 'stock').map((l) => l.row.deltaShares))
      : sumNullable(sortedLegs.map((l) => l.row.deltaShares));

    const displayTicker = stockLeg?.underlyingTicker || sortedLegs[0].underlyingTicker;
    const displayName = stockLeg?.row.name || sortedLegs[0].companyName || displayTicker;

    groups.push({
      id,
      underlyingTicker: displayTicker,
      companyName: displayName,
      isMultiLeg: sortedLegs.length > 1,
      rows: sortedLegs,
      stockCount,
      callCount,
      putCount,
      otherOptionCount,
      newCount,
      deletedCount,
      changedCount,
      unchangedCount,
      dominantStatus,
      prevWeight,
      currWeight,
      deltaWeight,
      equityPrevShares,
      equityCurrShares,
      equityDeltaShares,
      equityPrevPrice: stockLeg ? stockLeg.row.prevPrice : null,
      equityCurrPrice: stockLeg ? stockLeg.row.currPrice : null,
      equityDeltaPrice: stockLeg ? stockLeg.row.deltaPrice : null,
      equityDeltaPricePct: stockLeg ? stockLeg.row.deltaPricePct : null,
      prevMarketValue,
      currMarketValue,
      deltaMarketValue,
    });
  }

  return groups;
}
