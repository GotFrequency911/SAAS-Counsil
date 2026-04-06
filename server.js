import express from "express";
import os from "os";
import cors from "cors";
import multer from "multer";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { runCouncil } from "./council.js";
import { saveSession, listSessions, getSession, deleteSession, exportMarkdown } from "./storage.js";
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(cors({ origin: "http://localhost:3000" }));
app.use(express.json({ limit: "50mb" })); // increased for base64 image data
app.use(express.static(path.join(__dirname, "public")));

// clean uploads on start
const uploadsDir = path.join(__dirname, "uploads");
if (fs.existsSync(uploadsDir)) fs.rmSync(uploadsDir, { recursive: true, force: true });
fs.mkdirSync(uploadsDir);

const upload = multer({ dest: uploadsDir, limits: { fileSize: 20 * 1024 * 1024 } });

// ── Active sessions map for abort support ─────────────────────────────────────
const activeSessions = new Map(); // sessionId -> AbortController

// ── Ollama test ──────────────────────────────────────────────────────────────
app.get("/api/test-ollama", async (req, res) => {
  const base = req.query.url || "http://localhost:11434";
  try {
    const r = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return res.json({ success: false, error: `HTTP ${r.status}` });
    const data = await r.json();
    res.json({ success: true, models: (data.models || []).map(m => m.name) });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// ── File upload ──────────────────────────────────────────────────────────────
app.post("/api/upload", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });

  const ext = path.extname(req.file.originalname).toLowerCase();
  const filePath = req.file.path;

  try {
    if (ext === ".pdf") {
      const require = createRequire(import.meta.url);
      const pdfParse = require("pdf-parse");
      const buf = fs.readFileSync(filePath);
      const data = await pdfParse(buf);
      fs.unlinkSync(filePath);
      return res.json({ type: "text", content: data.text.slice(0, 12000), filename: req.file.originalname });
    }

    if ([".jpg", ".jpeg", ".png", ".gif", ".webp"].includes(ext)) {
      const buf = fs.readFileSync(filePath);
      const b64 = buf.toString("base64");
      const mimeMap = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp" };
      fs.unlinkSync(filePath);
      return res.json({
        type: "image",
        data: b64,
        mimeType: mimeMap[ext] || `image/${ext.slice(1)}`,
        filename: req.file.originalname
      });
    }

    // text / code
    const content = fs.readFileSync(filePath, "utf-8");
    fs.unlinkSync(filePath);
    return res.json({ type: "text", content: content.slice(0, 12000), filename: req.file.originalname });
  } catch (e) {
    try { fs.unlinkSync(filePath); } catch {}
    res.status(500).json({ error: e.message });
  }
});

// ── Council SSE stream ────────────────────────────────────────────────────────
app.post("/api/council/stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const sessionId = req.body.sessionId || crypto.randomUUID();
  const controller = new AbortController();
  activeSessions.set(sessionId, controller);

  const send = (data) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
    if (res.flush) res.flush();
  };

  // Send sessionId so frontend can abort
  send({ type: "sessionId", value: sessionId });

  req.on("close", () => {
    controller.abort();
    activeSessions.delete(sessionId);
  });

  try {
    await runCouncil(req.body, send, controller.signal);
  } catch (e) {
    if (!controller.signal.aborted) {
      send({ type: "fatalError", message: e.message });
    }
  }

  activeSessions.delete(sessionId);
  if (!res.writableEnded) res.end();
});

// ── Abort endpoint ────────────────────────────────────────────────────────────
app.post("/api/council/abort/:sessionId", (req, res) => {
  const ctrl = activeSessions.get(req.params.sessionId);
  if (ctrl) {
    ctrl.abort();
    activeSessions.delete(req.params.sessionId);
    res.json({ success: true });
  } else {
    res.json({ success: false, error: "Session not found" });
  }
});

// ── Session save (called from frontend after complete event) ──────────────────
app.post("/api/sessions", async (req, res) => {
  try {
    const session = await saveSession({ id: req.body.id, ...req.body });
    res.json({ success: true, id: session.id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/sessions", async (req, res) => {
  try { res.json(await listSessions()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/sessions/:id", async (req, res) => {
  try {
    const s = await getSession(req.params.id);
    if (!s) return res.status(404).json({ error: "Not found" });
    res.json(s);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete("/api/sessions/:id", async (req, res) => {
  try { await deleteSession(req.params.id); res.json({ success: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/sessions/:id/export", async (req, res) => {
  try {
    const s = await getSession(req.params.id);
    if (!s) return res.status(404).json({ error: "Not found" });
    const fmt = req.query.format || "md";
    if (fmt === "json") {
      res.setHeader("Content-Disposition", `attachment; filename="session-${req.params.id}.json"`);
      return res.json(s);
    }
    res.setHeader("Content-Type", "text/markdown");
    res.setHeader("Content-Disposition", `attachment; filename="session-${req.params.id}.md"`);
    res.send(exportMarkdown(s));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── System Stats ──────────────────────────────────────────────────────────────
let lastCpu = os.cpus();
function getCpuUsage() {
  const currentCpu = os.cpus();
  let idleDifference = 0;
  let totalDifference = 0;
  
  currentCpu.forEach((core, i) => {
    const prevCore = lastCpu[i];
    for (const type in core.times) {
      totalDifference += core.times[type] - prevCore.times[type];
    }
    idleDifference += core.times.idle - prevCore.times.idle;
  });
  
  lastCpu = currentCpu;
  if (totalDifference === 0) return 0;
  return 100 - ~~(100 * idleDifference / totalDifference);
}

app.get("/api/system-stats", async (req, res) => {
  const ramFree = os.freemem();
  const ramTotal = os.totalmem();
  const ramUsedGB = ((ramTotal - ramFree) / (1024 * 1024 * 1024)).toFixed(1);
  const ramTotalGB = (ramTotal / (1024 * 1024 * 1024)).toFixed(1);
  const cpuPercent = getCpuUsage();
  
  let vramGB = 0;
  try {
    const ollamaUrl = req.query.url || "http://localhost:11434";
    const psRes = await fetch(`${ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(2000) });
    if (psRes.ok) {
      const psData = await psRes.json();
      const models = psData.models || [];
      const totalVramBytes = models.reduce((acc, m) => acc + (m.size_vram || 0), 0);
      vramGB = (totalVramBytes / (1024 * 1024 * 1024)).toFixed(2);
    }
  } catch(e) {}

  let limitStr = "Max 4 Councilors";
  const numRam = parseFloat(ramTotalGB);
  if (numRam < 4) limitStr = "1 Councilor (Critical RAM)";
  else if (numRam < 8) limitStr = "2 Councilors (Low RAM)";
  
  res.json({
    ramUsed: ramUsedGB,
    ramTotal: ramTotalGB,
    cpu: cpuPercent,
    vram: vramGB,
    limit: limitStr
  });
});

app.listen(3000, () => {
  console.log("\n💀 Skull Council running at http://localhost:3000\n");
});
