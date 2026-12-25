export interface EtfConfig {
  symbol: string;
  name: string;
  url: string;
  csvUrl?: string;
  isDefault?: boolean;
  addedAt: string;
}

export interface Holding {
  key: string;
  ticker: string;
  name: string;
  cusip: string;
  shares: number | null;
  price: number | null;
  marketValue: number | null;
  weight: number | null; // percentage points, e.g., 7.35 means 7.35%
  assetClass?: string;
}

export type SnapshotSourceType = 'live' | 'third_party' | 'csv_import' | 'sec_nport' | 'wayback';

export interface HoldingSnapshot {
  id: string;
  symbol: string;
  asOfDate: string; // YYYY-MM-DD
  fetchedAt: string; // ISO timestamp
  sourceType: SnapshotSourceType;
  sourceUrl?: string;
  resolvedDataUrl?: string;
  parserUsed?: string;
  fallbackUsed?: boolean;
  officialError?: string;
  isPartialTopHoldings?: boolean;
  totalReportedHoldings?: number;
  fundName?: string;
  netAssets?: number | null;
  holdings: Holding[];
}

export type DiffStatus = 'new' | 'deleted' | 'changed' | 'unchanged';

export interface HoldingDiffRow {
  key: string;
  ticker: string;
  name: string;
  cusip: string;
  status: DiffStatus;
  prevWeight: number | null;
  currWeight: number | null;
  deltaWeight: number | null;
  prevShares: number | null;
  currShares: number | null;
  deltaShares: number | null;
  deltaSharesPct: number | null;
  prevMarketValue: number | null;
  currMarketValue: number | null;
  deltaMarketValue: number | null;
  deltaMarketValuePct: number | null;
  prevPrice: number | null;
  currPrice: number | null;
  deltaPrice: number | null;
  deltaPricePct: number | null;
  changedFields: Array<'shares' | 'weight' | 'marketValue' | 'price'>;
}

export interface DiffSummary {
  totalCurrent: number;
  totalBaseline: number;
  newCount: number;
  deletedCount: number;
  changedCount: number;
  unchangedCount: number;
  totalCurrentMarketValue: number | null;
  totalBaselineMarketValue: number | null;
  totalDeltaMarketValue: number | null;
  turnoverWeightPct: number;
}

export interface FetchEtfResponse {
  symbol: string;
  fundName?: string;
  asOfDate: string;
  sourceType?: SnapshotSourceType;
  sourceUrl: string;
  resolvedDataUrl: string;
  parserUsed: string;
  fallbackUsed?: boolean;
  officialError?: string;
  isPartialTopHoldings?: boolean;
  totalReportedHoldings?: number;
  netAssets?: number | null;
  holdings: Holding[];
}

export interface FetchHistoryResponse {
  symbol: string;
  snapshots: FetchEtfResponse[];
  totalAvailableFilings: number;
  note?: string;
}
