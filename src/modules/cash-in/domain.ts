export const operationStatuses = [
  "PENDING",
  "PROCESSING",
  "PROVIDER_CONFIRMED",
  "COMPLETED",
  "FAILED",
  "UNKNOWN",
] as const;

export type OperationStatus = (typeof operationStatuses)[number];

export type CashInInput = {
  userId: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  idempotencyKey: string;
};

export type Operation = {
  operationId: string;
  idempotencyKey: string;
  requestHash: string;
  userId: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  status: OperationStatus;
  providerPaymentId: string | null;
  response: CashInResponse | null;
  errorCode: string | null;
};

export type CashInResponse = {
  operation_id: string;
  status: "completed";
  amount: string;
  currency: string;
  new_balance: string;
};

const transitions: Record<OperationStatus, readonly OperationStatus[]> = {
  PENDING: ["PROCESSING", "FAILED"],
  PROCESSING: ["PROVIDER_CONFIRMED", "FAILED", "UNKNOWN"],
  PROVIDER_CONFIRMED: ["COMPLETED", "FAILED"],
  UNKNOWN: ["PROCESSING", "PROVIDER_CONFIRMED", "FAILED"],
  COMPLETED: [],
  FAILED: [],
};

export function canTransition(from: OperationStatus, to: OperationStatus): boolean {
  return transitions[from].includes(to);
}

export function assertTransition(from: OperationStatus, to: OperationStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid operation transition: ${from} -> ${to}`);
  }
}

export function formatAmount(amountMinor: number): string {
  return (amountMinor / 100).toFixed(2);
}

export function parseAmountToMinor(amount: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) {
    throw new Error("Amount must be a positive decimal with up to two decimals");
  }

  const [whole, fraction = ""] = amount.split(".");
  const minor = Number(`${whole}${fraction.padEnd(2, "0")}`);

  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error("Amount must be greater than zero and within the safe integer range");
  }

  return minor;
}
