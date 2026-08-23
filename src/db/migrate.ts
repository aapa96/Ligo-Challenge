import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { env } from "../config/env.js";
import { createPool } from "./pool.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

export async function migrate(connectionString = env.DATABASE_URL): Promise<void> {
  const pool = createPool(connectionString);

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const migrationFiles = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith(".sql"))
      .sort();

    for (const file of migrationFiles) {
      const version = path.basename(file, ".sql");
      const existing = await pool.query("SELECT 1 FROM schema_migrations WHERE version = $1", [version]);

      if (existing.rowCount !== 0) {
        continue;
      }

      const sql = await readFile(path.join(migrationsDirectory, file), "utf8");
      const client = await pool.connect();

      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate()
    .then(() => console.log("Database migrations applied"))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
