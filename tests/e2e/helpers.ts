import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";

export const databaseUrl = process.env.TEST_DATABASE_URL ?? "postgres://ligo:ligo_password@localhost:5433/ligo_cash_in_test";

export async function prepareDatabase(): Promise<void> {
  await migrate(databaseUrl);
  const pool = createPool(databaseUrl);

  try {
    await pool.query("TRUNCATE webhook_events, ledger_entries, operations, wallets RESTART IDENTITY CASCADE");
  } finally {
    await pool.end();
  }
}
