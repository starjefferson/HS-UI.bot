const TELEGRAM_TIMEOUT_MS = 7000;
const sentNotifications = new Set();
const pendingNotifications = new Set();
let missingConfigurationLogged = false;

function getTelegramConfig() {
  if (process.env.TELEGRAM_ENABLED?.trim().toLowerCase() === "false") return null;

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const channelId = process.env.TELEGRAM_CHANNEL_ID?.trim();
  if (!token || !channelId) {
    if (!missingConfigurationLogged) {
      console.warn("[Telegram] Notifications are disabled: bot token or channel ID is missing.");
      missingConfigurationLogged = true;
    }
    return null;
  }

  return { token, channelId };
}

function safeText(value, fallback = "N/A") {
  return String(value ?? fallback).replace(/[\u0000-\u001f\u007f]/g, " ").trim() || fallback;
}

function formatNumber(value) {
  const number = Number(value);
  return value !== null && value !== "" && Number.isFinite(number) ? String(number) : "N/A";
}

function formatTimestamp(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function notificationKey(eventType, trade) {
  const tradeId = trade.tradeId ?? trade.ticketId ?? trade.patternID;
  return tradeId === undefined || tradeId === null
    ? null
    : `${eventType}:${String(tradeId)}`;
}

async function sendMessage(eventType, trade, text) {
  const telegramConfig = getTelegramConfig();
  if (!telegramConfig) return false;

  const key = notificationKey(eventType, trade);
  if (key && (sentNotifications.has(key) || pendingNotifications.has(key))) return false;
  if (key) pendingNotifications.add(key);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${telegramConfig.token}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: telegramConfig.channelId, text }),
        signal: controller.signal
      }
    );
    const result = await response.json();
    if (!response.ok || result?.ok !== true) {
      console.warn(`[Telegram] ${eventType} notification failed (HTTP ${response.status}).`);
      return false;
    }

    if (key) sentNotifications.add(key);
    return true;
  } catch (error) {
    const reason = error?.name === "AbortError" ? "request timed out" : "request failed";
    console.warn(`[Telegram] ${eventType} notification ${reason}.`);
    return false;
  } finally {
    clearTimeout(timeout);
    if (key) pendingNotifications.delete(key);
  }
}

export function isTelegramEnabled() {
  return Boolean(getTelegramConfig());
}

export function notifyTradeOpen(trade) {
  const text = [
    "TRADE OPEN",
    `Pair: ${safeText(trade.symbol)}`,
    `Side: ${safeText(trade.side ?? trade.type).toUpperCase()}`,
    `Entry: ${formatNumber(trade.entry)}`,
    `SL: ${formatNumber(trade.sl)}`,
    `TP: ${formatNumber(trade.tp)}`,
    `R:R: ${safeText(trade.rr)}`,
    `Timeframe/Strategy: ${safeText(trade.timeframe)} / ${safeText(trade.strategy, "H&S")}`,
    `UTC: ${formatTimestamp(trade.timestamp)}`
  ].join("\n");
  return sendMessage("TRADE_OPEN", trade, text);
}

export function notifyTradeClose(trade) {
  const pnl = Number(trade.realizedPnL);
  const pnlSummary = trade.realizedPnL !== null && Number.isFinite(pnl)
    ? `${pnl.toFixed(2)} ${safeText(trade.currency, "account currency")}`
    : "N/A";
  const realizedR = Number(trade.realizedR);
  const rSummary = trade.realizedR !== null && Number.isFinite(realizedR)
    ? `${realizedR.toFixed(2)}R`
    : "N/A";
  const outcomeLabels = {
    TAKE_PROFIT_HIT: "TP",
    STOP_LOSS_HIT: "SL",
    MANUAL_CLOSE: "Manual",
    UNKNOWN: "Unknown"
  };
  const text = [
    "TRADE CLOSE",
    `Pair: ${safeText(trade.symbol)}`,
    `Side: ${safeText(trade.side ?? trade.type).toUpperCase()}`,
    `Exit: ${formatNumber(trade.exit)}`,
    `Outcome: ${safeText(outcomeLabels[trade.outcome] ?? trade.outcome)}`,
    `Realized: ${rSummary} / ${pnlSummary}`,
    `UTC: ${formatTimestamp(trade.timestamp)}`
  ].join("\n");
  return sendMessage("TRADE_CLOSE", trade, text);
}
