import type { Holding, HoldingDiffRow } from '../types/etf.ts';

export function normalizeTicker(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toUpperCase();
}

export function normalizeCusip(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!cleaned || cleaned === '-' || cleaned === 'N/A' || cleaned === 'NONE' || cleaned === 'NULL') {
    return '';
  }
  return cleaned;
}

export function parseFinancialNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '--' || /^n\/?a$/i.test(trimmed)) {
    return null;
  }
  const isParenNegative = /^\(.*\)$/.test(trimmed);
  const cleaned = trimmed
    .replace(/^\(/, '')
    .replace(/\)$/, '')
    .replace(/[$,%\s]/g, '')
    .replace(/,/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return isParenNegative ? -Math.abs(num) : num;
}

export function normalizeDateToIso(raw?: string | null): string {
  const today = new Date().toISOString().slice(0, 10);
  if (!raw || typeof raw !== 'string') return today;
  const trimmed = raw.trim();
  if (!trimmed) return today;

  // YYYY-MM-DD
  const isoMatch = trimmed.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // MM/DD/YYYY or M/D/YYYY
  const usMatch = trimmed.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (usMatch) {
    let [, m, d, y] = usMatch;
    if (y.length === 2) y = `20${y}`;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // Month DD, YYYY (e.g. Dec 22, 2026)
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    const year = dt.getUTCFullYear();
    if (year >= 2000 && year <= 2100) {
      return dt.toISOString().slice(0, 10);
    }
  }

  return today;
}

/**
 * RFC-4180 compliant CSV / TSV parser supporting quoted fields, embedded commas, and CRLF.
 */
export function parseDelimitedRows(text: string): string[][] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNonEmptyLine = normalized.split('\n').find((l) => l.trim().length > 0) || '';
  const commaCount = (firstNonEmptyLine.match(/,/g) || []).length;
  const tabCount = (firstNonEmptyLine.match(/\t/g) || []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

export function assignStableHoldingKeys(rawHoldings: Array<Omit<Holding, 'key'>>): Holding[] {
  const baseKeyCounts = new Map<string, number>();
  const preliminary = rawHoldings.map((h) => {
    const t = normalizeTicker(h.ticker);
    const c = normalizeCusip(h.cusip);
    const n = h.name.trim().replace(/\s+/g, ' ').toUpperCase();
    const base = t || c || n || 'UNKNOWN';
    baseKeyCounts.set(base, (baseKeyCounts.get(base) || 0) + 1);
    return { ...h, ticker: t || c || '—', cusip: c, _base: base, _nameNorm: n };
  });

  const usedKeys = new Map<string, number>();
  return preliminary.map(({ _base, _nameNorm, ...rest }) => {
    let candidate = _base;
    if ((baseKeyCounts.get(_base) || 0) > 1) {
      if (rest.cusip && rest.cusip !== _base) {
        candidate = `${_base}::${rest.cusip}`;
      } else if (_nameNorm && _nameNorm !== _base) {
        candidate = `${_base}::${_nameNorm.slice(0, 32)}`;
      }
    }
    const seen = usedKeys.get(candidate) || 0;
    usedKeys.set(candidate, seen + 1);
    const finalKey = seen === 0 ? candidate : `${candidate}#${seen + 1}`;
    return {
      key: finalKey,
      ...rest,
    };
  });
}

export interface ParsedCsvResult {
  holdings: Holding[];
  asOfDate: string | null;
  netAssets: number | null;
}

function findHeaderRowIndex(rows: string[][]): number {
  const headerKeywords = [
    'ticker',
    'symbol',
    'stockticker',
    'securityname',
    'security name',
    'security description',
    'cusip',
    'shares',
    'quantity',
    'weight',
    'weighting',
    'marketvalue',
    'market value',
    'net value',
  ];

  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(rows.length, 15);

  for (let i = 0; i < maxScan; i++) {
    const lowerCells = rows[i].map((c) => c.toLowerCase().replace(/[^a-z0-9 %]/g, '').trim());
    let score = 0;
    for (const cell of lowerCells) {
      if (headerKeywords.some((kw) => cell === kw || cell.includes(kw))) {
        score++;
      }
    }
    if (score > bestScore && rows[i].length >= 2) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestScore >= 2 ? bestIdx : 0;
}

function matchColumn(headers: string[], patterns: RegExp[]): number {
  for (const pat of patterns) {
    const idx = headers.findIndex((h) => pat.test(h));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseHoldingsCsv(csvText: string): ParsedCsvResult {
  const rows = parseDelimitedRows(csvText);
  if (rows.length < 2) {
    return { holdings: [], asOfDate: null, netAssets: null };
  }

  let metadataDate: string | null = null;
  const headerIdx = findHeaderRowIndex(rows);

  // Check preamble rows above header for "As of" dates
  for (let i = 0; i < headerIdx; i++) {
    const joined = rows[i].join(' ');
    const dateMatch = joined.match(/(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})/);
    if (dateMatch) {
      metadataDate = normalizeDateToIso(dateMatch[1]);
      break;
    }
  }

  const rawHeaders = rows[headerIdx].map((h) => h.trim().toLowerCase());

  const tickerIdx = matchColumn(rawHeaders, [
    /^(stock\s*ticker|security\s*ticker|holding\s*ticker|ticker|symbol)$/,
    /(ticker|symbol)/,
  ]);
  const nameIdx = matchColumn(rawHeaders, [
    /^(security\s*name|security\s*description|holding\s*name|name|description|company)$/,
    /(security\s*name|description|company|name)/,
  ]);
  const cusipIdx = matchColumn(rawHeaders, [
    /^(cusip|security\s*identifier|security\s*id|isin|sedol)$/,
    /(cusip|identifier|isin|sedol)/,
  ]);
  const sharesIdx = matchColumn(rawHeaders, [
    /^(shares\s*held|shares|quantity|qty|units|contracts|position|par\s*value)$/,
    /(shares|quantity|qty|contracts|units)/,
  ]);
  const priceIdx = matchColumn(rawHeaders, [
    /^(price|market\s*price|close\s*price|last\s*price)$/,
    /(^price|market\s*price)/,
  ]);
  const marketValueIdx = matchColumn(rawHeaders, [
    /^(market\s*value|net\s*value|notional\s*value|value)$/,
    /(market\s*value|net\s*value|notional|mv\b)/,
  ]);
  const weightIdx = matchColumn(rawHeaders, [
    /^(weightings?|weight\s*\(%?\)|%\s*of\s*net\s*assets|portfolio\s*weight|allocation)$/,
    /(weight|%\s*of|allocation)/,
  ]);
  const dateIdx = matchColumn(rawHeaders, [/^(as\s*of\s*date|date|trade\s*date|effective\s*date|report\s*date)$/]);
  const netAssetsIdx = matchColumn(rawHeaders, [/^(net\s*assets|total\s*net\s*assets|aum)$/]);
  const assetClassIdx = matchColumn(rawHeaders, [/^(asset\s*class|type|security\s*type|category|sector)$/]);

  if (tickerIdx === -1 && nameIdx === -1 && cusipIdx === -1) {
    return { holdings: [], asOfDate: metadataDate, netAssets: null };
  }

  let rowDate: string | null = metadataDate;
  let netAssets: number | null = null;
  let weightHasPercentSign = false;
  const extracted: Array<Omit<Holding, 'key'>> = [];

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length === 0 || r.every((c) => !c)) continue;

    const tickerRaw = tickerIdx >= 0 ? (r[tickerIdx] || '') : '';
    const nameRaw = nameIdx >= 0 ? (r[nameIdx] || '') : '';
    const cusipRaw = cusipIdx >= 0 ? (r[cusipIdx] || '') : '';

    // Skip footer/disclaimer/total rows
    const probe = `${tickerRaw} ${nameRaw}`.trim().toLowerCase();
    if (
      !probe ||
      /^total\b/.test(probe) ||
      /^holdings are subject to change/.test(probe) ||
      /^disclaimer/.test(probe) ||
      /^source:/.test(probe)
    ) {
      continue;
    }

    if (!rowDate && dateIdx >= 0 && r[dateIdx]) {
      rowDate = normalizeDateToIso(r[dateIdx]);
    }
    if (netAssets === null && netAssetsIdx >= 0 && r[netAssetsIdx]) {
      netAssets = parseFinancialNumber(r[netAssetsIdx]);
    }

    const shares = sharesIdx >= 0 ? parseFinancialNumber(r[sharesIdx]) : null;
    const explicitPrice = priceIdx >= 0 ? parseFinancialNumber(r[priceIdx]) : null;
    const marketValue = marketValueIdx >= 0 ? parseFinancialNumber(r[marketValueIdx]) : null;
    let price = explicitPrice;
    if (price === null && shares !== null && shares !== 0 && marketValue !== null) {
      const derived = marketValue / shares;
      if (Number.isFinite(derived) && derived > 0) {
        price = Number(derived.toFixed(4));
      }
    }
    const rawWeightStr = weightIdx >= 0 ? (r[weightIdx] || '') : '';
    if (rawWeightStr.includes('%')) weightHasPercentSign = true;
    const weight = weightIdx >= 0 ? parseFinancialNumber(rawWeightStr) : null;
    const assetClass = assetClassIdx >= 0 ? (r[assetClassIdx] || undefined) : undefined;

    // Require at least one numeric field or a real ticker+name pair to avoid stray footnote lines
    if (shares === null && marketValue === null && weight === null && (!tickerRaw || !nameRaw)) {
      continue;
    }

    extracted.push({
      ticker: tickerRaw || cusipRaw || nameRaw.slice(0, 16),
      name: nameRaw || tickerRaw || cusipRaw,
      cusip: cusipRaw,
      shares,
      price,
      marketValue,
      weight,
      assetClass,
    });
  }

  // If weights are decimal fractions (e.g., 0.0735 instead of 7.35) without % signs, scale by 100
  if (!weightHasPercentSign && extracted.length >= 2) {
    const absSum = extracted.reduce((acc, h) => acc + Math.abs(h.weight ?? 0), 0);
    const maxAbs = Math.max(...extracted.map((h) => Math.abs(h.weight ?? 0)));
    if (absSum > 0.2 && absSum <= 2.5 && maxAbs <= 1.05) {
      for (const h of extracted) {
        if (h.weight !== null) {
          h.weight = Number((h.weight * 100).toFixed(4));
        }
      }
    }
  }

  return {
    holdings: assignStableHoldingKeys(extracted),
    asOfDate: rowDate,
    netAssets,
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Neutralize spreadsheet formula triggers on text strings (preserve valid negative numbers)
  if (typeof value === 'string' && /^[=@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportDiffToCsv(
  symbol: string,
  baselineDate: string | null,
  currentDate: string,
  rows: HoldingDiffRow[]
): string {
  const headers = [
    'ETF',
    'Baseline Date',
    'Current Date',
    'Status',
    'Ticker',
    'Security Name',
    'CUSIP / ID',
    'Prev Weight (%)',
    'Curr Weight (%)',
    'Delta Weight (%)',
    'Prev Shares',
    'Curr Shares',
    'Delta Shares',
    'Delta Shares (%)',
    'Prev Market Value ($)',
    'Curr Market Value ($)',
    'Delta Market Value ($)',
    'Prev Price ($)',
    'Curr Price ($)',
    'Delta Price ($)',
    'Delta Price (%)',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        symbol,
        baselineDate ?? '',
        currentDate,
        r.status.toUpperCase(),
        r.ticker,
        r.name,
        r.cusip,
        r.prevWeight !== null ? r.prevWeight.toFixed(4) : '',
        r.currWeight !== null ? r.currWeight.toFixed(4) : '',
        r.deltaWeight !== null ? r.deltaWeight.toFixed(4) : '',
        r.prevShares ?? '',
        r.currShares ?? '',
        r.deltaShares ?? '',
        r.deltaSharesPct !== null ? r.deltaSharesPct.toFixed(2) : '',
        r.prevMarketValue !== null ? r.prevMarketValue.toFixed(2) : '',
        r.currMarketValue !== null ? r.currMarketValue.toFixed(2) : '',
        r.deltaMarketValue !== null ? r.deltaMarketValue.toFixed(2) : '',
        r.prevPrice !== null ? r.prevPrice.toFixed(4) : '',
        r.currPrice !== null ? r.currPrice.toFixed(4) : '',
        r.deltaPrice !== null ? r.deltaPrice.toFixed(4) : '',
        r.deltaPricePct !== null ? r.deltaPricePct.toFixed(2) : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

export function exportSnapshotToCsv(symbol: string, asOfDate: string, holdings: Holding[]): string {
  const headers = ['Date', 'ETF', 'Ticker', 'Security Name', 'CUSIP', 'Shares', 'Price', 'Market Value', 'Weight (%)'];
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const h of holdings) {
    lines.push(
      [
        asOfDate,
        symbol,
        h.ticker,
        h.name,
        h.cusip,
        h.shares ?? '',
        h.price ?? '',
        h.marketValue ?? '',
        h.weight !== null ? h.weight.toFixed(4) : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}
