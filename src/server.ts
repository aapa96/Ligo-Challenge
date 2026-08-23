import { env } from "./config/env.js";
import { createPool } from "./db/pool.js";
import { createApp } from "./app.js";
import { InMemoryPaymentProvider } from "./modules/cash-in/provider.js";

const pool = createPool(env.DATABASE_URL);
const provider = new InMemoryPaymentProvider();
const app = createApp({
  pool,
  provider,
  webhookSecret: env.WEBHOOK_SECRET,
});

const server = app.listen(env.PORT, () => {
  console.log(`Ligo Cash-In API listening on port ${env.PORT}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
