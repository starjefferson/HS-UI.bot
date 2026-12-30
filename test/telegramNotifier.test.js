import test from "node:test";
import assert from "node:assert/strict";
import { notifyTradeOpen } from "../src/services/telegramNotifier.js";

test("posts a plain-text open alert only to the configured channel and deduplicates it", async () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalChannel = process.env.TELEGRAM_CHANNEL_ID;
  const originalEnabled = process.env.TELEGRAM_ENABLED;
  const requests = [];
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_CHANNEL_ID = "-1001234567890";
  process.env.TELEGRAM_ENABLED = "true";
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    const trade = {
      tradeId: "telegram-open-test-1",
      symbol: "EURUSD",
      side: "buy",
      entry: 1.1,
      sl: 1.09,
      tp: 1.12,
      rr: "2.00",
      timeframe: "4H",
      strategy: "H&S",
      timestamp: "2026-01-01T00:00:00.000Z"
    };

    assert.equal(await notifyTradeOpen(trade), true);
    assert.equal(await notifyTradeOpen(trade), false);
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /^https:\/\/api\.telegram\.org\/bottest-token\/sendMessage$/);
    const body = JSON.parse(requests[0].options.body);
    assert.equal(body.chat_id, "-1001234567890");
    assert.equal(body.text.includes("Pair: EURUSD"), true);
    assert.equal(body.text.includes("Timeframe/Strategy: 4H / H&S"), true);
    assert.equal(Object.hasOwn(body, "parse_mode"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalChannel === undefined) delete process.env.TELEGRAM_CHANNEL_ID;
    else process.env.TELEGRAM_CHANNEL_ID = originalChannel;
    if (originalEnabled === undefined) delete process.env.TELEGRAM_ENABLED;
    else process.env.TELEGRAM_ENABLED = originalEnabled;
  }
});

test("contains Telegram network failures without throwing", async () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalChannel = process.env.TELEGRAM_CHANNEL_ID;
  const originalEnabled = process.env.TELEGRAM_ENABLED;
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_CHANNEL_ID = "-1001234567890";
  process.env.TELEGRAM_ENABLED = "true";
  globalThis.fetch = async () => {
    throw new Error("offline");
  };

  try {
    assert.equal(await notifyTradeOpen({
      tradeId: "telegram-open-test-offline",
      symbol: "EURUSD"
    }), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalChannel === undefined) delete process.env.TELEGRAM_CHANNEL_ID;
    else process.env.TELEGRAM_CHANNEL_ID = originalChannel;
    if (originalEnabled === undefined) delete process.env.TELEGRAM_ENABLED;
    else process.env.TELEGRAM_ENABLED = originalEnabled;
  }
});
