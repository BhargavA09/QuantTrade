import { Request, Response, NextFunction } from "express";

/**
 * Centralized API error handling middleware
 */
export const errorHandler = (err: any, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    return next(err);
  }

  const rawStatus = Number(err?.status || err?.statusCode || 500);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
  const isProd = process.env.NODE_ENV === "production";
  const safeMessage =
    status >= 500 && isProd
      ? "Internal server error."
      : err?.message || "Internal server error occurred.";

  if (!isProd) {
    console.error(`[API Error] ${req.method} ${req.path}:`, err);
  } else if (status >= 500) {
    console.error(`[API Error] ${req.method} ${req.path}: HTTP ${status}`);
  }

  res.status(status).json({
    error: safeMessage,
    timestamp: new Date().toISOString(),
  });
};
