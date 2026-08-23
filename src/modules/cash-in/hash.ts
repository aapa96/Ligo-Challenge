import { createHash } from "node:crypto";

import type { CashInInput } from "./domain.js";

export function hashCashInInput(input: CashInInput): string {
  const canonicalPayload = JSON.stringify({
    userId: input.userId,
    amountMinor: input.amountMinor,
    currency: input.currency,
    paymentMethod: input.paymentMethod,
  });

  return createHash("sha256").update(canonicalPayload).digest("hex");
}
