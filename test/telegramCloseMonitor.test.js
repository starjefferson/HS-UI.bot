import test from "node:test";
import assert from "node:assert/strict";
import { findConfirmedClosedTrades } from "../src/services/telegramCloseMonitor.js";

const openTrade = {
  ticketId: "order-1",
  patternID: "EURUSD_buy_1",
  symbol: "EURUSD",
  type: "buy",
  entryPrice: 1.1,
  sl: 1.09,
  executionTime: "2026-01-01T00:00:00.000Z"
};

const closedSnapshot = (reason = "DEAL_REASON_TP") => ({
  synchronizing: false,
  positions: [],
  deals: [
    {
      orderId: "order-1",
      positionId: "position-1",
      entryType: "DEAL_ENTRY_IN",
      symbol: "EURUSD",
      time: new Date("2026-01-01T00:00:01.000Z"),
      volume: 1
    },
    {
      positionId: "position-1",
      entryType: "DEAL_ENTRY_OUT",
      reason,
      time: new Date("2026-01-01T01:00:00.000Z"),
      volume: 1,
      price: 1.12,
      profit: 20,
      commission: -1,
      swap: 0
    }
  ]
});

test("confirms full closure from linked deals and preserves unknown exit reasons", () => {
  const [event] = findConfirmedClosedTrades([openTrade], closedSnapshot("DEAL_REASON_UNKNOWN"));
  assert.equal(event.trade, openTrade);
  assert.equal(event.closeData.closeReason, "UNKNOWN");
  assert.equal(event.closeData.closePrice, 1.12);
  assert.equal(event.closeData.realizedPnL, 19);
  assert.equal(event.closeData.realizedR, 2);
});

test("does not report a position that is still open or a history query still synchronizing", () => {
  const stillOpen = closedSnapshot();
  stillOpen.positions = [{ id: "position-1" }];
  assert.deepEqual(findConfirmedClosedTrades([openTrade], stillOpen), []);
  assert.deepEqual(findConfirmedClosedTrades([openTrade], {
    ...closedSnapshot(),
    synchronizing: true
  }), []);
});

test("does not infer closure when the opening order maps to multiple positions", () => {
  const snapshot = closedSnapshot();
  snapshot.deals.push({
    ...snapshot.deals[0],
    positionId: "position-2"
  });
  assert.deepEqual(findConfirmedClosedTrades([openTrade], snapshot), []);
});

test("does not attribute a net position closure to one order when another order opened it", () => {
  const snapshot = closedSnapshot();
  snapshot.deals.push({
    ...snapshot.deals[0],
    orderId: "other-order"
  });
  assert.deepEqual(findConfirmedClosedTrades([openTrade], snapshot), []);
});
