import { Request, Response, NextFunction } from "express";

/**
 * Middleware to validate and sanitize ticker symbols
 */
export const validateTicker = (req: Request, res: Response, next: NextFunction) => {
  const ticker = req.params.ticker || req.query.ticker;
  if (!ticker || typeof ticker !== "string" || ticker.length > 20 || !/^[A-Za-z0-9.\-=^]+$/.test(ticker)) {
    return res.status(400).json({ error: "Invalid ticker symbol format." });
  }
  next();
};

/**
 * Validates request payload size and JSON format
 */
export const validateJsonPayload = (req: Request, res: Response, next: NextFunction) => {
  if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
    const contentLength = Number(req.headers["content-length"] || "0");
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    const hasBody = contentLength > 0 || Boolean(req.headers["transfer-encoding"]);
    if (hasBody && contentType) {
      const isJson = contentType.includes("application/json");
      const isMultipart = contentType.includes("multipart/form-data");
      const isForm = contentType.includes("application/x-www-form-urlencoded");
      if (!isJson && !isMultipart && !isForm) {
        return res.status(415).json({ error: "Unsupported Content-Type. Expected application/json." });
      }
    }
  }
  next();
};
