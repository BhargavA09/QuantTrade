/**
 * Intelligent Fuzzy & Nearest Token Search Engine
 * Powered by London Strategic Edge (londonstrategicedge.com) Open Instrument Master.
 */

export interface IntelligentSearchItem {
  ticker: string;
  name: string;
  category: string;
  exchange: string;
  price?: number;
  currency: string;
  aliases?: string[];
}

export interface NearestMatchResult {
  item: IntelligentSearchItem;
  similarityScore: number;
  matchType: 'EXACT' | 'PREFIX' | 'TYPO_CORRECTION' | 'KEYWORD_ALIAS' | 'SUBSTRING';
  matchReason: string;
}

export interface IntelligentSearchResponse {
  query: string;
  resolvedTicker: string;
  exactMatch: IntelligentSearchItem | null;
  didYouMean: IntelligentSearchItem | null;
  nearestMatches: NearestMatchResult[];
  source: string;
}

export const LSE_OPEN_INSTRUMENTS: IntelligentSearchItem[] = [
  { ticker: 'NVDA', name: 'NVIDIA Corporation', category: 'US Tech', exchange: 'NASDAQ', price: 204.64, currency: 'USD', aliases: ['NVIDIA', 'NVDIA', 'CHIPS'] },
  { ticker: 'AAPL', name: 'Apple Inc.', category: 'US Tech', exchange: 'NASDAQ', price: 234.80, currency: 'USD', aliases: ['APPLE', 'APPL', 'IPHONE'] },
  { ticker: 'MSFT', name: 'Microsoft Corporation', category: 'US Tech', exchange: 'NASDAQ', price: 428.20, currency: 'USD', aliases: ['MICROSOFT', 'AZURE'] },
  { ticker: 'TSLA', name: 'Tesla, Inc.', category: 'US Tech', exchange: 'NASDAQ', price: 248.50, currency: 'USD', aliases: ['TESLA', 'TSAL', 'EV'] },
  { ticker: 'AMZN', name: 'Amazon.com Inc.', category: 'US Tech', exchange: 'NASDAQ', price: 196.25, currency: 'USD', aliases: ['AMAZON', 'AMAZN', 'AWS'] },
  { ticker: 'GOOGL', name: 'Alphabet Inc.', category: 'US Tech', exchange: 'NASDAQ', price: 178.40, currency: 'USD', aliases: ['GOOGLE', 'ALPHABET', 'GOOG'] },
  { ticker: 'META', name: 'Meta Platforms Inc.', category: 'US Tech', exchange: 'NASDAQ', price: 585.20, currency: 'USD', aliases: ['META', 'FACEBOOK', 'FB'] },
  { ticker: 'PLTR', name: 'Palantir Technologies', category: 'AI & Defense', exchange: 'NYSE', price: 44.60, currency: 'USD', aliases: ['PALANTIR', 'AI'] },
  { ticker: 'AMD', name: 'Advanced Micro Devices', category: 'Semiconductors', exchange: 'NASDAQ', price: 156.40, currency: 'USD', aliases: ['AMD', 'RYZEN'] },
  { ticker: 'COIN', name: 'Coinbase Global Inc.', category: 'Crypto Platform', exchange: 'NASDAQ', price: 214.80, currency: 'USD', aliases: ['COINBASE', 'COIN'] },
  { ticker: 'SPY', name: 'SPDR S&P 500 ETF', category: 'Index ETF', exchange: 'NYSE Arca', price: 586.46, currency: 'USD', aliases: ['S&P 500', 'SP500', 'SPY'] },
  { ticker: 'QQQ', name: 'Invesco QQQ Trust', category: 'Index ETF', exchange: 'NASDAQ', price: 494.50, currency: 'USD', aliases: ['NASDAQ 100', 'QQQ'] },
  { ticker: 'SHEL.L', name: 'Shell plc', category: 'Energy', exchange: 'LSE (UK)', price: 39.27, currency: 'GBP', aliases: ['SHELL', 'SHEL', 'OIL UK'] },
  { ticker: 'AZN.L', name: 'AstraZeneca PLC', category: 'Healthcare', exchange: 'LSE (UK)', price: 124.50, currency: 'GBP', aliases: ['ASTRAZENECA', 'AZN'] },
  { ticker: 'HSBA.L', name: 'HSBC Holdings plc', category: 'Financials', exchange: 'LSE (UK)', price: 6.80, currency: 'GBP', aliases: ['HSBC', 'HSBA'] },
  { ticker: 'BP.L', name: 'BP p.l.c.', category: 'Energy', exchange: 'LSE (UK)', price: 4.10, currency: 'GBP', aliases: ['BP', 'BRITISH PETROLEUM'] },
  { ticker: 'SHOP.TO', name: 'Shopify Inc.', category: 'E-Commerce', exchange: 'TSX (Canada)', price: 112.40, currency: 'CAD', aliases: ['SHOPIFY', 'SHOP', 'TSX:SHOP'] },
  { ticker: 'RY.TO', name: 'Royal Bank of Canada', category: 'Financials', exchange: 'TSX (Canada)', price: 168.20, currency: 'CAD', aliases: ['ROYAL BANK', 'RBC', 'RY'] },
  { ticker: 'TD.TO', name: 'Toronto-Dominion Bank', category: 'Financials', exchange: 'TSX (Canada)', price: 86.50, currency: 'CAD', aliases: ['TD', 'TD BANK', 'TORONTO DOMINION'] },
  { ticker: 'ENB.TO', name: 'Enbridge Inc.', category: 'Energy', exchange: 'TSX (Canada)', price: 54.15, currency: 'CAD', aliases: ['ENBRIDGE', 'ENB'] },
  { ticker: 'ASML.AS', name: 'ASML Holding NV', category: 'Semiconductors', exchange: 'Euronext AMS', price: 685.20, currency: 'EUR', aliases: ['ASML', 'LITHOGRAPHY'] },
  { ticker: 'GC=F', name: 'Gold Futures (COMEX)', category: 'Precious Metals', exchange: 'COMEX', price: 2685.40, currency: 'USD', aliases: ['GOLD', 'XAU', 'GOLD FUTURES'] },
  { ticker: 'SI=F', name: 'Silver Futures', category: 'Precious Metals', exchange: 'COMEX', price: 32.40, currency: 'USD', aliases: ['SILVER', 'XAG'] },
  { ticker: 'CL=F', name: 'Crude Oil WTI', category: 'Energy Futures', exchange: 'NYMEX', price: 71.20, currency: 'USD', aliases: ['OIL', 'CRUDE', 'WTI'] },
  { ticker: 'BTC-USD', name: 'Bitcoin USD', category: 'Digital Asset', exchange: 'Crypto', price: 68450.00, currency: 'USD', aliases: ['BITCOIN', 'BTC', 'CRYPTO'] },
  { ticker: 'ETH-USD', name: 'Ethereum USD', category: 'Digital Asset', exchange: 'Crypto', price: 2640.00, currency: 'USD', aliases: ['ETHEREUM', 'ETH'] },
  { ticker: 'SOL-USD', name: 'Solana USD', category: 'Digital Asset', exchange: 'Crypto', price: 168.50, currency: 'USD', aliases: ['SOLANA', 'SOL'] },
  { ticker: 'PSEC', name: 'Prospect Capital Corp', category: 'Financials', exchange: 'NASDAQ', price: 1.62, currency: 'USD', aliases: ['PSEC', 'PROSPECT'] },
  { ticker: 'PLUG', name: 'Plug Power Inc.', category: 'Clean Energy', exchange: 'NASDAQ', price: 1.40, currency: 'USD', aliases: ['PLUG POWER', 'PLUG', 'HYDROGEN'] },
  { ticker: 'SNDL', name: 'SNDL Inc.', category: 'Penny Stocks', exchange: 'NASDAQ', price: 1.30, currency: 'USD', aliases: ['SUNDIAL', 'SNDL'] },
  { ticker: 'BA', name: 'The Boeing Company', category: 'Aerospace & Defense', exchange: 'NYSE', currency: 'USD', aliases: ['BOEING', 'BOING', 'THE BOEING COMPANY', 'AIRPLANES', 'JETS'] },
  { ticker: 'LMT', name: 'Lockheed Martin Corp.', category: 'Aerospace & Defense', exchange: 'NYSE', currency: 'USD', aliases: ['LOCKHEED', 'LOCKHEED MARTIN', 'DEFENSE'] },
  { ticker: 'RTX', name: 'RTX Corporation', category: 'Aerospace & Defense', exchange: 'NYSE', currency: 'USD', aliases: ['RAYTHEON', 'RTX'] },
  { ticker: 'GE', name: 'GE Aerospace', category: 'Aerospace & Defense', exchange: 'NYSE', currency: 'USD', aliases: ['GENERAL ELECTRIC', 'GE AEROSPACE'] },
  { ticker: 'AIR.PA', name: 'Airbus SE', category: 'Aerospace & Defense', exchange: 'Euronext PAR', currency: 'EUR', aliases: ['AIRBUS'] },
  { ticker: 'CAT', name: 'Caterpillar Inc.', category: 'Industrials', exchange: 'NYSE', currency: 'USD', aliases: ['CATERPILLAR', 'CAT'] },
  { ticker: 'DIS', name: 'The Walt Disney Company', category: 'Media', exchange: 'NYSE', currency: 'USD', aliases: ['DISNEY', 'WALT DISNEY'] },
  { ticker: 'NFLX', name: 'Netflix Inc.', category: 'Media', exchange: 'NASDAQ', currency: 'USD', aliases: ['NETFLIX', 'NFLX'] },
  { ticker: 'AVGO', name: 'Broadcom Inc.', category: 'Semiconductors', exchange: 'NASDAQ', currency: 'USD', aliases: ['BROADCOM', 'AVGO'] },
  { ticker: 'INTC', name: 'Intel Corporation', category: 'Semiconductors', exchange: 'NASDAQ', currency: 'USD', aliases: ['INTEL', 'INTC'] },
  { ticker: 'MU', name: 'Micron Technology', category: 'Semiconductors', exchange: 'NASDAQ', currency: 'USD', aliases: ['MICRON', 'MU'] },
  { ticker: 'TSM', name: 'Taiwan Semiconductor', category: 'Semiconductors', exchange: 'NYSE', currency: 'USD', aliases: ['TSMC', 'TAIWAN SEMI'] },
  { ticker: 'ARM', name: 'Arm Holdings plc', category: 'Semiconductors', exchange: 'NASDAQ', currency: 'USD', aliases: ['ARM', 'ARM HOLDINGS'] },
  { ticker: 'SMCI', name: 'Super Micro Computer', category: 'AI & Servers', exchange: 'NASDAQ', currency: 'USD', aliases: ['SUPER MICRO', 'SMCI'] },
  { ticker: 'ORCL', name: 'Oracle Corporation', category: 'Cloud & Software', exchange: 'NYSE', currency: 'USD', aliases: ['ORACLE', 'ORCL'] },
  { ticker: 'CRM', name: 'Salesforce Inc.', category: 'Cloud & Software', exchange: 'NYSE', currency: 'USD', aliases: ['SALESFORCE', 'CRM'] },
  { ticker: 'CRWD', name: 'CrowdStrike Holdings', category: 'Cybersecurity', exchange: 'NASDAQ', currency: 'USD', aliases: ['CROWDSTRIKE', 'CRWD'] },
  { ticker: 'UBER', name: 'Uber Technologies', category: 'Mobility', exchange: 'NYSE', currency: 'USD', aliases: ['UBER', 'RIDESHARE'] },
  { ticker: 'ABNB', name: 'Airbnb Inc.', category: 'Travel', exchange: 'NASDAQ', currency: 'USD', aliases: ['AIRBNB', 'ABNB'] },
  { ticker: 'HOOD', name: 'Robinhood Markets', category: 'Financials', exchange: 'NASDAQ', currency: 'USD', aliases: ['ROBINHOOD', 'HOOD'] },
  { ticker: 'JPM', name: 'JPMorgan Chase & Co.', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['JPMORGAN', 'JP MORGAN', 'CHASE'] },
  { ticker: 'GS', name: 'Goldman Sachs Group', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['GOLDMAN SACHS', 'GOLDMAN'] },
  { ticker: 'BAC', name: 'Bank of America Corp.', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['BANK OF AMERICA', 'BOFA'] },
  { ticker: 'V', name: 'Visa Inc.', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['VISA'] },
  { ticker: 'MA', name: 'Mastercard Inc.', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['MASTERCARD'] },
  { ticker: 'BRK-B', name: 'Berkshire Hathaway', category: 'Financials', exchange: 'NYSE', currency: 'USD', aliases: ['BERKSHIRE', 'BUFFETT'] },
  { ticker: 'WMT', name: 'Walmart Inc.', category: 'Consumer Retail', exchange: 'NYSE', currency: 'USD', aliases: ['WALMART', 'WMT'] },
  { ticker: 'COST', name: 'Costco Wholesale', category: 'Consumer Retail', exchange: 'NASDAQ', currency: 'USD', aliases: ['COSTCO', 'COST'] },
  { ticker: 'HD', name: 'The Home Depot', category: 'Consumer Retail', exchange: 'NYSE', currency: 'USD', aliases: ['HOME DEPOT', 'HD'] },
  { ticker: 'KO', name: 'The Coca-Cola Company', category: 'Consumer Staples', exchange: 'NYSE', currency: 'USD', aliases: ['COCA COLA', 'COCA-COLA', 'COKE'] },
  { ticker: 'PEP', name: 'PepsiCo Inc.', category: 'Consumer Staples', exchange: 'NASDAQ', currency: 'USD', aliases: ['PEPSI', 'PEPSICO'] },
  { ticker: 'MCD', name: "McDonald's Corp.", category: 'Consumer', exchange: 'NYSE', currency: 'USD', aliases: ['MCDONALDS', 'MCD'] },
  { ticker: 'NKE', name: 'Nike Inc.', category: 'Consumer', exchange: 'NYSE', currency: 'USD', aliases: ['NIKE', 'NKE'] },
  { ticker: 'SBUX', name: 'Starbucks Corp.', category: 'Consumer', exchange: 'NASDAQ', currency: 'USD', aliases: ['STARBUCKS', 'SBUX'] },
  { ticker: 'LLY', name: 'Eli Lilly and Company', category: 'Healthcare', exchange: 'NYSE', currency: 'USD', aliases: ['ELI LILLY', 'LILLY'] },
  { ticker: 'NVO', name: 'Novo Nordisk A/S', category: 'Healthcare', exchange: 'NYSE', currency: 'USD', aliases: ['NOVO NORDISK', 'OZEMPIC'] },
  { ticker: 'UNH', name: 'UnitedHealth Group', category: 'Healthcare', exchange: 'NYSE', currency: 'USD', aliases: ['UNITEDHEALTH', 'UNH'] },
  { ticker: 'JNJ', name: 'Johnson & Johnson', category: 'Healthcare', exchange: 'NYSE', currency: 'USD', aliases: ['JOHNSON & JOHNSON', 'J&J'] },
  { ticker: 'PFE', name: 'Pfizer Inc.', category: 'Healthcare', exchange: 'NYSE', currency: 'USD', aliases: ['PFIZER', 'PFE'] },
  { ticker: 'XOM', name: 'Exxon Mobil Corp.', category: 'Energy', exchange: 'NYSE', currency: 'USD', aliases: ['EXXON', 'EXXONMOBIL'] },
  { ticker: 'CVX', name: 'Chevron Corporation', category: 'Energy', exchange: 'NYSE', currency: 'USD', aliases: ['CHEVRON', 'CVX'] },
  { ticker: 'BABA', name: 'Alibaba Group Holding', category: 'China Tech', exchange: 'NYSE', currency: 'USD', aliases: ['ALIBABA', 'BABA'] },
  { ticker: 'F', name: 'Ford Motor Company', category: 'Automotive', exchange: 'NYSE', currency: 'USD', aliases: ['FORD', 'FORD MOTOR'] },
  { ticker: 'US.core_inflation_rate', name: 'US Core CPI Inflation (YoY %)', category: 'Macro Series', exchange: 'LSE Macro', price: 2.8, currency: '%', aliases: ['CPI', 'INFLATION', 'CORE CPI'] },
  { ticker: 'US.yield_curve_10y_2y', name: 'US 10Y - 2Y Yield Spread (bps)', category: 'Macro Series', exchange: 'LSE Macro', price: 18.5, currency: 'bps', aliases: ['YIELD CURVE', 'SPREAD', '10Y 2Y'] }
];

export function damerauLevenshteinDistance(source: string, target: string): number {
  const s = source.toUpperCase();
  const t = target.toUpperCase();
  const n = s.length;
  const m = t.length;
  if (n === 0) return m;
  if (m === 0) return n;

  const d: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[n][m];
}

export function calculateSimilarity(str1: string, str2: string): number {
  const s1 = str1.trim().toUpperCase();
  const s2 = str2.trim().toUpperCase();
  if (s1 === s2) return 100;
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 100;

  if (s2.startsWith(s1) || s1.startsWith(s2)) {
    const ratio = Math.min(s1.length, s2.length) / maxLen;
    return Math.round(75 + ratio * 24);
  }
  if (s2.includes(s1) || s1.includes(s2)) {
    const ratio = Math.min(s1.length, s2.length) / maxLen;
    return Math.round(65 + ratio * 30);
  }

  const dist = damerauLevenshteinDistance(s1, s2);
  const sim = (1 - dist / maxLen) * 100;
  return Math.max(0, Math.round(sim));
}

export function findNearestRelevantMatch(query: string, limit: number = 6): IntelligentSearchResponse {
  const rawClean = query.trim().toUpperCase();
  if (!rawClean) {
    return {
      query: '',
      resolvedTicker: 'NVDA',
      exactMatch: null,
      didYouMean: null,
      nearestMatches: [],
      source: 'London Strategic Edge Open Universe (londonstrategicedge.com)'
    };
  }

  const exact = LSE_OPEN_INSTRUMENTS.find(
    inst => inst.ticker === rawClean || inst.ticker.replace(/\.(TO|L|AS|PA|DE|T|HK|AX|V)$/, '') === rawClean
  );

  const scoredList: NearestMatchResult[] = [];

  for (const inst of LSE_OPEN_INSTRUMENTS) {
    const tickerScore = calculateSimilarity(rawClean, inst.ticker);
    const bareTicker = inst.ticker.split('.')[0];
    const bareScore = calculateSimilarity(rawClean, bareTicker);
    const nameScore = calculateSimilarity(rawClean, inst.name);

    let aliasScore = 0;
    if (inst.aliases) {
      for (const al of inst.aliases) {
        const sc = calculateSimilarity(rawClean, al);
        if (sc > aliasScore) aliasScore = sc;
      }
    }

    let finalScore = Math.max(tickerScore, bareScore, aliasScore, nameScore * 0.9);
    let matchType: NearestMatchResult['matchType'] = 'SUBSTRING';
    let matchReason = `Relevant ${inst.category} asset`;

    if (rawClean === inst.ticker || rawClean === bareTicker) {
      finalScore = 100;
      matchType = 'EXACT';
      matchReason = 'Exact symbol match';
    } else if (aliasScore >= 90) {
      finalScore = Math.max(finalScore, 96);
      matchType = 'KEYWORD_ALIAS';
      matchReason = `Direct keyword alias for ${inst.name}`;
    } else if (inst.ticker.startsWith(rawClean) || bareTicker.startsWith(rawClean)) {
      finalScore = Math.max(finalScore, 88);
      matchType = 'PREFIX';
      matchReason = `Symbol starts with "${rawClean}"`;
    } else if (damerauLevenshteinDistance(rawClean, inst.ticker) <= 2 || damerauLevenshteinDistance(rawClean, bareTicker) <= 2) {
      finalScore = Math.max(finalScore, 82);
      matchType = 'TYPO_CORRECTION';
      matchReason = `Closest phonetic & typo match to ${inst.ticker}`;
    } else if (inst.name.toUpperCase().includes(rawClean)) {
      matchType = 'SUBSTRING';
      matchReason = `Name contains "${rawClean}"`;
    }

    if (finalScore >= 45) {
      scoredList.push({
        item: inst,
        similarityScore: Math.min(100, Math.round(finalScore)),
        matchType,
        matchReason
      });
    }
  }

  scoredList.sort((a, b) => b.similarityScore - a.similarityScore);
  const topMatches = scoredList.slice(0, limit);
  const didYouMean = (!exact && topMatches.length > 0 && topMatches[0].similarityScore >= 60)
    ? topMatches[0].item
    : null;

  const resolvedTicker = exact ? exact.ticker : (didYouMean ? didYouMean.ticker : rawClean);

  return {
    query: rawClean,
    resolvedTicker,
    exactMatch: exact || null,
    didYouMean,
    nearestMatches: topMatches,
    source: 'London Strategic Edge Open Universe (londonstrategicedge.com)'
  };
}
