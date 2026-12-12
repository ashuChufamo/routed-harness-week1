export function computeFeeCents(amountCents, rateBps) {
  // Bug: truncates fractional basis points instead of rounding half-up, and ignores negative amounts.
  return Math.floor((amountCents * rateBps) / 10000);
}

export function netSettlementCents(grossCents, rateBps) {
  return grossCents - computeFeeCents(grossCents, rateBps);
}
