import 'dotenv/config';
import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  assignStableHoldingKeys,
  normalizeDateToIso,
  parseFinancialNumber,
  parseHoldingsCsv,
} from './src/lib/csv.ts';
import { parseNportXml } from './src/lib/nport.ts';
import writeXlsxFile from 'write-excel-file/node';
import { buildAllHoldingsSheet, type AllHoldingsRowInput } from './src/lib/xlsx.ts';
import type { FetchEtfResponse, FetchHistoryResponse, Holding } from './src/types/etf.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_RESPONSE_BYTES = 6 * 1024 * 1024; // 6 MB cap
const FETCH_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 5;

const geminiClient = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // link-local
    }
    if (lower.startsWith('ff')) return true; // multicast
    const mappedV4 = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4) {
      return isPrivateOrReservedIpv4(mappedV4[1]);
    }
    return false;
  }
  return true;
}

class UrlSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlSecurityError';
  }
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UrlSecurityError('Invalid URL format. Please include https://');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UrlSecurityError('Only http:// and https:// URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new UrlSecurityError('URLs containing embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new UrlSecurityError('Local or internal hostnames are not permitted.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new UrlSecurityError('Private or reserved IP addresses are not permitted.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve host "${host}".`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new UrlSecurityError(`Host "${host}" resolves to a non-public address and cannot be fetched.`);
    }
  }

  return parsed;
}

async function readBoundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    return response.text();
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Remote response exceeded the 6 MB safety limit.');
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function safeFetch(
  rawUrl: string,
  options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; contentType: string; finalUrl: string; text: string }> {
  let currentUrl = rawUrl;
  let method = options.method || 'GET';
  let body = options.body;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(safeUrl.toString(), {
        method,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,text/csv,application/json,*/*;q=0.8',
          ...(options.headers || {}),
        },
        body: method === 'POST' ? body : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirect response (${res.status}) missing Location header.`);
        }
        currentUrl = new URL(location, safeUrl).toString();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      const text = await readBoundedText(res);
      return {
        status: res.status,
        contentType: (res.headers.get('content-type') || '').toLowerCase(),
        finalUrl: safeUrl.toString(),
        text,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Too many redirects while fetching ETF source.');
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#8217;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function extractPageTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return undefined;
  return decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim().slice(0, 120);
}

function extractAsOfDateFromHtml(html: string): string | null {
  const patterns = [
    /etf-holdings__as-of[^>]*>([^<]*(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})[^<]*)</i,
    /holdings[^<]{0,80}as\s+of[:\s]*(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})/i,
    /class=["'][^"']*holdings[^"']*as[-_]?of[^"']*["'][^>]*>([^<]*(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})[^<]*)</i,
    /as_of_date[^>]*>([^<]*\d{1,2}\/\d{1,2}\/\d{2,4}[^<]*)</i,
    /as\s+of[:\s]*(\d{1,2}\/\d{1,2}\/\d{2,4})/i,
    /as\s+of[:\s]*(\d{4}-\d{2}-\d{2})/i,
    /as\s+of[:\s]*([A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})/i,
  ];
  for (const pat of patterns) {
    const match = html.match(pat);
    if (match?.[1]) {
      return normalizeDateToIso(match[1]);
    }
  }
  return null;
}

function extractNetAssetsFromHtml(html: string): number | undefined {
  const m = html.match(
    /(?:Fund\s+Net\s+Assets|Total\s+Net\s+Assets|Net\s+Assets)\s*<\/t[dh]>\s*<t[dh][^>]*>([\s\S]{0,80}?)<\/t[dh]>/i
  );
  if (!m?.[1]) return undefined;
  const cleaned = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, '');
  const val = parseFinancialNumber(cleaned);
  return val !== null && val > 0 ? val : undefined;
}

function parseNavStarJson(jsonData: unknown): {
  holdings: Holding[];
  asOfDate: string | null;
  fundName?: string;
  netAssets?: number | null;
} {
  if (!jsonData || typeof jsonData !== 'object') {
    return { holdings: [], asOfDate: null };
  }
  const obj = jsonData as Record<string, unknown>;
  const rawList = Array.isArray(obj.holdings)
    ? obj.holdings
    : Array.isArray((obj.data as Record<string, unknown> | undefined)?.holdings)
      ? ((obj.data as Record<string, unknown>).holdings as unknown[])
      : [];

  let asOfDate: string | null = null;
  const extracted: Array<Omit<Holding, 'key'>> = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (!asOfDate && typeof rec.as_of_date === 'string' && rec.as_of_date) {
      asOfDate = normalizeDateToIso(rec.as_of_date);
    }
    const ticker = String(rec.security_ticker ?? rec.stock_ticker ?? rec.symbol ?? rec.ticker ?? '').trim();
    const name = String(rec.security_name ?? rec.name ?? rec.description ?? ticker).trim();
    const cusip = String(rec.security_id ?? rec.cusip ?? rec.isin ?? '').trim();
    const shares = parseFinancialNumber(rec.quantity ?? rec.shares ?? rec.shares_held);
    const marketValue = parseFinancialNumber(rec.market_value ?? rec.net_value ?? rec.value);
    const weight = parseFinancialNumber(rec.weight ?? rec.weighting);
    let price = parseFinancialNumber(rec.price);
    if (price === null && shares && marketValue !== null && shares !== 0) {
      price = Number((marketValue / shares).toFixed(4));
    }

    if (!ticker && !name) continue;
    extracted.push({
      ticker: ticker || cusip || name.slice(0, 16),
      name: name || ticker,
      cusip,
      shares,
      price,
      marketValue,
      weight,
      assetClass: typeof rec.asset_class === 'string' ? rec.asset_class : undefined,
    });
  }

  const fundObj = (obj.fund as Record<string, unknown> | undefined) || (obj.data as Record<string, unknown> | undefined);
  const fundName =
    typeof fundObj?.name === 'string'
      ? fundObj.name
      : typeof fundObj?.fund_name === 'string'
        ? fundObj.fund_name
        : undefined;
  const dataObj = obj.data as Record<string, unknown> | undefined;
  const netAssets = parseFinancialNumber(dataObj?.net_assets ?? fundObj?.net_assets);

  return {
    holdings: assignStableHoldingKeys(extracted),
    asOfDate,
    fundName,
    netAssets,
  };
}

function parseGenericJsonHoldings(jsonData: unknown): { holdings: Holding[]; asOfDate: string | null } {
  // First try NavStar shape
  const nav = parseNavStarJson(jsonData);
  if (nav.holdings.length > 0) {
    return { holdings: nav.holdings, asOfDate: nav.asOfDate };
  }

  const arr = Array.isArray(jsonData)
    ? jsonData
    : jsonData && typeof jsonData === 'object'
      ? Object.values(jsonData as Record<string, unknown>).find(
          (v) => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object'
        )
      : null;

  if (!Array.isArray(arr) || arr.length === 0) {
    return { holdings: [], asOfDate: null };
  }

  const extracted: Array<Omit<Holding, 'key'>> = [];
  let asOfDate: string | null = null;

  for (const row of arr) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(rec)) {
      lowerMap.set(k.toLowerCase().replace(/[^a-z0-9]/g, ''), v);
    }

    const pick = (...keys: string[]): unknown => {
      for (const k of keys) {
        const val = lowerMap.get(k);
        if (val !== undefined && val !== null && val !== '') return val;
      }
      return undefined;
    };

    const ticker = String(pick('securityticker', 'stockticker', 'ticker', 'symbol') ?? '').trim();
    const name = String(pick('securityname', 'name', 'description', 'securitydescription') ?? ticker).trim();
    const cusip = String(pick('cusip', 'securityid', 'securityidentifier', 'isin') ?? '').trim();
    const shares = parseFinancialNumber(pick('shares', 'sharesheld', 'quantity', 'qty', 'units'));
    const marketValue = parseFinancialNumber(pick('marketvalue', 'netvalue', 'value', 'notionalvalue'));
    const weight = parseFinancialNumber(pick('weight', 'weighting', 'weightings', 'percentofnetassets'));
    const price = parseFinancialNumber(pick('price', 'marketprice', 'closeprice'));
    if (!asOfDate) {
      const dt = pick('asofdate', 'date', 'tradedate', 'effectivedate');
      if (typeof dt === 'string') asOfDate = normalizeDateToIso(dt);
    }

    if (!ticker && !name) continue;
    if (shares === null && marketValue === null && weight === null) continue;

    extracted.push({
      ticker: ticker || cusip || name.slice(0, 16),
      name: name || ticker,
      cusip,
      shares,
      price,
      marketValue,
      weight,
    });
  }

  return { holdings: assignStableHoldingKeys(extracted), asOfDate };
}

function parseHtmlTablesForHoldings(html: string): { holdings: Holding[]; asOfDate: string | null } {
  const asOfDate = extractAsOfDateFromHtml(html);

  // 1. Standard HTML <table> elements
  const tableMatches = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)];
  for (const tm of tableMatches) {
    const tableHtml = tm[1];
    const rowMatches = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (rowMatches.length < 2) continue;

    const csvLines: string[] = [];
    for (const rm of rowMatches) {
      const cellMatches = [...rm[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)];
      if (cellMatches.length < 2) continue;
      const cells = cellMatches.map((cm) => {
        const clean = decodeHtmlEntities(cm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
        return `"${clean.replace(/"/g, '""')}"`;
      });
      csvLines.push(cells.join(','));
    }

    if (csvLines.length >= 2) {
      const parsed = parseHoldingsCsv(csvLines.join('\n'));
      if (parsed.holdings.length >= 2) {
        return { holdings: parsed.holdings, asOfDate: parsed.asOfDate || asOfDate };
      }
    }
  }

  // 2. Div-based holdings grids (e.g., REX Shares .t-row / .t-col)
  const divRowMatches = [...html.matchAll(/<div[^>]*class="[^"]*\bt-row\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?=<div[^>]*class="[^"]*\b(?:t-row|button-row)\b|<\/div>)/gi)];
  if (divRowMatches.length >= 2) {
    const csvLines: string[] = [];
    for (const rm of divRowMatches) {
      const cols = [...rm[1].matchAll(/<div[^>]*class="[^"]*\bt-col\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];
      if (cols.length < 3) continue;
      const cells = cols.map((c) => {
        const clean = decodeHtmlEntities(c[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
        return `"${clean.replace(/"/g, '""')}"`;
      });
      csvLines.push(cells.join(','));
    }
    if (csvLines.length >= 2) {
      const parsed = parseHoldingsCsv(csvLines.join('\n'));
      if (parsed.holdings.length >= 2) {
        return { holdings: parsed.holdings, asOfDate: parsed.asOfDate || asOfDate };
      }
    }
  }

  return { holdings: [], asOfDate };
}

function discoverCsvLinks(html: string, baseUrl: string, symbol: string): string[] {
  const candidates = new Set<string>();
  const urlPatterns = [
    /https?:\/\/[^"'\s<>)]+\.csv(?:\?[^"'\s<>)]*)?/gi,
    /(?:href|src|data-url|data-csv)=["']([^"']+\.csv(?:\?[^"']*)?)["']/gi,
  ];

  for (const pat of urlPatterns) {
    for (const match of html.matchAll(pat)) {
      const raw = decodeHtmlEntities(match[1] || match[0]);
      try {
        const resolved = new URL(raw, baseUrl).toString();
        candidates.add(resolved);
      } catch {
        // ignore invalid relative strings
      }
    }
  }

  const symLower = symbol.toLowerCase();
  return [...candidates].sort((a, b) => {
    const score = (u: string): number => {
      const l = u.toLowerCase();
      let s = 0;
      if (l.includes('holding')) s += 50;
      if (l.includes('position') || l.includes('portfolio')) s += 30;
      if (symLower && l.includes(symLower)) s += 25;
      if (l.includes('distribution') || l.includes('dividend') || l.includes('nav') || l.includes('performance')) {
        s -= 60;
      }
      return s;
    };
    return score(b) - score(a);
  });
}

async function extractHoldingsWithGeminiFallback(
  html: string,
  symbol: string,
  sourceUrl: string
): Promise<{ holdings: Holding[]; asOfDate: string | null; fundName?: string }> {
  if (!geminiClient) {
    return { holdings: [], asOfDate: null };
  }

  const cleanedText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 38000);

  if (cleanedText.length < 100) {
    return { holdings: [], asOfDate: null };
  }

  const interaction = await geminiClient.interactions.create({
    model: 'gemini-helium',
    store: false,
    system_instruction:
      'You are a financial data extraction parser. Extract ONLY verbatim ETF holdings rows present in the provided webpage text. Never fabricate or guess holdings that do not appear in the text. If no holdings table is present in the text, return an empty holdings array.',
    input: `ETF Symbol: ${symbol}\nSource URL: ${sourceUrl}\n\nWebpage text:\n${cleanedText}`,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          fundName: { type: 'string' },
          asOfDate: { type: 'string', description: 'YYYY-MM-DD if found, otherwise empty string' },
          holdings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ticker: { type: 'string' },
                name: { type: 'string' },
                cusip: { type: 'string' },
                shares: { type: 'number' },
                price: { type: 'number' },
                marketValue: { type: 'number' },
                weight: { type: 'number', description: 'Percentage value, e.g. 7.35 for 7.35%' },
              },
              required: ['ticker', 'name'],
            },
          },
        },
        required: ['holdings'],
      },
    },
  });

  const rawJson = interaction.output_text?.trim();
  if (!rawJson) return { holdings: [], asOfDate: null };

  const parsed = JSON.parse(rawJson) as {
    fundName?: string;
    asOfDate?: string;
    holdings?: Array<{
      ticker?: string;
      name?: string;
      cusip?: string;
      shares?: number;
      price?: number;
      marketValue?: number;
      weight?: number;
    }>;
  };

  const rows: Array<Omit<Holding, 'key'>> = (parsed.holdings || [])
    .filter((h) => h && (h.ticker || h.name))
    .map((h) => ({
      ticker: String(h.ticker || '').trim(),
      name: String(h.name || h.ticker || '').trim(),
      cusip: String(h.cusip || '').trim(),
      shares: typeof h.shares === 'number' && Number.isFinite(h.shares) ? h.shares : null,
      price: typeof h.price === 'number' && Number.isFinite(h.price) ? h.price : null,
      marketValue: typeof h.marketValue === 'number' && Number.isFinite(h.marketValue) ? h.marketValue : null,
      weight: typeof h.weight === 'number' && Number.isFinite(h.weight) ? h.weight : null,
    }));

  return {
    holdings: assignStableHoldingKeys(rows),
    asOfDate: parsed.asOfDate ? normalizeDateToIso(parsed.asOfDate) : null,
    fundName: parsed.fundName || undefined,
  };
}

function decodeDevalue(data: unknown[], idx = 0, seen = new Map<number, unknown>()): unknown {
  if (typeof idx !== 'number' || idx < 0 || idx >= data.length) return idx;
  if (seen.has(idx)) return seen.get(idx);
  const raw = data[idx];
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) {
    const out: unknown[] = [];
    seen.set(idx, out);
    for (const item of raw) {
      out.push(typeof item === 'number' ? decodeDevalue(data, item, seen) : item);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(idx, out);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k] = typeof v === 'number' ? decodeDevalue(data, v, seen) : v;
  }
  return out;
}

function parseAbbreviatedNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || /^(-|--|n\/a|na|null|none)$/i.test(trimmed)) return null;

  let neg = false;
  let cleaned = trimmed;
  if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
    neg = true;
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith('-')) {
    neg = true;
    cleaned = cleaned.slice(1).trim();
  }
  cleaned = cleaned.replace(/[$,%\s,]/g, '');

  const suffixMatch = cleaned.match(/^(\d+(?:\.\d+)?)([KMBT])$/i);
  if (suffixMatch) {
    const base = Number(suffixMatch[1]);
    if (!Number.isFinite(base)) return null;
    const multMap: Record<string, number> = {
      K: 1e3,
      M: 1e6,
      B: 1e9,
      T: 1e12,
    };
    const mult = multMap[suffixMatch[2].toUpperCase()] || 1;
    return (neg ? -1 : 1) * Number((base * mult).toFixed(4));
  }

  return parseFinancialNumber(trimmed);
}

async function fetchFromStockAnalysis(
  symbol: string,
  mode: 'fallback' | 'history' = 'fallback'
): Promise<FetchEtfResponse | null> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const slug = cleanSymbol.toLowerCase();
  const pageUrl = `https://stockanalysis.com/etf/${encodeURIComponent(slug)}/holdings/`;
  const dataUrl = `https://stockanalysis.com/etf/${encodeURIComponent(slug)}/holdings/__data.json`;

  // Primary: structured SvelteKit __data.json endpoint (includes fund name, AUM, exact as-of date, shares & weights)
  try {
    const res = await safeFetch(dataUrl, {
      headers: { Accept: 'application/json,text/plain,*/*' },
    });
    if (res.status >= 200 && res.status < 300) {
      const json = JSON.parse(res.text) as { nodes?: Array<{ data?: unknown[] }> };
      const nodes = Array.isArray(json.nodes) ? json.nodes : [];

      let fundName: string | undefined;
      let asOfDate: string | null = null;
      let netAssets: number | null = null;
      let totalReportedHoldings: number | undefined;
      let columns: string[] = [];
      let rows: unknown[][] = [];

      for (const node of nodes) {
        if (!Array.isArray(node?.data) || node.data.length === 0) continue;
        const decoded = decodeDevalue(node.data, 0) as Record<string, unknown> | null;
        if (!decoded || typeof decoded !== 'object') continue;

        const info = decoded.info as Record<string, unknown> | undefined;
        if (info && typeof info.name === 'string' && info.name.trim()) {
          fundName = info.name.trim();
        }
        if (typeof decoded.date === 'string' && decoded.date.trim()) {
          asOfDate = normalizeDateToIso(decoded.date.trim());
        }
        const rawCount = parseFinancialNumber(decoded.count);
        if (rawCount !== null && rawCount > 0) {
          totalReportedHoldings = Math.round(rawCount);
        }
        const infoTable = decoded.infoTable as Record<string, unknown> | undefined;
        if (infoTable) {
          if (infoTable.aum !== undefined) {
            const parsedAum = parseFinancialNumber(infoTable.aum);
            if (parsedAum !== null) netAssets = parsedAum;
          }
          if (infoTable.count !== undefined && !totalReportedHoldings) {
            const parsedCount = parseFinancialNumber(infoTable.count);
            if (parsedCount !== null && parsedCount > 0) {
              totalReportedHoldings = Math.round(parsedCount);
            }
          }
        }
        const holdingsTable = decoded.holdingsTable as Record<string, unknown> | undefined;
        const tableData = holdingsTable?.data as Record<string, unknown> | undefined;
        if (Array.isArray(tableData?.columns) && Array.isArray(tableData?.rows)) {
          columns = tableData.columns.map((c) => String(c));
          rows = tableData.rows as unknown[][];
        }
      }

      if (rows.length > 0 && columns.length > 0) {
        const idxSym = columns.indexOf('s');
        const idxName = columns.indexOf('n');
        const idxWeight = columns.indexOf('holdingWeight');
        const idxShares = columns.indexOf('holdingShares');
        const idxPrice = columns.indexOf('price');

        const extracted: Array<Omit<Holding, 'key'>> = [];
        for (const r of rows) {
          if (!Array.isArray(r)) continue;
          const rawSym = idxSym >= 0 ? String(r[idxSym] ?? '').trim() : '';
          const cleanSym = rawSym
            .replace(/^(\$|=|@MUTF-|@[A-Z]+-)/i, '')
            .replace(/^n\/a$/i, '')
            .trim();
          const name = idxName >= 0 ? decodeHtmlEntities(String(r[idxName] ?? '')).trim() : cleanSym;
          const weight = idxWeight >= 0 ? parseFinancialNumber(r[idxWeight]) : null;
          const shares = idxShares >= 0 ? parseFinancialNumber(r[idxShares]) : null;
          const price = idxPrice >= 0 ? parseFinancialNumber(r[idxPrice]) : null;

          let marketValue: number | null = null;
          if (shares !== null && price !== null && shares !== 0 && price > 0) {
            marketValue = Number((shares * price).toFixed(2));
          } else if (netAssets !== null && weight !== null) {
            marketValue = Number(((netAssets * weight) / 100).toFixed(2));
          }

          if (!cleanSym && !name) continue;
          if (weight === null && shares === null && marketValue === null) continue;

          extracted.push({
            ticker: cleanSym || name.slice(0, 18),
            name: name || cleanSym,
            cusip: '',
            shares,
            price,
            marketValue,
            weight,
          });
        }

        if (extracted.length > 0) {
          const isPartial =
            totalReportedHoldings !== undefined && extracted.length < totalReportedHoldings;
          const labelBase = isPartial
            ? `StockAnalysis (Top ${extracted.length} of ${totalReportedHoldings})`
            : 'StockAnalysis';
          return {
            symbol: cleanSymbol,
            fundName,
            asOfDate: asOfDate || normalizeDateToIso(),
            sourceType: 'third_party',
            sourceUrl: pageUrl,
            resolvedDataUrl: pageUrl,
            parserUsed: mode === 'fallback' ? `${labelBase} · Fallback` : labelBase,
            fallbackUsed: mode === 'fallback',
            isPartialTopHoldings: isPartial,
            totalReportedHoldings,
            netAssets,
            holdings: assignStableHoldingKeys(extracted),
          };
        }
      }
    }
  } catch {
    // Fall back to HTML page parsing below
  }

  // Secondary: StockAnalysis HTML holdings table
  try {
    const htmlRes = await safeFetch(pageUrl);
    if (htmlRes.status >= 200 && htmlRes.status < 300) {
      const parsed = parseHtmlTablesForHoldings(htmlRes.text);
      if (parsed.holdings.length > 0) {
        return {
          symbol: cleanSymbol,
          fundName: extractPageTitle(htmlRes.text),
          asOfDate: parsed.asOfDate || extractAsOfDateFromHtml(htmlRes.text) || normalizeDateToIso(),
          sourceType: 'third_party',
          sourceUrl: pageUrl,
          resolvedDataUrl: htmlRes.finalUrl,
          parserUsed: mode === 'fallback' ? 'StockAnalysis HTML · Fallback' : 'StockAnalysis HTML',
          fallbackUsed: mode === 'fallback',
          holdings: parsed.holdings,
        };
      }
    }
  } catch {
    // try next provider
  }

  return null;
}

async function fetchFromSchwabResearch(symbol: string): Promise<FetchEtfResponse | null> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const schwabUrl = `https://www.schwab.wallst.com/schwab/Prospect/research/etfs/schwabETF/index.asp?type=holdings&symbol=${encodeURIComponent(cleanSymbol)}`;

  try {
    const res = await safeFetch(schwabUrl);
    if (res.status < 200 || res.status >= 300) return null;

    const html = res.text;
    const asOfDateMatch =
      html.match(/as\s+of\s+(\d{1,2}\/\d{1,2}\/\d{2,4}|[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})/i) ||
      html.match(/(\d{1,2}\/\d{1,2}\/20\d{2})/);
    const asOfDate = asOfDateMatch?.[1] ? normalizeDateToIso(asOfDateMatch[1]) : normalizeDateToIso();

    const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)];
    let bestRows: string[][] = [];
    for (const t of tables) {
      const rows = [...t[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
        .map((m) =>
          [...m[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map((c) =>
            decodeHtmlEntities(c[1].replace(/<[^>]+>/g, ' '))
              .replace(/\s+/g, ' ')
              .trim()
          )
        )
        .filter((r) => r.length >= 3);

      const headerLine = (rows[0] || []).join(' ').toLowerCase();
      if (
        rows.length > bestRows.length &&
        (headerLine.includes('portfolio weight') ||
          headerLine.includes('shares held') ||
          rows.some((r) => r.some((c) => /\d+\.\d+%/.test(c))))
      ) {
        bestRows = rows;
      }
    }

    if (bestRows.length < 2) return null;

    const header = bestRows[0].map((h) => h.toLowerCase());
    const idxSym = header.findIndex((h) => h.includes('symbol') || h.includes('ticker'));
    const idxName = header.findIndex((h) => h.includes('description') || h.includes('name'));
    const idxWeight = header.findIndex((h) => h.includes('weight') || h.includes('%'));
    const idxShares = header.findIndex((h) => h.includes('share') || h.includes('qty'));
    const idxVal = header.findIndex((h) => h.includes('market value') || h.includes('value'));

    const extracted: Array<Omit<Holding, 'key'>> = [];
    for (const row of bestRows.slice(1)) {
      const rawSym = (idxSym >= 0 ? row[idxSym] : row[0] || '').trim();
      const sym = /^(--|-|n\/a)$/i.test(rawSym) ? '' : rawSym;
      const name = (idxName >= 0 ? row[idxName] : row[1] || '').trim();
      const weight = parseAbbreviatedNumber(idxWeight >= 0 ? row[idxWeight] : row[2]);
      const shares = parseAbbreviatedNumber(idxShares >= 0 ? row[idxShares] : row[3]);
      const marketValue = parseAbbreviatedNumber(idxVal >= 0 ? row[idxVal] : row[4]);
      const price =
        shares && marketValue !== null && shares !== 0
          ? Number((marketValue / shares).toFixed(4))
          : null;

      if (!sym && !name) continue;
      if (weight === null && shares === null && marketValue === null) continue;

      extracted.push({
        ticker: sym || name.slice(0, 18),
        name: name || sym,
        cusip: '',
        shares,
        price,
        marketValue,
        weight,
      });
    }

    if (extracted.length === 0) return null;

    return {
      symbol: cleanSymbol,
      asOfDate,
      sourceUrl: schwabUrl,
      resolvedDataUrl: res.finalUrl,
      parserUsed: 'Charles Schwab ETF Research (Fallback)',
      fallbackUsed: true,
      holdings: assignStableHoldingKeys(extracted),
    };
  } catch {
    return null;
  }
}

async function fetchFromFallbackWebsites(
  symbol: string,
  officialError?: string,
  fundNameHint?: string
): Promise<FetchEtfResponse | null> {
  // Fallback 1: StockAnalysis (structured JSON + HTML table)
  const sa = await fetchFromStockAnalysis(symbol);
  if (sa && sa.holdings.length > 0) {
    return {
      ...sa,
      fallbackUsed: true,
      officialError,
    };
  }

  // Fallback 2: Charles Schwab ETF Research holdings table
  const schwab = await fetchFromSchwabResearch(symbol);
  if (schwab && schwab.holdings.length > 0) {
    return {
      ...schwab,
      fallbackUsed: true,
      officialError,
    };
  }

  // Fallback 3: Latest SEC EDGAR Form N-PORT regulatory filing
  try {
    const sec = await fetchSecHistoricalHoldings(symbol, fundNameHint, 1);
    if (sec.snapshots.length > 0) {
      const latest = sec.snapshots[0];
      return {
        ...latest,
        parserUsed: 'SEC EDGAR Form N-PORT (Fallback)',
        fallbackUsed: true,
        officialError,
      };
    }
  } catch {
    // all fallbacks exhausted
  }

  return null;
}

interface GsHoldingRecord {
  coupon?: string | null;
  cusip?: string | null;
  date?: string | null;
  holding?: string | null;
  isin?: string | null;
  marketValue?: string | number | null;
  maturityDate?: string | null;
  numberOfShares?: string | number | null;
  portfolio?: string | number | null;
  securityIdentifier?: string | null;
  sedol?: string | null;
  ticker?: string | null;
}

const GS_ALL_HOLDINGS_QUERY = `
  query FundsDetail($fundDetailRequest: FundDetailRequest) {
    fundsDetail(fundDetailRequest: $fundDetailRequest) {
      pvNumber
      ticker
      fundName
      cusip
      isin
      allHoldings {
        asAtDate
        holdings {
          coupon
          cusip
          date
          holding
          isin
          marketValue
          maturityDate
          numberOfShares
          portfolio
          securityIdentifier
          sedol
          ticker
        }
      }
    }
  }
`;

function parseGoldmanSachsFundParams(
  rawUrl: string
): { pvNumber: string; shareClassId: string; country: string; language: string; audience: string } | null {
  try {
    const parsed = new URL(rawUrl);
    if (!/(^|\.)am\.gs\.com$/i.test(parsed.hostname)) {
      return null;
    }
    const detailMatch = parsed.pathname.match(
      /^\/([a-z]{2})-([a-z]{2})\/([^/]+)\/funds\/detail\/(PV\d+)\/([A-Z0-9]+)(?:\/|$)/i
    );
    if (!detailMatch) {
      return null;
    }
    return {
      language: detailMatch[1].toLowerCase(),
      country: detailMatch[2].toLowerCase(),
      audience: detailMatch[3].toLowerCase(),
      pvNumber: detailMatch[4].toUpperCase(),
      shareClassId: detailMatch[5].toUpperCase(),
    };
  } catch {
    return null;
  }
}

const DEFAULT_GPIX_GS_URL =
  'https://am.gs.com/en-us/individual/funds/detail/PV105258/38149W622/goldman-sachs-s-p-500-premium-income-etf#allocation';

async function fetchGoldmanSachsRawAllHoldings(url: string): Promise<{
  fundName?: string;
  asAtDate: string;
  holdings: GsHoldingRecord[];
} | null> {
  const gsParams = parseGoldmanSachsFundParams(url);
  if (!gsParams) {
    return null;
  }

  const endpoint = 'https://am.gs.com/services/funds';
  const apiRes = await safeFetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://am.gs.com',
      Referer: url,
      'Accept-Language': 'en-US,en;q=0.9',
    },
    body: JSON.stringify({
      query: GS_ALL_HOLDINGS_QUERY,
      variables: {
        fundDetailRequest: {
          pvNumber: gsParams.pvNumber,
          shareClassId: gsParams.shareClassId,
          country: gsParams.country,
          language: gsParams.language,
          audience: gsParams.audience,
        },
      },
    }),
  });

  if (apiRes.status < 200 || apiRes.status >= 300) {
    return null;
  }

  const json = JSON.parse(apiRes.text) as {
    data?: {
      fundsDetail?: {
        fundName?: string | null;
        allHoldings?: {
          asAtDate?: string | null;
          holdings?: GsHoldingRecord[] | null;
        } | null;
      } | null;
    };
  };

  const detail = json?.data?.fundsDetail;
  const rawHoldings = detail?.allHoldings?.holdings;
  if (!Array.isArray(rawHoldings) || rawHoldings.length === 0) {
    return null;
  }

  const rawDate =
    detail?.allHoldings?.asAtDate ||
    rawHoldings.find((r) => typeof r.date === 'string' && r.date.trim())?.date ||
    '';

  return {
    fundName: detail?.fundName?.trim() || undefined,
    asAtDate: normalizeDateToIso(rawDate || undefined),
    holdings: rawHoldings,
  };
}

async function fetchFromGoldmanSachsAllHoldings(
  cleanSymbol: string,
  url: string
): Promise<FetchEtfResponse | null> {
  const raw = await fetchGoldmanSachsRawAllHoldings(url);
  if (!raw || raw.holdings.length === 0) {
    return null;
  }
  const rawHoldings = raw.holdings;
  const detail = { fundName: raw.fundName, allHoldings: { asAtDate: raw.asAtDate } };

  const extracted: Array<Omit<Holding, 'key'>> = [];
  let sumMarketValue = 0;
  let hasMarketValue = false;

  for (const row of rawHoldings) {
    const rawTicker = typeof row.ticker === 'string' ? row.ticker.trim() : '';
    const rawName = typeof row.holding === 'string' ? row.holding.trim() : '';
    const rawCusip = typeof row.cusip === 'string' ? row.cusip.trim() : '';
    const rawIsin = typeof row.isin === 'string' ? row.isin.trim() : '';
    const rawSedol = typeof row.sedol === 'string' ? row.sedol.trim() : '';
    const rawSecId = typeof row.securityIdentifier === 'string' ? row.securityIdentifier.trim() : '';

    if (!rawTicker && !rawName && !rawCusip && !rawIsin) {
      continue;
    }

    const shares = parseFinancialNumber(row.numberOfShares ?? null);
    const marketValue = parseFinancialNumber(row.marketValue ?? null);
    const weight = parseFinancialNumber(row.portfolio ?? null);

    let price: number | null = null;
    if (shares !== null && shares !== 0 && marketValue !== null) {
      const derived = marketValue / shares;
      if (Number.isFinite(derived) && derived > 0) {
        price = Number(derived.toFixed(4));
      }
    }

    if (marketValue !== null && Number.isFinite(marketValue)) {
      sumMarketValue += marketValue;
      hasMarketValue = true;
    }

    const cusip = rawCusip || rawIsin || rawSecId || rawSedol || '';
    const ticker = rawTicker || cusip || rawName.slice(0, 16).toUpperCase();

    extracted.push({
      ticker,
      name: rawName || ticker,
      cusip,
      shares,
      price,
      marketValue,
      weight,
    });
  }

  if (extracted.length === 0) {
    return null;
  }

  return {
    symbol: cleanSymbol,
    fundName: detail?.fundName?.trim() || undefined,
    asOfDate: detail.allHoldings.asAtDate,
    sourceUrl: url,
    resolvedDataUrl: 'https://am.gs.com/services/funds',
    parserUsed: 'Goldman Sachs All Holdings API',
    netAssets: hasMarketValue ? Number(sumMarketValue.toFixed(2)) : undefined,
    holdings: assignStableHoldingKeys(extracted),
  };
}

async function fetchOfficialIssuerHoldings(
  cleanSymbol: string,
  url: string,
  csvUrl?: string
): Promise<FetchEtfResponse> {
  // Layer 1: Explicit direct CSV URL or direct CSV/JSON URL
  if (csvUrl && csvUrl.trim()) {
    const direct = await safeFetch(csvUrl.trim());
    if (direct.status >= 200 && direct.status < 300) {
      if (direct.contentType.includes('json') || direct.text.trim().startsWith('{') || direct.text.trim().startsWith('[')) {
        const parsed = parseGenericJsonHoldings(JSON.parse(direct.text));
        if (parsed.holdings.length > 0) {
          return {
            symbol: cleanSymbol,
            asOfDate: parsed.asOfDate || normalizeDateToIso(),
            sourceUrl: url || csvUrl.trim(),
            resolvedDataUrl: direct.finalUrl,
            parserUsed: 'Direct JSON Feed',
            holdings: parsed.holdings,
          };
        }
      } else {
        const parsed = parseHoldingsCsv(direct.text);
        if (parsed.holdings.length > 0) {
          return {
            symbol: cleanSymbol,
            asOfDate: parsed.asOfDate || normalizeDateToIso(),
            sourceUrl: url || csvUrl.trim(),
            resolvedDataUrl: direct.finalUrl,
            parserUsed: 'Direct CSV Feed',
            netAssets: parsed.netAssets,
            holdings: parsed.holdings,
          };
        }
      }
    }
  }

  if (!url) {
    throw new Error('No official issuer URL configured.');
  }

  // Layer 1B: Goldman Sachs Asset Management "All Holdings" GraphQL API (am.gs.com)
  if (parseGoldmanSachsFundParams(url)) {
    try {
      const gsResult = await fetchFromGoldmanSachsAllHoldings(cleanSymbol, url);
      if (gsResult && gsResult.holdings.length > 0) {
        return gsResult;
      }
    } catch (err) {
      if (err instanceof UrlSecurityError) {
        throw err;
      }
      // fall through to generic page discovery
    }
  }

  // Fetch primary ETF URL
  const pageRes = await safeFetch(url);
  if (pageRes.status < 200 || pageRes.status >= 300) {
    throw new Error(`Issuer website returned HTTP ${pageRes.status}`);
  }

  // Check if primary URL itself is CSV or JSON
  if (pageRes.contentType.includes('csv') || /\.csv(\?|$)/i.test(pageRes.finalUrl)) {
    const parsed = parseHoldingsCsv(pageRes.text);
    if (parsed.holdings.length > 0) {
      return {
        symbol: cleanSymbol,
        asOfDate: parsed.asOfDate || normalizeDateToIso(),
        sourceUrl: url,
        resolvedDataUrl: pageRes.finalUrl,
        parserUsed: 'Direct CSV',
        netAssets: parsed.netAssets,
        holdings: parsed.holdings,
      };
    }
  }

  if (pageRes.contentType.includes('json')) {
    const parsed = parseGenericJsonHoldings(JSON.parse(pageRes.text));
    if (parsed.holdings.length > 0) {
      return {
        symbol: cleanSymbol,
        asOfDate: parsed.asOfDate || normalizeDateToIso(),
        sourceUrl: url,
        resolvedDataUrl: pageRes.finalUrl,
        parserUsed: 'Direct JSON API',
        holdings: parsed.holdings,
      };
    }
  }

  const html = pageRes.text;
  const pageTitle = extractPageTitle(html);
  const pageAsOfDate = extractAsOfDateFromHtml(html);

  // Layer 2A: NavStar Embed API discovery (TMGN / TappAlpha / NavStar ETFs)
  const navApiMatch = html.match(/data-navstar-api=["']([^"']+)["']/i);
  if (navApiMatch?.[1]) {
    const navTickerMatch = html.match(/data-navstar-ticker=["']([^"']+)["']/i);
    const navTicker = (navTickerMatch?.[1] || cleanSymbol).trim().toUpperCase();
    const navEndpoint = `${decodeHtmlEntities(navApiMatch[1])}?ticker=${encodeURIComponent(navTicker)}&view=all`;
    try {
      const apiRes = await safeFetch(navEndpoint);
      if (apiRes.status >= 200 && apiRes.status < 300) {
        const parsed = parseNavStarJson(JSON.parse(apiRes.text));
        if (parsed.holdings.length > 0) {
          return {
            symbol: cleanSymbol,
            fundName: parsed.fundName || pageTitle,
            asOfDate: parsed.asOfDate || pageAsOfDate || normalizeDateToIso(),
            sourceUrl: url,
            resolvedDataUrl: apiRes.finalUrl,
            parserUsed: 'NavStar Public Fund API',
            netAssets: parsed.netAssets,
            holdings: parsed.holdings,
          };
        }
      }
    } catch {
      // fall through to next discovery layer
    }
  }

  // Layer 2B: POST CSV download form discovery (FEPI / REX Shares ETFs)
  const postCsvFormMatch = html.match(
    /<form\b[^>]*method=["']post["'][^>]*>([\s\S]{0,2500}?name=["']CSV["'][\s\S]{0,1500}?)<\/form>/i
  );
  if (postCsvFormMatch) {
    const formInner = postCsvFormMatch[1];
    const hiddenSymbolMatch = formInner.match(/name=["']symbol["'][^>]*value=["']([^"']+)["']/i);
    const submitValueMatch = formInner.match(/name=["']CSV["'][^>]*value=["']([^"']+)["']/i);
    const formSymbol = hiddenSymbolMatch?.[1] || cleanSymbol;
    const csvBtnVal = submitValueMatch?.[1] || 'Download CSV';
    const formActionMatch = postCsvFormMatch[0].match(/action=["']([^"']+)["']/i);
    const postUrl = formActionMatch?.[1] ? new URL(formActionMatch[1], pageRes.finalUrl).toString() : pageRes.finalUrl;

    try {
      const postBody = new URLSearchParams({ CSV: csvBtnVal, symbol: formSymbol }).toString();
      const csvRes = await safeFetch(postUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: postBody,
      });
      if (csvRes.status >= 200 && csvRes.status < 300) {
        const parsed = parseHoldingsCsv(csvRes.text);
        if (parsed.holdings.length > 0) {
          return {
            symbol: cleanSymbol,
            fundName: pageTitle,
            asOfDate: parsed.asOfDate || pageAsOfDate || normalizeDateToIso(),
            sourceUrl: url,
            resolvedDataUrl: postUrl,
            parserUsed: 'Issuer POST CSV Download',
            netAssets: parsed.netAssets,
            holdings: parsed.holdings,
          };
        }
      }
    } catch {
      // fall through
    }
  }

  // Layer 2C: Discovered CSV links in HTML (WRTH / IQQI / TidalFG / general issuers)
  const csvLinks = discoverCsvLinks(html, pageRes.finalUrl, cleanSymbol);
  for (const csvLink of csvLinks.slice(0, 5)) {
    if (/distribution|dividend/i.test(csvLink) && !/holding/i.test(csvLink)) {
      continue;
    }
    try {
      const csvRes = await safeFetch(csvLink);
      if (csvRes.status >= 200 && csvRes.status < 300) {
        const parsed = parseHoldingsCsv(csvRes.text);
        if (parsed.holdings.length > 0) {
          return {
            symbol: cleanSymbol,
            fundName: pageTitle,
            asOfDate: parsed.asOfDate || pageAsOfDate || normalizeDateToIso(),
            sourceUrl: url,
            resolvedDataUrl: csvRes.finalUrl,
            parserUsed: 'Auto-Discovered Holdings CSV',
            netAssets: parsed.netAssets,
            holdings: parsed.holdings,
          };
        }
      }
    } catch {
      // try next discovered CSV link
    }
  }

  // Layer 2D: Embedded HTML table / div-table extraction
  const htmlTableParsed = parseHtmlTablesForHoldings(html);
  if (htmlTableParsed.holdings.length > 0) {
    const netAssets = extractNetAssetsFromHtml(html);
    return {
      symbol: cleanSymbol,
      fundName: pageTitle,
      asOfDate: htmlTableParsed.asOfDate || pageAsOfDate || normalizeDateToIso(),
      sourceUrl: url,
      resolvedDataUrl: pageRes.finalUrl,
      parserUsed: 'HTML Holdings Table',
      netAssets,
      holdings: htmlTableParsed.holdings,
    };
  }

  // Layer 3: Gemini structured extraction fallback for custom HTML layouts
  if (geminiClient) {
    const aiParsed = await extractHoldingsWithGeminiFallback(html, cleanSymbol, pageRes.finalUrl);
    if (aiParsed.holdings.length > 0) {
      return {
        symbol: cleanSymbol,
        fundName: aiParsed.fundName || pageTitle,
        asOfDate: aiParsed.asOfDate || pageAsOfDate || normalizeDateToIso(),
        sourceUrl: url,
        resolvedDataUrl: pageRes.finalUrl,
        parserUsed: 'Structured Webpage Extractor',
        holdings: aiParsed.holdings,
      };
    }
  }

  throw new Error('No holdings table, CSV, or API detected on official issuer page');
}

const GOLDMAN_ONLY_SYMBOLS = new Set(['GPIX']);

async function fetchEtfHoldings(
  symbol: string,
  url: string,
  csvUrl?: string,
  fundNameHint?: string
): Promise<FetchEtfResponse> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const isGoldmanOnly = GOLDMAN_ONLY_SYMBOLS.has(cleanSymbol);
  const configuredUrl = url.trim();
  // Goldman-only funds can only be parsed from the official am.gs.com GraphQL API.
  // If a stale/non-GS URL is stored in the browser cache, recover by using the
  // canonical Goldman Sachs fund page instead of failing the fetch.
  const trimmedUrl =
    isGoldmanOnly && (!configuredUrl || !parseGoldmanSachsFundParams(configuredUrl))
      ? DEFAULT_GPIX_GS_URL
      : configuredUrl;
  const trimmedCsvUrl = csvUrl?.trim() || '';

  let officialError: string | undefined;

  // Attempt official issuer site first when a URL or direct CSV URL is provided.
  // SSRF / UrlSecurityError throws immediately; unreachable or empty issuer pages cascade to fallback sites
  // unless the symbol is pinned to its official Goldman Sachs All Holdings source.
  if (trimmedUrl || trimmedCsvUrl) {
    try {
      if (trimmedUrl) {
        await assertSafePublicUrl(trimmedUrl);
      }
      if (trimmedCsvUrl) {
        await assertSafePublicUrl(trimmedCsvUrl);
      }
      return await fetchOfficialIssuerHoldings(cleanSymbol, trimmedUrl, trimmedCsvUrl || undefined);
    } catch (err) {
      if (err instanceof UrlSecurityError) {
        throw err;
      }
      officialError = err instanceof Error ? err.message : 'Official issuer site had no holdings data';
    }
  }

  if (isGoldmanOnly) {
    throw new Error(
      `Failed to fetch official Goldman Sachs All Holdings for ${cleanSymbol}${officialError ? ` (${officialError})` : ''}. Third-party fallbacks (such as StockAnalysis) are disabled for ${cleanSymbol}.`
    );
  }

  // Automatic fallback to public third-party financial sites & SEC EDGAR
  const fallbackResult = await fetchFromFallbackWebsites(cleanSymbol, officialError, fundNameHint);
  if (fallbackResult) {
    return fallbackResult;
  }

  throw new Error(
    officialError
      ? `Official site returned no holdings (${officialError}), and no fallback holdings were found on StockAnalysis, Charles Schwab Research, or SEC EDGAR for ${cleanSymbol}. You can supply a direct CSV URL or import a CSV file.`
      : `No live holdings were found on StockAnalysis, Charles Schwab Research, or SEC EDGAR for ${cleanSymbol}. You can supply an official issuer URL or import a CSV file.`
  );
}

const SEC_HEADERS = {
  'User-Agent': 'HoldingsLedger/1.0 (etf-holdings-research@holdingsledger.app)',
  Accept: 'application/json, application/xml, text/xml',
};

interface SecFundLookupEntry {
  cik: string;
  seriesId: string;
  classId: string;
}

let secMfCache: { fetchedAt: number; bySymbol: Map<string, SecFundLookupEntry> } | null = null;
const SEC_MF_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

async function lookupSecFundBySymbol(symbol: string): Promise<SecFundLookupEntry | null> {
  const clean = symbol.trim().toUpperCase();
  if (!secMfCache || Date.now() - secMfCache.fetchedAt > SEC_MF_CACHE_TTL_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch('https://www.sec.gov/files/company_tickers_mf.json', {
        headers: SEC_HEADERS,
        signal: controller.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<[number | string, string, string, string]> };
        const map = new Map<string, SecFundLookupEntry>();
        for (const row of json.data || []) {
          const sym = String(row[3] || '').trim().toUpperCase();
          if (sym && !map.has(sym)) {
            map.set(sym, {
              cik: String(row[0]).replace(/^0+/, ''),
              seriesId: String(row[1] || '').trim(),
              classId: String(row[2] || '').trim(),
            });
          }
        }
        secMfCache = { fetchedAt: Date.now(), bySymbol: map };
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return secMfCache?.bySymbol.get(clean) || null;
}

interface EftsHit {
  _id: string;
  _source: {
    file_date?: string;
    period_ending?: string;
    ciks?: string[];
    adsh?: string;
  };
}

async function querySecEftsNport(query: string, recentDays = 450): Promise<EftsHit[]> {
  const enddt = new Date().toISOString().slice(0, 10);
  const startdt = new Date(Date.now() - recentDays * 86400000).toISOString().slice(0, 10);
  const dateParams =
    recentDays > 0 ? `&dateRange=custom&startdt=${startdt}&enddt=${enddt}` : '';
  const url = `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(query)}&forms=NPORT-P${dateParams}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: SEC_HEADERS, signal: controller.signal });
    if (!res.ok) return [];
    const json = (await res.json()) as { hits?: { hits?: EftsHit[] } };
    return json.hits?.hits || [];
  } finally {
    clearTimeout(timer);
  }
}

function extractDistinctiveNameTokens(fundName: string): string[] {
  const stopWords = new Set([
    'etf',
    'fund',
    'funds',
    'trust',
    'series',
    'shares',
    'income',
    'growth',
    'daily',
    'equity',
    'options',
    'option',
    'strategy',
    'covered',
    'call',
    'index',
    'active',
    'the',
    'and',
    'of',
    'for',
    'in',
    'a',
    'cboe',
  ]);

  const primaryPart = fundName.split(/[|–—-]/)[0] || fundName;
  const words = primaryPart
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !stopWords.has(w.toLowerCase()));

  return [...new Set(words)];
}

function buildNameSearchQueries(symbol: string, fundName?: string): string[] {
  const queries: string[] = [];
  if (fundName) {
    const tokens = extractDistinctiveNameTokens(fundName);
    if (tokens.length >= 2) {
      // Bare space-separated distinctive terms work best with SEC EFTS full-text search
      queries.push(tokens.slice(0, 3).join(' '));
      queries.push(tokens.slice(0, 2).join(' '));
    } else if (tokens.length === 1 && tokens[0].length >= 4) {
      queries.push(tokens[0]);
    }

    const primary = (fundName.split(/[|–—]/)[0] || fundName)
      .replace(/\bETF\b/gi, '')
      .replace(/\bFund\b/gi, '')
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (primary.length >= 4 && primary.toLowerCase() !== symbol.toLowerCase()) {
      queries.push(`"${primary}"`);
    }
  }
  return [...new Set(queries)];
}

function seriesNameMatchesFund(seriesName: string, symbol: string, fundName?: string): boolean {
  const snLower = seriesName.toLowerCase();
  if (snLower.includes(symbol.toLowerCase())) return true;
  if (!fundName) return false;

  const tokens = extractDistinctiveNameTokens(fundName).map((t) => t.toLowerCase());
  if (tokens.length === 0) return false;
  const matched = tokens.filter((t) => snLower.includes(t));
  return matched.length >= Math.min(2, tokens.length);
}

async function fetchSecHistoricalHoldings(
  symbol: string,
  fundName?: string,
  limit = 4
): Promise<FetchHistoryResponse> {
  const cleanSymbol = symbol.trim().toUpperCase();
  const safeLimit = Math.max(1, Math.min(6, Math.floor(limit)));

  const secEntry = await lookupSecFundBySymbol(cleanSymbol);
  let matchedBySeriesId = false;
  let rawHits: EftsHit[] = [];

  // Strategy 1: Exact SEC Series ID match (fastest & unambiguous for registered funds)
  if (secEntry?.seriesId) {
    rawHits = await querySecEftsNport(`"${secEntry.seriesId}"`);
    if (rawHits.length > 0) {
      matchedBySeriesId = true;
    }
  }

  // Strategy 2: Fund name search for newer funds not yet in company_tickers_mf.json
  if (rawHits.length === 0) {
    const nameQueries = buildNameSearchQueries(cleanSymbol, fundName);
    for (const q of nameQueries) {
      const hits = await querySecEftsNport(q);
      if (hits.length > 0) {
        rawHits = hits;
        break;
      }
    }
  }

  // Filter to primary_doc.xml filings and keep latest filing per reporting period
  const byPeriod = new Map<string, { cik: string; adsh: string; period: string; fileDate: string }>();
  for (const hit of rawHits) {
    if (!hit._id.endsWith(':primary_doc.xml')) continue;
    const adsh = hit._source.adsh;
    const rawCik = hit._source.ciks?.[0] || secEntry?.cik;
    const period = hit._source.period_ending;
    const fileDate = hit._source.file_date || '';
    if (!adsh || !rawCik || !period) continue;

    const cik = String(rawCik).replace(/^0+/, '');
    const existing = byPeriod.get(period);
    if (!existing || fileDate > existing.fileDate) {
      byPeriod.set(period, { cik, adsh, period, fileDate });
    }
  }

  const orderedPeriods = [...byPeriod.values()].sort((a, b) => b.period.localeCompare(a.period));
  const candidates = orderedPeriods.slice(0, safeLimit + 2);

  const snapshots: FetchEtfResponse[] = [];
  for (const cand of candidates) {
    if (snapshots.length >= safeLimit) break;
    const accNoDash = cand.adsh.replace(/-/g, '');
    const xmlUrl = `https://www.sec.gov/Archives/edgar/data/${cand.cik}/${accNoDash}/primary_doc.xml`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(xmlUrl, { headers: SEC_HEADERS, signal: controller.signal });
      if (!res.ok) continue;
      const xml = await readBoundedText(res);
      const parsed = parseNportXml(xml);

      if (parsed.holdings.length === 0) continue;
      if (matchedBySeriesId && secEntry?.seriesId && parsed.seriesId && parsed.seriesId !== secEntry.seriesId) {
        continue;
      }
      if (!matchedBySeriesId && !seriesNameMatchesFund(parsed.seriesName, cleanSymbol, fundName)) {
        continue;
      }

      snapshots.push({
        symbol: cleanSymbol,
        fundName: parsed.seriesName || fundName,
        asOfDate: parsed.repPdDate || normalizeDateToIso(cand.period),
        sourceUrl: xmlUrl,
        resolvedDataUrl: xmlUrl,
        parserUsed: 'SEC EDGAR Form N-PORT',
        netAssets: parsed.netAssets,
        holdings: parsed.holdings,
      });
    } catch {
      // skip individual failing filing and try next
    } finally {
      clearTimeout(timer);
    }
  }

  if (snapshots.length === 0) {
    return {
      symbol: cleanSymbol,
      snapshots: [],
      totalAvailableFilings: 0,
      note: `${cleanSymbol} does not have published SEC Form N-PORT filings yet (newly launched funds publish their first N-PORT 60 days after quarter-end). Future live fetches will accumulate automatically in your browser cache, or you can import an earlier CSV snapshot to compare right away.`,
    };
  }

  return {
    symbol: cleanSymbol,
    snapshots,
    totalAvailableFilings: orderedPeriods.length,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.post('/api/etf/fetch', async (req, res) => {
    try {
      const body = req.body as {
        symbol?: unknown;
        url?: unknown;
        csvUrl?: unknown;
        fundName?: unknown;
      };
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      const csvUrl = typeof body.csvUrl === 'string' ? body.csvUrl.trim() : undefined;
      const fundName =
        typeof body.fundName === 'string' ? body.fundName.trim().slice(0, 160) : undefined;

      if (!symbol || !/^[A-Z0-9._-]{1,16}$/.test(symbol)) {
        res.status(400).json({ error: 'Enter a valid ETF symbol (1–16 letters, numbers, or dots).' });
        return;
      }

      const result = await fetchEtfHoldings(symbol, url, csvUrl, fundName);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch ETF holdings.';
      const status = err instanceof UrlSecurityError ? 400 : 422;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/etf/history', async (req, res) => {
    try {
      const body = req.body as {
        symbol?: unknown;
        fundName?: unknown;
        limit?: unknown;
        currentAsOfDate?: unknown;
      };
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      const fundName = typeof body.fundName === 'string' ? body.fundName.trim().slice(0, 160) : undefined;
      const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 4;
      const currentAsOfDate =
        typeof body.currentAsOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.currentAsOfDate)
          ? body.currentAsOfDate
          : null;

      if (!symbol || !/^[A-Z0-9._-]{1,16}$/.test(symbol)) {
        res.status(400).json({ error: 'Enter a valid ETF symbol.' });
        return;
      }

      const isGoldmanOnly = GOLDMAN_ONLY_SYMBOLS.has(symbol);
      const [secResult, recentSnap] = await Promise.all([
        fetchSecHistoricalHoldings(symbol, fundName, limit),
        isGoldmanOnly
          ? fetchFromGoldmanSachsAllHoldings(symbol, DEFAULT_GPIX_GS_URL).catch(() => null)
          : fetchFromStockAnalysis(symbol, 'history').catch(() => null),
      ]);

      const combined: FetchEtfResponse[] = [];
      const seenDates = new Set<string>();

      // Include recent official (Goldman Sachs for GPIX) or StockAnalysis snapshot (other ETFs)
      // whenever it represents a different date than currentAsOfDate.
      if (
        recentSnap &&
        recentSnap.holdings.length > 0 &&
        (!currentAsOfDate || recentSnap.asOfDate !== currentAsOfDate)
      ) {
        combined.push({
          ...recentSnap,
          sourceType: isGoldmanOnly ? 'live' : 'third_party',
        });
        seenDates.add(recentSnap.asOfDate);
      }

      for (const secSnap of secResult.snapshots) {
        if (!seenDates.has(secSnap.asOfDate)) {
          combined.push({
            ...secSnap,
            sourceType: 'sec_nport',
          });
          seenDates.add(secSnap.asOfDate);
        }
      }

      combined.sort((a, b) => b.asOfDate.localeCompare(a.asOfDate));

      res.json({
        symbol,
        snapshots: combined,
        totalAvailableFilings: secResult.totalAvailableFilings + (recentSnap ? 1 : 0),
        note: combined.length === 0 ? secResult.note : undefined,
      } satisfies FetchHistoryResponse);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch historical holdings.';
      res.status(422).json({ error: message });
    }
  });

  app.get('/api/etf/export-xlsx', async (req, res) => {
    try {
      const symbol =
        typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const rawCsvUrl = typeof req.query.csvUrl === 'string' ? req.query.csvUrl.trim() : undefined;

      if (!symbol || !/^[A-Z0-9._-]{1,16}$/.test(symbol)) {
        res.status(400).json({ error: 'Provide a valid ETF symbol query parameter.' });
        return;
      }

      const targetUrl =
        rawUrl && parseGoldmanSachsFundParams(rawUrl)
          ? rawUrl
          : symbol === 'GPIX'
            ? DEFAULT_GPIX_GS_URL
            : rawUrl;
      let sheetTitle = symbol;
      let asOfDate = normalizeDateToIso();
      let sheetRows: AllHoldingsRowInput[] = [];

      if (targetUrl && parseGoldmanSachsFundParams(targetUrl)) {
        await assertSafePublicUrl(targetUrl);
        const gsRaw = await fetchGoldmanSachsRawAllHoldings(targetUrl);
        if (gsRaw && gsRaw.holdings.length > 0) {
          sheetTitle = gsRaw.fundName || symbol;
          asOfDate = gsRaw.asAtDate;
          sheetRows = gsRaw.holdings
            .filter((r) => r.ticker || r.holding || r.cusip || r.isin)
            .map((r) => {
              const shares = parseFinancialNumber(r.numberOfShares ?? null);
              const marketValue = parseFinancialNumber(r.marketValue ?? null);
              const weight = parseFinancialNumber(r.portfolio ?? null);
              let price: number | null = null;
              if (shares !== null && shares !== 0 && marketValue !== null) {
                const derived = marketValue / shares;
                if (Number.isFinite(derived) && derived > 0) {
                  price = Number(derived.toFixed(4));
                }
              }
              return {
                date: r.date?.trim() || asOfDate,
                ticker: (r.ticker || '').trim(),
                cusip: (r.cusip || '').trim() || undefined,
                isin: (r.isin || '').trim() || undefined,
                sedol: (r.sedol || '').trim() || undefined,
                name: (r.holding || '').trim(),
                marketValue,
                shares,
                price,
                weight,
              };
            });
        }
      }

      if (sheetRows.length === 0) {
        const fetched = await fetchEtfHoldings(symbol, targetUrl, rawCsvUrl);
        sheetTitle = fetched.fundName || symbol;
        asOfDate = fetched.asOfDate;
        sheetRows = fetched.holdings.map((h) => ({
          date: asOfDate,
          ticker: h.ticker,
          cusip: h.cusip || undefined,
          name: h.name,
          marketValue: h.marketValue,
          shares: h.shares,
          price: h.price,
          weight: h.weight,
        }));
      }

      const sheet = buildAllHoldingsSheet(sheetRows, asOfDate, `${sheetTitle} (${symbol}) — ${asOfDate}`);
      const buffer = await writeXlsxFile(sheet.data, {
        sheet: 'All Holdings',
        columns: sheet.columns,
        stickyRowsCount: 2,
      }).toBuffer();

      const safeFileName = `${symbol}_All_Holdings_${asOfDate}.xlsx`.replace(/[^A-Za-z0-9._-]/g, '_');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.send(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate .xlsx export.';
      const status = err instanceof UrlSecurityError ? 400 : 422;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/etf/wayback', async (req, res) => {
    try {
      const body = req.body as {
        symbol?: unknown;
        url?: unknown;
        resolvedDataUrl?: unknown;
        targetDate?: unknown;
      };
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      const resolvedDataUrl =
        typeof body.resolvedDataUrl === 'string' ? body.resolvedDataUrl.trim() : '';
      const targetDate =
        typeof body.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.targetDate)
          ? body.targetDate
          : new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);

      if (!symbol || !/^[A-Z0-9._-]{1,16}$/.test(symbol)) {
        res.status(400).json({ error: 'Enter a valid ETF symbol.' });
        return;
      }

      const candidateUrls: string[] = [];
      const fallbackArchiveUrl = `https://stockanalysis.com/etf/${encodeURIComponent(symbol.toLowerCase())}/holdings/`;
      for (const u of [resolvedDataUrl, url, fallbackArchiveUrl]) {
        if (!u) continue;
        try {
          const parsed = await assertSafePublicUrl(u);
          if (!candidateUrls.includes(parsed.toString())) {
            candidateUrls.push(parsed.toString());
          }
        } catch {
          // ignore unsafe or invalid URLs
        }
      }

      if (candidateUrls.length === 0) {
        res.json({ snapshot: null, found: false });
        return;
      }

      const targetMs = Date.parse(`${targetDate}T12:00:00Z`);
      const fromCompact = new Date(targetMs - 5 * 86400000)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, '');
      const toCompact = new Date(targetMs + 4 * 86400000)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, '');

      for (const targetUrl of candidateUrls) {
        const cdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(
          targetUrl
        )}&output=json&filter=statuscode:200&from=${fromCompact}&to=${toCompact}&collapse=timestamp:8&limit=-5`;
        const cdxCtrl = new AbortController();
        const cdxTimer = setTimeout(() => cdxCtrl.abort(), 5000);

        let captures: Array<{ timestamp: string; original: string; mimetype: string }> = [];
        try {
          const cdxRes = await fetch(cdxUrl, {
            headers: { 'User-Agent': BROWSER_UA },
            signal: cdxCtrl.signal,
          });
          if (!cdxRes.ok) continue;
          const rows = (await cdxRes.json()) as string[][];
          if (!Array.isArray(rows) || rows.length < 2) continue;
          captures = rows.slice(1).map((r) => ({
            timestamp: r[1],
            original: r[2],
            mimetype: r[3] || '',
          }));
        } catch {
          continue;
        } finally {
          clearTimeout(cdxTimer);
        }

        // Pick capture closest to targetDate
        captures.sort((a, b) => {
          const aDate = `${a.timestamp.slice(0, 4)}-${a.timestamp.slice(4, 6)}-${a.timestamp.slice(6, 8)}`;
          const bDate = `${b.timestamp.slice(0, 4)}-${b.timestamp.slice(4, 6)}-${b.timestamp.slice(6, 8)}`;
          return (
            Math.abs(Date.parse(`${aDate}T12:00:00Z`) - targetMs) -
            Math.abs(Date.parse(`${bDate}T12:00:00Z`) - targetMs)
          );
        });

        for (const cap of captures.slice(0, 2)) {
          const archiveUrl = `https://web.archive.org/web/${cap.timestamp}id_/${cap.original}`;
          const snapCtrl = new AbortController();
          const snapTimer = setTimeout(() => snapCtrl.abort(), 6000);
          try {
            const snapRes = await fetch(archiveUrl, {
              headers: { 'User-Agent': BROWSER_UA },
              signal: snapCtrl.signal,
            });
            if (!snapRes.ok) continue;
            const bodyText = await readBoundedText(snapRes);
            const capDate = `${cap.timestamp.slice(0, 4)}-${cap.timestamp.slice(4, 6)}-${cap.timestamp.slice(6, 8)}`;

            if (cap.mimetype.includes('csv') || /\.csv(\?|$)/i.test(cap.original)) {
              const parsed = parseHoldingsCsv(bodyText);
              if (parsed.holdings.length > 0) {
                const snapshot: FetchEtfResponse = {
                  symbol,
                  asOfDate: parsed.asOfDate || capDate,
                  sourceUrl: targetUrl,
                  resolvedDataUrl: archiveUrl,
                  parserUsed: 'Wayback Machine CSV Archive',
                  netAssets: parsed.netAssets,
                  holdings: parsed.holdings,
                };
                res.json({ snapshot, found: true });
                return;
              }
            } else if (cap.mimetype.includes('json')) {
              const parsed = parseGenericJsonHoldings(JSON.parse(bodyText));
              if (parsed.holdings.length > 0) {
                const snapshot: FetchEtfResponse = {
                  symbol,
                  asOfDate: parsed.asOfDate || capDate,
                  sourceUrl: targetUrl,
                  resolvedDataUrl: archiveUrl,
                  parserUsed: 'Wayback Machine JSON Archive',
                  holdings: parsed.holdings,
                };
                res.json({ snapshot, found: true });
                return;
              }
            } else {
              const parsed = parseHtmlTablesForHoldings(bodyText);
              if (parsed.holdings.length > 0) {
                const snapshot: FetchEtfResponse = {
                  symbol,
                  asOfDate: parsed.asOfDate || capDate,
                  sourceUrl: targetUrl,
                  resolvedDataUrl: archiveUrl,
                  parserUsed: 'Wayback Machine Page Archive',
                  holdings: parsed.holdings,
                };
                res.json({ snapshot, found: true });
                return;
              }
            }
          } catch {
            // ignore rate limit / timeout on individual capture
          } finally {
            clearTimeout(snapTimer);
          }
        }
      }

      res.json({ snapshot: null, found: false });
    } catch {
      res.json({ snapshot: null, found: false });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HoldingsLedger server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
