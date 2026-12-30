import { getTradeHistorySnapshot } from "../metaApi.js";
import { getOpenTrades, logTradeClose } from "../utils/historyLogger.js";
import { isTelegramEnabled, notifyTradeClose } from "./telegramNotifier.js";

const HISTORY_TIMEOUT_MS = 8000;
const CLOSE_ENTRY_TYPES = new Set(["DEAL_ENTRY_OUT", "DEAL_ENTRY_OUT_BY"]);
const MANUAL_REASONS = new Set(["DEAL_REASON_CLIENT", "DEAL_REASON_MOBILE", "DEAL_REASON_WEB"]);
let monitorPromise = null;

function withTimeout(promise, timeoutMs) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("MetaApi trade history request timed out.")), timeoutMs);
    })
  ]).finally(() => clearTimeout(timeout));
}

function dateMilliseconds(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : NaN;
}

function hasFiniteNumber(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function resolveCloseReason(deals) {
  if (deals.length === 0 || deals.some(deal => !deal.reason)) return "UNKNOWN";
  if (deals.every(deal => deal.reason === "DEAL_REASON_TP")) return "TAKE_PROFIT_HIT";
  if (deals.every(deal => deal.reason === "DEAL_REASON_SL")) return "STOP_LOSS_HIT";
  if (deals.every(deal => MANUAL_REASONS.has(deal.reason))) return "MANUAL_CLOSE";
  return "UNKNOWN";
}

export function findConfirmedClosedTrades(openTrades, snapshot) {
  if (snapshot.synchronizing || !Array.isArray(snapshot.deals) || !Array.isArray(snapshot.positions)) {
    return [];
  }

  const openPositionIds = new Set(snapshot.positions.map(position => String(position.id)));
  const candidates = [];

  for (const trade of openTrades) {
    const ticketId = trade.ticketId ? String(trade.ticketId) : "";
    const openedAt = dateMilliseconds(trade.executionTime);
    if (!ticketId || !Number.isFinite(openedAt)) continue;

    const openingDeals = snapshot.deals.filter(deal =>
      deal.entryType === "DEAL_ENTRY_IN" &&
      String(deal.orderId ?? "") === ticketId &&
      deal.symbol === trade.symbol
    );
    const positionIds = [...new Set(openingDeals.map(deal => deal.positionId).filter(Boolean).map(String))];
    if (positionIds.length !== 1) continue;

    const positionId = positionIds[0];
    if (openPositionIds.has(positionId)) continue;
    const positionEntries = snapshot.deals.filter(deal =>
      deal.entryType === "DEAL_ENTRY_IN" &&
      String(deal.positionId ?? "") === positionId
    );
    if (positionEntries.some(deal => String(deal.orderId ?? "") !== ticketId)) continue;

    const matchingTrades = openTrades.filter(candidate =>
      snapshot.deals.some(deal =>
        deal.entryType === "DEAL_ENTRY_IN" &&
        String(deal.orderId ?? "") === String(candidate.ticketId ?? "") &&
        String(deal.positionId ?? "") === positionId
      )
    );
    if (matchingTrades.length !== 1) continue;

    const entries = openingDeals.filter(deal => String(deal.positionId ?? "") === positionId);
    const openingTime = Math.min(...openingDeals.map(deal => dateMilliseconds(deal.time)).filter(Number.isFinite));
    if (!Number.isFinite(openingTime)) continue;
    const exits = snapshot.deals.filter(deal =>
      CLOSE_ENTRY_TYPES.has(deal.entryType) &&
      String(deal.positionId ?? "") === positionId &&
      dateMilliseconds(deal.time) >= openingTime
    );
    const entryVolume = entries.reduce((sum, deal) => sum + Number(deal.volume || 0), 0);
    const exitVolume = exits.reduce((sum, deal) => sum + Number(deal.volume || 0), 0);
    if (!(entryVolume > 0) || exitVolume + 1e-8 < entryVolume) continue;

    const hasCompleteExitPricing = exits.length > 0 && exits.every(deal =>
      hasFiniteNumber(deal.price) && hasFiniteNumber(deal.volume) && Number(deal.volume) > 0
    );
    const pricedExits = hasCompleteExitPricing ? exits : [];
    const pricedVolume = pricedExits.reduce((sum, deal) => sum + Number(deal.volume), 0);
    const exit = pricedVolume > 0
      ? pricedExits.reduce((sum, deal) => sum + Number(deal.price) * Number(deal.volume), 0) / pricedVolume
      : null;
    const realizedPnL = exits.every(deal =>
      hasFiniteNumber(deal.profit) &&
      hasFiniteNumber(deal.commission ?? 0) &&
      hasFiniteNumber(deal.swap ?? 0)
    )
      ? exits.reduce((sum, deal) => sum + Number(deal.profit) + Number(deal.commission ?? 0) + Number(deal.swap ?? 0), 0)
      : null;
    const riskDistance = Math.abs(Number(trade.entryPrice) - Number(trade.sl));
    const direction = trade.type === "buy" ? 1 : trade.type === "sell" ? -1 : 0;
    const realizedR = Number.isFinite(exit) && riskDistance > 0 && direction
      ? ((exit - Number(trade.entryPrice)) * direction) / riskDistance
      : null;
    const closeTime = exits
      .map(deal => dateMilliseconds(deal.time))
      .filter(Number.isFinite)
      .reduce((latest, time) => Math.max(latest, time), 0);

    candidates.push({
      trade,
      closeData: {
        closePrice: exit,
        closeTime: closeTime ? new Date(closeTime).toISOString() : new Date().toISOString(),
        realizedPnL,
        closeReason: resolveCloseReason(exits),
        realizedR
      }
    });
  }

  return candidates;
}

export function monitorClosedTrades() {
  if (monitorPromise || !isTelegramEnabled()) return;

  monitorPromise = (async () => {
    try {
      const openTrades = await getOpenTrades();
      if (openTrades.length === 0) return;

      const snapshot = await withTimeout(
        getTradeHistorySnapshot(openTrades.map(trade => trade.ticketId).filter(Boolean)),
        HISTORY_TIMEOUT_MS
      );
      if (snapshot.synchronizing) {
        console.warn("[Telegram] MetaApi history is still synchronizing; close notifications will be retried.");
        return;
      }

      for (const { trade, closeData } of findConfirmedClosedTrades(openTrades, snapshot)) {
        const recorded = await logTradeClose(trade.ticketId, closeData, trade.patternID);
        if (!recorded) continue;
        void notifyTradeClose({
          tradeId: trade.ticketId ?? trade.patternID,
          symbol: trade.symbol,
          side: trade.type,
          exit: closeData.closePrice,
          outcome: closeData.closeReason,
          realizedPnL: closeData.realizedPnL,
          realizedR: closeData.realizedR,
          timestamp: closeData.closeTime
        });
      }
    } catch (error) {
      console.warn(`[Telegram] Passive close check failed: ${error?.message || String(error)}`);
    } finally {
      monitorPromise = null;
    }
  })();
}
