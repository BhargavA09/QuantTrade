import { GoogleGenAI, Type } from "@google/genai";

export interface GeminiStatusMeta {
  configured: boolean;
  model: string | null;
  status: "ok" | "unavailable" | "error";
  message?: string;
}

const DEFAULT_MODEL = "gemini-4-hydrogen";

function getClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export function getGeminiAvailability(): GeminiStatusMeta {
  const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
  return {
    configured,
    model: configured ? DEFAULT_MODEL : null,
    status: configured ? "ok" : "unavailable",
    message: configured
      ? "Server-side Gemini analyst synthesis active."
      : "GEMINI_API_KEY is not configured in Settings > Secrets. Deterministic SEC EDGAR, Loughran-McDonald NLP, and covariance analytics remain active.",
  };
}

async function callStructuredGemini<T>(prompt: string, systemInstruction: string, responseSchema: any): Promise<{ data: T | null; meta: GeminiStatusMeta }> {
  const ai = getClient();
  if (!ai) {
    return {
      data: null,
      meta: getGeminiAvailability(),
    };
  }

  const maxAttempts = 2;
  let lastErrorMsg = "Upstream Gemini API call failed.";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: DEFAULT_MODEL,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema,
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Gemini request timed out")), 9000)
        ),
      ]);
      const raw = (response.text ?? "").trim();
      if (!raw) {
        return {
          data: null,
          meta: {
            configured: true,
            model: DEFAULT_MODEL,
            status: "error",
            message: "Gemini returned an empty response payload.",
          },
        };
      }
      const parsed = JSON.parse(raw) as T;
      return {
        data: parsed,
        meta: {
          configured: true,
          model: DEFAULT_MODEL,
          status: "ok",
        },
      };
    } catch (err: any) {
      let msg = String(err?.message || "Upstream Gemini API call failed.");
      try {
        const parsedErr = JSON.parse(msg);
        if (parsedErr?.error?.message) {
          msg = String(parsedErr.error.message);
        }
      } catch {
        // leave plain string message
      }
      lastErrorMsg = msg;
      const transient = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand/i.test(msg);
      if (transient && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 650 * attempt));
        continue;
      }
      break;
    }
  }

  return {
    data: null,
    meta: {
      configured: true,
      model: DEFAULT_MODEL,
      status: "error",
      message: lastErrorMsg,
    },
  };
}

export async function synthesizeEarningsWithGemini(params: {
  ticker: string;
  quarterLabel: string;
  transcriptExcerpt: string;
  nlpMetrics: any;
}) {
  const { ticker, quarterLabel, transcriptExcerpt, nlpMetrics } = params;
  const prompt = `
Analyze the following earnings call / quarterly filing excerpt for ${ticker} (${quarterLabel}).

Deterministic Loughran-McDonald NLP Telemetry:
${JSON.stringify({
  stance: nlpMetrics?.stance,
  fullMetrics: nlpMetrics?.fullMetrics,
  preparedMetrics: nlpMetrics?.preparedMetrics,
  qaMetrics: nlpMetrics?.qaMetrics,
  qaPreparedToneDelta: nlpMetrics?.qaPreparedToneDelta,
  pillars: nlpMetrics?.pillars,
})}

Transcript / Filing Excerpt (truncated to 12,000 chars):
${transcriptExcerpt.slice(0, 12000)}
`;

  return callStructuredGemini<{
    executiveVerdict: string;
    toneShiftAssessment: string;
    guidanceShifts: string[];
    bullSignals: string[];
    bearRedFlags: string[];
    qaEvasivenessFlags: string[];
  }>(
    prompt,
    "You are a senior buy-side equity research analyst. Ground every point strictly in the supplied transcript and NLP telemetry. Keep output concise, institutional, and evidence-backed.",
    {
      type: Type.OBJECT,
      properties: {
        executiveVerdict: { type: Type.STRING },
        toneShiftAssessment: { type: Type.STRING },
        guidanceShifts: { type: Type.ARRAY, items: { type: Type.STRING } },
        bullSignals: { type: Type.ARRAY, items: { type: Type.STRING } },
        bearRedFlags: { type: Type.ARRAY, items: { type: Type.STRING } },
        qaEvasivenessFlags: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ["executiveVerdict", "toneShiftAssessment", "guidanceShifts", "bullSignals", "bearRedFlags", "qaEvasivenessFlags"],
    }
  );
}

export async function parseConstraintsWithGemini(params: {
  constraintsText: string;
  holdings: Array<{ ticker: string }>;
  benchmark: string;
}) {
  const { constraintsText, holdings, benchmark } = params;
  if (!constraintsText.trim()) {
    return { data: null, meta: getGeminiAvailability() };
  }

  const prompt = `
Convert this plain-English portfolio rebalancing mandate into exact quantitative optimizer parameters.
Current Holdings: ${holdings.map((h) => h.ticker).join(", ")}
Default Benchmark: ${benchmark}
User Mandate: "${constraintsText}"

Allowed values for objective: "min_tracking_error", "max_sharpe", "min_variance", "risk_parity", "equal_weight".
Only set numeric bounds or ticker arrays when implied by the user's text. Percentages should be 0-100 numbers (e.g. 20 for 20%).
`;

  return callStructuredGemini<{
    objective: string;
    benchmark: string;
    maxWeightPct: number;
    minWeightPct: number;
    maxBeta: number | null;
    targetCashPct: number;
    maxTurnoverPct: number;
    excludeTickers: string[];
    addTickers: string[];
    recognizedRules: string[];
    interpretationSummary: string;
  }>(
    prompt,
    "You are an institutional quantitative portfolio manager translating English rebalancing rules into exact convex optimization bounds.",
    {
      type: Type.OBJECT,
      properties: {
        objective: { type: Type.STRING },
        benchmark: { type: Type.STRING },
        maxWeightPct: { type: Type.NUMBER },
        minWeightPct: { type: Type.NUMBER },
        maxBeta: { type: Type.NUMBER, nullable: true },
        targetCashPct: { type: Type.NUMBER },
        maxTurnoverPct: { type: Type.NUMBER },
        excludeTickers: { type: Type.ARRAY, items: { type: Type.STRING } },
        addTickers: { type: Type.ARRAY, items: { type: Type.STRING } },
        recognizedRules: { type: Type.ARRAY, items: { type: Type.STRING } },
        interpretationSummary: { type: Type.STRING },
      },
      required: [
        "objective",
        "benchmark",
        "maxWeightPct",
        "minWeightPct",
        "targetCashPct",
        "maxTurnoverPct",
        "excludeTickers",
        "addTickers",
        "recognizedRules",
        "interpretationSummary",
      ],
    }
  );
}

export async function auditFraudWithGemini(params: {
  ticker: string;
  filingLabel: string;
  mdaExcerpt: string;
  forensicMetrics: any;
}) {
  const { ticker, filingLabel, mdaExcerpt, forensicMetrics } = params;
  const prompt = `
Perform a short-seller forensic accounting review of ${ticker} (${filingLabel}).

Quantitative Accounting Telemetry (SEC EDGAR XBRL + Linguistic Scan):
${JSON.stringify({
  forensicRiskScore: forensicMetrics?.forensicRiskScore,
  riskTier: forensicMetrics?.riskTier,
  readabilityFogIndex: forensicMetrics?.readabilityFogIndex,
  xbrlForensics: forensicMetrics?.xbrlForensics,
  flaggedFindingsCount: forensicMetrics?.flaggedFindings?.length ?? 0,
})}

MD&A Excerpt (truncated to 12,000 chars):
${mdaExcerpt.slice(0, 12000)}
`;

  return callStructuredGemini<{
    forensicAssessment: string;
    earningsQualityVerdict: string;
    topRedFlags: Array<{
      title: string;
      severity: string;
      accountingMechanism: string;
      evidenceQuote: string;
    }>;
    shortSellerDiligenceQuestions: string[];
  }>(
    prompt,
    "You are a forensic accounting short-seller and audit specialist. Ground all red flags strictly in the provided MD&A text and SEC XBRL ratios without fabricating numbers.",
    {
      type: Type.OBJECT,
      properties: {
        forensicAssessment: { type: Type.STRING },
        earningsQualityVerdict: { type: Type.STRING },
        topRedFlags: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              severity: { type: Type.STRING },
              accountingMechanism: { type: Type.STRING },
              evidenceQuote: { type: Type.STRING },
            },
            required: ["title", "severity", "accountingMechanism", "evidenceQuote"],
          },
        },
        shortSellerDiligenceQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ["forensicAssessment", "earningsQualityVerdict", "topRedFlags", "shortSellerDiligenceQuestions"],
    }
  );
}
