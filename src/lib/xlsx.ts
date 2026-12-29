import type { Row } from 'write-excel-file/browser';
import type { Holding, HoldingDiffRow } from '../types/etf.ts';

export interface XlsxColumnSpec {
  width: number;
}

export interface AllHoldingsRowInput {
  date?: string;
  ticker: string;
  cusip?: string;
  isin?: string;
  sedol?: string;
  name: string;
  marketValue: number | null;
  shares: number | null;
  price?: number | null;
  weight: number | null;
}

const HEADER_BG = '#F1F5F9';

export function buildAllHoldingsSheet(
  rows: AllHoldingsRowInput[],
  asOfDate: string,
  title: string,
  options?: { includePrice?: boolean }
): { data: Row[]; columns: XlsxColumnSpec[] } {
  const hasCusip = rows.some((r) => Boolean(r.cusip && r.cusip.trim()));
  const hasIsin = rows.some((r) => Boolean(r.isin && r.isin.trim()));
  const hasSedol = rows.some((r) => Boolean(r.sedol && r.sedol.trim()));
  const includePrice = options?.includePrice ?? rows.some((r) => r.price !== null && r.price !== undefined);

  const specs: Array<{
    title: string;
    width: number;
    render: (r: AllHoldingsRowInput) => Row[number];
  }> = [
    {
      title: 'Date',
      width: 14,
      render: (r) => ({ type: String, value: r.date || asOfDate, align: 'left' }),
    },
    {
      title: 'Ticker',
      width: 24,
      render: (r) => ({ type: String, value: r.ticker || '', align: 'left' }),
    },
  ];

  if (hasCusip) {
    specs.push({
      title: 'CUSIP',
      width: 20,
      render: (r) => ({ type: String, value: r.cusip || '', align: 'left' }),
    });
  }
  if (hasIsin) {
    specs.push({
      title: 'ISIN',
      width: 16,
      render: (r) => ({ type: String, value: r.isin || '', align: 'left' }),
    });
  }
  if (hasSedol) {
    specs.push({
      title: 'SEDOL',
      width: 14,
      render: (r) => ({ type: String, value: r.sedol || '', align: 'left' }),
    });
  }

  specs.push(
    {
      title: 'Description',
      width: 48,
      render: (r) => ({ type: String, value: r.name || '', align: 'left' }),
    },
    {
      title: 'Market Value',
      width: 18,
      render: (r) =>
        r.marketValue !== null && Number.isFinite(r.marketValue)
          ? { type: Number, value: r.marketValue, format: '#,##0.00', align: 'right' }
          : { type: String, value: '', align: 'right' },
    },
    {
      title: 'Number of Shares',
      width: 18,
      render: (r) =>
        r.shares !== null && Number.isFinite(r.shares)
          ? { type: Number, value: r.shares, format: '#,##0.##', align: 'right' }
          : { type: String, value: '', align: 'right' },
    }
  );

  if (includePrice) {
    specs.push({
      title: 'Price',
      width: 14,
      render: (r) =>
        r.price !== null && r.price !== undefined && Number.isFinite(r.price)
          ? { type: Number, value: r.price, format: '#,##0.00##', align: 'right' }
          : { type: String, value: '', align: 'right' },
    });
  }

  specs.push({
    title: '% Weighting',
    width: 14,
    render: (r) =>
      r.weight !== null && Number.isFinite(r.weight)
        ? { type: Number, value: r.weight, format: '0.00', align: 'right' }
        : { type: String, value: '', align: 'right' },
  });

  const titleRow: Row = [
    {
      type: String,
      value: title,
      columnSpan: specs.length,
      fontWeight: 'bold',
      backgroundColor: HEADER_BG,
      align: 'center',
    },
    ...Array.from({ length: specs.length - 1 }, () => null),
  ];

  const headerRow: Row = specs.map((s) => ({
    type: String,
    value: s.title,
    fontWeight: 'bold',
    backgroundColor: HEADER_BG,
    align: 'left',
  }));

  const bodyRows: Row[] = rows.map((r) => specs.map((s) => s.render(r)));

  return {
    data: [titleRow, headerRow, ...bodyRows],
    columns: specs.map((s) => ({ width: s.width })),
  };
}

function buildDiffSheet(rows: HoldingDiffRow[]): { data: Row[]; columns: XlsxColumnSpec[] } {
  const headers = [
    { title: 'Status', width: 12 },
    { title: 'Ticker', width: 24 },
    { title: 'Description', width: 42 },
    { title: 'Prev Shares', width: 14 },
    { title: 'Curr Shares', width: 14 },
    { title: 'Delta Shares', width: 14 },
    { title: 'Prev Price', width: 12 },
    { title: 'Curr Price', width: 12 },
    { title: 'Delta Price', width: 12 },
    { title: 'Delta Price %', width: 13 },
    { title: 'Prev Weight %', width: 13 },
    { title: 'Curr Weight %', width: 13 },
    { title: 'Delta Weight %', width: 14 },
    { title: 'Curr Market Value', width: 18 },
    { title: 'Delta Market Value', width: 18 },
  ];

  const numOrBlank = (val: number | null, format: string): Row[number] =>
    val !== null && Number.isFinite(val)
      ? { type: Number, value: val, format, align: 'right' }
      : { type: String, value: '', align: 'right' };

  const headerRow: Row = headers.map((h) => ({
    type: String,
    value: h.title,
    fontWeight: 'bold',
    backgroundColor: HEADER_BG,
    align: 'left',
  }));

  const bodyRows: Row[] = rows.map((r) => [
    { type: String, value: r.status.toUpperCase(), align: 'left' },
    { type: String, value: r.ticker, align: 'left' },
    { type: String, value: r.name, align: 'left' },
    numOrBlank(r.prevShares, '#,##0.##'),
    numOrBlank(r.currShares, '#,##0.##'),
    numOrBlank(r.deltaShares, '#,##0.##'),
    numOrBlank(r.prevPrice, '#,##0.00##'),
    numOrBlank(r.currPrice, '#,##0.00##'),
    numOrBlank(r.deltaPrice, '#,##0.00##'),
    numOrBlank(r.deltaPricePct, '0.00'),
    numOrBlank(r.prevWeight, '0.00'),
    numOrBlank(r.currWeight, '0.00'),
    numOrBlank(r.deltaWeight, '0.00'),
    numOrBlank(r.currMarketValue, '#,##0.00'),
    numOrBlank(r.deltaMarketValue, '#,##0.00'),
  ]);

  return {
    data: [headerRow, ...bodyRows],
    columns: headers.map((h) => ({ width: h.width })),
  };
}

export async function downloadAllHoldingsXlsx(params: {
  symbol: string;
  fundName: string;
  asOfDate: string;
  baselineDate?: string | null;
  holdings: Holding[];
  diffRows?: HoldingDiffRow[];
}): Promise<string> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const { symbol, fundName, asOfDate, baselineDate, holdings, diffRows } = params;

  const allRows: AllHoldingsRowInput[] = holdings.map((h) => ({
    date: asOfDate,
    ticker: h.ticker,
    cusip: h.cusip,
    name: h.name,
    marketValue: h.marketValue,
    shares: h.shares,
    price: h.price,
    weight: h.weight,
  }));

  const allSheet = buildAllHoldingsSheet(allRows, asOfDate, `${fundName} (${symbol}) — ${asOfDate}`);
  const fileName = baselineDate
    ? `${symbol}_All_Holdings_${baselineDate}_to_${asOfDate}.xlsx`
    : `${symbol}_All_Holdings_${asOfDate}.xlsx`;

  if (baselineDate && diffRows && diffRows.length > 0) {
    const diffSheet = buildDiffSheet(diffRows);
    await writeXlsxFile([
      {
        sheet: 'All Holdings',
        data: allSheet.data,
        columns: allSheet.columns,
        stickyRowsCount: 2,
      },
      {
        sheet: 'Diff Comparison',
        data: diffSheet.data,
        columns: diffSheet.columns,
        stickyRowsCount: 1,
      },
    ]).toFile(fileName);
  } else {
    await writeXlsxFile(allSheet.data, {
      sheet: 'All Holdings',
      columns: allSheet.columns,
      stickyRowsCount: 2,
    }).toFile(fileName);
  }

  return fileName;
}
