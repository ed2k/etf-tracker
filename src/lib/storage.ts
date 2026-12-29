import { DEFAULT_ETFS } from './defaults.ts';
import type { EtfConfig, Holding, HoldingSnapshot } from '../types/etf.ts';

const DB_NAME = 'HoldingsLedgerDB';
const DB_VERSION = 1;
const STORE_ETFS = 'etfs';
const STORE_SNAPSHOTS = 'snapshots';

const LS_ETFS_KEY = 'holdingsledger_etfs_v1';
const LS_SNAPSHOTS_KEY = 'holdingsledger_snapshots_v1';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ETFS)) {
          db.createObjectStore(STORE_ETFS, { keyPath: 'symbol' });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          const snapStore = db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
          snapStore.createIndex('symbol', 'symbol', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readLocalEtfs(): EtfConfig[] {
  try {
    const raw = window.localStorage.getItem(LS_ETFS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalEtfs(etfs: EtfConfig[]): void {
  try {
    window.localStorage.setItem(LS_ETFS_KEY, JSON.stringify(etfs));
  } catch {
    // ignore quota errors on fallback
  }
}

function readLocalSnapshots(): HoldingSnapshot[] {
  try {
    const raw = window.localStorage.getItem(LS_SNAPSHOTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalSnapshots(snapshots: HoldingSnapshot[]): void {
  try {
    window.localStorage.setItem(LS_SNAPSHOTS_KEY, JSON.stringify(snapshots));
  } catch {
    // ignore quota errors on fallback
  }
}

function sortSnapshotsNewestFirst(list: HoldingSnapshot[]): HoldingSnapshot[] {
  return [...list].sort((a, b) => {
    const dateCmp = b.asOfDate.localeCompare(a.asOfDate);
    if (dateCmp !== 0) return dateCmp;
    return b.fetchedAt.localeCompare(a.fetchedAt);
  });
}

function holdingsFingerprint(holdings: Holding[]): string {
  return holdings
    .map((h) => `${h.key}|${h.shares ?? ''}|${h.weight ?? ''}|${h.marketValue ?? ''}`)
    .sort()
    .join(';');
}

function shouldSeedFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== '1';
  } catch {
    return false;
  }
}

function markSeedFlag(key: string): void {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // ignore storage quota errors
  }
}

const DEFAULT_MIGRATIONS: Array<{
  symbol: string;
  flagKey: string;
  expectedHost: string;
}> = [
  { symbol: 'GPIX', flagKey: 'holdingsledger_seeded_gpix_v1', expectedHost: 'am.gs.com' },
  { symbol: 'OVQ', flagKey: 'holdingsledger_seeded_ovq_v1', expectedHost: 'lsfunds.com' },
];

export async function loadEtfs(): Promise<EtfConfig[]> {
  const db = await openDatabase();
  if (!db) {
    const existing = readLocalEtfs();
    if (existing.length === 0) {
      writeLocalEtfs(DEFAULT_ETFS);
      for (const m of DEFAULT_MIGRATIONS) markSeedFlag(m.flagKey);
      return [...DEFAULT_ETFS];
    }
    let dirty = false;
    for (const m of DEFAULT_MIGRATIONS) {
      const def = DEFAULT_ETFS.find((e) => e.symbol === m.symbol);
      if (!def) continue;
      const idx = existing.findIndex((e) => e.symbol.toUpperCase() === m.symbol);
      const needsHostFix = idx !== -1 && !existing[idx].url.includes(m.expectedHost);
      if (!shouldSeedFlag(m.flagKey) && !needsHostFix) continue;
      if (idx === -1) {
        existing.push(def);
        dirty = true;
      } else if (needsHostFix) {
        existing[idx] = { ...existing[idx], url: def.url };
        dirty = true;
      }
      markSeedFlag(m.flagKey);
    }
    if (dirty) writeLocalEtfs(existing);
    return existing.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }

  const tx = db.transaction(STORE_ETFS, 'readonly');
  const existing = await txRequest<EtfConfig[]>(tx.objectStore(STORE_ETFS).getAll());
  if (existing.length === 0) {
    const writeTx = db.transaction(STORE_ETFS, 'readwrite');
    const store = writeTx.objectStore(STORE_ETFS);
    for (const etf of DEFAULT_ETFS) {
      store.put(etf);
    }
    await new Promise<void>((resolve, reject) => {
      writeTx.oncomplete = () => resolve();
      writeTx.onerror = () => reject(writeTx.error);
    });
    for (const m of DEFAULT_MIGRATIONS) markSeedFlag(m.flagKey);
    return [...DEFAULT_ETFS];
  }

  const toPut: EtfConfig[] = [];
  for (const m of DEFAULT_MIGRATIONS) {
    const def = DEFAULT_ETFS.find((e) => e.symbol === m.symbol);
    if (!def) continue;
    const match = existing.find((e) => e.symbol.toUpperCase() === m.symbol);
    const needsHostFix = Boolean(match && !match.url.includes(m.expectedHost));
    if (!shouldSeedFlag(m.flagKey) && !needsHostFix) continue;
    if (!match) {
      toPut.push(def);
      existing.push(def);
    } else if (needsHostFix) {
      const updated = { ...match, url: def.url };
      toPut.push(updated);
      existing[existing.indexOf(match)] = updated;
    }
    markSeedFlag(m.flagKey);
  }

  if (toPut.length > 0) {
    const writeTx = db.transaction(STORE_ETFS, 'readwrite');
    const store = writeTx.objectStore(STORE_ETFS);
    for (const item of toPut) {
      store.put(item);
    }
    await new Promise<void>((resolve, reject) => {
      writeTx.oncomplete = () => resolve();
      writeTx.onerror = () => reject(writeTx.error);
    });
  }

  return existing.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

export async function saveEtf(etf: EtfConfig): Promise<void> {
  const normalized: EtfConfig = {
    ...etf,
    symbol: etf.symbol.trim().toUpperCase(),
    name: etf.name.trim() || etf.symbol.trim().toUpperCase(),
    url: etf.url.trim(),
    csvUrl: etf.csvUrl?.trim() || undefined,
  };

  const db = await openDatabase();
  if (!db) {
    const list = readLocalEtfs().filter((item) => item.symbol !== normalized.symbol);
    list.push(normalized);
    writeLocalEtfs(list);
    return;
  }

  const tx = db.transaction(STORE_ETFS, 'readwrite');
  tx.objectStore(STORE_ETFS).put(normalized);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteEtf(symbol: string): Promise<void> {
  const clean = symbol.trim().toUpperCase();
  const db = await openDatabase();
  if (!db) {
    writeLocalEtfs(readLocalEtfs().filter((item) => item.symbol !== clean));
    writeLocalSnapshots(readLocalSnapshots().filter((s) => s.symbol !== clean));
    return;
  }

  const snapshots = await loadSnapshots(clean);
  const tx = db.transaction([STORE_ETFS, STORE_SNAPSHOTS], 'readwrite');
  tx.objectStore(STORE_ETFS).delete(clean);
  const snapStore = tx.objectStore(STORE_SNAPSHOTS);
  for (const snap of snapshots) {
    snapStore.delete(snap.id);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function isDisallowedGpixSnapshot(s: HoldingSnapshot): boolean {
  if (s.symbol.trim().toUpperCase() !== 'GPIX') return false;
  if (s.sourceType === 'third_party') return true;
  const hay = `${s.sourceUrl || ''} ${s.resolvedDataUrl || ''} ${s.parserUsed || ''}`;
  return /stockanalysis|schwab/i.test(hay);
}

export async function loadSnapshots(symbol?: string): Promise<HoldingSnapshot[]> {
  const clean = symbol?.trim().toUpperCase();
  const db = await openDatabase();
  if (!db) {
    const all = readLocalSnapshots();
    const cleaned = all.filter((s) => !isDisallowedGpixSnapshot(s));
    if (cleaned.length !== all.length) {
      writeLocalSnapshots(cleaned);
    }
    return sortSnapshotsNewestFirst(clean ? cleaned.filter((s) => s.symbol === clean) : cleaned);
  }

  const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
  const store = tx.objectStore(STORE_SNAPSHOTS);
  const rows = clean
    ? await txRequest<HoldingSnapshot[]>(store.index('symbol').getAll(clean))
    : await txRequest<HoldingSnapshot[]>(store.getAll());

  const disallowed = rows.filter(isDisallowedGpixSnapshot);
  if (disallowed.length > 0) {
    const delTx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    const delStore = delTx.objectStore(STORE_SNAPSHOTS);
    for (const s of disallowed) {
      delStore.delete(s.id);
    }
    await new Promise<void>((resolve, reject) => {
      delTx.oncomplete = () => resolve();
      delTx.onerror = () => reject(delTx.error);
    });
  }

  return sortSnapshotsNewestFirst(rows.filter((s) => !isDisallowedGpixSnapshot(s)));
}

export async function saveSnapshot(
  snapshot: HoldingSnapshot
): Promise<{ snapshot: HoldingSnapshot; deduplicated: boolean }> {
  if (isDisallowedGpixSnapshot(snapshot)) {
    return { snapshot, deduplicated: true };
  }
  const existingForSymbol = await loadSnapshots(snapshot.symbol);
  const incomingFp = holdingsFingerprint(snapshot.holdings);

  // If an identical holdings snapshot already exists for the exact same date & symbol, update its fetchedAt instead of duplicating
  const sameDateIdentical = existingForSymbol.find(
    (s) => s.asOfDate === snapshot.asOfDate && holdingsFingerprint(s.holdings) === incomingFp
  );

  const toStore: HoldingSnapshot = sameDateIdentical
    ? {
        ...snapshot,
        id: sameDateIdentical.id,
      }
    : snapshot;

  const db = await openDatabase();
  if (!db) {
    const all = readLocalSnapshots().filter((s) => s.id !== toStore.id);
    all.push(toStore);
    writeLocalSnapshots(all);
    return { snapshot: toStore, deduplicated: Boolean(sameDateIdentical) };
  }

  const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
  tx.objectStore(STORE_SNAPSHOTS).put(toStore);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { snapshot: toStore, deduplicated: Boolean(sameDateIdentical) };
}

export async function deleteSnapshot(id: string): Promise<void> {
  const db = await openDatabase();
  if (!db) {
    writeLocalSnapshots(readLocalSnapshots().filter((s) => s.id !== id));
    return;
  }

  const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
  tx.objectStore(STORE_SNAPSHOTS).delete(id);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getStorageStats(): Promise<{
  snapshotCount: number;
  holdingRowCount: number;
  approxBytes: number;
}> {
  const [etfs, snapshots] = await Promise.all([loadEtfs(), loadSnapshots()]);
  const holdingRowCount = snapshots.reduce((sum, s) => sum + s.holdings.length, 0);
  const approxBytes = new Blob([JSON.stringify({ etfs, snapshots })]).size;
  return {
    snapshotCount: snapshots.length,
    holdingRowCount,
    approxBytes,
  };
}

export async function exportFullCacheJson(): Promise<string> {
  const [etfs, snapshots] = await Promise.all([loadEtfs(), loadSnapshots()]);
  return JSON.stringify(
    {
      format: 'holdingsledger-backup-v1',
      exportedAt: new Date().toISOString(),
      etfs,
      snapshots,
    },
    null,
    2
  );
}

export async function importFullCacheJson(
  jsonText: string
): Promise<{ etfsImported: number; snapshotsImported: number }> {
  const parsed = JSON.parse(jsonText) as {
    etfs?: unknown;
    snapshots?: unknown;
  };
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid backup JSON file.');
  }

  let etfsImported = 0;
  let snapshotsImported = 0;

  if (Array.isArray(parsed.etfs)) {
    for (const item of parsed.etfs) {
      if (item && typeof item === 'object' && typeof (item as EtfConfig).symbol === 'string' && typeof (item as EtfConfig).url === 'string') {
        const e = item as EtfConfig;
        await saveEtf({
          symbol: e.symbol,
          name: e.name || e.symbol,
          url: e.url,
          csvUrl: e.csvUrl,
          isDefault: Boolean(e.isDefault),
          addedAt: e.addedAt || new Date().toISOString(),
        });
        etfsImported++;
      }
    }
  }

  if (Array.isArray(parsed.snapshots)) {
    for (const item of parsed.snapshots) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as HoldingSnapshot).id === 'string' &&
        typeof (item as HoldingSnapshot).symbol === 'string' &&
        Array.isArray((item as HoldingSnapshot).holdings)
      ) {
        await saveSnapshot(item as HoldingSnapshot);
        snapshotsImported++;
      }
    }
  }

  if (etfsImported === 0 && snapshotsImported === 0) {
    throw new Error('Backup file contained no valid ETFs or snapshots.');
  }

  return { etfsImported, snapshotsImported };
}
