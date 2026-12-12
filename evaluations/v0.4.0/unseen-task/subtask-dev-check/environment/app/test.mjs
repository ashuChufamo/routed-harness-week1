import assert from "node:assert/strict";
import test from "node:test";
import { computeFeeCents, netSettlementCents } from "./ledger.mjs";

test("computeFeeCents rounds half-up in integer arithmetic and rejects negative inputs", () => {
  assert.equal(computeFeeCents(1000, 250), 25); // 2.5% of 1000 = 25.00
  assert.equal(computeFeeCents(102, 250), 3);   // 25500 / 10000 = 2.55 -> 3 (half-up)
  assert.equal(computeFeeCents(100, 250), 3);   // 25000 / 10000 = 2.50 -> 3 (half-up)
  assert.equal(computeFeeCents(101, 100), 1);   // 10100 / 10000 = 1.01 -> 1
  assert.throws(() => computeFeeCents(-10, 100), /non-negative/);
  assert.throws(() => computeFeeCents(100, -5), /non-negative/);
});

test("netSettlementCents subtracts rounded fee from gross", () => {
  assert.equal(netSettlementCents(100, 250), 97);
  assert.equal(netSettlementCents(1000, 250), 975);
});
