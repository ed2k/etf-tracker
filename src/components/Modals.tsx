import React from 'react';
import { Download, Trash2, Upload, X } from 'lucide-react';
import { exportSnapshotToCsv, normalizeDateToIso, parseHoldingsCsv } from '../lib/csv.ts';
import { formatCurrency } from '../lib/defaults.ts';
import type { EtfConfig, HoldingSnapshot } from '../types/etf.ts';

interface EtfFormModalProps {
  open: boolean;
  editingEtf: EtfConfig | null;
  existingSymbols: string[];
  onClose: () => void;
  onSave: (etf: EtfConfig, fetchImmediately: boolean) => void;
}

export function EtfFormModal({
  open,
  editingEtf,
  existingSymbols,
  onClose,
  onSave,
}: EtfFormModalProps) {
  const [symbol, setSymbol] = React.useState('');
  const [name, setName] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [csvUrl, setCsvUrl] = React.useState('');
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (open) {
      setSymbol(editingEtf?.symbol || '');
      setName(editingEtf?.name || '');
      setUrl(editingEtf?.url || '');
      setCsvUrl(editingEtf?.csvUrl || '');
      setError('');
    }
  }, [open, editingEtf]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSym = symbol.trim().toUpperCase();
    const cleanUrl = url.trim();
    const cleanCsv = csvUrl.trim();

    if (!cleanSym || !/^[A-Z0-9._-]{1,16}$/.test(cleanSym)) {
      setError('Enter a valid ticker symbol (letters, numbers, or dots).');
      return;
    }
    if (!editingEtf && existingSymbols.includes(cleanSym)) {
      setError(`${cleanSym} is already in your tracked ETF list.`);
      return;
    }
    if (cleanUrl) {
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          setError('Source URL must start with https:// or http://');
          return;
        }
      } catch {
        setError('Enter a valid ETF holdings webpage URL (including https://) or leave it blank.');
        return;
      }
    }
    if (cleanCsv) {
      try {
        const parsedCsv = new URL(cleanCsv);
        if (parsedCsv.protocol !== 'https:' && parsedCsv.protocol !== 'http:') {
          setError('Direct CSV URL must start with https:// or http://');
          return;
        }
      } catch {
        setError('Enter a valid Direct CSV/JSON URL or leave it blank.');
        return;
      }
    }

    onSave(
      {
        symbol: cleanSym,
        name: name.trim() || `${cleanSym} ETF`,
        url: cleanUrl,
        csvUrl: cleanCsv || undefined,
        isDefault: editingEtf?.isDefault,
        addedAt: editingEtf?.addedAt || new Date().toISOString(),
      },
      !editingEtf
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#0F172A]/40" onClick={onClose} aria-hidden="true" />
      <div className="relative z-10 w-full max-w-md bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
          <h2 className="font-display text-base font-bold text-[#0F172A]">
            {editingEtf ? `Edit ${editingEtf.symbol}` : 'Add ETF to Watchlist'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="p-3 text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Ticker Symbol
              </label>
              <input
                type="text"
                value={symbol}
                disabled={Boolean(editingEtf)}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                placeholder="e.g. AIPI"
                className="w-full px-3 py-2 text-sm font-mono uppercase border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8] disabled:bg-[#F8FAFC] disabled:text-[#64748B]"
                required
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Fund Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Optional display name"
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#334155] mb-1">
              Issuer Fund Page URL <span className="text-[#94A3B8] font-normal">(optional)</span>
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Leave blank to auto-find from financial sites"
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
            />
            <p className="text-[11px] text-[#64748B] mt-1">
              Tries the official site first; if blank or unavailable, automatically falls back to
              StockAnalysis, Charles Schwab Research, and SEC EDGAR.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#334155] mb-1">
              Direct Holdings CSV / JSON URL <span className="text-[#94A3B8] font-normal">(optional)</span>
            </label>
            <input
              type="url"
              value={csvUrl}
              onChange={(e) => setCsvUrl(e.target.value)}
              placeholder="https://.../holdings.csv"
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F1F5F9]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] border border-[#E2E8F0] rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
            >
              {editingEtf ? 'Save Changes' : 'Add & Fetch Holdings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ImportCsvModalProps {
  open: boolean;
  symbol: string;
  defaultDate?: string;
  onClose: () => void;
  onImport: (snapshot: HoldingSnapshot) => void;
}

export function ImportCsvModal({
  open,
  symbol,
  defaultDate,
  onClose,
  onImport,
}: ImportCsvModalProps) {
  const [asOfDate, setAsOfDate] = React.useState(
    () => defaultDate || new Date().toISOString().slice(0, 10)
  );
  const [rawText, setRawText] = React.useState('');
  const [fileName, setFileName] = React.useState('');
  const [error, setError] = React.useState('');
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (open) {
      setRawText('');
      setFileName('');
      setError('');
      setAsOfDate(defaultDate || new Date().toISOString().slice(0, 10));
    }
  }, [open, defaultDate]);

  const parsedPreview = React.useMemo(() => {
    if (!rawText.trim()) return null;
    return parseHoldingsCsv(rawText);
  }, [rawText]);

  React.useEffect(() => {
    if (parsedPreview?.asOfDate) {
      setAsOfDate(parsedPreview.asOfDate);
    }
  }, [parsedPreview?.asOfDate]);

  if (!open) return null;

  const handleFileChange = async (file: File) => {
    setFileName(file.name);
    setError('');
    try {
      const content = await file.text();
      setRawText(content);
    } catch {
      setError('Could not read the selected file.');
    }
  };

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseHoldingsCsv(rawText);
    if (parsed.holdings.length === 0) {
      setError(
        'No holdings rows detected. Ensure the CSV/TSV includes header columns such as Ticker/Symbol, Security Name, Shares, and Weight.'
      );
      return;
    }

    const isoDate = normalizeDateToIso(asOfDate);
    const nowIso = new Date().toISOString();
    onImport({
      id: `${symbol}::${isoDate}::import-${Date.now()}`,
      symbol,
      asOfDate: isoDate,
      fetchedAt: nowIso,
      sourceType: 'csv_import',
      parserUsed: fileName ? `CSV Import (${fileName})` : 'Pasted Spreadsheet',
      netAssets: parsed.netAssets,
      holdings: parsed.holdings,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#0F172A]/40" onClick={onClose} aria-hidden="true" />
      <div className="relative z-10 w-full max-w-xl bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
          <h2 className="font-display text-base font-bold text-[#0F172A]">
            Import Historical CSV Snapshot — {symbol}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4">
          {error && (
            <div className="p-3 text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Snapshot As-Of Date
              </label>
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                required
              />
            </div>
            <div className="flex flex-col justify-end">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                {fileName ? `Loaded: ${fileName}` : 'Upload CSV / TSV File'}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileChange(file);
                }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-[#334155]">
                Or Paste Holdings CSV / Spreadsheet Rows
              </label>
              {parsedPreview && parsedPreview.holdings.length > 0 && (
                <span className="text-xs font-mono text-[#047857] font-medium tabular-nums">
                  {parsedPreview.holdings.length} holdings detected
                </span>
              )}
            </div>
            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              rows={8}
              placeholder="Symbol,Name,CUSIP,Shares,Market Value,Weighting&#10;AMD,ADVANCED MICRO DEVICES INC,007903107,88844,$44860889.36,7.35%"
              className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8] sheet-scroll"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F1F5F9]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] border border-[#E2E8F0] rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!parsedPreview || parsedPreview.holdings.length === 0}
              className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md cursor-pointer"
            >
              Save to Browser Cache
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface SnapshotManagerModalProps {
  open: boolean;
  symbol: string;
  snapshots: HoldingSnapshot[];
  baselineId: string | null;
  currentId: string | null;
  onClose: () => void;
  onSelectPair: (baselineId: string | null, currentId: string) => void;
  onDeleteSnapshot: (id: string) => void;
}

export function SnapshotManagerModal({
  open,
  symbol,
  snapshots,
  baselineId,
  currentId,
  onClose,
  onSelectPair,
  onDeleteSnapshot,
}: SnapshotManagerModalProps) {
  if (!open) return null;

  const downloadSingleCsv = (snap: HoldingSnapshot) => {
    const csv = exportSnapshotToCsv(snap.symbol, snap.asOfDate, snap.holdings);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${snap.symbol}_holdings_${snap.asOfDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#0F172A]/40" onClick={onClose} aria-hidden="true" />
      <div className="relative z-10 w-full max-w-2xl bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
          <div>
            <h2 className="font-display text-base font-bold text-[#0F172A]">
              Cached Snapshots — {symbol}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Stored locally in your browser IndexedDB. Select any two snapshots to compare.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto sheet-scroll">
          {snapshots.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#64748B]">
              No cached snapshots for {symbol} yet.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] h-9 text-[#475569]">
                  <th className="px-4 font-semibold">As-Of Date</th>
                  <th className="px-3 font-semibold">Source</th>
                  <th className="px-3 font-semibold text-right">Holdings</th>
                  <th className="px-3 font-semibold text-right">Net Assets</th>
                  <th className="px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {snapshots.map((snap) => {
                  const isCurr = snap.id === currentId;
                  const isBase = snap.id === baselineId;
                  const fetchedTime = new Date(snap.fetchedAt).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });

                  return (
                    <tr key={snap.id} className="h-12 hover:bg-[#F8FAFC]">
                      <td className="px-4">
                        <div className="font-mono font-semibold text-[#0F172A]">
                          {snap.asOfDate}
                        </div>
                        <div className="text-[11px] text-[#64748B]">{fetchedTime}</div>
                      </td>
                      <td className="px-3 text-[#475569]">
                        {snap.parserUsed ||
                          (snap.sourceType === 'csv_import'
                            ? 'CSV Import'
                            : snap.sourceType === 'third_party'
                              ? 'Alternate Financial Site'
                              : 'Live Fetch')}
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-[#0F172A]">
                        {snap.holdings.length}
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-[#334155]">
                        {formatCurrency(snap.netAssets ?? null, true)}
                      </td>
                      <td className="px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (currentId && snap.id !== currentId) {
                                onSelectPair(snap.id, currentId);
                              }
                            }}
                            disabled={isBase || isCurr}
                            className={`text-[11px] font-medium cursor-pointer ${
                              isBase
                                ? 'text-[#1D4ED8] font-semibold'
                                : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-40'
                            }`}
                          >
                            {isBase ? 'Baseline' : 'Set Base'}
                          </button>
                          <span className="text-[#CBD5E1]" aria-hidden="true">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextBase = baselineId === snap.id ? null : baselineId;
                              onSelectPair(nextBase, snap.id);
                            }}
                            disabled={isCurr}
                            className={`text-[11px] font-medium cursor-pointer ${
                              isCurr
                                ? 'text-[#1D4ED8] font-semibold'
                                : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-40'
                            }`}
                          >
                            {isCurr ? 'Current' : 'Set Curr'}
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadSingleCsv(snap)}
                            title="Export snapshot CSV"
                            aria-label={`Export ${snap.asOfDate} CSV`}
                            className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer ml-1"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteSnapshot(snap.id)}
                            title="Delete snapshot"
                            aria-label={`Delete ${snap.asOfDate} snapshot`}
                            className="p-1 text-[#64748B] hover:text-[#B91C1C] rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
