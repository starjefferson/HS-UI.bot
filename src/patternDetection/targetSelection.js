export function selectTakeProfit({
    side,
    entryPrice,
    stopLoss,
    measuredMoveTarget,
    minimumRR,
    candleData,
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
        minimumRR,
        candleData
    });

    if (barrier?.beforeMinimumRR) {
        onDiagnostic?.({
            timeframe: barrier.timeframe,
            price: measuredMoveTarget,
            tp: barrier.price,
            rr: barrier.rr,
            actualRR: barrier.rr,
            selected: false,
            reason: `significant ${side === "buy" ? "resistance" : "support"} ${barrier.price} is before minimum RR ${minimumRR}`
        });
        return null;
    }

    const tp = barrier?.capped ? barrier.price : measuredMoveTarget;
    const actualRR = (side === "buy" ? tp - entryPrice : entryPrice - tp) / risk;

    onDiagnostic?.({
        timeframe: barrier?.timeframe ?? null,
        price: measuredMoveTarget,
        tp,
        rr: actualRR,
        actualRR,
        selected: true,
        detail: barrier?.capped
            ? `capped at significant ${side === "buy" ? "resistance" : "support"} ${barrier.price}`
            : null
    });

    return {
        tp,
        rr: actualRR,
        actualRR,
        source: barrier?.capped ? "significant barrier" : "measured move",
        timeframe: barrier?.capped ? barrier.timeframe : null,
        level: barrier?.capped ? barrier.price : measuredMoveTarget
    };
}

function findSignificantBarrier({
    side,
    entryPrice,
    stopLoss,
    measuredMoveTarget,
    minimumRR,
    candleData
}) {
    if (!candleData) return null;

    const risk = side === "buy" ? entryPrice - stopLoss : stopLoss - entryPrice;
    if (!(risk > 0) || !Number.isFinite(risk)) return null;

    const clusterTolerance = getClusterTolerance(candleData["1D"]);
    const timeframeConfig = {
        "1W": { radius: 2, score: 3 },
        "1D": { radius: 3, score: 2 },
        "4H": { radius: 4, score: 1 }
    };

    const candidates = [];
    for (const [timeframe, config] of Object.entries(timeframeConfig)) {
        const candles = candleData[timeframe];
        if (!Array.isArray(candles) || candles.length < config.radius * 2 + 1) continue;

        for (const pivot of findPivots(candles, config.radius, side)) {
            candidates.push({
                timeframe,
                price: pivot.price,
                time: pivot.time,
                baseScore: config.score,
                touched: pivot.touched
            });
        }
    }

    const clusters = [];
    for (const candidate of candidates) {
        if (side === "buy") {
            if (!(candidate.price > entryPrice && candidate.price < measuredMoveTarget)) continue;
        } else if (!(candidate.price < entryPrice && candidate.price > measuredMoveTarget)) {
            continue;
        }

        const existing = clusters.find(cluster =>
            Math.abs(cluster.price - candidate.price) <= clusterTolerance
        );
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
        let score = cluster.pivots.reduce((sum, pivot) => sum + pivot.baseScore, 0);
        if (cluster.pivots.some(pivot => pivot.touched)) score += 1;
        if (score < 3) continue;

        const rr = side === "buy"
            ? (cluster.price - entryPrice) / risk
            : (entryPrice - cluster.price) / risk;
        if (!Number.isFinite(rr) || rr <= 0) continue;

        barriers.push({
            price: cluster.price,
            rr,
            timeframe: cluster.timeframes.join("+"),
            score
        });
    }

    barriers.sort((a, b) => side === "buy" ? a.price - b.price : b.price - a.price);
    const nearest = barriers[0];
    if (!nearest) return null;

    if (nearest.rr < minimumRR) {
        return { ...nearest, beforeMinimumRR: true };
    }

    return { ...nearest, capped: true };
}

function findPivots(candles, radius, side) {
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

        pivots.push({
            price: pivotPrice,
            time: candle.time,
            touched: hasReactionAfterPivot(candles, index, pivotPrice, side)
        });
    }

    return pivots;
}

function hasReactionAfterPivot(candles, pivotIndex, pivotPrice, side) {
    for (const candle of candles.slice(0, pivotIndex)) {
        if (!Number.isFinite(candle.close)) continue;
        if (side === "buy" && Number.isFinite(candle.high) &&
            candle.high >= pivotPrice && candle.close < pivotPrice) return true;
        if (side === "sell" && Number.isFinite(candle.low) &&
            candle.low <= pivotPrice && candle.close > pivotPrice) return true;
    }
    return false;
}

function getClusterTolerance(candles) {
    if (!Array.isArray(candles) || candles.length < 15) return 0;

    const changes = [];
    for (let index = 1; index < Math.min(candles.length, 15); index++) {
        if (Number.isFinite(candles[index - 1].close) && Number.isFinite(candles[index].close)) {
            changes.push(Math.abs(candles[index - 1].close - candles[index].close));
        }
    }
    if (changes.length === 0) return 0;

    const atr = changes.reduce((sum, change) => sum + change, 0) / changes.length;
    return atr * 0.35;
}
