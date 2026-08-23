import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().default("postgres://ligo:ligo_password@localhost:5432/ligo_cash_in"),
  WEBHOOK_SECRET: z.string().min(1).default("ligo-local-webhook-secret"),
});

export const env = environmentSchema.parse(process.env);
