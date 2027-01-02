/**
 * Resilient HTTP Transport Client with Request Deduplication, Fast-Fail Retry,
 * and In-Memory / Session Storage Caching.
 * 
 * Follows Single Responsibility (SRP) and Dependency Inversion (DIP).
 */

import { rateLimitBus } from './rateLimitBus';

export class ApiClientError extends Error {
  public status?: number;
  public details?: any;

  constructor(message: string, status?: number, details?: any) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.details = details;
  }
}

export class ApiNotFoundError extends ApiClientError {
  constructor(resource: string) {
    super(`Resource not found: ${resource}`, 404);
    this.name = 'ApiNotFoundError';
  }
}

export class ApiNetworkError extends ApiClientError {
  constructor(message: string, details?: any) {
    super(message, 0, details);
    this.name = 'ApiNetworkError';
  }
}

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

export interface RequestOptions extends RequestInit {
  maxRetries?: number;
  timeoutMs?: number;
  skipCache?: boolean;
}

export class ApiClient {
  private baseUrl: string;
  private memoryCache: Map<string, CacheEntry<any>> = new Map();
  private pendingRequests: Map<string, Promise<any>> = new Map();
  private circuitOpenUntil: Map<string, number> = new Map();
  private failureCounts: Map<string, number> = new Map();
  private defaultTtlMs: number;

  constructor(
    baseUrl: string = import.meta.env.VITE_API_URL || '',
    defaultTtlMs: number = 1000 * 60 * 60 // 1 hour
  ) {
    this.baseUrl = baseUrl;
    this.defaultTtlMs = defaultTtlMs;
  }

  public resetCircuitBreakers(): void {
    this.circuitOpenUntil.clear();
    this.failureCounts.clear();
  }

  private getCircuitKey(url: string): string {
    return url.split('?')[0];
  }

  private isCircuitOpen(key: string): boolean {
    const until = this.circuitOpenUntil.get(key) || 0;
    if (Date.now() < until) return true;
    if (until > 0) this.circuitOpenUntil.delete(key);
    return false;
  }

  private recordCircuitSuccess(key: string): void {
    this.failureCounts.delete(key);
    this.circuitOpenUntil.delete(key);
  }

  private recordCircuitFailure(key: string, status?: number, cooldownMs?: number): void {
    if (status === 429) {
      this.circuitOpenUntil.set(key, Date.now() + (cooldownMs ?? 30000));
      return;
    }
    const next = (this.failureCounts.get(key) || 0) + 1;
    this.failureCounts.set(key, next);
    if (next >= 5) {
      this.circuitOpenUntil.set(key, Date.now() + 10000);
      this.failureCounts.delete(key);
    }
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * Retrieves data from in-memory cache if not expired.
   */
  public getMemoryCache<T>(key: string, ttlMs: number = this.defaultTtlMs): T | null {
    const entry = this.memoryCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > ttlMs) {
      this.memoryCache.delete(key);
      return null;
    }
    return entry.data as T;
  }

  /**
   * Stores data into in-memory cache.
   */
  public setMemoryCache<T>(key: string, data: T): void {
    this.memoryCache.set(key, { data, timestamp: Date.now() });
  }

  /**
   * Retrieves data from browser sessionStorage if available and valid.
   */
  public getSessionCache<T>(key: string, ttlMs: number = this.defaultTtlMs): T | null {
    try {
      const cached = sessionStorage.getItem(`logistics_alpha_cache_${key}`);
      if (cached) {
        const { data, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < ttlMs) {
          return data as T;
        }
      }
    } catch (e) {
      console.warn("Session cache retrieval failed:", e);
    }
    return null;
  }

  /**
   * Stores data in browser sessionStorage.
   */
  public setSessionCache<T>(key: string, data: T): void {
    try {
      sessionStorage.setItem(`logistics_alpha_cache_${key}`, JSON.stringify({
        data,
        timestamp: Date.now()
      }));
    } catch (e) {
      console.warn("Session cache storage failed:", e);
    }
  }

  /**
   * Executes a deduplicated async request so multiple identical concurrent calls share the same Promise.
   */
  public async deduplicate<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
    if (this.pendingRequests.has(requestId)) {
      return this.pendingRequests.get(requestId) as Promise<T>;
    }
    const promise = fn().finally(() => {
      this.pendingRequests.delete(requestId);
    });
    this.pendingRequests.set(requestId, promise);
    return promise;
  }

  /**
   * Robust fetch wrapper with fast-fail on 400/404/429 (no auto-retry on 429) and JSON error handling.
   */
  public async fetchWithRetry<T = any>(
    url: string, 
    options: RequestOptions = {}
  ): Promise<T> {
    const { maxRetries = 2, timeoutMs = 12000, skipCache = false, ...fetchOptions } = options;
    const isGet = !fetchOptions.method || fetchOptions.method.toUpperCase() === 'GET';
    const circuitKey = this.getCircuitKey(url);

    // Short TTL in-memory cache for GET requests to prevent burst re-fetches / 429 storms
    if (isGet && !skipCache) {
      const memHit = this.getMemoryCache<T>(`http_get_${url}`, 25000);
      if (memHit !== null) {
        return memHit;
      }
    }

    const executeRequest = async (): Promise<T> => {
      if (this.isCircuitOpen(circuitKey)) {
        if (isGet && !skipCache) {
          try {
            const cached = localStorage.getItem('quant_offline_resp_' + url);
            if (cached) {
              return { ...JSON.parse(cached), _isOfflineCached: true, dataMode: 'CACHED', _cachedAt: Date.now() };
            }
          } catch {}
        }
        throw new ApiClientError('Service temporarily throttled (circuit breaker open). Please retry shortly.', 429);
      }

      const maxAttempts = Math.max(1, maxRetries);
      const fullUrl = `${this.baseUrl}${url}`;
      let lastError: any;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => {
          controller.abort(new Error(`Request timeout of ${timeoutMs}ms exceeded`));
        }, timeoutMs);

        const onCallerAbort = () => {
          controller.abort(fetchOptions.signal?.reason || new Error("Operation aborted"));
        };

        if (fetchOptions.signal) {
          if (fetchOptions.signal.aborted) {
            controller.abort(fetchOptions.signal.reason);
          } else {
            fetchOptions.signal.addEventListener('abort', onCallerAbort, { once: true });
          }
        }

        try {
          const response = await fetch(fullUrl, {
            ...fetchOptions,
            headers: {
              ...(fetchOptions.headers as Record<string, string> || {}),
            },
            signal: controller.signal
          });
          clearTimeout(timer);
          if (fetchOptions.signal) {
            fetchOptions.signal.removeEventListener('abort', onCallerAbort);
          }

          const contentType = response.headers.get('content-type') || '';

          if (!response.ok) {
            let errorData: any = {};
            if (contentType.includes('application/json')) {
              errorData = await response.json().catch(() => ({}));
            }

            if (response.status === 404) {
              throw new ApiNotFoundError(url);
            }
            if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 410) {
              throw new ApiClientError(errorData.error || `Request rejected: HTTP ${response.status}`, response.status, errorData);
            }
            if (response.status === 429) {
              const retryAfterRaw = response.headers.get('Retry-After');
              const retryAfterSec = retryAfterRaw && /^\d+$/.test(retryAfterRaw.trim())
                ? Math.min(300, Math.max(1, parseInt(retryAfterRaw.trim(), 10)))
                : null;
              const cooldownMs = retryAfterSec ? retryAfterSec * 1000 : 30000;
              this.recordCircuitFailure(circuitKey, 429, cooldownMs);
              rateLimitBus.reportRateLimit({
                status: 429,
                message: errorData.error || 'Rate limit exceeded. Auto-retries are paused — click Retry when ready.',
                retryAfterSec,
                endpoint: circuitKey,
              });
              // Serve cached response honestly labeled CACHED if available; NEVER auto-retry on 429
              if (isGet && !skipCache) {
                try {
                  const cached = localStorage.getItem('quant_offline_resp_' + url);
                  if (cached) {
                    return { ...JSON.parse(cached), _isOfflineCached: true, dataMode: 'CACHED', _cachedAt: Date.now() };
                  }
                } catch {}
              }
              throw new ApiClientError(
                errorData.error || 'Rate limit exceeded. Please click Retry shortly.',
                429,
                errorData
              );
            }
            this.recordCircuitFailure(circuitKey, response.status);
            throw new ApiClientError(errorData.error || `HTTP error! status: ${response.status}`, response.status, errorData);
          }

          if (!contentType.includes('application/json')) {
            throw new ApiClientError(`Expected JSON response but received ${contentType}`, response.status);
          }

          const jsonData = await response.json();
          this.recordCircuitSuccess(circuitKey);
          rateLimitBus.clearRateLimit();

          // Persist verified successful GET responses to memory + local offline vault
          if (isGet) {
            this.setMemoryCache(`http_get_${url}`, jsonData);
            try {
              localStorage.setItem('quant_offline_resp_' + url, JSON.stringify(jsonData));
            } catch {
              // Storage quota safety
            }
          }

          return jsonData;
        } catch (error: any) {
          clearTimeout(timer);
          if (fetchOptions.signal) {
            fetchOptions.signal.removeEventListener('abort', onCallerAbort);
          }
          lastError = error;

          // Immediately fail on caller abort or non-retryable client errors (including 429)
          if (
            fetchOptions.signal?.aborted ||
            error instanceof ApiNotFoundError ||
            (error instanceof ApiClientError && [400, 401, 403, 410, 429].includes(error.status || 0))
          ) {
            throw error;
          }

          if (attempt < maxAttempts - 1) {
            const delay = 300 * Math.pow(2, attempt) + Math.random() * 150;
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }
      }

      // Offline / Minimal Internet Resilience Fallback:
      if (!skipCache && isGet) {
        try {
          const cached = localStorage.getItem('quant_offline_resp_' + url);
          if (cached) {
            const parsed = JSON.parse(cached);
            return {
              ...parsed,
              _isOfflineCached: true,
              dataMode: 'CACHED',
              _cachedAt: Date.now()
            };
          }
        } catch {
          // ignore vault error
        }
      }

      throw lastError || new ApiNetworkError(`Request to ${url} failed after ${maxAttempts} attempts`);
    };

    // Coalesce identical concurrent GET requests (unless caller passes custom AbortSignal)
    if (isGet && !fetchOptions.signal) {
      return this.deduplicate<T>(`GET:${url}`, executeRequest);
    }
    return executeRequest();
  }

  /**
   * Helper to perform POST requests with JSON payload.
   */
  public async post<T = any>(url: string, body?: any, options: RequestOptions = {}): Promise<T> {
    return this.fetchWithRetry<T>(url, {
      ...options,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  }

  /**
   * Safely parses JSON string, removing markdown wrappers and handling malformed strings.
   */
  public safeJsonParse<T = any>(text: string | undefined, fallback: T): T {
    if (!text) return fallback;
    try {
      let cleaned = text.replace(/```json\n?|```/g, '').trim();
      const jsonStart = cleaned.indexOf('{');
      const jsonEnd = cleaned.lastIndexOf('}');
      const arrayStart = cleaned.indexOf('[');
      const arrayEnd = cleaned.lastIndexOf(']');

      let start = -1;
      let end = -1;

      if (jsonStart !== -1 && (arrayStart === -1 || jsonStart < arrayStart)) {
        start = jsonStart;
        end = jsonEnd;
      } else if (arrayStart !== -1) {
        start = arrayStart;
        end = arrayEnd;
      }

      if (start !== -1 && end !== -1 && end > start) {
        cleaned = cleaned.substring(start, end + 1);
      }

      try {
        return JSON.parse(cleaned);
      } catch {
        const fixed = cleaned.replace(/,\s*([\]}])/g, '$1');
        return JSON.parse(fixed);
      }
    } catch (e) {
      console.warn("safeJsonParse fallback used:", e);
      return fallback;
    }
  }
}

// Global default singleton client
export const defaultApiClient = new ApiClient();
