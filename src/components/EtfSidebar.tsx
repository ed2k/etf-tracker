import React from 'react';
import {
  Database,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatBytes } from '../lib/defaults.ts';
import type { EtfConfig, HoldingSnapshot } from '../types/etf.ts';

interface EtfSidebarProps {
  etfs: EtfConfig[];
  selectedSymbol: string;
  snapshotsBySymbol: Record<string, HoldingSnapshot[]>;
  fetchingSymbols: Record<string, boolean>;
  storageStats: { snapshotCount: number; holdingRowCount: number; approxBytes: number };
  autoSyncDaily: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectSymbol: (symbol: string) => void;
  onOpenAddEtf: () => void;
  onEditEtf: (etf: EtfConfig) => void;
  onDeleteEtf: (symbol: string) => void;
  onFetchAll: () => void;
  onOpenImportCsv: () => void;
  onToggleAutoSyncDaily: (enabled: boolean) => void;
  onExportBackup: () => void;
  onImportBackupFile: (file: File) => void;
}

export function EtfSidebar({
  etfs,
  selectedSymbol,
  snapshotsBySymbol,
  fetchingSymbols,
  storageStats,
  autoSyncDaily,
  mobileOpen,
  onCloseMobile,
  onSelectSymbol,
  onOpenAddEtf,
  onEditEtf,
  onDeleteEtf,
  onFetchAll,
  onOpenImportCsv,
  onToggleAutoSyncDaily,
  onExportBackup,
  onImportBackupFile,
}: EtfSidebarProps) {
  const backupInputRef = React.useRef<HTMLInputElement>(null);
  const anyFetching = Object.values(fetchingSymbols).some(Boolean);

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white border-r border-[#E2E8F0]">
      {/* Brand Wordmark */}
      <div className="flex items-center justify-between h-14 px-4 border-b border-[#E2E8F0] shrink-0">
        <span className="font-display text-[17px] font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
          HoldingsLedger
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 text-[#475569] hover:text-[#0F172A] rounded-md"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* ETF Watchlist Header */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2 shrink-0">
        <span className="text-xs font-semibold text-[#475569]">Tracked ETFs ({etfs.length})</span>
        <button
          type="button"
          onClick={onOpenAddEtf}
          className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add ETF
        </button>
      </div>

      {/* ETF List */}
      <nav className="flex-1 overflow-y-auto sheet-scroll px-2 pb-3 space-y-0.5" aria-label="Tracked ETFs">
        {etfs.map((etf) => {
          const snaps = snapshotsBySymbol[etf.symbol] || [];
          const latest = snaps[0];
          const isSelected = etf.symbol === selectedSymbol;
          const isFetching = Boolean(fetchingSymbols[etf.symbol]);

          return (
            <div
              key={etf.symbol}
              className={`group relative rounded-md transition-colors ${
                isSelected ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectSymbol(etf.symbol);
                  onCloseMobile();
                }}
                className="w-full text-left px-2.5 py-2.5 pr-14 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] rounded-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono text-sm font-semibold tracking-tight ${
                      isSelected ? 'text-[#1D4ED8]' : 'text-[#0F172A]'
                    }`}
                  >
                    {etf.symbol}
                  </span>
                  {isFetching ? (
                    <span className="text-[11px] font-medium text-[#1D4ED8] whitespace-nowrap">
                      Fetching…
                    </span>
                  ) : latest ? (
                    <span className="font-mono text-[11px] text-[#64748B] tabular-nums whitespace-nowrap">
                      {latest.asOfDate}
                    </span>
                  ) : null}
                </div>
                <div className="text-xs text-[#475569] truncate mt-0.5">{etf.name}</div>
                <div className="text-[11px] text-[#64748B] mt-1 tabular-nums">
                  {latest ? (
                    <>
                      <span>{latest.holdings.length} holdings</span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {snaps.length} {snaps.length === 1 ? 'snapshot' : 'snapshots'}
                      </span>
                    </>
                  ) : (
                    <span>Not cached yet</span>
                  )}
                </div>
              </button>

              {/* Row Edit / Delete controls */}
              <div className="absolute right-1.5 top-2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditEtf(etf);
                  }}
                  title={`Edit ${etf.symbol} source URL`}
                  aria-label={`Edit ${etf.symbol}`}
                  className="p-1 text-[#64748B] hover:text-[#0F172A] hover:bg-white rounded cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                {etfs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteEtf(etf.symbol);
                    }}
                    title={`Remove ${etf.symbol}`}
                    aria-label={`Remove ${etf.symbol}`}
                    className="p-1 text-[#64748B] hover:text-[#B91C1C] hover:bg-white rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </nav>

      {/* Batch & Local Cache Tools */}
      <div className="border-t border-[#E2E8F0] p-3 space-y-2.5 bg-[#F8FAFC]/60 shrink-0">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onFetchAll}
            disabled={anyFetching}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${anyFetching ? 'animate-spin' : ''}`} />
            Fetch All
          </button>
          <button
            type="button"
            onClick={onOpenImportCsv}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md hover:bg-[#F1F5F9] transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Import CSV
          </button>
        </div>

        <div className="pt-2 border-t border-[#E2E8F0]">
          <div className="flex items-center justify-between text-[11px] text-[#64748B]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#475569]">
              <Database className="w-3.5 h-3.5 text-[#64748B]" />
              Local Browser Cache
            </span>
            <span className="font-mono tabular-nums">{formatBytes(storageStats.approxBytes)}</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
            {storageStats.snapshotCount} snapshots · {storageStats.holdingRowCount.toLocaleString()} rows
          </div>
          <label className="mt-2 flex items-center gap-2 text-[11px] text-[#334155] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoSyncDaily}
              onChange={(e) => onToggleAutoSyncDaily(e.target.checked)}
              className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>Auto-snapshot ETFs daily</span>
          </label>
          <div className="flex items-center gap-3 mt-2 text-xs">
            <button
              type="button"
              onClick={onExportBackup}
              className="inline-flex items-center gap-1 text-[#475569] hover:text-[#0F172A] font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Backup
            </button>
            <span className="text-[#CBD5E1]" aria-hidden="true">
              /
            </span>
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="inline-flex items-center gap-1 text-[#475569] hover:text-[#0F172A] font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Restore
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onImportBackupFile(file);
                  e.target.value = '';
                }
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden lg:block w-[264px] shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0F172A]/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[280px] max-w-[85vw] h-full">{sidebarContent}</aside>
        </div>
      )}
    </>
  );
}
