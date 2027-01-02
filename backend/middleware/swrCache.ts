import type { Request, Response, NextFunction } from "express";

interface SwrCacheEntry {
  status: number;
  body: any;
  storedAt: number;
  contentType: string;
}

export interface SwrCacheOptions {
  freshTtlMs?: number;
  staleTtlMs?: number;
  maxEntries?: number;
}

const DEFAULT_FRESH_MS = 30_000;
const DEFAULT_STALE_MS = 5 * 60_000;
const DEFAULT_MAX_ENTRIES = 250;
const MAX_CAPTURE_BYTES = 1024 * 1024; // 1 MB safety cap

function isCacheableMarketPath(path: string): boolean {
  return (
    path.startsWith("/api/stock/live-data/") ||
    path.startsWith("/api/stock/quote/") ||
    path.startsWith("/api/stock/continuous-correction/") ||
    path === "/api/market/quotes" ||
    path === "/api/market/live-stream-ticks" ||
    path === "/api/market/fear-greed"
  );
}

/**
 * Bounded in-memory Stale-While-Revalidate (SWR) response cache for safe GET
 * market endpoints (both Express JSON handlers and proxied Python routes).
 */
export function createSwrCacheMiddleware(options: SwrCacheOptions = {}) {
  const freshTtlMs = options.freshTtlMs ?? DEFAULT_FRESH_MS;
  const staleTtlMs = options.staleTtlMs ?? DEFAULT_STALE_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;

  const cache = new Map<string, SwrCacheEntry>();
  const revalidating = new Set<string>();

  function setEntry(key: string, entry: SwrCacheEntry) {
    if (cache.size >= maxEntries && !cache.has(key)) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, entry);
  }

  function decorateStaleBody(body: any, ageSec: number, reason: string) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    return {
      ...body,
      isCached: true,
      cacheAgeSec: ageSec,
      dataMode: body.dataMode === "UNAVAILABLE" ? "UNAVAILABLE" : "CACHED",
      isStale: true,
      staleReason: reason,
    };
  }

  function maybeCacheJson(cacheKey: string, status: number, raw: any) {
    if (status !== 200 || raw === undefined) return;
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (parsed && typeof parsed === "object" && parsed.dataMode !== "UNAVAILABLE" && parsed.success !== false) {
      setEntry(cacheKey, {
        status: 200,
        body: parsed,
        storedAt: Date.now(),
        contentType: "application/json",
      });
    }
  }

  function captureResponse(_req: Request, res: Response, cacheKey: string) {
    const origJson = res.json.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const chunks: Buffer[] = [];
    let capturedBytes = 0;
    let overflowed = false;
    let finalized = false;

    res.json = (body: any) => {
      const status = res.statusCode || 200;
      if ((status === 429 || status === 503) && cache.has(cacheKey)) {
        const entry = cache.get(cacheKey)!;
        const ageSec = Math.max(1, Math.round((Date.now() - entry.storedAt) / 1000));
        res.status(200);
        res.setHeader("X-Cache", "STALE-FALLBACK");
        res.setHeader("Cache-Control", "public, max-age=10, stale-while-revalidate=300");
        finalized = true;
        return origJson(decorateStaleBody(entry.body, ageSec, `Upstream returned HTTP ${status}; serving cached snapshot.`));
      }
      maybeCacheJson(cacheKey, status, body);
      if (!res.headersSent) {
        res.setHeader("X-Cache", "MISS");
        res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=300");
      }
      finalized = true;
      return origJson(body);
    };

    res.write = ((chunk: any, encoding?: any, cb?: any) => {
      if (!finalized && !overflowed && chunk !== undefined && chunk !== null) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === "string" ? (encoding as BufferEncoding) : "utf-8");
        capturedBytes += buf.length;
        if (capturedBytes <= MAX_CAPTURE_BYTES) {
          chunks.push(buf);
        } else {
          overflowed = true;
          chunks.length = 0;
        }
      }
      return origWrite(chunk, encoding, cb);
    }) as typeof res.write;

    res.end = ((chunk?: any, encoding?: any, cb?: any) => {
      if (!finalized && !overflowed) {
        if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === "string" ? (encoding as BufferEncoding) : "utf-8");
          capturedBytes += buf.length;
          if (capturedBytes <= MAX_CAPTURE_BYTES) {
            chunks.push(buf);
          } else {
            overflowed = true;
            chunks.length = 0;
          }
        }
        if (!overflowed && chunks.length > 0 && (res.statusCode || 200) === 200) {
          const ct = String(res.getHeader("content-type") || "");
          if (ct.includes("application/json")) {
            maybeCacheJson(cacheKey, 200, Buffer.concat(chunks).toString("utf-8"));
          }
        }
      }
      return origEnd(chunk, encoding, cb);
    }) as typeof res.end;
  }

  return function swrCacheMiddleware(req: Request, res: Response, next: NextFunction) {
    if (req.method !== "GET") return next();
    const path = (req.originalUrl || req.url || "").split("?")[0];
    if (!isCacheableMarketPath(path)) return next();

    const forceFresh = req.headers["x-bypass-cache"] === "1" || req.query.fresh === "1";
    const cacheKey = req.originalUrl;
    const entry = cache.get(cacheKey);
    const now = Date.now();

    if (entry && !forceFresh) {
      const ageMs = now - entry.storedAt;
      const ageSec = Math.max(0, Math.round(ageMs / 1000));

      if (ageMs <= freshTtlMs) {
        res.setHeader("X-Cache", "HIT");
        res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=300");
        return res.status(entry.status).json(entry.body);
      }

      if (ageMs <= staleTtlMs) {
        res.setHeader("X-Cache", "STALE");
        res.setHeader("Cache-Control", "public, max-age=5, stale-while-revalidate=300");
        res.status(entry.status).json(
          decorateStaleBody(entry.body, ageSec, "Serving cached snapshot while refreshing in background.")
        );

        if (!revalidating.has(cacheKey)) {
          revalidating.add(cacheKey);
          const port = Number(process.env.PORT) || 3000;
          import("http")
            .then(({ default: http }) => {
              const bgReq = http.get(
                {
                  hostname: "127.0.0.1",
                  port,
                  path: cacheKey,
                  headers: { "x-bypass-cache": "1", accept: "application/json" },
                  timeout: 12000,
                },
                (bgRes) => {
                  const chunks: Buffer[] = [];
                  bgRes.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
                  bgRes.on("end", () => {
                    revalidating.delete(cacheKey);
                    if (bgRes.statusCode === 200) {
                      maybeCacheJson(cacheKey, 200, Buffer.concat(chunks).toString("utf-8"));
                    }
                  });
                }
              );
              bgReq.on("error", () => revalidating.delete(cacheKey));
              bgReq.on("timeout", () => {
                bgReq.destroy();
                revalidating.delete(cacheKey);
              });
            })
            .catch(() => revalidating.delete(cacheKey));
        }
        return;
      }
    }

    captureResponse(req, res, cacheKey);
    return next();
  };
}
