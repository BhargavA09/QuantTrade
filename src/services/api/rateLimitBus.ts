/**
 * Global Rate-Limit & Degraded-Mode State Bus
 *
 * Tracks HTTP 429 / upstream degradation so the app shell can immediately
 * display a clear banner with cached/offline fallback and a manual Retry button.
 * Never triggers automatic retries on 429.
 */

export interface RateLimitState {
  isRateLimited: boolean;
  lastStatus: number | null;
  lastMessage: string | null;
  retryAfterSec: number | null;
  updatedAt: number;
  lastEndpoint: string | null;
}

type StateListener = (state: RateLimitState) => void;
type RetryListener = () => void;

const INITIAL_STATE: RateLimitState = {
  isRateLimited: false,
  lastStatus: null,
  lastMessage: null,
  retryAfterSec: null,
  updatedAt: 0,
  lastEndpoint: null,
};

class RateLimitBus {
  private state: RateLimitState = { ...INITIAL_STATE };
  private stateListeners: Set<StateListener> = new Set();
  private retryListeners: Set<RetryListener> = new Set();

  public getState(): RateLimitState {
    return this.state;
  }

  public subscribe(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public onUserRetry(listener: RetryListener): () => void {
    this.retryListeners.add(listener);
    return () => {
      this.retryListeners.delete(listener);
    };
  }

  public reportRateLimit(options: {
    status?: number;
    message?: string;
    retryAfterSec?: number | null;
    endpoint?: string;
  } = {}): void {
    this.state = {
      isRateLimited: true,
      lastStatus: options.status ?? 429,
      lastMessage: options.message || 'Live API rate limit reached. Auto-retries are paused.',
      retryAfterSec: typeof options.retryAfterSec === 'number' && Number.isFinite(options.retryAfterSec)
        ? Math.max(1, Math.round(options.retryAfterSec))
        : null,
      updatedAt: Date.now(),
      lastEndpoint: options.endpoint || null,
    };
    this.emit();
  }

  public clearRateLimit(): void {
    if (!this.state.isRateLimited) return;
    this.state = { ...INITIAL_STATE, updatedAt: Date.now() };
    this.emit();
  }

  public triggerUserRetry(): void {
    this.state = { ...INITIAL_STATE, updatedAt: Date.now() };
    this.emit();
    this.retryListeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    });
  }

  public resetForTests(): void {
    this.state = { ...INITIAL_STATE };
    this.emit();
  }

  private emit(): void {
    this.stateListeners.forEach((fn) => {
      try {
        fn(this.state);
      } catch {
        // ignore listener errors
      }
    });
  }
}

export const rateLimitBus = new RateLimitBus();
