/**
 * Consistent currency & exchange-unit formatting utilities.
 * Preserves London Stock Exchange pence (GBp / GBX) vs pounds (GBP) so quotes
 * like SHEL.L at 3890 GBp are never mislabelled as £3,890.
 */

export interface CurrencyDisplay {
  code: string;
  symbol: string;
  isMinorUnit: boolean;
  suffix: string;
}

export function resolveCurrencyDisplay(ticker: string, rawCurrency?: string | null): CurrencyDisplay {
  const c = (rawCurrency || '').trim();
  const cUpper = c.toUpperCase();
  const sym = (ticker || '').trim().toUpperCase();

  // Preserve Yahoo Finance / LSE pence minor unit ('GBp' or 'GBX')
  if (c === 'GBp' || cUpper === 'GBX') {
    return { code: 'GBp', symbol: '', isMinorUnit: true, suffix: 'p' };
  }
  if (cUpper === 'GBP') {
    return { code: 'GBP', symbol: '£', isMinorUnit: false, suffix: '' };
  }
  if (cUpper === 'CAD') return { code: 'CAD', symbol: 'C$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'EUR') return { code: 'EUR', symbol: '€', isMinorUnit: false, suffix: '' };
  if (cUpper === 'JPY') return { code: 'JPY', symbol: '¥', isMinorUnit: false, suffix: '' };
  if (cUpper === 'HKD') return { code: 'HKD', symbol: 'HK$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'AUD') return { code: 'AUD', symbol: 'A$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'INR') return { code: 'INR', symbol: '₹', isMinorUnit: false, suffix: '' };
  if (cUpper === 'KRW') return { code: 'KRW', symbol: '₩', isMinorUnit: false, suffix: '' };
  if (cUpper === 'CHF') return { code: 'CHF', symbol: 'CHF ', isMinorUnit: false, suffix: '' };
  if (cUpper === 'BRL') return { code: 'BRL', symbol: 'R$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'SGD') return { code: 'SGD', symbol: 'S$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'SAR') return { code: 'SAR', symbol: 'SAR ', isMinorUnit: false, suffix: '' };
  if (cUpper === 'TWD') return { code: 'TWD', symbol: 'NT$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'CNY') return { code: 'CNY', symbol: '¥', isMinorUnit: false, suffix: '' };
  if (cUpper === 'MXN') return { code: 'MXN', symbol: 'MX$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'SEK') return { code: 'SEK', symbol: 'SEK ', isMinorUnit: false, suffix: '' };
  if (cUpper === 'DKK') return { code: 'DKK', symbol: 'DKK ', isMinorUnit: false, suffix: '' };
  if (cUpper === 'NOK') return { code: 'NOK', symbol: 'NOK ', isMinorUnit: false, suffix: '' };
  if (cUpper === 'NZD') return { code: 'NZD', symbol: 'NZ$', isMinorUnit: false, suffix: '' };
  if (cUpper === 'ZAR') return { code: 'ZAR', symbol: 'R', isMinorUnit: false, suffix: '' };
  if (cUpper === 'IDR') return { code: 'IDR', symbol: 'Rp', isMinorUnit: false, suffix: '' };
  if (cUpper === 'MYR') return { code: 'MYR', symbol: 'RM', isMinorUnit: false, suffix: '' };
  if (cUpper === 'THB') return { code: 'THB', symbol: '฿', isMinorUnit: false, suffix: '' };
  if (cUpper === 'PLN') return { code: 'PLN', symbol: 'zł', isMinorUnit: false, suffix: '' };
  if (cUpper === 'ILS') return { code: 'ILS', symbol: '₪', isMinorUnit: false, suffix: '' };
  if (cUpper === 'USD') return { code: 'USD', symbol: '$', isMinorUnit: false, suffix: '' };

  // Fallback by exchange suffix ONLY when currency metadata is absent
  if (sym.endsWith('.TO') || sym.endsWith('.V')) return { code: 'CAD', symbol: 'C$', isMinorUnit: false, suffix: '' };
  // LSE (.L) equities without explicit currency metadata are conventionally quoted in GBp (pence), not £
  if (sym.endsWith('.L')) return { code: 'GBp', symbol: '', isMinorUnit: true, suffix: 'p' };
  if (sym.endsWith('.AS') || sym.endsWith('.PA') || sym.endsWith('.DE') || sym.endsWith('.MI') || sym.endsWith('.MC') || sym.endsWith('.BR') || sym.endsWith('.HE') || sym.endsWith('.VI') || sym.endsWith('.LS') || sym.endsWith('.IR') || sym.endsWith('.AT')) return { code: 'EUR', symbol: '€', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.T')) return { code: 'JPY', symbol: '¥', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.HK')) return { code: 'HKD', symbol: 'HK$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.AX')) return { code: 'AUD', symbol: 'A$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.NS') || sym.endsWith('.BO')) return { code: 'INR', symbol: '₹', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.KS') || sym.endsWith('.KQ')) return { code: 'KRW', symbol: '₩', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.SW')) return { code: 'CHF', symbol: 'CHF ', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.SA')) return { code: 'BRL', symbol: 'R$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.SI')) return { code: 'SGD', symbol: 'S$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.SR')) return { code: 'SAR', symbol: 'SAR ', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.TW') || sym.endsWith('.TWO')) return { code: 'TWD', symbol: 'NT$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.SS') || sym.endsWith('.SZ')) return { code: 'CNY', symbol: '¥', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.MX')) return { code: 'MXN', symbol: 'MX$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.ST')) return { code: 'SEK', symbol: 'SEK ', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.CO')) return { code: 'DKK', symbol: 'DKK ', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.OL')) return { code: 'NOK', symbol: 'NOK ', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.NZ')) return { code: 'NZD', symbol: 'NZ$', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.JO')) return { code: 'ZAR', symbol: 'R', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.JK')) return { code: 'IDR', symbol: 'Rp', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.KL')) return { code: 'MYR', symbol: 'RM', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.BK')) return { code: 'THB', symbol: '฿', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.WA')) return { code: 'PLN', symbol: 'zł', isMinorUnit: false, suffix: '' };
  if (sym.endsWith('.TA')) return { code: 'ILS', symbol: '₪', isMinorUnit: false, suffix: '' };
  return { code: 'USD', symbol: '$', isMinorUnit: false, suffix: '' };
}

export function formatMarketPrice(
  price: number | null | undefined,
  ticker: string,
  rawCurrency?: string | null,
  explicitDecimals?: number
): string {
  if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) {
    return '—';
  }
  const info = resolveCurrencyDisplay(ticker, rawCurrency);
  const dec =
    explicitDecimals !== undefined
      ? explicitDecimals
      : info.isMinorUnit
        ? 2
        : price < 1
          ? 4
          : price < 5
            ? 3
            : 2;
  return `${info.symbol}${price.toFixed(dec)}${info.suffix}`;
}

export function getCurrencySymbolOrSuffix(ticker: string, rawCurrency?: string | null): string {
  const info = resolveCurrencyDisplay(ticker, rawCurrency);
  return info.symbol || `${info.code} `;
}
