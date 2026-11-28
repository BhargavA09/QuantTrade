import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { Calculator, DollarSign, TrendingUp, TrendingDown, Info, BarChart3, Activity, Loader2 } from 'lucide-react';
import { StockData } from '../types';
import { fetchFairValue } from '../services/api';

interface FairValueAnalysisProps {
  data: StockData;
}

const FairValueAnalysis: React.FC<FairValueAnalysisProps> = ({ data }) => {
  const currentPrice = data.currentPrice;
  const [fairValueData, setFairValueData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const [customGrowthRate, setCustomGrowthRate] = useState(5);
  const [customDiscountRate, setCustomDiscountRate] = useState(10);
  const [customEps, setCustomEps] = useState(currentPrice > 0 ? currentPrice / 15 : 5);

  useEffect(() => {
    let active = true;
    const loadFairValue = async () => {
      setLoading(true);
      const result = await fetchFairValue(data.ticker);
      if (!active) return;
      if (result) {
        setFairValueData(result);
        if (typeof result.inputs?.growthRate === 'number' && Number.isFinite(result.inputs.growthRate)) {
          setCustomGrowthRate(Math.max(0, Math.min(30, Math.round(result.inputs.growthRate))));
        }
        if (typeof result.inputs?.eps === 'number' && Number.isFinite(result.inputs.eps) && result.inputs.eps > 0) {
          setCustomEps(result.inputs.eps);
        } else if (currentPrice > 0) {
          setCustomEps(currentPrice / 15);
        }
      }
      setLoading(false);
    };
    loadFairValue();
    return () => { active = false; };
  }, [data.ticker, currentPrice]);

  const isUnavailable = !fairValueData || fairValueData.status === 'unavailable' || fairValueData.isAuthenticData === false;

  const validModels = [
    {
      name: 'Discounted Cash Flow (DCF)',
      value: typeof fairValueData?.dcfValue === 'number' && Number.isFinite(fairValueData.dcfValue) && fairValueData.dcfValue > 0 ? fairValueData.dcfValue : null,
      desc: 'Intrinsic PV from SEC EDGAR Free Cash Flow / EPS and historical revenue growth.'
    },
    {
      name: 'Graham Number',
      value: typeof fairValueData?.grahamNumber === 'number' && Number.isFinite(fairValueData.grahamNumber) && fairValueData.grahamNumber > 0 ? fairValueData.grahamNumber : null,
      desc: 'Defensive Benjamin Graham formula √(22.5 × EPS × Book Value Per Share).'
    },
    {
      name: 'Comparable Sector Multiples',
      value: typeof fairValueData?.multiplesValue === 'number' && Number.isFinite(fairValueData.multiplesValue) && fairValueData.multiplesValue > 0 ? fairValueData.multiplesValue : null,
      desc: 'Sector benchmark P/E valuation applied to reported trailing twelve-month EPS.'
    }
  ];

  const activeNumericValues = validModels.map(m => m.value).filter((v): v is number => v !== null);
  const averageFairValue: number | null =
    typeof fairValueData?.fairValue === 'number' && Number.isFinite(fairValueData.fairValue) && fairValueData.fairValue > 0
      ? fairValueData.fairValue
      : (activeNumericValues.length > 0 ? activeNumericValues.reduce((a, b) => a + b, 0) / activeNumericValues.length : null);

  const marginOfSafety = averageFairValue !== null && currentPrice > 0
    ? ((averageFairValue - currentPrice) / currentPrice) * 100
    : null;

  // Interactive Custom DCF Calculator (User Assumptions)
  const calculateCustomDCF = () => {
    let value = 0;
    let currentCashFlow = Math.max(0.01, customEps);
    const effectiveDiscount = Math.max(3, customDiscountRate);
    for (let i = 1; i <= 5; i++) {
      currentCashFlow *= (1 + customGrowthRate / 100);
      value += currentCashFlow / Math.pow(1 + effectiveDiscount / 100, i);
    }
    const terminalValue = (currentCashFlow * 1.02) / ((effectiveDiscount - 2) / 100);
    value += terminalValue / Math.pow(1 + effectiveDiscount / 100, 5);
    return value;
  };

  const customDCFValue = calculateCustomDCF();
  const filingDate = fairValueData?.filingDate || fairValueData?.inputs?.filingDate || fairValueData?.lastFiled;
  const dataSourceLabel = fairValueData?.dataSource || (isUnavailable ? 'No SEC EDGAR XBRL Filings' : 'SEC EDGAR XBRL');

  return (
    <div className="space-y-6 relative">
      {loading && (
        <div className="absolute inset-0 z-10 bg-zinc-950/50 backdrop-blur-sm flex items-center justify-center rounded-3xl">
          <Loader2 className="animate-spin text-emerald-400" size={32} />
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Summary Card */}
        <div className="glass-card p-6 lg:col-span-3 bg-gradient-to-br from-zinc-900 to-zinc-950 border-zinc-800">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-blue-500/10 border border-blue-500/20">
                <BarChart3 size={20} className="text-blue-400" />
              </div>
              <div>
                <h2 className="text-lg font-black text-zinc-100 tracking-tight">Intrinsic Value Analysis</h2>
                <p className="text-xs font-bold text-zinc-500 uppercase tracking-widest">
                  {data.ticker} · {dataSourceLabel}{filingDate ? ` · Filed ${filingDate}` : ''}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-zinc-900/50 border border-zinc-800/50">
              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Current Price</p>
              <p className="text-2xl font-black font-mono tabular-nums text-zinc-100">${currentPrice.toFixed(2)}</p>
            </div>
            <div className="p-4 rounded-2xl bg-zinc-900/50 border border-zinc-800/50">
              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Authentic Fair Value</p>
              <p className="text-2xl font-black font-mono tabular-nums text-blue-400">
                {averageFairValue !== null ? `$${averageFairValue.toFixed(2)}` : 'Unavailable'}
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-zinc-900/50 border border-zinc-800/50 md:col-span-2 flex items-center justify-between">
              {marginOfSafety !== null ? (
                <>
                  <div>
                    <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Margin of Safety</p>
                    <div className="flex items-center gap-2">
                      <span className={`text-2xl font-black font-mono tabular-nums ${marginOfSafety > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {marginOfSafety > 0 ? '+' : ''}{marginOfSafety.toFixed(2)}%
                      </span>
                      {marginOfSafety > 0 ? <TrendingUp size={20} className="text-emerald-500" /> : <TrendingDown size={20} className="text-rose-500" />}
                    </div>
                  </div>
                  <div className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest ${marginOfSafety > 10 ? 'bg-emerald-500/20 text-emerald-400' : marginOfSafety < -10 ? 'bg-rose-500/20 text-rose-400' : 'bg-amber-500/20 text-amber-400'}`}>
                    {marginOfSafety > 10 ? 'Undervalued' : marginOfSafety < -10 ? 'Overvalued' : 'Fairly Valued'}
                  </div>
                </>
              ) : (
                <div className="text-xs text-zinc-400 leading-relaxed">
                  {fairValueData?.message || `No SEC EDGAR 10-K/10-Q XBRL financial statements apply to ${data.ticker} (ETFs, crypto, FX, or futures do not file corporate XBRL fundamentals).`}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Authentic Pre-calculated Models */}
        <div className="glass-card p-6 lg:col-span-2">
          <h3 className="text-sm font-bold text-zinc-100 mb-4 flex items-center gap-2">
            <Activity size={16} className="text-emerald-500" />
            SEC EDGAR Valuation Models
          </h3>
          {isUnavailable || activeNumericValues.length === 0 ? (
            <div className="p-6 rounded-2xl bg-zinc-950/60 border border-zinc-800 text-center space-y-2">
              <p className="text-xs font-bold text-zinc-300">
                Corporate Fair Value Models Unavailable for {data.ticker}
              </p>
              <p className="text-[11px] text-zinc-500 max-w-md mx-auto">
                {fairValueData?.message || 'We do not fabricate synthetic multiples or cash flows when official SEC EDGAR XBRL fundamentals are unavailable for this asset class.'}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {validModels.map((model, i) => (
                <div key={i} className="p-4 rounded-2xl bg-zinc-950/50 border border-zinc-800 flex items-center justify-between group hover:border-zinc-700 transition-colors">
                  <div className="flex-1">
                    <h4 className="text-xs font-bold text-zinc-200">{model.name}</h4>
                    <p className="text-[10px] text-zinc-500 mt-1">{model.desc}</p>
                  </div>
                  <div className="text-right ml-4">
                    {model.value !== null ? (
                      <>
                        <p className="text-lg font-black font-mono tabular-nums text-zinc-100">${model.value.toFixed(2)}</p>
                        <p className={`text-[10px] font-bold uppercase tracking-widest mt-1 tabular-nums ${model.value > currentPrice ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {(((model.value - currentPrice) / (currentPrice || 1)) * 100).toFixed(1)}% {model.value > currentPrice ? 'Upside' : 'Downside'}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs font-mono text-zinc-500">N/A (EPS/BVPS &le; 0)</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Custom Interactive Calculator (User Assumptions) */}
        <div className="glass-card p-6">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
              <Calculator size={16} className="text-blue-500" />
              Interactive DCF Sensitivity
            </h3>
            <p className="text-[10px] text-zinc-500 mt-0.5">
              User-driven scenario assumptions · Base EPS ${customEps.toFixed(2)}
            </p>
          </div>
          <div className="space-y-4">
            <div>
              <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest block mb-2">
                Expected Growth Rate (%)
              </label>
              <input 
                type="range" 
                min="0" max="30" step="1"
                value={customGrowthRate}
                onChange={(e) => setCustomGrowthRate(Number(e.target.value))}
                className="w-full accent-blue-500"
              />
              <div className="text-right text-xs font-mono tabular-nums text-zinc-300 mt-1">{customGrowthRate}%</div>
            </div>
            <div>
              <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest block mb-2">
                Discount Rate (%)
              </label>
              <input 
                type="range" 
                min="5" max="20" step="1"
                value={customDiscountRate}
                onChange={(e) => setCustomDiscountRate(Number(e.target.value))}
                className="w-full accent-blue-500"
              />
              <div className="text-right text-xs font-mono tabular-nums text-zinc-300 mt-1">{customDiscountRate}%</div>
            </div>
            <div className="pt-4 border-t border-zinc-800">
              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Calculated Scenario Value</p>
              <div className="flex items-end gap-3">
                <span className="text-3xl font-black font-mono tabular-nums text-blue-400">
                  ${customDCFValue.toFixed(2)}
                </span>
                <span className={`text-xs font-bold tabular-nums mb-1 ${customDCFValue > currentPrice ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {currentPrice > 0 ? `${(((customDCFValue - currentPrice) / currentPrice) * 100).toFixed(1)}%` : '--'}
                </span>
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
};

export default FairValueAnalysis;
