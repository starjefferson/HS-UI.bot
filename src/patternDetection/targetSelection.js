export function selectTakeProfit({
    side,
    entryPrice,
    stopLoss,
    measuredMoveTarget,
    minimumRR,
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

    onDiagnostic?.({
        timeframe: null,
        price: measuredMoveTarget,
        tp: measuredMoveTarget,
        rr: measuredRR,
        actualRR: measuredRR,
        selected: true
    });

    return {
        tp: measuredMoveTarget,
        rr: measuredRR,
        actualRR: measuredRR,
        source: "measured move",
        timeframe: null,
        level: measuredMoveTarget
    };
}
