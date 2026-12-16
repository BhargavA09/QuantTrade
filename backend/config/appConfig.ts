import { CorsOptions } from "cors";
import rateLimit from "express-rate-limit";

export const PORT = Number(process.env.PORT) || 3000;
export const IS_PRODUCTION = process.env.NODE_ENV === "production";

export const corsConfig: CorsOptions = {
  origin: true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "X-Broker-Session"]
};

// Rate limiter for general public API endpoints with generous capacity for real-time quant streaming
export const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const ip = req.ip || req.socket.remoteAddress || "";
    return ip.includes("127.0.0.1") || ip.includes("::1") || ip === "localhost";
  },
  message: { error: "Too many requests, please try again shortly." }
});

// Stricter rate limiter for expensive AI endpoints
export const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "AI query rate limit exceeded, falling back to neural synthesized memory." }
});

// Anti-brute force limiter for security vault and enclave operations
export const vaultLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Security Enclave: Rate limit exceeded. Throttled to prevent credential attacks." }
});

