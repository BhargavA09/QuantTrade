import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  RefreshCw,
  LogOut,
  ArrowUpRight,
  ArrowDownRight,
  Lock,
  CheckCircle2,
  AlertTriangle,
  X,
  Clock,
  ExternalLink,
} from 'lucide-react';
import {
  brokerService,
  BrokerAccount,
  BrokerClock,
  BrokerOrder,
  BrokerPosition,
  BrokerQuote,
  BrokerStatus,
} from '../../services/brokerService';
import { useToast } from '../ui/ToastProvider';

interface BrokerageWorkspaceProps {
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  onNavigateToTerminal: () => void;
}

const fmtCurrency = (val: number) =>
  val.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const BrokerageWorkspace: React.FC<BrokerageWorkspaceProps> = ({
  selectedTicker,
  onSelectTicker,
  onNavigateToTerminal,
}) => {
  const { notify } = useToast();
  const [status, setStatus] = useState<BrokerStatus>(() => brokerService.getStatusSnapshot());
  const [account, setAccount] = useState<BrokerAccount | null>(null);
  const [clock, setClock] = useState<BrokerClock | null>(null);
  const [positions, setPositions] = useState<BrokerPosition[]>([]);
  const [orders, setOrders] = useState<BrokerOrder[]>([]);
  const [orderFilter, setOrderFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [activeBookTab, setActiveBookTab] = useState<'positions' | 'orders'>('positions');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Connect form
  const [keyId, setKeyId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [paperMode, setPaperMode] = useState(true);
  const [label, setLabel] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  // Order Ticket state
  const [orderSymbol, setOrderSymbol] = useState(selectedTicker || 'AAPL');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [orderType, setOrderType] = useState<'market' | 'limit' | 'stop' | 'stop_limit'>('market');
  const [tif, setTif] = useState<'day' | 'gtc' | 'ioc' | 'fok'>('day');
  const [qty, setQty] = useState('1');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [quote, setQuote] = useState<BrokerQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [confirmCloseSymbol, setConfirmCloseSymbol] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);

  useEffect(() => {
    const unsub = brokerService.subscribe(setStatus);
    brokerService.refreshStatus();
    return unsub;
  }, []);

  useEffect(() => {
    if (selectedTicker) setOrderSymbol(selectedTicker.toUpperCase());
  }, [selectedTicker]);

  const loadWorkspaceData = useCallback(async (filter: 'all' | 'open' | 'closed' = orderFilter) => {
    setLoading(true);
    setError(null);
    try {
      const [acctRes, posRes, ordRes] = await Promise.all([
        brokerService.fetchAccount(),
        brokerService.fetchPositions(),
        brokerService.fetchOrders(filter),
      ]);
      setAccount(acctRes.account);
      setClock(acctRes.clock);
      setPositions(posRes);
      setOrders(ordRes);
    } catch (err: any) {
      setError(err?.message || 'Failed to sync brokerage data.');
    } finally {
      setLoading(false);
    }
  }, [orderFilter]);

  useEffect(() => {
    if (status.connected) {
      loadWorkspaceData(orderFilter);
    }
  }, [status.connected, orderFilter, loadWorkspaceData]);

  const fetchLiveQuote = useCallback(async (sym: string) => {
    const clean = sym.trim().toUpperCase();
    if (!clean || !status.connected) return;
    setQuoteLoading(true);
    try {
      const q = await brokerService.fetchQuote(clean);
      setQuote(q);
      if (orderType !== 'market' && !limitPrice) {
        setLimitPrice(q.price.toFixed(2));
      }
    } catch {
      setQuote(null);
    } finally {
      setQuoteLoading(false);
    }
  }, [status.connected, orderType, limitPrice]);

  useEffect(() => {
    if (status.connected && orderSymbol.trim()) {
      const t = window.setTimeout(() => fetchLiveQuote(orderSymbol), 250);
      return () => window.clearTimeout(t);
    }
  }, [status.connected, orderSymbol, fetchLiveQuote]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectError(null);
    setConnecting(true);
    try {
      await brokerService.connect({
        keyId: keyId.trim(),
        secretKey: secretKey.trim(),
        paper: paperMode,
        label: label.trim() || undefined,
      });
      setKeyId('');
      setSecretKey('');
      notify(`Connected to ${paperMode ? 'Alpaca Paper' : 'Alpaca Live'} brokerage.`, 'success');
    } catch (err: any) {
      setConnectError(err?.message || 'Could not authenticate with Alpaca.');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await brokerService.disconnect();
    setAccount(null);
    setPositions([]);
    setOrders([]);
    setQuote(null);
    notify('Disconnected brokerage session and cleared keys from server memory.', 'info');
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericQty = Number(qty);
    if (!orderSymbol.trim() || !Number.isFinite(numericQty) || numericQty <= 0) {
      notify('Enter a valid ticker symbol and positive share quantity.', 'error');
      return;
    }
    setSubmittingOrder(true);
    try {
      const created = await brokerService.createOrder({
        symbol: orderSymbol.trim().toUpperCase(),
        side,
        type: orderType,
        timeInForce: tif,
        qty: numericQty,
        limitPrice: orderType === 'limit' || orderType === 'stop_limit' ? Number(limitPrice) : undefined,
        stopPrice: orderType === 'stop' || orderType === 'stop_limit' ? Number(stopPrice) : undefined,
      });
      notify(`Order submitted: ${created.side.toUpperCase()} ${created.qty} ${created.symbol} (${created.status}).`, 'success');
      setActiveBookTab('orders');
      await loadWorkspaceData(orderFilter);
    } catch (err: any) {
      notify(err?.message || 'Order rejected by brokerage.', 'error');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setCancelingId(orderId);
    try {
      await brokerService.cancelOrder(orderId);
      notify('Order canceled.', 'success');
      await loadWorkspaceData(orderFilter);
    } catch (err: any) {
      notify(err?.message || 'Failed to cancel order.', 'error');
    } finally {
      setCancelingId(null);
    }
  };

  const handleClosePosition = async (symbol: string) => {
    try {
      await brokerService.closePosition(symbol);
      setConfirmCloseSymbol(null);
      notify(`Submitted market close order for ${symbol}.`, 'success');
      await loadWorkspaceData(orderFilter);
    } catch (err: any) {
      notify(err?.message || `Failed to close ${symbol}.`, 'error');
    }
  };

  const estimatedTotal = (() => {
    const q = Number(qty);
    if (!Number.isFinite(q) || q <= 0) return null;
    const refPx = orderType === 'limit' && Number(limitPrice) > 0
      ? Number(limitPrice)
      : orderType === 'stop' && Number(stopPrice) > 0
        ? Number(stopPrice)
        : quote?.price || 0;
    return refPx > 0 ? q * refPx : null;
  })();

  if (!status.connected) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-zinc-800">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold text-zinc-50 tracking-tight">Brokerage Connection</h1>
            <p className="text-sm text-zinc-400 max-w-2xl">
              Connect an Alpaca Markets Paper or Live account to pull real equity, buying power, positions, IEX quotes, and submit orders directly through the server-side proxy.
            </p>
          </div>
          <a
            href="https://app.alpaca.markets/signup"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap shrink-0"
          >
            <span>Get free Paper API keys</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <form
            onSubmit={handleConnect}
            className="lg:col-span-7 min-w-0 bg-zinc-900/60 border border-zinc-800 rounded-xl p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-zinc-100">Alpaca Markets Credentials</h2>
                <p className="text-xs text-zinc-400 mt-0.5">Keys stay strictly in server memory for your session and are never exposed to browser storage.</p>
              </div>
              <div className="inline-flex p-1 rounded-lg bg-zinc-950 border border-zinc-800 shrink-0 self-start">
                <button
                  type="button"
                  onClick={() => setPaperMode(true)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    paperMode ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Paper Trading
                </button>
                <button
                  type="button"
                  onClick={() => setPaperMode(false)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    !paperMode ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Live Account
                </button>
              </div>
            </div>

            {!paperMode && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>Live mode routes orders to real capital on api.alpaca.markets. Double-check order quantities and prices before submitting.</span>
              </div>
            )}

            {connectError && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{connectError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300 block">API Key ID</label>
                <input
                  type="text"
                  value={keyId}
                  onChange={(e) => setKeyId(e.target.value)}
                  placeholder={paperMode ? 'PK...' : 'AK...'}
                  autoComplete="off"
                  required
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-600 font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300 block">Secret Key</label>
                <input
                  type="password"
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  placeholder="Enter Alpaca secret key"
                  autoComplete="off"
                  required
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-600 font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300 block">Account Label (Optional)</label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={paperMode ? 'Main Paper Account' : 'Live Trading Account'}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
              <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
                <Lock className="w-3.5 h-3.5" />
                Proxied via /api/broker/* (12h session TTL)
              </span>
              <button
                type="submit"
                disabled={connecting}
                className="min-h-[42px] px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                {connecting ? 'Verifying...' : `Connect ${paperMode ? 'Paper' : 'Live'} Account`}
              </button>
            </div>
          </form>

          <div className="lg:col-span-5 min-w-0 bg-zinc-900/40 border border-zinc-800 rounded-xl p-5 sm:p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <h2 className="text-base font-semibold text-zinc-100">What Unlocks Once Connected</h2>
              <ul className="space-y-3 text-sm text-zinc-400">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>Live account equity, cash, Reg-T buying power, and daily P&amp;L synced into the app header.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>Real Alpaca IEX bid/ask snapshots and bar history for US equities and ETFs.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>Market, Limit, Stop, and Stop-Limit order execution with live position flattening and cancel controls.</span>
                </li>
              </ul>
            </div>

            <div className="pt-4 border-t border-zinc-800 space-y-2 text-xs text-zinc-400">
              <p className="font-medium text-zinc-300">Server Environment Option</p>
              <p>
                You can also configure <span className="font-mono text-zinc-200">APCA_API_KEY_ID</span>,{' '}
                <span className="font-mono text-zinc-200">APCA_API_SECRET_KEY</span>, and{' '}
                <span className="font-mono text-zinc-200">APCA_PAPER=true</span> on the server so the account connects automatically on startup.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-zinc-800">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap text-xs text-zinc-400">
            <Building2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-zinc-200 font-medium">{account?.label || status.label || 'Alpaca'}</span>
            <span aria-hidden="true">·</span>
            <span>{status.paper ? 'Paper Account' : 'Live Account'}</span>
            {account?.accountNumber && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{account.accountNumber}</span>
              </>
            )}
            {clock && (
              <>
                <span aria-hidden="true">·</span>
                <span className={clock.isOpen ? 'text-emerald-400 font-medium' : 'text-zinc-400'}>
                  {clock.isOpen ? 'Market Open' : 'Market Closed'}
                </span>
              </>
            )}
          </div>
          <h1 className="text-2xl font-semibold text-zinc-50 tracking-tight">Brokerage Execution Desk</h1>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => loadWorkspaceData(orderFilter)}
            disabled={loading}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleDisconnect}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-rose-950/50 border border-zinc-800 hover:border-rose-500/40 text-xs font-medium text-zinc-300 hover:text-rose-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Disconnect</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            {error}
          </span>
          <button onClick={() => setError(null)} className="text-rose-300 hover:text-white"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Account Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs text-zinc-400">Net Equity</span>
          <div className="text-xl font-semibold text-zinc-50 font-mono tabular-nums">
            {account ? fmtCurrency(account.equity) : '—'}
          </div>
          {account && (
            <div className={`text-xs font-mono tabular-nums inline-flex items-center gap-1 ${account.dayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {account.dayPnl >= 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
              {account.dayPnl >= 0 ? '+' : ''}{fmtCurrency(account.dayPnl)} ({account.dayPnlPct >= 0 ? '+' : ''}{account.dayPnlPct.toFixed(2)}%)
            </div>
          )}
        </div>

        <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs text-zinc-400">Buying Power</span>
          <div className="text-xl font-semibold text-zinc-50 font-mono tabular-nums">
            {account ? fmtCurrency(account.buyingPower) : '—'}
          </div>
          <span className="text-xs text-zinc-500 font-mono tabular-nums">
            Margin {account?.multiplier || '1'}x
          </span>
        </div>

        <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs text-zinc-400">Cash Balance</span>
          <div className="text-xl font-semibold text-zinc-50 font-mono tabular-nums">
            {account ? fmtCurrency(account.cash) : '—'}
          </div>
          <span className="text-xs text-zinc-500 font-mono tabular-nums">
            Day trades: {account?.daytradeCount ?? 0}/3
          </span>
        </div>

        <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs text-zinc-400">Market Session</span>
          <div className={`text-xl font-semibold ${clock?.isOpen ? 'text-emerald-400' : 'text-zinc-200'}`}>
            {clock ? (clock.isOpen ? 'Open' : 'Closed') : '—'}
          </div>
          <span className="text-xs text-zinc-500 inline-flex items-center gap-1 truncate max-w-full">
            <Clock className="w-3 h-3 shrink-0" />
            {clock ? (clock.isOpen ? `Closes ${fmtTime(clock.nextClose)}` : `Opens ${fmtTime(clock.nextOpen)}`) : 'Syncing clock'}
          </span>
        </div>
      </div>

      {/* Main Split: Order Ticket + Positions / Orders */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Order Ticket */}
        <form
          onSubmit={handleSubmitOrder}
          className="lg:col-span-4 min-w-0 bg-zinc-900/60 border border-zinc-800 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-zinc-100">Order Ticket</h2>
            <span className="text-xs text-zinc-400 font-mono tabular-nums">
              {quoteLoading ? 'Quoting…' : quote ? `$${quote.price.toFixed(2)}` : '—'}
            </span>
          </div>

          <div className="grid grid-cols-2 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
            <button
              type="button"
              onClick={() => setSide('buy')}
              className={`min-h-[38px] text-xs font-medium rounded-md transition-colors ${
                side === 'buy' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Buy
            </button>
            <button
              type="button"
              onClick={() => setSide('sell')}
              className={`min-h-[38px] text-xs font-medium rounded-md transition-colors ${
                side === 'sell' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Sell
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400 block">Symbol</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={orderSymbol}
                onChange={(e) => setOrderSymbol(e.target.value.toUpperCase())}
                placeholder="AAPL"
                className="flex-1 min-w-0 min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 font-mono uppercase focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => {
                  if (orderSymbol.trim()) {
                    onSelectTicker(orderSymbol.trim().toUpperCase());
                    onNavigateToTerminal();
                  }
                }}
                className="min-h-[40px] px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 whitespace-nowrap"
              >
                Chart
              </button>
            </div>
            {quote && (
              <div className="flex items-center justify-between text-xs text-zinc-500 font-mono tabular-nums pt-0.5">
                <span>Bid {quote.bid > 0 ? `$${quote.bid.toFixed(2)}` : '—'}</span>
                <span>Ask {quote.ask > 0 ? `$${quote.ask.toFixed(2)}` : '—'}</span>
                <span className={quote.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {quote.changePercent >= 0 ? '+' : ''}{quote.changePercent.toFixed(2)}%
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400 block">Order Type</label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as any)}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="market">Market</option>
                <option value="limit">Limit</option>
                <option value="stop">Stop</option>
                <option value="stop_limit">Stop Limit</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400 block">Time in Force</label>
              <select
                value={tif}
                onChange={(e) => setTif(e.target.value as any)}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="day">Day</option>
                <option value="gtc">GTC</option>
                <option value="ioc">IOC</option>
                <option value="fok">FOK</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400 block">Quantity (Shares)</label>
            <input
              type="number"
              step="any"
              min="0.0001"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 font-mono tabular-nums focus:outline-none focus:border-emerald-500"
            />
          </div>

          {(orderType === 'limit' || orderType === 'stop_limit') && (
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400 block">Limit Price ($)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                placeholder="0.00"
                required
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 font-mono tabular-nums focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {(orderType === 'stop' || orderType === 'stop_limit') && (
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400 block">Stop Price ($)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={stopPrice}
                onChange={(e) => setStopPrice(e.target.value)}
                placeholder="0.00"
                required
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 font-mono tabular-nums focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div className="pt-3 border-t border-zinc-800 flex items-center justify-between text-xs">
            <span className="text-zinc-400">Estimated Total</span>
            <span className="font-mono tabular-nums text-zinc-100 font-medium">
              {estimatedTotal !== null ? fmtCurrency(estimatedTotal) : '—'}
            </span>
          </div>

          <button
            type="submit"
            disabled={submittingOrder}
            className={`w-full min-h-[44px] py-2.5 px-4 rounded-lg text-sm font-medium text-white transition-colors disabled:opacity-50 ${
              side === 'buy' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-rose-600 hover:bg-rose-500'
            }`}
          >
            {submittingOrder
              ? 'Submitting...'
              : `${side === 'buy' ? 'Place Buy Order' : 'Place Sell Order'} · ${orderSymbol || '—'}`}
          </button>
        </form>

        {/* Positions & Orders Blotter */}
        <div className="lg:col-span-8 min-w-0 bg-zinc-900/60 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-800">
            <div className="inline-flex p-1 rounded-lg bg-zinc-950 border border-zinc-800 self-start">
              <button
                type="button"
                onClick={() => setActiveBookTab('positions')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeBookTab === 'positions' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Positions ({positions.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveBookTab('orders')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeBookTab === 'orders' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Orders ({orders.length})
              </button>
            </div>

            {activeBookTab === 'orders' && (
              <div className="inline-flex p-1 rounded-lg bg-zinc-950 border border-zinc-800 self-start sm:self-auto">
                {(['all', 'open', 'closed'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setOrderFilter(f)}
                    className={`px-2.5 py-1 text-xs font-medium rounded capitalize transition-colors whitespace-nowrap ${
                      orderFilter === f ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            )}
          </div>

          {activeBookTab === 'positions' ? (
            <div className="overflow-x-auto">
              {positions.length === 0 ? (
                <div className="py-12 px-6 text-center space-y-2">
                  <p className="text-sm font-medium text-zinc-300">No open brokerage positions</p>
                  <p className="text-xs text-zinc-500">Use the Order Ticket to submit a market or limit order on your Alpaca account.</p>
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                      <th className="py-2.5 px-4 font-medium">Symbol</th>
                      <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                      <th className="py-2.5 px-3 font-medium text-right">Avg Entry</th>
                      <th className="py-2.5 px-3 font-medium text-right">Price</th>
                      <th className="py-2.5 px-3 font-medium text-right">Mkt Value</th>
                      <th className="py-2.5 px-3 font-medium text-right">Unrealized P&amp;L</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {positions.map((pos) => (
                      <tr key={pos.assetId} className="hover:bg-zinc-800/30 transition-colors">
                        <td className="py-3 px-4 font-mono font-medium text-zinc-100">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectTicker(pos.symbol);
                              onNavigateToTerminal();
                            }}
                            className="hover:text-emerald-400 hover:underline transition-colors"
                          >
                            {pos.symbol}
                          </button>
                          <span className="ml-2 text-zinc-500 font-sans capitalize">{pos.side}</span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-200">{pos.qty}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-400">${pos.avgEntryPrice.toFixed(2)}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-200">${pos.currentPrice.toFixed(2)}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-200">{fmtCurrency(pos.marketValue)}</td>
                        <td className={`py-3 px-3 text-right font-mono tabular-nums font-medium ${pos.unrealizedPl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {pos.unrealizedPl >= 0 ? '+' : ''}{fmtCurrency(pos.unrealizedPl)} ({pos.unrealizedPlpc >= 0 ? '+' : ''}{pos.unrealizedPlpc.toFixed(2)}%)
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {confirmCloseSymbol === pos.symbol ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleClosePosition(pos.symbol)}
                                className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmCloseSymbol(null)}
                                className="px-2 py-1 rounded bg-zinc-800 text-zinc-300 text-xs"
                              >
                                Keep
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmCloseSymbol(pos.symbol)}
                              className="px-2.5 py-1 rounded border border-zinc-700 hover:border-rose-500/50 text-zinc-300 hover:text-rose-300 text-xs transition-colors"
                            >
                              Close
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              {orders.length === 0 ? (
                <div className="py-12 px-6 text-center space-y-2">
                  <p className="text-sm font-medium text-zinc-300">No {orderFilter === 'all' ? '' : orderFilter} orders found</p>
                  <p className="text-xs text-zinc-500">Orders placed from the Order Ticket or directly in Alpaca appear here.</p>
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                      <th className="py-2.5 px-4 font-medium">Symbol</th>
                      <th className="py-2.5 px-3 font-medium">Side / Type</th>
                      <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                      <th className="py-2.5 px-3 font-medium text-right">Price</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                      <th className="py-2.5 px-3 font-medium">Submitted</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {orders.map((ord) => {
                      const canCancel = ['new', 'accepted', 'partially_filled', 'pending_new', 'held'].includes(ord.status);
                      return (
                        <tr key={ord.id} className="hover:bg-zinc-800/30 transition-colors">
                          <td className="py-3 px-4 font-mono font-medium text-zinc-100">{ord.symbol}</td>
                          <td className="py-3 px-3">
                            <span className={ord.side === 'buy' ? 'text-emerald-400 font-medium capitalize' : 'text-rose-400 font-medium capitalize'}>
                              {ord.side}
                            </span>
                            <span className="text-zinc-500 ml-1.5 capitalize">{ord.type.replace('_', ' ')}</span>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-200">
                            {ord.qty ?? '—'}{ord.filledQty > 0 && ord.qty && ord.filledQty < ord.qty ? ` (${ord.filledQty})` : ''}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-zinc-300">
                            {ord.filledAvgPrice ? `$${ord.filledAvgPrice.toFixed(2)}` : ord.limitPrice ? `Lmt $${ord.limitPrice.toFixed(2)}` : ord.stopPrice ? `Stp $${ord.stopPrice.toFixed(2)}` : 'Market'}
                          </td>
                          <td className="py-3 px-3 capitalize text-zinc-300">{ord.status.replace('_', ' ')}</td>
                          <td className="py-3 px-3 text-zinc-500 whitespace-nowrap">{fmtTime(ord.submittedAt)}</td>
                          <td className="py-3 px-4 text-right">
                            {canCancel ? (
                              <button
                                type="button"
                                disabled={cancelingId === ord.id}
                                onClick={() => handleCancelOrder(ord.id)}
                                className="px-2.5 py-1 rounded border border-zinc-700 hover:border-rose-500/50 text-zinc-300 hover:text-rose-300 text-xs transition-colors disabled:opacity-50"
                              >
                                {cancelingId === ord.id ? 'Canceling…' : 'Cancel'}
                              </button>
                            ) : (
                              <span className="text-zinc-600">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
