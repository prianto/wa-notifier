require("dotenv").config();
const path = require("path");
const express = require("express");
const qrcode = require("qrcode-terminal");
const { Client, LocalAuth } = require("whatsapp-web.js");

const PORT = Number(process.env.PORT || 3447);
const HOST = process.env.HOST || "127.0.0.1"; // localhost only
const API_KEY = process.env.API_KEY || "";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");

if (!API_KEY) {
  console.error(
    "ERROR: set API_KEY in .env (used by other apps to call this service)",
  );
  process.exit(1);
}

// ---------- WhatsApp client ----------
let ready = false;
let lastQr = null;

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: DATA_DIR }),
  puppeteer: {
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
    ],
  },
});

client.on("qr", (qr) => {
  lastQr = qr;
  console.log("Scan this QR with WhatsApp (Linked devices):");
  qrcode.generate(qr, { small: true });
});
client.on("authenticated", () => console.log("Authenticated"));
client.on("auth_failure", (m) => console.error("Auth failure:", m));
client.on("ready", () => {
  ready = true;
  lastQr = null;
  console.log("WhatsApp client ready");
});
client.on("disconnected", (reason) => {
  ready = false;
  console.warn("Disconnected:", reason);
  client.initialize().catch((e) => console.error("Reinit failed:", e.message));
});

// Normalize a phone number (e.g. "08123456789" or "+62812...") to WhatsApp chat id
function toChatId(value) {
  const target = String(value).trim();
  if (target.endsWith("@g.us") || target.endsWith("@c.us")) return target;
  const digits = target.replace(/\D/g, "");
  if (!digits) throw new Error("invalid target");
  return digits.replace(/^0/, "62") + "@c.us";
}

// Chrome lost the WhatsApp page: only a restart helps
function restartIfBroken(e) {
  if (!/detached frame|target closed|session closed/i.test(e.message)) return;
  ready = false;
  console.error("WhatsApp page lost, restarting:", e.message);
  setTimeout(() => process.exit(1), 1000);
}

// ---------- Helper: send ----------
async function sendMessage(target, message) {
  if (!ready)
    throw new Error("WhatsApp client not ready (scan QR / check logs)");
  const chatId = toChatId(target);
  // waitUntilMsgSent: answer only after WhatsApp has taken the message
  const sent = await client.sendMessage(chatId, message, {
    waitUntilMsgSent: true,
  });
  if (!sent) {
    // whatsapp-web.js gives nothing back when the chat isn't found, but also when it
    // can't look the message up after sending: the caller must not send it again
    const err = new Error("WhatsApp did not confirm the message");
    err.unconfirmed = true;
    throw err;
  }
  return { id: sent.id._serialized, to: chatId };
}

// ---------- Helper: list groups ----------
async function listGroups() {
  if (!ready) throw new Error("WhatsApp client not ready");
  const chats = await client.getChats();
  return chats
    .filter((c) => c.isGroup)
    .map((c) => ({ id: c.id._serialized, name: c.name }));
}

// ---------- HTTP API (localhost) ----------
const app = express();
app.use(express.json({ limit: "256kb" }));

// Auth middleware: all routes require header  X-API-Key
function requireKey(req, res, next) {
  const key = req.get("X-API-Key");
  if (key !== API_KEY) return res.status(401).json({ error: "unauthorized" });
  next();
}

app.get("/health", (req, res) => {
  res.json({ ok: true, ready });
});

// Status + QR (QR only if not yet linked)
app.get("/status", requireKey, (req, res) => {
  res.json({ ready, qrPending: !!lastQr });
});

// List groups to find the group id you need
app.get("/groups", requireKey, async (req, res) => {
  try {
    res.json({ groups: await listGroups() });
  } catch (e) {
    restartIfBroken(e);
    res.status(503).json({ error: e.message });
  }
});

// Send one notification.
// body: { "to": "08123...|+62...|groupId@g.us", "message": "text" }
app.post("/notify", requireKey, async (req, res) => {
  const { to, message } = req.body || {};
  if (!to || !message)
    return res.status(400).json({ error: "to and message are required" });
  try {
    res.json({ ok: true, ...(await sendMessage(to, message)) });
  } catch (e) {
    restartIfBroken(e);
    // unconfirmed: it may have been sent, so don't try again
    res
      .status(e.unconfirmed ? 502 : 503)
      .json({ ok: false, error: e.message, unconfirmed: !!e.unconfirmed });
  }
});

// Broadcast to many targets at once (you + your groups).
// body: { "targets": ["08123...", "groupId@g.us"], "message": "text" }
app.post("/broadcast", requireKey, async (req, res) => {
  const { targets, message } = req.body || {};
  if (!Array.isArray(targets) || !targets.length || !message) {
    return res
      .status(400)
      .json({ error: "targets (array) and message are required" });
  }
  const results = [];
  for (const t of targets) {
    try {
      results.push({ to: t, ok: true, ...(await sendMessage(t, message)) });
    } catch (e) {
      restartIfBroken(e);
      results.push({ to: t, ok: false, error: e.message });
    }
    await new Promise((r) => setTimeout(r, 1500)); // gentle delay to avoid spam limits
  }
  res.json({ results });
});

// Webhook: other apps POST an event and this service forwards it to WhatsApp.
// Use the same API key. Body: { "to": [...] or "single", "title": "...", "message": "...", "source": "app-name" }
app.post("/webhook", requireKey, async (req, res) => {
  const { to, title, message, source } = req.body || {};
  if (!to || !message)
    return res.status(400).json({ error: "to and message are required" });
  const targets = Array.isArray(to) ? to : [to];
  const header = [
    title ? `*${title}*` : null,
    source ? `_from: ${source}_` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const text = header ? `${header}\n${message}` : message;
  const results = [];
  for (const t of targets) {
    try {
      results.push({ to: t, ok: true, ...(await sendMessage(t, text)) });
    } catch (e) {
      restartIfBroken(e);
      results.push({ to: t, ok: false, error: e.message });
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  res.json({ results });
});

app.listen(PORT, HOST, () => {
  console.log(`HTTP API listening on http://${HOST}:${PORT}`);
});

client.initialize().catch((e) => console.error("Init failed:", e.message));
