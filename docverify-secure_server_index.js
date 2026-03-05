const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3001;

// ─── Middleware ────────────────────────────────────────────────
app.use(express.json({ limit: "20mb" })); // allow PDF/image uploads
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5173",
  methods: ["POST"],
}));

// Rate limiting: max 30 requests per 10 minutes per IP
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: { error: "Too many requests. Please wait a few minutes and try again." },
});
app.use("/api/analyze", limiter);

// ─── Health check ──────────────────────────────────────────────
app.get("/health", (req, res) => res.json({ status: "ok" }));

// ─── Main proxy route ──────────────────────────────────────────
app.post("/api/analyze", async (req, res) => {
  const { fileBase64, fileType, fileName, docType } = req.body;

  if (!fileBase64 || !fileType) {
    return res.status(400).json({ error: "Missing file data." });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Server API key not configured." });
  }

  const hint = docType && docType !== "auto"
    ? `The user indicated this is a: ${docType.replace("_", " ").toUpperCase()}.`
    : "Auto-detect the document type.";

  const system = `You are an expert document fraud analyst. ${hint}
Analyze the document and respond ONLY in this exact JSON (no markdown, no extra text):
{"verdict":"REAL"|"FAKE"|"UNCERTAIN","confidence":"High"|"Medium"|"Low","doc_type":"detected type","summary":"2-3 sentence assessment","positive_indicators":["..."],"red_flags":["..."],"key_finding":"single most important finding"}`;

  const isImage = fileType.startsWith("image/");
  const isPDF = fileType === "application/pdf";

  const userContent = isImage
    ? [
        { type: "image", source: { type: "base64", media_type: fileType, data: fileBase64 } },
        { type: "text", text: "Analyze this document for authenticity and fraud indicators." },
      ]
    : isPDF
    ? [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: fileBase64 } },
        { type: "text", text: "Analyze this document for authenticity and fraud indicators." },
      ]
    : [{ type: "text", text: "Analyze the uploaded document for fraud." }];

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1000,
        system,
        messages: [{ role: "user", content: userContent }],
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({ error: data?.error?.message || "Anthropic API error." });
    }

    const raw = data.content?.map((b) => b.text || "").join("") || "";
    let parsed;
    try {
      parsed = JSON.parse(raw.replace(/```json|```/g, "").trim());
    } catch {
      parsed = {
        verdict: "UNCERTAIN", confidence: "Low", doc_type: "Unknown",
        summary: raw || "Analysis completed but could not be parsed.",
        positive_indicators: [], red_flags: ["Could not parse response"],
        key_finding: "Please try again.",
      };
    }

    // Log analysis (no file data stored - just metadata)
    console.log(`[${new Date().toISOString()}] Analyzed: ${fileName || "unknown"} → ${parsed.verdict}`);

    return res.json(parsed);
  } catch (err) {
    console.error("Proxy error:", err.message);
    return res.status(500).json({ error: "Server error. Please try again." });
  }
});

app.listen(PORT, () => {
  console.log(`✅ DocVerify server running on http://localhost:${PORT}`);
  console.log(`🔑 API key: ${process.env.ANTHROPIC_API_KEY ? "loaded ✓" : "MISSING ✗"}`);
});
