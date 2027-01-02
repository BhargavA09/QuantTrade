import { CorsOptions } from "cors";
import rateLimit from "express-rate-limit";

export const PORT = Number(process.env.PORT) || 3000;
export const IS_PRODUCTION = process.env.NODE_ENV === "production";

export const MAX_REQUEST_BODY_SIZE = "2mb";

function isTrustedOrigin(origin?: string): boolean {
  if (!origin) return true; // Allow same-origin / server-to-server / health checks
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    }
    if (parsed.protocol !== "https:") return false;
    return host.endsWith(".run.app") || host.endsWith(".google.com") || host === "google.com";
  } catch {
    return false;
  }
}

export const corsConfig: CorsOptions = {
  origin: (origin, callback) => {
    if (isTrustedOrigin(origin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"]
};

export function requireTrustedOrigin(req: any, res: any, next: any) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return next();
  }
  const origin = req.headers?.origin;
  if (origin && !isTrustedOrigin(String(origin))) {
    return res.status(403).json({ error: "Untrusted request origin." });
  }
  next();
}

// Active rate limiter for general public API endpoints
export const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again shortly." }
});

// Strict limiter for sandboxed script execution
export const pythonRunLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Script execution rate limit reached. Please wait a minute before retrying." }
});

// Rate limiter for bot state mutations (orders, start/stop, config changes)
export const botMutationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many bot control requests. Please slow down and try again shortly." }
});

// Stricter rate limiter for expensive AI endpoints
export const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "AI query rate limit exceeded, please retry shortly." }
});

// Anti-brute force limiter for security vault and enclave operations
export const vaultLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Rate limit exceeded for sensitive credential operations." }
});

