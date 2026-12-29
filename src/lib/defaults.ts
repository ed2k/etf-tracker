import type { EtfConfig } from '../types/etf.ts';

export const DEFAULT_ETFS: EtfConfig[] = [
  {
    symbol: 'FEPI',
    name: 'REX FANG & Innovation Equity Premium Income ETF',
    url: 'https://www.rexshares.com/fepi/',
    isDefault: true,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    symbol: 'WRTH',
    name: 'Worth Charting ETF',
    url: 'https://worthchartinggroup.com/',
    isDefault: true,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    symbol: 'IQQI',
    name: 'Quantify Funds IQQI ETF',
    url: 'https://quantifyfunds.com/iqqi/',
    isDefault: true,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    symbol: 'TMGN',
    name: 'TappAlpha Cboe Magnificent 10 Growth & Daily Income ETF',
    url: 'https://www.tappalphafunds.com/etfs/tmgn',
    isDefault: true,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    symbol: 'GPIX',
    name: 'Goldman Sachs S&P 500 Premium Income ETF',
    url: 'https://am.gs.com/en-us/individual/funds/detail/PV105258/38149W622/goldman-sachs-s-p-500-premium-income-etf#allocation',
    isDefault: true,
    addedAt: '2026-01-02T00:00:00.000Z',
  },
  {
    symbol: 'OVQ',
    name: 'Liquid Strategies | OVQ ETF',
    url: 'https://lsfunds.com/etfs/ovq',
    isDefault: true,
    addedAt: '2026-01-03T00:00:00.000Z',
  },
];

export function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function formatWeight(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}%`;
}

export function formatSignedWeight(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (Math.abs(val) < 0.005) return '0.00%';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

export function formatShares(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const hasDecimals = Math.abs(val % 1) > 0.0001;
  return val.toLocaleString('en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  });
}

export function formatSignedShares(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (Math.abs(val) < 0.0001) return '0';
  const sign = val > 0 ? '+' : '';
  return `${sign}${formatShares(val)}`;
}

export function formatCurrency(val: number | null, compact = false): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (compact) {
    const abs = Math.abs(val);
    const sign = val < 0 ? '-' : '';
    if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  }
  const sign = val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedCurrency(val: number | null, compact = false): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (Math.abs(val) < 0.01) return '$0.00';
  const sign = val > 0 ? '+' : '-';
  return `${sign}${formatCurrency(Math.abs(val), compact)}`;
}

export function formatPrice(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const maxFrac = abs > 0 && abs < 1 ? 4 : 2;
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFrac,
  })}`;
}

export function formatSignedPrice(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (Math.abs(val) < 0.005) return '$0.00';
  const sign = val > 0 ? '+' : '-';
  return `${sign}${formatPrice(Math.abs(val))}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSnapshotLabel(asOfDate: string, fetchedAt: string, sameDateCount: number): string {
  if (sameDateCount <= 1) return asOfDate;
  const d = new Date(fetchedAt);
  if (Number.isNaN(d.getTime())) return asOfDate;
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${asOfDate} (${time})`;
}
