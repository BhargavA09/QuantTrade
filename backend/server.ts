import express from "express";
import "dotenv/config";
import path from "path";
import http, { createServer } from "http";
import { spawn, ChildProcess } from "child_process";
import cors from "cors";
import helmet from "helmet";

import {
  PORT,
  IS_PRODUCTION,
  MAX_REQUEST_BODY_SIZE,
  corsConfig,
  generalLimiter,
  vaultLimiter,
  aiLimiter,
  pythonRunLimiter,
  botMutationLimiter,
} from "./config/appConfig";
import { validateJsonPayload } from "./middleware/validation";
import { errorHandler } from "./middleware/errorHandler";
import { WebSocketManager } from "./services/webSocketManager";
import {
  auditFraudWithGemini,
  getGeminiAvailability,
  parseConstraintsWithGemini,
  synthesizeEarningsWithGemini,
} from "./services/analystAiService";
import {
  handleBrokerAccount,
  handleBrokerBars,
  handleBrokerClosePosition,
  handleBrokerConnect,
  handleBrokerDisconnect,
  handleBrokerOrderCancel,
  handleBrokerOrderCreate,
  handleBrokerOrdersList,
  handleBrokerPositions,
  handleBrokerQuote,
  handleBrokerStatus,
} from "./services/brokerService";
import {
  handleBrokerFirstCorrection,
  handleBrokerFirstLiveData,
  handleBrokerFirstProjection,
} from "./services/brokerProjectionEngine";
import { registerMarketComplementRoutes } from "./services/marketComplementRoutes";

console.log("🚀 QuantLab Initializing Full Python Backend Infrastructure...");

const PYTHON_PORT = 5050;
const MAX_UPSTREAM_RESPONSE_BYTES = 10 * 1024 * 1024;
let pythonProcess: ChildProcess | null = null;
let isShuttingDown = false;
let pythonRestartAttempts = 0;
let pythonRestartTimer: NodeJS.Timeout | null = null;

function callPythonJson(method: string, targetPath: string, payload?: unknown, timeoutMs: number = 20000): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const bodyStr = payload !== undefined ? JSON.stringify(payload) : null;
    const headers: Record<string, string | number> = {
      host: `127.0.0.1:${PYTHON_PORT}`,
      accept: "application/json",
    };
    if (bodyStr !== null) {
      headers["content-type"] = "application/json";
      headers["content-length"] = Buffer.byteLength(bodyStr);
    }

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: PYTHON_PORT,
        path: targetPath,
        method,
        headers,
        timeout: timeoutMs,
      },
      (proxyRes) => {
        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        let overflowed = false;
        proxyRes.on("data", (c) => {
          if (overflowed) return;
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
          receivedBytes += buf.length;
          if (receivedBytes > MAX_UPSTREAM_RESPONSE_BYTES) {
            overflowed = true;
            req.destroy(new Error("Upstream response exceeded size limit"));
            return;
          }
          chunks.push(buf);
        });
        proxyRes.on("end", () => {
          if (overflowed) return;
          const text = Buffer.concat(chunks).toString("utf-8");
          try {
            resolve({ status: proxyRes.statusCode || 200, data: JSON.parse(text) });
          } catch {
            resolve({ status: proxyRes.statusCode || 500, data: { success: false, error: "Invalid backend response" } });
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("Python analyst computation timed out"));
    });
    req.on("error", reject);
    if (bodyStr !== null) {
      req.write(bodyStr);
    }
    req.end();
  });
}

function startPythonBackend() {
  if (isShuttingDown) return;
  const pythonScript = path.join(process.cwd(), "backend", "server.py");
  console.log(`🐍 Spawning QuantLab Pure Python Backend on port ${PYTHON_PORT}...`);

  const proc = spawn("python3", [pythonScript, "--port", String(PYTHON_PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PYTHONUNBUFFERED: "1" }
  });
  pythonProcess = proc;

  const healthyTimer = setTimeout(() => {
    if (pythonProcess === proc && !isShuttingDown) {
      pythonRestartAttempts = 0;
    }
  }, 15000);

  proc.stdout?.on("data", (data) => {
    const text = data.toString().trim();
    if (text) console.log(`[Python Core] ${text}`);
  });

  proc.stderr?.on("data", (data) => {
    const text = data.toString().trim();
    if (text) console.log(`[Python Core] ${text}`);
  });

  proc.on("exit", (code, signal) => {
    clearTimeout(healthyTimer);
    if (isShuttingDown) return;
    pythonRestartAttempts += 1;
    const delayMs = Math.min(15000, 800 * Math.pow(2, Math.min(pythonRestartAttempts - 1, 5)));
    console.warn(`[Python Core] Process exited with code ${code}, signal ${signal}. Respawning in ${delayMs}ms (attempt ${pythonRestartAttempts})...`);
    if (pythonRestartTimer) clearTimeout(pythonRestartTimer);
    pythonRestartTimer = setTimeout(() => {
      startPythonBackend();
    }, delayMs);
  });
}

function proxyToPythonBackend(req: express.Request, res: express.Response) {
  const targetPath = req.originalUrl || (req.url.startsWith('/api') ? req.url : `/api${req.url}`);
  const headers = { ...req.headers, host: `127.0.0.1:${PYTHON_PORT}` };
  delete headers["connection"];
  delete headers["transfer-encoding"];

  const options: http.RequestOptions = {
    hostname: "127.0.0.1",
    port: PYTHON_PORT,
    path: targetPath,
    method: req.method,
    headers,
  };

  const isWriteMethod = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
  const hasParsedBody = req.body !== undefined && req.body !== null;
  const bodyStr = hasParsedBody && (isWriteMethod || Object.keys(req.body).length > 0)
    ? (typeof req.body === "string" ? req.body : JSON.stringify(req.body))
    : null;

  if (bodyStr !== null && isWriteMethod) {
    if (options.headers) {
      options.headers["content-type"] = "application/json";
      options.headers["content-length"] = Buffer.byteLength(bodyStr);
    }
  }

  let timedOut = false;

  const proxyReq = http.request(options, (proxyRes) => {
    if (res.destroyed || res.writableEnded) {
      proxyRes.resume();
      return;
    }
    proxyRes.on("error", () => {
      if (!res.destroyed && !res.writableEnded) {
        res.destroy();
      }
    });
    res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
    proxyRes.pipe(res);
  });

  const proxyTimeoutMs =
    targetPath.startsWith("/api/intraday/scan") || targetPath.startsWith("/api/analyst/")
      ? 45000
      : 20000;
  proxyReq.setTimeout(proxyTimeoutMs, () => {
    timedOut = true;
    proxyReq.destroy(new Error("Upstream Python backend timeout"));
  });

  res.on("close", () => {
    if (!res.writableEnded && !proxyReq.destroyed) {
      proxyReq.destroy();
    }
  });

  proxyReq.on("error", (err) => {
    if (!res.headersSent && !res.destroyed) {
      res.status(timedOut ? 504 : 503).json({
        error: timedOut ? "Python Backend timeout" : "Python Backend initializing",
        details: err.message,
        engine: "Python-QuantLab-Core"
      });
    }
  });

  if (bodyStr !== null) {
    proxyReq.write(bodyStr);
    proxyReq.end();
  } else if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE" || req.method === "OPTIONS") {
    proxyReq.end();
  } else if (req.readableEnded || req.complete) {
    proxyReq.end();
  } else {
    req.pipe(proxyReq);
  }
}

async function startServer() {
  // 1. Boot up the institutional Python backend daemon
  startPythonBackend();

  const app = express();
  const httpServer = createServer(app);

  // Trust proxy for accurate IP determination behind load balancers / Cloud Run
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // Security Middlewares & Hardened Cyber Defense
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
        imgSrc: ["'self'", "data:", "blob:", "https:", "http:"],
        connectSrc: ["'self'", "ws:", "wss:", "http:", "https:", "https://query1.finance.yahoo.com", "https://*.google.com", "https://generativelanguage.googleapis.com", "https://londonstrategicedge.com"],
        frameAncestors: ["'self'", "https://*.google.com", "https://*.run.app"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"]
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    dnsPrefetchControl: { allow: false },
    frameguard: false, // Managed via frameAncestors for Google AI Studio iFrame preview compatibility
    hsts: { maxAge: 31536000, includeSubDomains: true },
    noSniff: true,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    xssFilter: true
  }));

  // Additional Defense Headers
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    next();
  });

  app.use(cors(corsConfig));
  app.use(express.json({ limit: MAX_REQUEST_BODY_SIZE }));
  app.use(express.urlencoded({ extended: true, limit: MAX_REQUEST_BODY_SIZE }));
  app.use(validateJsonPayload);

  // Route-scoped rate limiting & brute-force protection
  app.use("/api/security/vault", vaultLimiter);
  app.use("/api/python/run", pythonRunLimiter);
  app.use("/api/bot", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      return next();
    }
    return botMutationLimiter(req, res, next);
  });
  app.use("/api/analyst", aiLimiter);
  app.use("/api", generalLimiter);

  // Server-Side AI + Quantitative Analyst Orchestration Routes
  app.get("/api/analyst/status", (_req, res) => {
    res.json({ success: true, gemini: getGeminiAvailability() });
  });

  app.post("/api/analyst/earnings-analyze", async (req, res) => {
    try {
      const ticker = String(req.body?.ticker || "NVDA").trim().toUpperCase().slice(0, 12);
      const transcriptText = String(req.body?.transcriptText || "").slice(0, 200000);
      const quarterLabel = String(req.body?.quarterLabel || "Latest Quarter").slice(0, 64);

      const py = await callPythonJson("POST", "/api/analyst/earnings-analyze", {
        ticker,
        transcriptText,
        quarterLabel,
      });
      if (py.status >= 400 || !py.data?.success) {
        return res.status(py.status).json(py.data);
      }

      const aiResult = await synthesizeEarningsWithGemini({
        ticker,
        quarterLabel,
        transcriptExcerpt: transcriptText,
        nlpMetrics: py.data,
      });

      return res.json({
        ...py.data,
        aiSynthesis: aiResult.data,
        aiEngine: aiResult.meta,
      });
    } catch (err: any) {
      return res.status(502).json({ success: false, error: err?.message || "Analyst orchestration failure" });
    }
  });

  app.post("/api/analyst/portfolio-rebalance", async (req, res) => {
    try {
      const holdings = Array.isArray(req.body?.holdings) ? req.body.holdings.slice(0, 25) : [];
      const constraintsText = String(req.body?.constraintsText || "").slice(0, 4000);
      const benchmark = String(req.body?.benchmark || "SPY").trim().toUpperCase().slice(0, 12);

      const geminiParse = await parseConstraintsWithGemini({
        constraintsText,
        holdings,
        benchmark,
      });

      const py = await callPythonJson("POST", "/api/analyst/portfolio-rebalance", {
        holdings,
        constraintsText,
        benchmark,
        parsedConstraintsOverride: geminiParse.data || undefined,
      });

      if (py.status >= 400 || !py.data?.success) {
        return res.status(py.status).json(py.data);
      }

      return res.json({
        ...py.data,
        aiInterpretation: geminiParse.data?.interpretationSummary || null,
        aiEngine: geminiParse.meta,
      });
    } catch (err: any) {
      return res.status(502).json({ success: false, error: err?.message || "Portfolio rebalance orchestration failure" });
    }
  });

  app.post("/api/analyst/fraud-analyze", async (req, res) => {
    try {
      const ticker = String(req.body?.ticker || "NVDA").trim().toUpperCase().slice(0, 12);
      const mdaText = String(req.body?.mdaText || "").slice(0, 200000);
      const filingLabel = String(req.body?.filingLabel || "MD&A Filing").slice(0, 80);

      const py = await callPythonJson("POST", "/api/analyst/fraud-analyze", {
        ticker,
        mdaText,
        filingLabel,
      });
      if (py.status >= 400 || !py.data?.success) {
        return res.status(py.status).json(py.data);
      }

      const aiResult = await auditFraudWithGemini({
        ticker,
        filingLabel,
        mdaExcerpt: mdaText,
        forensicMetrics: py.data,
      });

      return res.json({
        ...py.data,
        aiAudit: aiResult.data,
        aiEngine: aiResult.meta,
      });
    } catch (err: any) {
      return res.status(502).json({ success: false, error: err?.message || "Forensic audit orchestration failure" });
    }
  });

  // Alpaca Markets Brokerage Proxy Routes (Paper & Live REST API v2)
  app.use("/api/broker/connect", vaultLimiter);
  app.get("/api/broker/status", handleBrokerStatus);
  app.post("/api/broker/connect", handleBrokerConnect);
  app.post("/api/broker/disconnect", handleBrokerDisconnect);
  app.get("/api/broker/account", handleBrokerAccount);
  app.get("/api/broker/positions", handleBrokerPositions);
  app.delete("/api/broker/positions/:symbol", handleBrokerClosePosition);
  app.get("/api/broker/orders", handleBrokerOrdersList);
  app.post("/api/broker/orders", handleBrokerOrderCreate);
  app.delete("/api/broker/orders/:orderId", handleBrokerOrderCancel);
  app.get("/api/broker/quote/:symbol", handleBrokerQuote);
  app.get("/api/broker/bars/:symbol", handleBrokerBars);

  // Broker-first calibrated market feeds & live forward projections (falls back to Python for non-US/disconnected symbols)
  app.get("/api/stock/projection/:ticker", (req, res) => handleBrokerFirstProjection(req, res, callPythonJson));
  app.get("/api/stock/projection", (req, res) => handleBrokerFirstProjection(req, res, callPythonJson));
  app.get("/api/stock/live-data/:ticker", (req, res) => handleBrokerFirstLiveData(req, res, callPythonJson));
  app.get("/api/stock/continuous-correction/:ticker", (req, res) => handleBrokerFirstCorrection(req, res, callPythonJson));

  // Complement routes for /api/market/* endpoints not present in Python daemon
  registerMarketComplementRoutes(app, callPythonJson);

  // Mount remaining /api domain onto the Python backend
  app.use("/api", proxyToPythonBackend);

  // Initialize Real-time Multi-Source WebSocket Manager
  const wsManager = new WebSocketManager(httpServer);
  console.log("⚡ Real-Time Multi-Source WebSocket Manager active at /ws");

  // Development vs Production serving strategy
  if (!IS_PRODUCTION) {
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: "spa",
      });
      app.use(vite.middlewares);
      console.log("🛠️ Vite middleware enabled (Development Mode)");
    } catch {
      console.warn("⚠️ Vite middleware not available, falling back to static build.");
      serveStatic(app);
    }
  } else {
    serveStatic(app);
  }

  // Centralized Error Handling Middleware
  app.use(errorHandler);

  function serveStatic(expressApp: express.Express) {
    const distPath = path.join(process.cwd(), "dist");
    expressApp.use(express.static(distPath));
    expressApp.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`✅ QuantLab Server successfully listening on port ${PORT}`);
    console.log(`🐍 All /api requests routed 100% to Python Backend at 127.0.0.1:${PYTHON_PORT}`);
  });

  // Graceful shutdown & process-level crash guards
  const shutdown = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log("Shutting down QuantLab Server and Python backend...");
    if (pythonRestartTimer) {
      clearTimeout(pythonRestartTimer);
      pythonRestartTimer = null;
    }
    if (pythonProcess) {
      pythonProcess.kill("SIGTERM");
    }
    wsManager.close();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("unhandledRejection", (reason) => {
    console.error("[Process Guard] Unhandled promise rejection:", reason instanceof Error ? reason.message : String(reason));
  });
  process.on("uncaughtException", (err) => {
    console.error("[Process Guard] Uncaught exception:", err.message);
  });
}

startServer().catch(err => {
  console.error("❌ CRITICAL: Failed to start server:", err);
  if (pythonProcess) {
    pythonProcess.kill("SIGTERM");
  }
  process.exit(1);
});
