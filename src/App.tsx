import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import {
  TrendingUp,
  Brain,
  BarChart3,
  Newspaper,
  History,
  Target,
  Search,
  ShieldCheck,
  Scale,
  FileText,
  Menu,
  X,
  ChevronRight,
  Bot,
  AlertTriangle,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';

/**
 * Dynamic-import wrapper without automatic retry storms on 429/rate-limit.
 * Users can click Retry in the ErrorBoundary to reload a failed module once.
 */
function safeLazy<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  retries: number = 0
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await factory();
      } catch (err) {
        lastError = err;
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Module failed to load');
  });
}

const TradingTerminalView = safeLazy(() => import('./components/terminal/TradingTerminalView').then(m => ({ default: m.TradingTerminalView })));
const InstitutionalSecurityVaultModal = safeLazy(() => import('./components/security/InstitutionalSecurityVaultModal').then(m => ({ default: m.InstitutionalSecurityVaultModal })));
const QuickCommandPalette = safeLazy(() => import('./components/navigation/QuickCommandPalette').then(m => ({ default: m.QuickCommandPalette })));
const QuantAnalysisWorkspace = safeLazy(() => import('./components/quant/QuantAnalysisWorkspace').then(m => ({ default: m.QuantAnalysisWorkspace })));
const AnalystSuiteWorkspace = safeLazy(() => import('./components/analyst/AnalystSuiteWorkspace').then(m => ({ default: m.AnalystSuiteWorkspace })));
const IntradaySuggestiveTradeView = safeLazy(() => import('./components/terminal/IntradaySuggestiveTradeView').then(m => ({ default: m.IntradaySuggestiveTradeView })));
const TraderBrainView = safeLazy(() => import('./components/terminal/TraderBrainView').then(m => ({ default: m.TraderBrainView })));
const BotTraderView = safeLazy(() => import('./components/terminal/BotTraderView').then(m => ({ default: m.BotTraderView })));
const NewsCatalystView = safeLazy(() => import('./components/terminal/NewsCatalystView').then(m => ({ default: m.NewsCatalystView })));
const TradeJournalView = safeLazy(() => import('./components/terminal/TradeJournalView').then(m => ({ default: m.TradeJournalView })));
const InstitutionalRiskTearSheet = safeLazy(() => import('./components/terminal/InstitutionalRiskTearSheet').then(m => ({ default: m.InstitutionalRiskTearSheet })));
const TermsAndConditionsView = safeLazy(() => import('./components/legal/TermsAndConditionsView').then(m => ({ default: m.TermsAndConditionsView })));
const DataValidationChecklistView = safeLazy(() => import('./components/validation/DataValidationChecklistView').then(m => ({ default: m.DataValidationChecklistView })));
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineConnectivityBanner } from './components/OfflineConnectivityBanner';
import { ToastProvider, useToast } from './components/ui/ToastProvider';
import { quantTraderBrain, TraderBrainState } from './services/QuantTraderBrain';
import { securityVaultService, VaultState } from './services/securityVaultService';

type AppTab = 'terminal' | 'quant' | 'analyst' | 'intraday' | 'brain' | 'bot' | 'news' | 'journal' | 'validation' | 'terms';

const NAV_GROUPS: Array<{
  label: string;
  items: Array<{ id: AppTab; label: string; icon: React.ComponentType<{ className?: string }> }>;
}> = [
  {
    label: 'Markets',
    items: [
      { id: 'terminal', label: 'Terminal', icon: BarChart3 },
      { id: 'intraday', label: 'Intraday Picks', icon: Target },
    ],
  },
  {
    label: 'Research',
    items: [
      { id: 'quant', label: 'Quant Analysis', icon: TrendingUp },
      { id: 'analyst', label: 'AI Analyst', icon: FileText },
      { id: 'news', label: 'Global News', icon: Newspaper },
    ],
  },
  {
    label: 'Portfolio',
    items: [
      { id: 'journal', label: 'Trade Log', icon: History },
      { id: 'brain', label: 'Trader Brain', icon: Brain },
      { id: 'bot', label: 'Bot Trader', icon: Bot },
      { id: 'validation', label: 'Data & Tests', icon: ShieldCheck },
    ],
  },
];

const TAB_LABELS: Record<AppTab, string> = {
  terminal: 'Terminal',
  quant: 'Quant Analysis',
  analyst: 'AI Analyst',
  intraday: 'Intraday Picks',
  brain: 'Trader Brain',
  bot: 'Bot Trader',
  news: 'Global News',
  journal: 'Trade Log',
  validation: 'Data & Validation',
  terms: 'Terms & Disclaimers',
};

const getInitialTicker = (): string => {
  try {
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      const urlTicker = urlParams.get('ticker') || urlParams.get('symbol');
      if (urlTicker && urlTicker.trim()) return urlTicker.trim().toUpperCase();
      const saved = localStorage.getItem('quant_terminal_active_ticker');
      if (saved && saved.trim()) return saved.trim().toUpperCase();
    }
  } catch {
    // ignore storage errors
  }
  return 'NVDA';
};

function AppShell() {
  const { notify } = useToast();
  const [activeTab, setActiveTab] = useState<AppTab>('terminal');
  const [selectedTicker, setSelectedTicker] = useState<string>(getInitialTicker);
  const [pendingTerminalSubTab, setPendingTerminalSubTab] = useState<string | null>(null);
  const [brainState, setBrainState] = useState<TraderBrainState>(() => quantTraderBrain.getState());
  const [vaultState, setVaultState] = useState<VaultState>(() => securityVaultService.getState());
  const [isGlobalTearSheetOpen, setIsGlobalTearSheetOpen] = useState(false);
  const [isVaultModalOpen, setIsVaultModalOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [routeRetryKey, setRouteRetryKey] = useState(0);

  const handleSelectTicker = useCallback((ticker: string) => {
    const clean = ticker.trim().toUpperCase();
    if (!clean) return;
    setSelectedTicker(clean);
    try {
      localStorage.setItem('quant_terminal_active_ticker', clean);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.set('ticker', clean);
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // ignore
    }
  }, []);

  const navigateTo = useCallback((tab: AppTab) => {
    setActiveTab(tab);
    setIsMobileNavOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    const unsubBrain = quantTraderBrain.subscribe(setBrainState);
    const unsubVault = securityVaultService.subscribe(setVaultState);

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setIsMobileNavOpen(false);
      }
    };
    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setIsMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      unsubBrain();
      unsubVault();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.style.overflow = isMobileNavOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobileNavOpen]);

  const displayEquity = brainState.stats.capital;
  const displayLabel = 'Theoretical Ledger (Sim)';

  const SidebarContent = (
    <div className="flex flex-col h-full bg-zinc-950 border-r border-zinc-800/90">
      {/* Brand row */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-zinc-800/80 shrink-0">
        <button
          type="button"
          onClick={() => navigateTo('terminal')}
          className="text-base font-semibold tracking-tight text-zinc-50 whitespace-nowrap shrink-0 flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded"
        >
          <span className="w-6 h-6 rounded-md bg-emerald-600 text-white inline-flex items-center justify-center shrink-0">
            <BarChart3 className="w-3.5 h-3.5" />
          </span>
          <span>QuantTrade</span>
        </button>
        <button
          type="button"
          onClick={() => setIsMobileNavOpen(false)}
          className="lg:hidden p-1.5 text-zinc-400 hover:text-zinc-100 rounded-md"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Main Nav Groups */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5 custom-scrollbar">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="space-y-1">
            <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-500">
              {group.label}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`w-full min-h-[44px] lg:min-h-[38px] px-3 py-2 rounded-lg text-sm font-medium flex items-center justify-between transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-zinc-800/90 text-zinc-50'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-emerald-400' : 'text-zinc-500'}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ))}

        {/* Quick Tools */}
        <div className="pt-4 border-t border-zinc-800/80 space-y-1">
          <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-500">Tools</div>
          <button
            type="button"
            onClick={() => {
              setIsMobileNavOpen(false);
              setIsGlobalTearSheetOpen(true);
            }}
            className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 flex items-center gap-2.5 transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <span>Risk Tear Sheet</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsMobileNavOpen(false);
              setIsVaultModalOpen(true);
            }}
            className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 flex items-center justify-between transition-colors whitespace-nowrap"
          >
            <span className="flex items-center gap-2.5">
              <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${vaultState.isUnlocked ? 'text-emerald-400' : 'text-zinc-500'}`} />
              <span>Security Vault</span>
            </span>
            <span className="text-[10px] text-zinc-500 font-mono">
              {vaultState.isUnlocked ? 'Open' : vaultState.isConfigured ? 'Locked' : 'Setup'}
            </span>
          </button>
          <a
            href="./QuantTrade_Pro_Architecture_Guide.pdf"
            download="QuantTrade_Pro_Architecture_Guide.pdf"
            className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 flex items-center gap-2.5 transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <span>Architecture PDF</span>
          </a>
          <button
            type="button"
            onClick={() => navigateTo('terms')}
            className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
              activeTab === 'terms'
                ? 'bg-zinc-800/90 text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900'
            }`}
          >
            <Scale className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <span>Terms &amp; Notices</span>
          </button>
        </div>
      </nav>

      {/* Account Snapshot Footer */}
      <div className="p-3 border-t border-zinc-800/80 space-y-2.5 shrink-0">
        <div className="px-2.5 py-2 rounded-lg bg-zinc-900/70 border border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] text-zinc-500 truncate">{displayLabel}</div>
            <div className="text-sm font-mono tabular-nums font-semibold text-zinc-100 truncate">
              ${displayEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigateTo('bot')}
            className="text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap shrink-0"
          >
            Sim Bot
          </button>
        </div>
        <PWAInstallButton />
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full max-w-full bg-zinc-950 text-zinc-100 font-sans antialiased flex overflow-x-clip">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-56 shrink-0 sticky top-0 h-screen z-30">
        {SidebarContent}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {isMobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={() => setIsMobileNavOpen(false)}
          />
          <aside className="relative w-72 max-w-[84vw] h-full z-10 shadow-2xl">
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Right Column: Header + Main Content */}
      <div className="flex-1 min-w-0 w-full flex flex-col min-h-screen">
        <OfflineConnectivityBanner />

        {/* Compact Single-Row Top Header (56px) */}
        <header className="h-14 sticky top-0 z-30 bg-zinc-950/95 backdrop-blur-md border-b border-zinc-800/80 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-3 w-full min-w-0">
          {/* Left: Hamburger + Breadcrumb */}
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setIsMobileNavOpen(true)}
              className="lg:hidden min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-200 hover:text-white shrink-0"
              aria-label="Open navigation menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 text-sm min-w-0 whitespace-nowrap">
              <span className="font-semibold text-zinc-100 truncate">{TAB_LABELS[activeTab]}</span>
              {(activeTab === 'terminal' || activeTab === 'quant' || activeTab === 'analyst') && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setIsCommandPaletteOpen(true)}
                    className="font-mono text-xs text-emerald-400 hover:text-emerald-300 truncate max-w-[80px] sm:max-w-none"
                    title="Switch active symbol"
                  >
                    {selectedTicker}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Right: Search + Simulation Mode Indicator */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsCommandPaletteOpen(true)}
              className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
              title="Search ticker, workspace, or tool (Cmd+K / Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Search…</span>
              <kbd className="hidden md:inline text-[10px] font-mono text-zinc-500 border border-zinc-700 px-1 rounded">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => navigateTo('bot')}
              className="min-h-[36px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 border bg-amber-500/10 border-amber-500/35 text-amber-300 hover:bg-amber-500/20"
              title="Theoretical paper simulation only — no brokerage connection"
            >
              <Bot className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Simulation Only</span>
              <span className="sm:hidden">Sim</span>
            </button>
          </div>
        </header>

        {/* Prominent Plain-Language Legal & Simulation Disclaimer Banner */}
        <div
          role="note"
          aria-label="Simulation and no financial advice disclaimer"
          className="bg-amber-500/10 border-b border-amber-500/30 px-3 sm:px-6 py-2 text-[11px] sm:text-xs text-amber-200 flex items-start sm:items-center gap-2"
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <p className="leading-snug">
            <strong className="font-semibold text-amber-100">THEORETICAL / PAPER SIMULATION ONLY — No brokerage connection, no real money, no orders placed.</strong>{' '}
            Educational analytics only, not financial advice. Free public market feeds may be delayed or inaccurate. Simulated and backtested results are hypothetical and do not predict future performance.
          </p>
        </div>

        {/* Main Workspace Container */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-5 min-w-0">
          <ErrorBoundary
            key={`${activeTab}-${routeRetryKey}`}
            compact
            scopeLabel={TAB_LABELS[activeTab]}
            onRetry={() => setRouteRetryKey((k) => k + 1)}
            onGoHome={() => navigateTo('terminal')}
          >
          <Suspense
            fallback={
              <div className="min-h-[40vh] flex items-center justify-center text-xs font-mono text-zinc-400">
                Loading workspace…
              </div>
            }
          >
            {activeTab === 'terminal' && (
              <TradingTerminalView
                selectedTicker={selectedTicker}
                onSelectTicker={handleSelectTicker}
                onNavigateToBrain={() => navigateTo('brain')}
                externalSubTab={pendingTerminalSubTab}
                onExternalSubTabHandled={() => setPendingTerminalSubTab(null)}
              />
            )}

            {activeTab === 'quant' && (
              <QuantAnalysisWorkspace
                selectedTicker={selectedTicker}
                onSelectTicker={handleSelectTicker}
                onNavigateToTerminal={() => navigateTo('terminal')}
                onNavigateToAnalyst={() => navigateTo('analyst')}
              />
            )}

            {activeTab === 'analyst' && (
              <AnalystSuiteWorkspace
                selectedTicker={selectedTicker}
                onSelectTicker={handleSelectTicker}
                onNavigateToQuant={() => navigateTo('quant')}
              />
            )}

            {activeTab === 'intraday' && (
              <IntradaySuggestiveTradeView
                onNavigateToTerminal={(ticker) => {
                  handleSelectTicker(ticker);
                  navigateTo('terminal');
                }}
                onTradeExecuted={(msg) => {
                  notify(msg, 'success');
                }}
              />
            )}

            {activeTab === 'brain' && (
              <TraderBrainView
                selectedTicker={selectedTicker}
                onSelectTicker={handleSelectTicker}
                onNavigateToTerminal={() => navigateTo('terminal')}
                onNavigateToNews={() => navigateTo('news')}
                onNavigateToBot={() => navigateTo('bot')}
              />
            )}

            {activeTab === 'bot' && (
              <BotTraderView
                selectedTicker={selectedTicker}
                onSelectTicker={handleSelectTicker}
                onNavigateToBrain={() => navigateTo('brain')}
              />
            )}

            {activeTab === 'news' && (
              <NewsCatalystView
                onSelectTicker={(ticker) => {
                  handleSelectTicker(ticker);
                  navigateTo('terminal');
                }}
              />
            )}

            {activeTab === 'journal' && (
              <TradeJournalView
                onSelectTicker={(ticker) => {
                  handleSelectTicker(ticker);
                  navigateTo('terminal');
                }}
              />
            )}

            {activeTab === 'validation' && (
              <DataValidationChecklistView />
            )}

            {activeTab === 'terms' && (
              <TermsAndConditionsView onNavigateToTerminal={() => navigateTo('terminal')} />
            )}
          </Suspense>
          </ErrorBoundary>
        </main>

        {/* Quiet Institutional Footer */}
        <footer className="border-t border-zinc-800/80 py-5 px-4 sm:px-6 lg:px-8 mt-auto">
          <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-zinc-500">
            <p className="leading-relaxed max-w-2xl">
              Educational and informational only — not financial advice. Market data uses free public feeds (may be delayed or throttled). Projections, Monte Carlo distributions, and backtests are probabilistic estimates and historical simulations, not guarantees of future returns.
            </p>
            <div className="flex flex-wrap items-center gap-4 shrink-0">
              <button type="button" onClick={() => navigateTo('validation')} className="hover:text-zinc-300 transition-colors">
                Data &amp; Tests
              </button>
              <button type="button" onClick={() => navigateTo('terms')} className="hover:text-zinc-300 transition-colors">
                Terms
              </button>
              <a
                href="./QuantTrade_Pro_Architecture_Guide.pdf"
                download="QuantTrade_Pro_Architecture_Guide.pdf"
                className="hover:text-zinc-300 transition-colors"
              >
                Architecture PDF
              </a>
              <span>&copy; 2026 QuantTrade Pro</span>
            </div>
          </div>
        </footer>
      </div>

      {/* Modals & Command Palette */}
      {isGlobalTearSheetOpen && (
        <Suspense fallback={null}>
          <InstitutionalRiskTearSheet
            isOpen={isGlobalTearSheetOpen}
            onClose={() => setIsGlobalTearSheetOpen(false)}
            selectedTicker={selectedTicker}
          />
        </Suspense>
      )}

      {isVaultModalOpen && (
        <Suspense fallback={null}>
          <InstitutionalSecurityVaultModal
            isOpen={isVaultModalOpen}
            onClose={() => setIsVaultModalOpen(false)}
          />
        </Suspense>
      )}

      {isCommandPaletteOpen && (
        <Suspense fallback={null}>
          <QuickCommandPalette
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            onSelectTicker={handleSelectTicker}
            onNavigateTab={(tab) => navigateTo(tab)}
            onSelectTerminalSubTab={(subTab) => {
              setPendingTerminalSubTab(subTab);
              setActiveTab('terminal');
              setIsMobileNavOpen(false);
            }}
            onOpenVault={() => setIsVaultModalOpen(true)}
            onOpenTearSheet={() => setIsGlobalTearSheetOpen(true)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AppShell />
      </ToastProvider>
    </ErrorBoundary>
  );
}
