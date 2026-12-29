import React from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Clock,
  Download,
  ExternalLink,
  FileSpreadsheet,
  History,
  Menu,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { EtfSidebar } from './components/EtfSidebar.tsx';
import { HoldingHistoryDrawer } from './components/HoldingHistoryDrawer.tsx';
import {
  HoldingsSpreadsheet,
  type ColumnDensity,
  type SortColumn,
  type SortDirection,
} from './components/HoldingsSpreadsheet.tsx';
import {
  EtfFormModal,
  ImportCsvModal,
  SnapshotManagerModal,
} from './components/Modals.tsx';
import { exportDiffToCsv } from './lib/csv.ts';
import { downloadAllHoldingsXlsx } from './lib/xlsx.ts';
import {
  formatCurrency,
  formatSignedCurrency,
  formatSnapshotLabel,
  isSafeHttpUrl,
} from './lib/defaults.ts';
import {
  computeHoldingsDiff,
  daysBetweenIsoDates,
  findBaselineForWindow,
  type ComparisonPreset,
} from './lib/diff.ts';
import { buildCompanyGroups } from './lib/grouping.ts';
import {
  deleteEtf,
  deleteSnapshot,
  exportFullCacheJson,
  getStorageStats,
  importFullCacheJson,
  loadEtfs,
  loadSnapshots,
  saveEtf,
  saveSnapshot,
} from './lib/storage.ts';
import type {
  DiffStatus,
  EtfConfig,
  FetchEtfResponse,
  FetchHistoryResponse,
  HoldingDiffRow,
  HoldingSnapshot,
} from './types/etf.ts';

type StatusFilter = 'all' | DiffStatus;

const STATUS_SORT_RANK: Record<DiffStatus, number> = {
  new: 0,
  deleted: 1,
  changed: 2,
  unchanged: 3,
};

function compareNullableNumbers(a: number | null, b: number | null, dir: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === 'asc' ? a - b : b - a;
}

function sourceShortTag(snap: Pick<HoldingSnapshot, 'sourceType' | 'parserUsed'>): string {
  if (snap.sourceType === 'sec_nport') return 'SEC N-PORT';
  if (snap.sourceType === 'csv_import') return 'CSV Import';
  if (snap.sourceType === 'wayback') return 'Web Archive';
  if (snap.sourceType === 'third_party') {
    if (snap.parserUsed?.toLowerCase().includes('stockanalysis')) return 'StockAnalysis';
    if (snap.parserUsed?.toLowerCase().includes('schwab')) return 'Schwab';
    return 'Alt Site';
  }
  return 'Live';
}

const AUTO_SYNC_PREF_KEY = 'holdingsledger_autosync_daily_v1';
const LAST_DAILY_SYNC_KEY = 'holdingsledger_last_daily_sync_date_v1';

export default function App() {
  const [etfs, setEtfs] = React.useState<EtfConfig[]>([]);
  const [selectedSymbol, setSelectedSymbol] = React.useState<string>('FEPI');
  const [snapshotsBySymbol, setSnapshotsBySymbol] = React.useState<
    Record<string, HoldingSnapshot[]>
  >({});
  const [storageStats, setStorageStats] = React.useState({
    snapshotCount: 0,
    holdingRowCount: 0,
    approxBytes: 0,
  });
  const [initialized, setInitialized] = React.useState(false);

  // Selected comparison pair per symbol
  const [pairBySymbol, setPairBySymbol] = React.useState<
    Record<string, { baselineId: string | null; currentId: string | null }>
  >({});

  // Fetching & feedback states
  const [fetchingSymbols, setFetchingSymbols] = React.useState<Record<string, boolean>>({});
  const [fetchingHistoryBySymbol, setFetchingHistoryBySymbol] = React.useState<
    Record<string, boolean>
  >({});
  const [errorBySymbol, setErrorBySymbol] = React.useState<Record<string, string | null>>({});
  const [historyNoteBySymbol, setHistoryNoteBySymbol] = React.useState<
    Record<string, string | null>
  >({});
  const [notice, setNotice] = React.useState<string | null>(null);

  // Spreadsheet view controls
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [sharesOnlyMode, setSharesOnlyMode] = React.useState(false);
  const [groupedView, setGroupedView] = React.useState(true);
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => new Set());
  const [density, setDensity] = React.useState<ColumnDensity>('compact');
  const [sortCol, setSortCol] = React.useState<SortColumn>('currWeight');
  const [sortDir, setSortDir] = React.useState<SortDirection>('desc');
  const [inspectedRow, setInspectedRow] = React.useState<HoldingDiffRow | null>(null);

  // Modals & mobile drawer
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);
  const [etfModalOpen, setEtfModalOpen] = React.useState(false);
  const [editingEtf, setEditingEtf] = React.useState<EtfConfig | null>(null);
  const [importCsvOpen, setImportCsvOpen] = React.useState(false);
  const [importCsvDefaultDate, setImportCsvDefaultDate] = React.useState<string | undefined>(
    undefined
  );
  const [historyModalOpen, setHistoryModalOpen] = React.useState(false);

  // Quick timeframe comparison presets & daily auto-caching
  const [presetBySymbol, setPresetBySymbol] = React.useState<Record<string, ComparisonPreset>>({});
  const [windowGapBySymbol, setWindowGapBySymbol] = React.useState<
    Record<
      string,
      {
        preset: 'week' | 'month' | 'quarter';
        targetDateIso: string;
        closestSnapshot: HoldingSnapshot | null;
        closestDaysApart: number | null;
      } | null
    >
  >({});
  const [checkingArchiveBySymbol, setCheckingArchiveBySymbol] = React.useState<
    Record<string, boolean>
  >({});
  const [autoSyncDaily, setAutoSyncDaily] = React.useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(AUTO_SYNC_PREF_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const autoFetchedLiveRef = React.useRef<Set<string>>(new Set());
  const autoFetchedHistoryRef = React.useRef<Set<string>>(new Set());
  const dailySyncTriggeredRef = React.useRef(false);

  const showNotice = React.useCallback((msg: string) => {
    setNotice(msg);
  }, []);

  React.useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const refreshCacheState = React.useCallback(async () => {
    const [loadedEtfs, allSnaps, stats] = await Promise.all([
      loadEtfs(),
      loadSnapshots(),
      getStorageStats(),
    ]);

    const grouped: Record<string, HoldingSnapshot[]> = {};
    for (const s of allSnaps) {
      if (!grouped[s.symbol]) grouped[s.symbol] = [];
      grouped[s.symbol].push(s);
    }

    setEtfs(loadedEtfs);
    setSnapshotsBySymbol(grouped);
    setStorageStats(stats);
    return { loadedEtfs, grouped };
  }, []);

  const fetchSecHistoryForEtf = React.useCallback(
    async (etf: EtfConfig, silentSuccess = false) => {
      const sym = etf.symbol;
      setFetchingHistoryBySymbol((prev) => ({ ...prev, [sym]: true }));
      setHistoryNoteBySymbol((prev) => ({ ...prev, [sym]: null }));

      try {
        const existingSnaps = await loadSnapshots(sym);
        const latestLive = existingSnaps.find((s) => s.sourceType === 'live');
        const liveDates = new Set(
          existingSnaps.filter((s) => s.sourceType === 'live').map((s) => s.asOfDate)
        );

        const res = await fetch('/api/etf/history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: etf.symbol,
            fundName: etf.name,
            limit: 4,
            currentAsOfDate: latestLive?.asOfDate,
          }),
        });
        const data = (await res.json()) as FetchHistoryResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Failed to load historical snapshots for ${sym}.`);
        }

        if (data.snapshots.length === 0) {
          if (data.note) {
            setHistoryNoteBySymbol((prev) => ({ ...prev, [sym]: data.note || null }));
          }
          if (!silentSuccess) {
            showNotice(`No earlier historical snapshots found yet for ${sym}.`);
          }
          return;
        }

        const nowIso = new Date().toISOString();
        let addedCount = 0;
        for (const item of data.snapshots) {
          const resolvedSourceType =
            item.sourceType ||
            (item.parserUsed?.toLowerCase().includes('stockanalysis') ? 'third_party' : 'sec_nport');

          // Avoid creating a same-date StockAnalysis copy when a full official live snapshot already exists for that date
          if (resolvedSourceType === 'third_party' && liveDates.has(item.asOfDate)) {
            continue;
          }

          const idSuffix = resolvedSourceType === 'third_party' ? 'stockanalysis' : 'sec-nport';
          const histSnap: HoldingSnapshot = {
            id: `${sym}::${item.asOfDate}::${idSuffix}`,
            symbol: sym,
            asOfDate: item.asOfDate,
            fetchedAt: nowIso,
            sourceType: resolvedSourceType,
            sourceUrl: item.sourceUrl,
            resolvedDataUrl: item.resolvedDataUrl,
            parserUsed: item.parserUsed,
            isPartialTopHoldings: item.isPartialTopHoldings,
            totalReportedHoldings: item.totalReportedHoldings,
            fundName: item.fundName,
            netAssets: item.netAssets ?? null,
            holdings: item.holdings,
          };
          const { deduplicated } = await saveSnapshot(histSnap);
          if (!deduplicated) addedCount++;
        }

        const { grouped } = await refreshCacheState();
        const updatedSnaps = grouped[sym] || [];
        if (updatedSnaps.length >= 2) {
          const curr = updatedSnaps[0];
          const prevMatch = findBaselineForWindow(updatedSnaps, curr, 'previous');
          setPairBySymbol((prev) => ({
            ...prev,
            [sym]: {
              currentId: curr.id,
              baselineId: prevMatch.match?.id ?? updatedSnaps[1].id,
            },
          }));
          setPresetBySymbol((prev) => ({ ...prev, [sym]: 'previous' }));
        }

        if (!silentSuccess) {
          showNotice(
            addedCount > 0
              ? `Cached ${addedCount} historical ${addedCount === 1 ? 'snapshot' : 'snapshots'} for ${sym} (StockAnalysis & SEC EDGAR).`
              : `${sym} historical snapshots (${data.snapshots.length}) are already cached locally.`
          );
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : `Could not fetch historical snapshots for ${sym}.`;
        setHistoryNoteBySymbol((prev) => ({ ...prev, [sym]: message }));
      } finally {
        setFetchingHistoryBySymbol((prev) => ({ ...prev, [sym]: false }));
      }
    },
    [refreshCacheState, showNotice]
  );

  const fetchLiveForEtf = React.useCallback(
    async (etf: EtfConfig, silentSuccess = false) => {
      const sym = etf.symbol;
      setFetchingSymbols((prev) => ({ ...prev, [sym]: true }));
      setErrorBySymbol((prev) => ({ ...prev, [sym]: null }));

      try {
        const res = await fetch('/api/etf/fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: etf.symbol,
            url: etf.url,
            csvUrl: etf.csvUrl,
            fundName: etf.name,
          }),
        });
        const data = (await res.json()) as FetchEtfResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Failed to fetch ${sym} (HTTP ${res.status})`);
        }

        const nowIso = new Date().toISOString();
        const newSnap: HoldingSnapshot = {
          id: `${sym}::${data.asOfDate}::${Date.now()}`,
          symbol: sym,
          asOfDate: data.asOfDate,
          fetchedAt: nowIso,
          sourceType: data.fallbackUsed ? 'third_party' : 'live',
          sourceUrl: data.sourceUrl,
          resolvedDataUrl: data.resolvedDataUrl,
          parserUsed: data.parserUsed,
          fallbackUsed: data.fallbackUsed,
          officialError: data.officialError,
          isPartialTopHoldings: data.isPartialTopHoldings,
          totalReportedHoldings: data.totalReportedHoldings,
          fundName: data.fundName,
          netAssets: data.netAssets ?? null,
          holdings: data.holdings,
        };

        const { snapshot: saved, deduplicated } = await saveSnapshot(newSnap);

        if (data.fundName && etf.name === `${sym} ETF`) {
          await saveEtf({ ...etf, name: data.fundName });
        }

        const { grouped } = await refreshCacheState();
        const updatedSnaps = grouped[sym] || [];
        const secondSnap = updatedSnaps.find((s) => s.id !== saved.id) || null;
        setPairBySymbol((prev) => ({
          ...prev,
          [sym]: {
            currentId: saved.id,
            baselineId: secondSnap?.id ?? null,
          },
        }));

        if (!silentSuccess) {
          if (data.fallbackUsed && data.officialError) {
            showNotice(
              `Official site had no data (${data.officialError}) — loaded ${saved.holdings.length} holdings for ${sym} from ${data.parserUsed}.`
            );
          } else if (data.fallbackUsed) {
            showNotice(
              `Loaded ${saved.holdings.length} holdings for ${sym} (${saved.asOfDate}) via ${data.parserUsed}.`
            );
          } else {
            showNotice(
              deduplicated
                ? `${sym} is already up to date for ${saved.asOfDate} (${saved.holdings.length} holdings cached).`
                : `Cached ${saved.holdings.length} live holdings for ${sym} as of ${saved.asOfDate}.`
            );
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : `Failed to fetch ${sym}.`;
        setErrorBySymbol((prev) => ({ ...prev, [sym]: message }));
      } finally {
        setFetchingSymbols((prev) => ({ ...prev, [sym]: false }));
      }
    },
    [refreshCacheState, showNotice]
  );

  // Initial load from browser IndexedDB
  React.useEffect(() => {
    let active = true;
    (async () => {
      const { loadedEtfs, grouped } = await refreshCacheState();
      if (!active) return;

      const initialSym = loadedEtfs[0]?.symbol || 'FEPI';
      setSelectedSymbol(initialSym);

      const initialPairs: Record<string, { baselineId: string | null; currentId: string | null }> =
        {};
      for (const etf of loadedEtfs) {
        const snaps = grouped[etf.symbol] || [];
        initialPairs[etf.symbol] = {
          currentId: snaps[0]?.id ?? null,
          baselineId: snaps[1]?.id ?? null,
        };
      }
      setPairBySymbol(initialPairs);
      setInitialized(true);
    })();
    return () => {
      active = false;
    };
  }, [refreshCacheState]);

  const activeEtf = React.useMemo(
    () => etfs.find((e) => e.symbol === selectedSymbol) || etfs[0] || null,
    [etfs, selectedSymbol]
  );

  const activeSnapshots = React.useMemo(
    () => (activeEtf ? snapshotsBySymbol[activeEtf.symbol] || [] : []),
    [activeEtf, snapshotsBySymbol]
  );

  // Daily auto-snapshot: once per calendar day when app opens, cache today's live snapshot across tracked ETFs
  // so every ETF naturally builds real Last Week (7d) & Last Month (30d) browser history.
  React.useEffect(() => {
    if (!initialized || !autoSyncDaily || etfs.length === 0 || dailySyncTriggeredRef.current) {
      return;
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    let lastSyncedDay = '';
    try {
      lastSyncedDay = window.localStorage.getItem(LAST_DAILY_SYNC_KEY) || '';
    } catch {
      // ignore
    }
    if (lastSyncedDay === todayIso) {
      dailySyncTriggeredRef.current = true;
      return;
    }

    dailySyncTriggeredRef.current = true;
    try {
      window.localStorage.setItem(LAST_DAILY_SYNC_KEY, todayIso);
    } catch {
      // ignore
    }

    const staleEtfs = etfs.filter((etf) => {
      const snaps = snapshotsBySymbol[etf.symbol] || [];
      return !snaps.some(
        (s) =>
          (s.sourceType === 'live' || s.sourceType === 'third_party') &&
          s.fetchedAt.slice(0, 10) === todayIso
      );
    });

    if (staleEtfs.length > 0) {
      for (const etf of staleEtfs) {
        autoFetchedLiveRef.current.add(etf.symbol);
        void fetchLiveForEtf(etf, true);
      }
    }
  }, [initialized, autoSyncDaily, etfs, snapshotsBySymbol, fetchLiveForEtf]);

  // Auto-fetch live holdings AND recent/SEC history whenever an ETF lacks a recent (<=14d) baseline
  React.useEffect(() => {
    if (!initialized || !activeEtf) return;
    const sym = activeEtf.symbol;
    const snaps = snapshotsBySymbol[sym] || [];

    if (snaps.length === 0 && !fetchingSymbols[sym] && !autoFetchedLiveRef.current.has(sym)) {
      autoFetchedLiveRef.current.add(sym);
      void fetchLiveForEtf(activeEtf, true);
    }

    const latestSnap = snaps[0];
    const hasRecentBaseline =
      latestSnap &&
      snaps.some((s) => {
        if (s.id === latestSnap.id || s.asOfDate >= latestSnap.asOfDate) return false;
        const diff = daysBetweenIsoDates(s.asOfDate, latestSnap.asOfDate);
        return diff !== null && diff >= 1 && diff <= 14;
      });

    if (
      (snaps.length < 2 || !hasRecentBaseline) &&
      !fetchingHistoryBySymbol[sym] &&
      !autoFetchedHistoryRef.current.has(sym)
    ) {
      autoFetchedHistoryRef.current.add(sym);
      void fetchSecHistoryForEtf(activeEtf, true);
    }
  }, [
    initialized,
    activeEtf,
    snapshotsBySymbol,
    fetchingSymbols,
    fetchingHistoryBySymbol,
    fetchLiveForEtf,
    fetchSecHistoryForEtf,
  ]);

  // Resolve current & baseline snapshots for active ETF
  const { currentSnapshot, baselineSnapshot } = React.useMemo(() => {
    if (activeSnapshots.length === 0) {
      return { currentSnapshot: null, baselineSnapshot: null };
    }
    const pair = activeEtf ? pairBySymbol[activeEtf.symbol] : undefined;
    const curr =
      (pair?.currentId ? activeSnapshots.find((s) => s.id === pair.currentId) : null) ||
      activeSnapshots[0];
    const base =
      pair?.baselineId && pair.baselineId !== curr.id
        ? activeSnapshots.find((s) => s.id === pair.baselineId) || null
        : pair?.baselineId === null
          ? null
          : activeSnapshots.find((s) => s.id !== curr.id) || null;
    return { currentSnapshot: curr, baselineSnapshot: base };
  }, [activeSnapshots, activeEtf, pairBySymbol]);

  const dateCountMap = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of activeSnapshots) {
      counts.set(s.asOfDate, (counts.get(s.asOfDate) || 0) + 1);
    }
    return counts;
  }, [activeSnapshots]);

  // Compute diff
  const computedDiff = React.useMemo(() => {
    if (!currentSnapshot) return null;
    return computeHoldingsDiff(baselineSnapshot, currentSnapshot, { sharesOnlyMode });
  }, [baselineSnapshot, currentSnapshot, sharesOnlyMode]);

  // Map each holding key to its resolved underlying company ticker & name so searching "AMD" also matches SEC N-PORT options
  const rowCompanyLookup = React.useMemo(() => {
    const map = new Map<string, string>();
    if (!computedDiff) return map;
    for (const g of buildCompanyGroups(computedDiff.rows)) {
      const label = `${g.underlyingTicker} ${g.companyName}`.toLowerCase();
      for (const leg of g.rows) {
        map.set(leg.row.key, label);
      }
    }
    return map;
  }, [computedDiff]);

  // Filter + sort spreadsheet rows
  const visibleRows = React.useMemo(() => {
    if (!computedDiff) return [];
    const q = searchQuery.trim().toLowerCase();

    const filtered = computedDiff.rows.filter((row) => {
      if (computedDiff.hasBaseline && statusFilter !== 'all' && row.status !== statusFilter) {
        return false;
      }
      if (q) {
        const companyHint = rowCompanyLookup.get(row.key) || '';
        const hay = `${row.ticker} ${row.name} ${row.cusip} ${companyHint}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      switch (sortCol) {
        case 'status': {
          const d = STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status];
          if (d !== 0) return sortDir === 'asc' ? d : -d;
          return (b.currWeight ?? -999) - (a.currWeight ?? -999);
        }
        case 'ticker':
          return sortDir === 'asc'
            ? a.ticker.localeCompare(b.ticker)
            : b.ticker.localeCompare(a.ticker);
        case 'name':
          return sortDir === 'asc'
            ? a.name.localeCompare(b.name)
            : b.name.localeCompare(a.name);
        case 'currWeight':
          return compareNullableNumbers(a.currWeight, b.currWeight, sortDir);
        case 'deltaWeight':
          return compareNullableNumbers(a.deltaWeight, b.deltaWeight, sortDir);
        case 'currShares':
          return compareNullableNumbers(a.currShares, b.currShares, sortDir);
        case 'deltaShares':
          return compareNullableNumbers(a.deltaShares, b.deltaShares, sortDir);
        case 'currPrice':
          return compareNullableNumbers(a.currPrice, b.currPrice, sortDir);
        case 'deltaPrice':
          return compareNullableNumbers(
            a.deltaPricePct ?? a.deltaPrice,
            b.deltaPricePct ?? b.deltaPrice,
            sortDir
          );
        case 'currMarketValue':
          return compareNullableNumbers(a.currMarketValue, b.currMarketValue, sortDir);
        case 'deltaMarketValue':
          return compareNullableNumbers(a.deltaMarketValue, b.deltaMarketValue, sortDir);
        default:
          return 0;
      }
    });
  }, [computedDiff, statusFilter, searchQuery, sortCol, sortDir, rowCompanyLookup]);

  const multiLegGroupIds = React.useMemo(() => {
    if (!groupedView || visibleRows.length === 0) return [];
    return buildCompanyGroups(visibleRows)
      .filter((g) => g.isMultiLeg)
      .map((g) => g.id);
  }, [groupedView, visibleRows]);

  const allGroupsCollapsed =
    multiLegGroupIds.length > 0 && multiLegGroupIds.every((id) => collapsedGroups.has(id));

  const handleToggleGroup = React.useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  const handleToggleAllGroups = React.useCallback(() => {
    if (allGroupsCollapsed) {
      setCollapsedGroups(new Set());
    } else {
      setCollapsedGroups(new Set(multiLegGroupIds));
    }
  }, [allGroupsCollapsed, multiLegGroupIds]);

  const handleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir(col === 'ticker' || col === 'name' || col === 'status' ? 'asc' : 'desc');
    }
  };

  const handleSelectSymbol = (symbol: string) => {
    setSelectedSymbol(symbol);
    setStatusFilter('all');
    setSearchQuery('');
    setInspectedRow(null);
    setCollapsedGroups(new Set());
  };

  const handleToggleAutoSyncDaily = (enabled: boolean) => {
    setAutoSyncDaily(enabled);
    try {
      window.localStorage.setItem(AUTO_SYNC_PREF_KEY, String(enabled));
    } catch {
      // ignore
    }
  };

  const handleSelectComparisonPreset = async (
    preset: Exclude<ComparisonPreset, 'custom'>
  ) => {
    if (!activeEtf || !currentSnapshot) return;
    const sym = activeEtf.symbol;
    setPresetBySymbol((prev) => ({ ...prev, [sym]: preset }));
    setWindowGapBySymbol((prev) => ({ ...prev, [sym]: null }));

    const result = findBaselineForWindow(activeSnapshots, currentSnapshot, preset);

    if (result.match) {
      setPairBySymbol((prev) => ({
        ...prev,
        [sym]: { currentId: currentSnapshot.id, baselineId: result.match!.id },
      }));
      return;
    }

    if (preset === 'previous') {
      return;
    }

    // For Last Week (7d) or Last Month (30d), try a quick best-effort Wayback Machine check
    if (preset === 'week' || preset === 'month') {
      setCheckingArchiveBySymbol((prev) => ({ ...prev, [sym]: true }));
      try {
        const res = await fetch('/api/etf/wayback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: activeEtf.symbol,
            url: activeEtf.url,
            resolvedDataUrl: currentSnapshot.resolvedDataUrl,
            targetDate: result.targetDateIso,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            found?: boolean;
            snapshot?: FetchEtfResponse | null;
          };
          if (data.found && data.snapshot && data.snapshot.holdings.length > 0) {
            const archived: HoldingSnapshot = {
              id: `${sym}::${data.snapshot.asOfDate}::wayback`,
              symbol: sym,
              asOfDate: data.snapshot.asOfDate,
              fetchedAt: new Date().toISOString(),
              sourceType: 'wayback',
              sourceUrl: data.snapshot.sourceUrl,
              resolvedDataUrl: data.snapshot.resolvedDataUrl,
              parserUsed: data.snapshot.parserUsed,
              netAssets: data.snapshot.netAssets ?? null,
              holdings: data.snapshot.holdings,
            };
            const { snapshot: saved } = await saveSnapshot(archived);
            await refreshCacheState();
            setPairBySymbol((prev) => ({
              ...prev,
              [sym]: { currentId: currentSnapshot.id, baselineId: saved.id },
            }));
            showNotice(
              `Found archived ${sym} snapshot from ${saved.asOfDate} via Wayback Machine and cached it locally.`
            );
            return;
          }
        }
      } catch {
        // best-effort lookup failed; fall through to clean inline guidance
      } finally {
        setCheckingArchiveBySymbol((prev) => ({ ...prev, [sym]: false }));
      }
    }

    // No snapshot in the requested window — show honest inline guidance with 1-click actions
    setWindowGapBySymbol((prev) => ({
      ...prev,
      [sym]: {
        preset,
        targetDateIso: result.targetDateIso,
        closestSnapshot: result.closestAny,
        closestDaysApart: result.closestDaysApart,
      },
    }));
  };

  const handleSaveEtf = async (etf: EtfConfig, fetchImmediately: boolean) => {
    await saveEtf(etf);
    await refreshCacheState();
    setEtfModalOpen(false);
    setEditingEtf(null);
    setSelectedSymbol(etf.symbol);
    if (fetchImmediately) {
      autoFetchedLiveRef.current.add(etf.symbol);
      autoFetchedHistoryRef.current.add(etf.symbol);
      void Promise.all([fetchLiveForEtf(etf), fetchSecHistoryForEtf(etf, true)]);
    } else {
      showNotice(`Updated ${etf.symbol} configuration.`);
    }
  };

  const handleDeleteEtf = async (symbol: string) => {
    await deleteEtf(symbol);
    const { loadedEtfs } = await refreshCacheState();
    if (selectedSymbol === symbol && loadedEtfs.length > 0) {
      setSelectedSymbol(loadedEtfs[0].symbol);
    }
    showNotice(`Removed ${symbol} and its cached snapshots.`);
  };

  const handleFetchAll = async () => {
    for (const etf of etfs) {
      autoFetchedLiveRef.current.add(etf.symbol);
      autoFetchedHistoryRef.current.add(etf.symbol);
    }
    await Promise.all(
      etfs.map(async (etf) => {
        await fetchLiveForEtf(etf, true);
        if ((snapshotsBySymbol[etf.symbol] || []).length < 2) {
          await fetchSecHistoryForEtf(etf, true);
        }
      })
    );
    showNotice(`Completed live refresh across ${etfs.length} ETFs.`);
  };

  const handleImportCsvSnapshot = async (snapshot: HoldingSnapshot) => {
    const { snapshot: saved } = await saveSnapshot(snapshot);
    const { grouped } = await refreshCacheState();
    const list = grouped[saved.symbol] || [];
    setPairBySymbol((prev) => ({
      ...prev,
      [saved.symbol]: {
        currentId: list[0]?.id ?? saved.id,
        baselineId: list[1]?.id ?? null,
      },
    }));
    setImportCsvOpen(false);
    showNotice(
      `Imported ${saved.holdings.length} holdings for ${saved.symbol} (${saved.asOfDate}) into browser cache.`
    );
  };

  const handleDeleteSnapshot = async (id: string) => {
    if (!activeEtf) return;
    await deleteSnapshot(id);
    const { grouped } = await refreshCacheState();
    const remaining = grouped[activeEtf.symbol] || [];
    setPairBySymbol((prev) => ({
      ...prev,
      [activeEtf.symbol]: {
        currentId: remaining[0]?.id ?? null,
        baselineId: remaining[1]?.id ?? null,
      },
    }));
    showNotice('Deleted snapshot from local browser cache.');
  };

  const handleExportDiffCsv = () => {
    if (!activeEtf || !currentSnapshot || !computedDiff) return;
    const csv = exportDiffToCsv(
      activeEtf.symbol,
      baselineSnapshot?.asOfDate ?? null,
      currentSnapshot.asOfDate,
      visibleRows
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const suffix = baselineSnapshot
      ? `${baselineSnapshot.asOfDate}_to_${currentSnapshot.asOfDate}`
      : currentSnapshot.asOfDate;
    a.download = `${activeEtf.symbol}_holdings_diff_${suffix}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportXlsx = async () => {
    if (!activeEtf || !currentSnapshot || currentSnapshot.holdings.length === 0) return;
    try {
      const fileName = await downloadAllHoldingsXlsx({
        symbol: activeEtf.symbol,
        fundName: activeEtf.name,
        asOfDate: currentSnapshot.asOfDate,
        baselineDate: baselineSnapshot?.asOfDate ?? null,
        holdings: currentSnapshot.holdings,
        diffRows: baselineSnapshot ? visibleRows : undefined,
      });
      showNotice(`Downloaded ${fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export .xlsx file.';
      setErrorBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: msg }));
    }
  };

  const handleExportBackup = async () => {
    const json = await exportFullCacheJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `holdingsledger_cache_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showNotice('Exported local cache backup JSON.');
  };

  const handleImportBackupFile = async (file: File) => {
    try {
      const text = await file.text();
      const { etfsImported, snapshotsImported } = await importFullCacheJson(text);
      const { loadedEtfs, grouped } = await refreshCacheState();
      const nextPairs: Record<string, { baselineId: string | null; currentId: string | null }> = {};
      for (const etf of loadedEtfs) {
        const snaps = grouped[etf.symbol] || [];
        nextPairs[etf.symbol] = {
          currentId: snaps[0]?.id ?? null,
          baselineId: snaps[1]?.id ?? null,
        };
      }
      setPairBySymbol(nextPairs);
      showNotice(
        `Restored ${etfsImported} ETFs and ${snapshotsImported} historical snapshots into local cache.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not import backup JSON.';
      if (activeEtf) {
        setErrorBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: msg }));
      }
    }
  };

  const isActiveFetching = activeEtf ? Boolean(fetchingSymbols[activeEtf.symbol]) : false;
  const isActiveHistoryFetching = activeEtf
    ? Boolean(fetchingHistoryBySymbol[activeEtf.symbol])
    : false;
  const isActiveArchiveChecking = activeEtf
    ? Boolean(checkingArchiveBySymbol[activeEtf.symbol])
    : false;
  const activeError = activeEtf ? errorBySymbol[activeEtf.symbol] : null;
  const activeHistoryNote = activeEtf ? historyNoteBySymbol[activeEtf.symbol] : null;
  const activePreset: ComparisonPreset = activeEtf
    ? presetBySymbol[activeEtf.symbol] || 'previous'
    : 'previous';
  const activeWindowGap = activeEtf ? windowGapBySymbol[activeEtf.symbol] || null : null;
  const comparedDaySpan =
    baselineSnapshot && currentSnapshot
      ? daysBetweenIsoDates(baselineSnapshot.asOfDate, currentSnapshot.asOfDate)
      : null;
  const summary = computedDiff?.summary;

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      <EtfSidebar
        etfs={etfs}
        selectedSymbol={activeEtf?.symbol || ''}
        snapshotsBySymbol={snapshotsBySymbol}
        fetchingSymbols={fetchingSymbols}
        storageStats={storageStats}
        autoSyncDaily={autoSyncDaily}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectSymbol={handleSelectSymbol}
        onOpenAddEtf={() => {
          setEditingEtf(null);
          setEtfModalOpen(true);
        }}
        onEditEtf={(etf) => {
          setEditingEtf(etf);
          setEtfModalOpen(true);
        }}
        onDeleteEtf={handleDeleteEtf}
        onToggleAutoSyncDaily={handleToggleAutoSyncDaily}
        onFetchAll={handleFetchAll}
        onOpenImportCsv={() => setImportCsvOpen(true)}
        onExportBackup={handleExportBackup}
        onImportBackupFile={handleImportBackupFile}
      />

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1-2 primary actions on right */}
        <header className="h-14 bg-white border-b border-[#E2E8F0] px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#475569] hover:text-[#0F172A] rounded-md"
              aria-label="Open ETF list"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#64748B] whitespace-nowrap">ETFs</span>
              <span className="text-[#CBD5E1]" aria-hidden="true">
                /
              </span>
              <span className="font-mono font-bold text-[#0F172A] whitespace-nowrap">
                {activeEtf?.symbol || '—'}
              </span>
              {activeEtf && (
                <>
                  <span className="hidden sm:inline text-[#CBD5E1]" aria-hidden="true">
                    ·
                  </span>
                  <span className="hidden sm:inline text-[#475569] truncate">
                    {activeEtf.name}
                  </span>
                </>
              )}
              {activeEtf && isSafeHttpUrl(activeEtf.url) && (
                <a
                  href={activeEtf.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={activeEtf.url}
                  className="inline-flex items-center gap-1 text-xs text-[#64748B] hover:text-[#1D4ED8] ml-1 shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="sr-only">Open issuer page</span>
                </a>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={!currentSnapshot || currentSnapshot.holdings.length === 0}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md hover:bg-[#F8FAFC] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export .xlsx
            </button>
            <button
              type="button"
              onClick={handleExportDiffCsv}
              disabled={!currentSnapshot || visibleRows.length === 0}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md hover:bg-[#F8FAFC] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => activeEtf && fetchLiveForEtf(activeEtf)}
              disabled={!activeEtf || isActiveFetching}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isActiveFetching ? 'animate-spin' : ''}`} />
              {isActiveFetching ? 'Fetching…' : 'Fetch Live Holdings'}
            </button>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 px-4 lg:px-6 py-4 space-y-4 max-w-[1680px] w-full mx-auto">
          {/* Transient Notice */}
          {notice && (
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-white border border-[#E2E8F0] rounded-md text-xs text-[#0F172A]">
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-[#047857] shrink-0" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                aria-label="Dismiss message"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Fetch Error State */}
          {activeError && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[#FEF2F2] border border-[#FECACA] rounded-md text-xs text-[#991B1B]">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Unable to fetch live holdings for {activeEtf?.symbol}
                  </div>
                  <div className="mt-0.5 text-[#7F1D1D]">{activeError}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeEtf && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingEtf(activeEtf);
                      setEtfModalOpen(true);
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-white border border-[#FECACA] text-[#991B1B] hover:bg-[#FEF2F2] rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Edit Source URL
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImportCsvOpen(true)}
                  className="px-3 py-1.5 text-xs font-medium bg-[#B91C1C] text-white hover:bg-[#991B1B] rounded-md whitespace-nowrap cursor-pointer"
                >
                  Import CSV
                </button>
              </div>
            </div>
          )}

          {/* Snapshot Comparison Strip */}
          {currentSnapshot && activeEtf && (
            <section
              aria-label="Snapshot comparison selector"
              className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 space-y-3"
            >
              {/* Row 1: Quick Comparison Window Presets */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#F1F5F9]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-[#64748B] whitespace-nowrap">
                    Compare
                  </span>
                  <div className="inline-flex items-center p-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-md">
                    {(
                      [
                        ['previous', 'Previous'],
                        ['week', 'Last Week (7d)'],
                        ['month', 'Last Month (30d)'],
                        ['quarter', 'Last Quarter (90d)'],
                      ] as Array<[Exclude<ComparisonPreset, 'custom'>, string]>
                    ).map(([key, label]) => {
                      const active = activePreset === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => void handleSelectComparisonPreset(key)}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-white text-[#0F172A] shadow-xs'
                              : 'text-[#475569] hover:text-[#0F172A]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {comparedDaySpan !== null && (
                    <span className="font-mono text-xs text-[#64748B] tabular-nums ml-1">
                      Span: {Math.abs(comparedDaySpan)}d
                    </span>
                  )}
                  {isActiveArchiveChecking && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#1D4ED8] font-medium ml-1">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Checking web archive…
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => fetchSecHistoryForEtf(activeEtf)}
                    disabled={isActiveHistoryFetching}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <Clock
                      className={`w-3.5 h-3.5 ${isActiveHistoryFetching ? 'animate-spin' : ''}`}
                    />
                    {isActiveHistoryFetching ? 'Loading History…' : 'Load History'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md hover:bg-[#F1F5F9] whitespace-nowrap cursor-pointer"
                  >
                    <History className="w-3.5 h-3.5" />
                    History ({activeSnapshots.length})
                  </button>
                </div>
              </div>

              {/* Row 2: Explicit Baseline vs Current Snapshot Selectors */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <label className="flex items-center gap-2">
                    <span className="font-medium text-[#64748B] whitespace-nowrap">Baseline</span>
                    <select
                      value={baselineSnapshot?.id || ''}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        setPresetBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: 'custom' }));
                        setWindowGapBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: null }));
                        setPairBySymbol((prev) => ({
                          ...prev,
                          [activeEtf.symbol]: {
                            currentId: currentSnapshot.id,
                            baselineId: val,
                          },
                        }));
                      }}
                      className="font-mono text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md px-2.5 py-1.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                    >
                      <option value="">None (Single Snapshot)</option>
                      {activeSnapshots
                        .filter((s) => s.id !== currentSnapshot.id)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {formatSnapshotLabel(
                              s.asOfDate,
                              s.fetchedAt,
                              dateCountMap.get(s.asOfDate) || 1
                            )}{' '}
                            · {sourceShortTag(s)} ({s.holdings.length})
                          </option>
                        ))}
                    </select>
                  </label>

                  <button
                    type="button"
                    disabled={!baselineSnapshot}
                    onClick={() => {
                      if (!baselineSnapshot) return;
                      setPresetBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: 'custom' }));
                      setPairBySymbol((prev) => ({
                        ...prev,
                        [activeEtf.symbol]: {
                          baselineId: currentSnapshot.id,
                          currentId: baselineSnapshot.id,
                        },
                      }));
                    }}
                    title="Swap baseline and current snapshots"
                    className="p-1.5 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-35 rounded-md cursor-pointer"
                    aria-label="Swap comparison snapshots"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </button>

                  <label className="flex items-center gap-2">
                    <span className="font-medium text-[#64748B] whitespace-nowrap">Current</span>
                    <select
                      value={currentSnapshot.id}
                      onChange={(e) => {
                        const nextCurr = e.target.value;
                        setPresetBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: 'custom' }));
                        setWindowGapBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: null }));
                        setPairBySymbol((prev) => ({
                          ...prev,
                          [activeEtf.symbol]: {
                            currentId: nextCurr,
                            baselineId:
                              baselineSnapshot?.id === nextCurr
                                ? null
                                : baselineSnapshot?.id ?? null,
                          },
                        }));
                      }}
                      className="font-mono text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md px-2.5 py-1.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                    >
                      {activeSnapshots.map((s) => (
                        <option key={s.id} value={s.id}>
                          {formatSnapshotLabel(
                            s.asOfDate,
                            s.fetchedAt,
                            dateCountMap.get(s.asOfDate) || 1
                          )}{' '}
                          · {sourceShortTag(s)} ({s.holdings.length})
                        </option>
                      ))}
                    </select>
                  </label>

                  {isActiveHistoryFetching && (
                    <span className="inline-flex items-center gap-1.5 text-[#1D4ED8] font-medium ml-1">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Loading recent &amp; SEC history…
                    </span>
                  )}
                </div>

                {currentSnapshot.parserUsed && (
                  <div className="hidden xl:flex items-center gap-1.5 text-xs text-[#64748B]">
                    <span>{currentSnapshot.parserUsed}</span>
                    {currentSnapshot.resolvedDataUrl &&
                      isSafeHttpUrl(currentSnapshot.resolvedDataUrl) && (
                        <a
                          href={currentSnapshot.resolvedDataUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Open data source: ${currentSnapshot.resolvedDataUrl}`}
                          className="text-[#64748B] hover:text-[#1D4ED8]"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span className="sr-only">Open data source</span>
                        </a>
                      )}
                  </div>
                )}
              </div>

              {/* Transparent note when official issuer site had no data and a fallback website supplied holdings */}
              {currentSnapshot.fallbackUsed && (
                <div className="pt-2 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
                  <span>
                    {currentSnapshot.officialError ? (
                      <>
                        Official site had no data ({currentSnapshot.officialError}) — loaded from{' '}
                        <span className="font-medium text-[#0F172A]">
                          {currentSnapshot.parserUsed || 'alternate financial website'}
                        </span>
                        .
                      </>
                    ) : (
                      <>
                        Loaded from{' '}
                        <span className="font-medium text-[#0F172A]">
                          {currentSnapshot.parserUsed || 'alternate financial website'}
                        </span>
                        .
                      </>
                    )}
                  </span>
                  {currentSnapshot.resolvedDataUrl &&
                    isSafeHttpUrl(currentSnapshot.resolvedDataUrl) && (
                      <a
                        href={currentSnapshot.resolvedDataUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                      >
                        View Source
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                </div>
              )}

              {/* Note when comparing full holdings against a partial top-N StockAnalysis baseline */}
              {baselineSnapshot?.isPartialTopHoldings && (
                <div className="pt-2 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
                  <span>
                    Baseline (<span className="font-mono">{baselineSnapshot.asOfDate}</span>) is from{' '}
                    <span className="font-medium text-[#0F172A]">
                      {baselineSnapshot.parserUsed || 'StockAnalysis'}
                    </span>{' '}
                    — top {baselineSnapshot.holdings.length} positions show exact share &amp; weight
                    diffs; smaller positions outside the top {baselineSnapshot.holdings.length} may
                    appear as New.
                  </span>
                  {activeSnapshots.find((s) => s.sourceType === 'sec_nport') && (
                    <button
                      type="button"
                      onClick={() => {
                        const fullSec = activeSnapshots.find((s) => s.sourceType === 'sec_nport');
                        if (!fullSec) return;
                        setPresetBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: 'custom' }));
                        setPairBySymbol((prev) => ({
                          ...prev,
                          [activeEtf.symbol]: {
                            currentId: currentSnapshot.id,
                            baselineId: fullSec.id,
                          },
                        }));
                      }}
                      className="font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer"
                    >
                      Compare Full SEC Filing Instead
                    </button>
                  )}
                </div>
              )}

              {/* Inline notice when Last Week / Last Month snapshot is not yet cached locally or archived */}
              {activeWindowGap && !isActiveArchiveChecking && (
                <div className="pt-2.5 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-3 text-xs bg-[#FFFBEB]/60 -mx-4 px-4 py-2.5 -mb-3 rounded-b-lg">
                  <div className="text-[#78350F]">
                    <span className="font-semibold">
                      No {activeWindowGap.preset === 'week' ? 'Last Week' : activeWindowGap.preset === 'month' ? 'Last Month' : 'Last Quarter'} snapshot (~{activeWindowGap.targetDateIso}) cached yet.
                    </span>{' '}
                    ETF issuers overwrite their daily holdings file each day—daily browser auto-caching is{' '}
                    {autoSyncDaily ? 'active so weekly diffs will populate automatically' : 'paused'}, or you can import a CSV from{' '}
                    <span className="font-mono">{activeWindowGap.targetDateIso}</span>.
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {activeWindowGap.closestSnapshot && (
                      <button
                        type="button"
                        onClick={() => {
                          setPairBySymbol((prev) => ({
                            ...prev,
                            [activeEtf.symbol]: {
                              currentId: currentSnapshot.id,
                              baselineId: activeWindowGap.closestSnapshot!.id,
                            },
                          }));
                          setWindowGapBySymbol((prev) => ({ ...prev, [activeEtf.symbol]: null }));
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-md whitespace-nowrap cursor-pointer"
                      >
                        Compare Closest ({activeWindowGap.closestSnapshot.asOfDate}
                        {activeWindowGap.closestDaysApart !== null
                          ? `, ${activeWindowGap.closestDaysApart}d ago`
                          : ''}
                        )
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setImportCsvDefaultDate(activeWindowGap.targetDateIso);
                        setImportCsvOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Import CSV (~{activeWindowGap.targetDateIso})
                    </button>
                  </div>
                </div>
              )}

              {/* Helpful note when an ETF only has 1 snapshot cached and no window gap banner is open */}
              {activeSnapshots.length === 1 && !isActiveHistoryFetching && !activeWindowGap && (
                <div className="pt-2 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
                  <span>
                    {activeHistoryNote ||
                      'Only 1 snapshot is cached locally so far. Load SEC Form N-PORT history or import an earlier CSV snapshot to compare New, Deleted, and Changed holdings.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setImportCsvDefaultDate(undefined);
                      setImportCsvOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Import Prior CSV
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Interactive KPI Summary Bar (click a status metric to filter the spreadsheet directly) */}
          {summary && currentSnapshot && (
            <section
              aria-label="Holdings diff summary"
              className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E8F0] overflow-hidden"
            >
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`text-left px-4 py-3 transition-colors cursor-pointer ${
                  statusFilter === 'all' && computedDiff?.hasBaseline
                    ? 'bg-[#F8FAFC]'
                    : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="text-xs text-[#64748B]">Current Holdings</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
                    {summary.totalCurrent}
                  </span>
                  {computedDiff?.hasBaseline && (
                    <span className="font-mono text-xs text-[#64748B] tabular-nums">
                      vs {summary.totalBaseline}
                    </span>
                  )}
                </div>
              </button>

              <button
                type="button"
                disabled={!computedDiff?.hasBaseline}
                onClick={() => setStatusFilter((prev) => (prev === 'new' ? 'all' : 'new'))}
                className={`text-left px-4 py-3 transition-colors disabled:cursor-default cursor-pointer ${
                  statusFilter === 'new' ? 'bg-[#ECFDF5]' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="text-xs text-[#64748B]">New Positions</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-lg font-semibold tabular-nums ${
                      summary.newCount > 0 ? 'text-[#047857]' : 'text-[#0F172A]'
                    }`}
                  >
                    {computedDiff?.hasBaseline ? `+${summary.newCount}` : '—'}
                  </span>
                  {computedDiff?.hasBaseline && (
                    <span className="text-[11px] text-[#64748B]">added</span>
                  )}
                </div>
              </button>

              <button
                type="button"
                disabled={!computedDiff?.hasBaseline}
                onClick={() => setStatusFilter((prev) => (prev === 'deleted' ? 'all' : 'deleted'))}
                className={`text-left px-4 py-3 transition-colors disabled:cursor-default cursor-pointer ${
                  statusFilter === 'deleted' ? 'bg-[#FEF2F2]' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="text-xs text-[#64748B]">Deleted Positions</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-lg font-semibold tabular-nums ${
                      summary.deletedCount > 0 ? 'text-[#B91C1C]' : 'text-[#0F172A]'
                    }`}
                  >
                    {computedDiff?.hasBaseline ? `-${summary.deletedCount}` : '—'}
                  </span>
                  {computedDiff?.hasBaseline && (
                    <span className="text-[11px] text-[#64748B]">removed</span>
                  )}
                </div>
              </button>

              <button
                type="button"
                disabled={!computedDiff?.hasBaseline}
                onClick={() => setStatusFilter((prev) => (prev === 'changed' ? 'all' : 'changed'))}
                className={`text-left px-4 py-3 transition-colors disabled:cursor-default cursor-pointer ${
                  statusFilter === 'changed' ? 'bg-[#FFFBEB]' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="text-xs text-[#64748B]">Changed Positions</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-lg font-semibold tabular-nums ${
                      summary.changedCount > 0 ? 'text-[#B45309]' : 'text-[#0F172A]'
                    }`}
                  >
                    {computedDiff?.hasBaseline ? summary.changedCount : '—'}
                  </span>
                  {computedDiff?.hasBaseline && (
                    <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                      {summary.turnoverWeightPct.toFixed(1)}% turnover
                    </span>
                  )}
                </div>
              </button>

              <div className="px-4 py-3 col-span-2 sm:col-span-1">
                <div className="text-xs text-[#64748B]">Total Portfolio Value</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
                    {formatCurrency(summary.totalCurrentMarketValue, true)}
                  </span>
                  {computedDiff?.hasBaseline && summary.totalDeltaMarketValue !== null && (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        summary.totalDeltaMarketValue >= 0 ? 'text-[#047857]' : 'text-[#B91C1C]'
                      }`}
                    >
                      {formatSignedCurrency(summary.totalDeltaMarketValue, true)}
                    </span>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Spreadsheet Toolbar */}
          {currentSnapshot && computedDiff && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Segmented Status Filters */}
              <div className="flex flex-wrap items-center gap-2">
                {computedDiff.hasBaseline ? (
                  <div
                    role="tablist"
                    aria-label="Filter holdings by change status"
                    className="inline-flex items-center p-1 bg-[#F1F5F9] rounded-md border border-[#E2E8F0]"
                  >
                    {(
                      [
                        ['all', 'All', computedDiff.rows.length],
                        ['changed', 'Changed', computedDiff.summary.changedCount],
                        ['new', 'New', computedDiff.summary.newCount],
                        ['deleted', 'Deleted', computedDiff.summary.deletedCount],
                        ['unchanged', 'Unchanged', computedDiff.summary.unchangedCount],
                      ] as Array<[StatusFilter, string, number]>
                    ).map(([key, label, count]) => {
                      const active = statusFilter === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setStatusFilter(key)}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-white text-[#0F172A] shadow-xs'
                              : 'text-[#475569] hover:text-[#0F172A]'
                          }`}
                        >
                          {label}{' '}
                          <span className="font-mono text-[11px] text-[#64748B] tabular-nums ml-0.5">
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-xs text-[#475569] font-medium">
                    Showing all <span className="font-mono tabular-nums">{visibleRows.length}</span>{' '}
                    cached holdings as of{' '}
                    <span className="font-mono">{currentSnapshot.asOfDate}</span>
                  </div>
                )}

                {computedDiff.hasBaseline && (
                  <label className="inline-flex items-center gap-2 px-2.5 py-1.5 bg-white border border-[#E2E8F0] rounded-md text-xs text-[#334155] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={sharesOnlyMode}
                      onChange={(e) => setSharesOnlyMode(e.target.checked)}
                      className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                    />
                    <span className="whitespace-nowrap">Shares changed only</span>
                  </label>
                )}
              </div>

              {/* Search + Grouping + Column Density */}
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-56">
                  <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter ticker, company, CUSIP…"
                    className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#0F172A] cursor-pointer"
                      aria-label="Clear search"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="inline-flex items-center p-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-md shrink-0">
                  <button
                    type="button"
                    onClick={() => setGroupedView(true)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      groupedView
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Grouped
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupedView(false)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      !groupedView
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Flat
                  </button>
                </div>

                {groupedView && multiLegGroupIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleAllGroups}
                    className="px-2.5 py-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {allGroupsCollapsed ? 'Expand All' : 'Collapse All'}
                  </button>
                )}

                <div className="inline-flex items-center p-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-md shrink-0">
                  <button
                    type="button"
                    onClick={() => setDensity('compact')}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      density === 'compact'
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Compact
                  </button>
                  <button
                    type="button"
                    onClick={() => setDensity('full')}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      density === 'full'
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Full Ledger
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Spreadsheet Grid OR Empty State */}
          {!currentSnapshot && !isActiveFetching ? (
            <div className="bg-white border border-[#E2E8F0] rounded-lg py-16 px-6 text-center">
              <h1 className="font-display text-lg font-bold text-[#0F172A]">
                No holdings cached for {activeEtf?.symbol} yet
              </h1>
              <p className="text-sm text-[#64748B] max-w-md mx-auto mt-1.5">
                {activeEtf?.url ? (
                  <>
                    Fetch live holdings from{' '}
                    <span className="font-mono text-xs text-[#334155]">{activeEtf.url}</span> (with
                    automatic fallback to StockAnalysis, Charles Schwab Research, and SEC EDGAR) or
                    import a CSV.
                  </>
                ) : (
                  <>
                    Fetch live holdings automatically from StockAnalysis, Charles Schwab Research,
                    and SEC EDGAR, or import a CSV snapshot.
                  </>
                )}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => activeEtf && fetchLiveForEtf(activeEtf)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Fetch Live Holdings
                </button>
                <button
                  type="button"
                  onClick={() => activeEtf && fetchSecHistoryForEtf(activeEtf)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                >
                  <Clock className="w-3.5 h-3.5" />
                  Load SEC History
                </button>
                <button
                  type="button"
                  onClick={() => setImportCsvOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Import CSV
                </button>
              </div>
            </div>
          ) : (
            <HoldingsSpreadsheet
              rows={visibleRows}
              hasBaseline={Boolean(computedDiff?.hasBaseline)}
              loading={isActiveFetching && !currentSnapshot}
              density={density}
              grouped={groupedView}
              collapsedGroups={collapsedGroups}
              sortCol={sortCol}
              sortDir={sortDir}
              selectedRowKey={inspectedRow?.key ?? null}
              onSort={handleSort}
              onToggleGroup={handleToggleGroup}
              onSelectRow={(row) => setInspectedRow(row)}
            />
          )}

          {/* Quiet Footer Info */}
          {currentSnapshot && (
            <footer className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] pt-1 pb-4">
              <div>
                Click any holding row to inspect its cached history across snapshots.
              </div>
              <div className="font-mono tabular-nums">
                Showing {visibleRows.length} of {computedDiff?.rows.length ?? 0} rows · Last synced{' '}
                {new Date(currentSnapshot.fetchedAt).toLocaleString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
            </footer>
          )}
        </main>
      </div>

      {/* Per-Holding History Inspector Drawer */}
      <HoldingHistoryDrawer
        symbol={activeEtf?.symbol || ''}
        row={inspectedRow}
        snapshots={activeSnapshots}
        onClose={() => setInspectedRow(null)}
      />

      {/* Modals */}
      <EtfFormModal
        open={etfModalOpen}
        editingEtf={editingEtf}
        existingSymbols={etfs.map((e) => e.symbol)}
        onClose={() => {
          setEtfModalOpen(false);
          setEditingEtf(null);
        }}
        onSave={handleSaveEtf}
      />

      <ImportCsvModal
        open={importCsvOpen}
        symbol={activeEtf?.symbol || 'ETF'}
        defaultDate={importCsvDefaultDate}
        onClose={() => {
          setImportCsvOpen(false);
          setImportCsvDefaultDate(undefined);
        }}
        onImport={(snap) => {
          setWindowGapBySymbol((prev) => ({ ...prev, [snap.symbol]: null }));
          setImportCsvDefaultDate(undefined);
          void handleImportCsvSnapshot(snap);
        }}
      />

      <SnapshotManagerModal
        open={historyModalOpen}
        symbol={activeEtf?.symbol || ''}
        snapshots={activeSnapshots}
        baselineId={baselineSnapshot?.id ?? null}
        currentId={currentSnapshot?.id ?? null}
        onClose={() => setHistoryModalOpen(false)}
        onSelectPair={(nextBase, nextCurr) => {
          if (!activeEtf) return;
          setPairBySymbol((prev) => ({
            ...prev,
            [activeEtf.symbol]: { baselineId: nextBase, currentId: nextCurr },
          }));
        }}
        onDeleteSnapshot={handleDeleteSnapshot}
      />
    </div>
  );
}
