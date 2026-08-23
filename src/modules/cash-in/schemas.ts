import { z } from "zod";

export const cashInBodySchema = z.object({
  user_id: z.string().min(1).max(100),
  amount: z.string().min(1),
  currency: z.string().length(3).transform((value) => value.toUpperCase()),
  payment_method: z.string().min(1).max(100),
});

export const webhookBodySchema = z.object({
  event_id: z.string().min(1).max(200),
  payment_id: z.string().min(1).max(200),
  idempotency_key: z.string().uuid().nullable().optional(),
  event_type: z.enum(["payment.succeeded", "payment.failed"]),
  amount: z.string().min(1),
  currency: z.string().length(3).transform((value) => value.toUpperCase()),
});
