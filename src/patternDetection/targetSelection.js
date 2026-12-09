export function selectTakeProfit({
    side,
    entryPrice,
    stopLoss,
    measuredMoveTarget,
    minimumRR,
    candleData,
    entryTime,
    onDiagnostic
}) {
    const risk = side === "buy" ? entryPrice - stopLoss : stopLoss - entryPrice;
    if (
        !["buy", "sell"].includes(side) ||
        !(risk > 0) ||
        !Number.isFinite(risk) ||
        !Number.isFinite(entryPrice) ||
        !Number.isFinite(minimumRR) ||
        minimumRR <= 0
    ) return null;

    const measuredReward = side === "buy"
        ? measuredMoveTarget - entryPrice
        : entryPrice - measuredMoveTarget;
    const measuredRR = measuredReward / risk;
    if (!Number.isFinite(measuredMoveTarget) || !Number.isFinite(measuredRR)) {
        onDiagnostic?.({
            timeframe: null,
            price: measuredMoveTarget,
            tp: measuredMoveTarget,
            rr: measuredRR,
            selected: false,
            reason: "measured-move target is invalid"
        });
        return null;
    }

    if (measuredRR < minimumRR) {
        onDiagnostic?.({
            timeframe: null,
            price: measuredMoveTarget,
            tp: measuredMoveTarget,
            rr: measuredRR,
            actualRR: measuredRR,
            selected: false,
            reason: `measured-move RR ${measuredRR.toFixed(2)} is below minimum RR ${minimumRR}`
        });
        return null;
    }

    const barrier = findSignificantBarrier({
        side,
        entryPrice,
        stopLoss,
        measuredMoveTarget,
        candleData,
        entryTime
    });

    if (barrier && barrier.rewardRisk < minimumRR) {
        onDiagnostic?.({
            timeframe: barrier.timeframe,
            price: measuredMoveTarget,
            tp: barrier.targetPrice,
            rr: barrier.rewardRisk,
            actualRR: barrier.rewardRisk,
            selected: false,
            reason: `buffered ${side === "buy" ? "resistance" : "support"} target ${barrier.targetPrice} gives ${barrier.rewardRisk.toFixed(2)}R, below minimum RR ${minimumRR}`
        });
        return null;
    }

    const tp = barrier ? barrier.targetPrice : measuredMoveTarget;
    const actualRR = (side === "buy" ? tp - entryPrice : entryPrice - tp) / risk;

    onDiagnostic?.({
        timeframe: barrier?.timeframe ?? null,
        price: measuredMoveTarget,
        tp,
        rr: actualRR,
        actualRR,
        selected: true,
        detail: barrier
            ? `buffered before significant ${side === "buy" ? "resistance" : "support"} ${barrier.price}`
            : null
    });

    return {
        tp,
        rr: actualRR,
        actualRR,
        source: barrier ? "significant barrier" : "measured move",
        timeframe: barrier?.timeframe ?? null,
        level: barrier?.price ?? measuredMoveTarget
    };
}

function findSignificantBarrier({
    side,
    entryPrice,
    stopLoss,
    measuredMoveTarget,
    candleData,
    entryTime
}) {
    if (!candleData || !Number.isFinite(entryTime)) return null;

    const risk = side === "buy" ? entryPrice - stopLoss : stopLoss - entryPrice;
    if (!(risk > 0) || !Number.isFinite(risk)) return null;

    const timeframeConfig = {
        "1W": { radius: 2, milliseconds: 7 * 24 * 60 * 60 * 1000 },
        "1D": { radius: 3, milliseconds: 24 * 60 * 60 * 1000 },
        "4H": { radius: 4, milliseconds: 4 * 60 * 60 * 1000 }
    };

    const candidates = [];
    for (const [timeframe, config] of Object.entries(timeframeConfig)) {
        const candles = (candleData[timeframe] || []).filter(candle =>
            Number.isFinite(candle.time) &&
            candle.time + config.milliseconds <= entryTime
        );
        if (!Array.isArray(candles) || candles.length < config.radius * 2 + 1) continue;

        const zoneWidth = calculateATR(candles) * 0.15;
        if (!(zoneWidth > 0) || !Number.isFinite(zoneWidth)) continue;

        for (const pivot of findPivots(candles, config.radius, side, zoneWidth)) {
            if (pivot.broken || pivot.rejections === 0) continue;
            candidates.push({
                timeframe,
                price: pivot.price,
                zoneWidth,
                rejections: pivot.rejections
            });
        }
    }

    const dailyCandles = (candleData["1D"] || []).filter(candle =>
        Number.isFinite(candle.time) &&
        candle.time + timeframeConfig["1D"].milliseconds <= entryTime
    );
    const dailyZoneWidth = calculateATR(dailyCandles) * 0.15;
    const clusterTolerance = dailyZoneWidth > 0 ? dailyZoneWidth : 0;
    const clusters = [];
    for (const candidate of candidates) {
        if (side === "buy") {
            if (!(candidate.price > entryPrice && candidate.price < measuredMoveTarget)) continue;
        } else if (!(candidate.price < entryPrice && candidate.price > measuredMoveTarget)) {
            continue;
        }

        const existing = clusterTolerance > 0
            ? clusters.find(cluster => Math.abs(cluster.price - candidate.price) <= clusterTolerance)
            : null;
        if (existing) {
            existing.pivots.push(candidate);
            existing.price = existing.pivots
                .reduce((sum, pivot) => sum + pivot.price, 0) / existing.pivots.length;
            existing.timeframes = [...new Set(existing.pivots.map(pivot => pivot.timeframe))];
        } else {
            clusters.push({
                price: candidate.price,
                pivots: [candidate],
                timeframes: [candidate.timeframe]
            });
        }
    }

    const barriers = [];
    for (const cluster of clusters) {
        const rejectionsByTimeframe = new Map();
        for (const pivot of cluster.pivots) {
            rejectionsByTimeframe.set(
                pivot.timeframe,
                Math.max(rejectionsByTimeframe.get(pivot.timeframe) || 0, pivot.rejections)
            );
        }
        const totalRejections = [...rejectionsByTimeframe.values()]
            .reduce((sum, rejections) => sum + rejections, 0);
        const hasCrossTimeframeEvidence = rejectionsByTimeframe.size >= 2 && totalRejections >= 1;
        const hasRepeatedRetests = totalRejections >= 2;
        if (!hasCrossTimeframeEvidence && !hasRepeatedRetests) continue;

        const buffer = Math.max(...cluster.pivots.map(pivot => pivot.zoneWidth));
        const targetPrice = side === "buy"
            ? cluster.price - buffer
            : cluster.price + buffer;
        const rewardRisk = side === "buy"
            ? (targetPrice - entryPrice) / risk
            : (entryPrice - targetPrice) / risk;
        if (!Number.isFinite(rewardRisk) || rewardRisk <= 0) continue;

        barriers.push({
            price: cluster.price,
            targetPrice,
            rewardRisk,
            timeframe: [...rejectionsByTimeframe.keys()].join("+"),
            rejections: totalRejections
        });
    }

    barriers.sort((a, b) => side === "buy" ? a.price - b.price : b.price - a.price);
    const nearest = barriers[0];
    if (!nearest) return null;

    return nearest;
}

function findPivots(candles, radius, side, zoneWidth) {
    const pivots = [];
    const limit = candles.length - radius;

    for (let index = radius; index < limit; index++) {
        const candle = candles[index];
        let pivotPrice;

        if (side === "buy") {
            pivotPrice = candle.high;
            if (!Number.isFinite(pivotPrice)) continue;
            if (candles
                .slice(index - radius, index + radius + 1)
                .some(item => Number.isFinite(item.high) && item.high > pivotPrice)) continue;
        } else {
            pivotPrice = candle.low;
            if (!Number.isFinite(pivotPrice)) continue;
            if (candles
                .slice(index - radius, index + radius + 1)
                .some(item => Number.isFinite(item.low) && item.low < pivotPrice)) continue;
        }

        const laterCandles = candles.slice(0, index);
        pivots.push({
            price: pivotPrice,
            broken: isPivotBroken(laterCandles, pivotPrice, zoneWidth, side),
            rejections: countRejections(laterCandles, pivotPrice, zoneWidth, side)
        });
    }

    return pivots;
}

function isPivotBroken(candles, pivotPrice, zoneWidth, side) {
    return candles.some(candle => side === "buy"
        ? Number.isFinite(candle.close) && candle.close > pivotPrice + zoneWidth
        : Number.isFinite(candle.close) && candle.close < pivotPrice - zoneWidth
    );
}

function countRejections(candles, pivotPrice, zoneWidth, side) {
    let rejections = 0;
    let readyForRetest = true;

    for (const candle of candles.slice().reverse()) {
        if (!Number.isFinite(candle.close)) continue;

        const touched = side === "buy"
            ? Number.isFinite(candle.high) && candle.high >= pivotPrice - zoneWidth
            : Number.isFinite(candle.low) && candle.low <= pivotPrice + zoneWidth;
        const rejected = side === "buy"
            ? touched && candle.close < pivotPrice
            : touched && candle.close > pivotPrice;

        if (rejected && readyForRetest) {
            rejections++;
            readyForRetest = false;
        } else if (side === "buy"
            ? candle.close < pivotPrice - zoneWidth
            : candle.close > pivotPrice + zoneWidth
        ) {
            readyForRetest = true;
        }
    }

    return rejections;
}

function calculateATR(candles, period = 14) {
    if (!Array.isArray(candles) || candles.length < period + 1) return NaN;

    const trueRanges = [];
    for (let index = 0; index < Math.min(period, candles.length - 1); index++) {
        const candle = candles[index];
        const previousClose = candles[index + 1]?.close;
        if (![candle.high, candle.low, previousClose].every(Number.isFinite)) continue;
        trueRanges.push(Math.max(
            candle.high - candle.low,
            Math.abs(candle.high - previousClose),
            Math.abs(candle.low - previousClose)
        ));
    }

    return trueRanges.length === 0
        ? NaN
        : trueRanges.reduce((sum, range) => sum + range, 0) / trueRanges.length;
}
