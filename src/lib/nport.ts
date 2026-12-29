import {
  assignStableHoldingKeys,
  normalizeDateToIso,
  parseFinancialNumber,
} from './csv.ts';
import type { Holding } from '../types/etf.ts';

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .trim();
}

function getTagValue(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function getAttrValue(xml: string, tag: string, attr: string): string {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attr}=["']([^"']+)["']`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function formatOccOptionTicker(
  underlying: string,
  expIso: string,
  putOrCall: string,
  strike: number | null
): string | null {
  const cleanUnder = underlying.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = expIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!cleanUnder || !m || strike === null || !Number.isFinite(strike)) {
    return null;
  }
  const yy = m[1].slice(2);
  const mm = m[2];
  const dd = m[3];
  const cp = /^p/i.test(putOrCall) ? 'P' : 'C';
  const strikeInt = Math.round(strike * 1000)
    .toString()
    .padStart(8, '0');
  return `${cleanUnder} ${yy}${mm}${dd}${cp}${strikeInt}`;
}

function formatOptionLabel(
  baseTitle: string,
  underlying: string,
  expIso: string,
  putOrCall: string,
  strike: number | null
): string {
  const m = expIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (underlying && m && strike !== null) {
    const cp = /^p/i.test(putOrCall) ? 'P' : 'C';
    const expShort = `${m[2]}/${m[3]}/${m[1].slice(2)}`;
    const strikeStr = Number.isInteger(strike) ? String(strike) : String(Number(strike.toFixed(2)));
    return `${underlying.toUpperCase()} ${expShort} ${cp}${strikeStr}`;
  }
  return baseTitle;
}

export interface ParsedNportFiling {
  seriesName: string;
  seriesId: string;
  repPdDate: string;
  netAssets: number | null;
  holdings: Holding[];
}

export function parseNportXml(xml: string): ParsedNportFiling {
  const seriesName = getTagValue(xml, 'seriesName');
  const seriesId = getTagValue(xml, 'seriesId');
  const repPdDate = normalizeDateToIso(getTagValue(xml, 'repPdDate'));
  const netAssets = parseFinancialNumber(getTagValue(xml, 'netAssets'));

  const itemMatches = [...xml.matchAll(/<invstOrSec>([\s\S]*?)<\/invstOrSec>/gi)];
  const extracted: Array<Omit<Holding, 'key'>> = [];

  for (const match of itemMatches) {
    const block = match[1];
    const rawName = getTagValue(block, 'name');
    const rawTitle = getTagValue(block, 'title');
    const rawCusip = getTagValue(block, 'cusip');
    const assetCat = getTagValue(block, 'assetCat');
    const payoffProfile = getTagValue(block, 'payoffProfile');

    // Primary identifier tags inside <identifiers> (before <derivativeInfo> so we don't mix underlying CUSIP)
    const beforeDeriv = block.split(/<derivativeInfo>/i)[0] || block;
    const directTicker = getAttrValue(beforeDeriv, 'ticker', 'value');

    let balance = parseFinancialNumber(getTagValue(block, 'balance'));
    const valUSD = parseFinancialNumber(getTagValue(block, 'valUSD'));
    const pctVal = parseFinancialNumber(getTagValue(block, 'pctVal'));

    const isDerivative =
      assetCat.toUpperCase() === 'DE' || /<derivativeInfo>/i.test(block);

    let ticker = directTicker;
    let cusip =
      rawCusip && rawCusip.toUpperCase() !== 'N/A' && rawCusip !== '000000000'
        ? rawCusip.toUpperCase()
        : '';
    let displayName =
      rawTitle && rawTitle.toUpperCase() !== 'N/A'
        ? rawTitle
        : rawName && rawName.toUpperCase() !== 'N/A'
          ? rawName
          : cusip || 'Unnamed Holding';

    if (isDerivative) {
      const derivBlock = block.match(/<derivativeInfo>([\s\S]*?)<\/derivativeInfo>/i)?.[1] || '';
      const putOrCall = getTagValue(derivBlock, 'putOrCall');
      const writtenOrPur = getTagValue(derivBlock, 'writtenOrPur');
      const expDt = getTagValue(derivBlock, 'expirationDt') || getTagValue(derivBlock, 'expDt');
      const exercisePrice = parseFinancialNumber(getTagValue(derivBlock, 'exercisePrice'));
      const shareNo = parseFinancialNumber(getTagValue(derivBlock, 'shareNo'));
      const underlyingTicker =
        getAttrValue(derivBlock, 'ticker', 'value') ||
        directTicker ||
        (rawTitle.match(/^([A-Z0-9]{1,6})\s+(?:US\s+)?\d{1,2}\/\d{1,2}\/\d{2,4}/i)?.[1] ?? '');

      // Some N-PORT option filings put contract count in balance, others put underlying shareNo
      if (balance === null && shareNo !== null) {
        balance = shareNo;
      }
      if (balance !== null && balance > 0 && /^written$/i.test(writtenOrPur)) {
        balance = -balance;
      }

      const occTicker = formatOccOptionTicker(
        underlyingTicker,
        expDt,
        putOrCall,
        exercisePrice
      );
      if (occTicker) {
        ticker = occTicker;
        cusip = occTicker;
        if (!rawTitle || /OPTION$/i.test(rawTitle) || rawTitle.toUpperCase() === 'N/A') {
          displayName = formatOptionLabel(
            displayName,
            underlyingTicker,
            expDt,
            putOrCall,
            exercisePrice
          );
        }
      } else {
        ticker = rawTitle || `${underlyingTicker || 'OPT'} ${expDt}`.trim();
        cusip = ticker.toUpperCase();
      }
    } else {
      if (balance !== null && balance > 0 && /^short$/i.test(payoffProfile)) {
        balance = -balance;
      }
      if (!ticker) {
        // Use CUSIP for fixed income / equities without explicit ticker tag in N-PORT
        // Diff engine will automatically link it to the live ticker via CUSIP!
        ticker = cusip || displayName.slice(0, 16).toUpperCase();
      }
    }

    let price: number | null = null;
    if (balance !== null && balance !== 0 && valUSD !== null) {
      price = Number((valUSD / balance).toFixed(4));
    }

    extracted.push({
      ticker,
      name: displayName,
      cusip,
      shares: balance,
      price,
      marketValue: valUSD,
      weight: pctVal !== null ? Number(pctVal.toFixed(4)) : null,
      assetClass: assetCat || undefined,
    });
  }

  return {
    seriesName,
    seriesId,
    repPdDate,
    netAssets,
    holdings: assignStableHoldingKeys(extracted),
  };
}
