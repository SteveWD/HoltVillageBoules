import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { generateSeedSql } from "./seed-admin.ts";
import { hashPassword } from "../src/worker/auth/crypto.ts";

export const E2E_PORT = 4173;
export const E2E_PERSIST_DIR = ".wrangler/e2e-state";
export const E2E_PEPPER = "e2e-local-test-pepper-do-not-use-in-prod";
export const E2E_SUPER_ADMIN_EMAIL = "super-e2e@holtboules.test";
export const E2E_SUPER_ADMIN_USERNAME = "super-e2e";
export const E2E_SUPER_ADMIN_PASSWORD = "SuperE2EPassword123!";
const DB_NAME = "holt-village-boules-db";

async function main(): Promise<void> {
  const cwd = process.cwd();
  const persistPath = path.resolve(cwd, E2E_PERSIST_DIR);
  const seedSqlPath = path.resolve(cwd, ".wrangler/e2e-seed.sql");

  // 1. Start from a clean isolated D1/DO/KV state so E2E never touches local dev data
  fs.rmSync(persistPath, { recursive: true, force: true });
  fs.mkdirSync(persistPath, { recursive: true });

  const wranglerEnv = {
    ...process.env,
    CI: "true",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_HIDE_BANNER: "true",
  };

  // 2. Apply all D1 migrations to the isolated local E2E database
  execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "migrations",
      "apply",
      DB_NAME,
      "--local",
      `--persist-to=${persistPath}`,
    ],
    {
      stdio: "inherit",
      env: wranglerEnv,
    },
  );

  // 3. Seed tournament skeleton (63 matches) and initial Super Admin
  const passwordHash = await hashPassword(E2E_SUPER_ADMIN_PASSWORD, E2E_PEPPER);
  const sql = generateSeedSql({
    tournamentId: "holt-2026-e2e",
    tournamentName: "Holt Village Boules Tournament 2026",
    adminId: "10000000-0000-4000-8000-000000000099",
    adminEmail: E2E_SUPER_ADMIN_EMAIL,
    adminUsername: E2E_SUPER_ADMIN_USERNAME,
    adminDisplayName: "E2E Super Admin",
    passwordHash,
  });

  fs.writeFileSync(seedSqlPath, sql, { encoding: "utf8", mode: 0o600 });
  try {
    execFileSync(
      "npx",
      [
        "wrangler",
        "d1",
        "execute",
        DB_NAME,
        "--local",
        `--persist-to=${persistPath}`,
        `--file=${seedSqlPath}`,
      ],
      {
        stdio: "inherit",
        env: wranglerEnv,
      },
    );
  } finally {
    fs.rmSync(seedSqlPath, { force: true });
  }

  // 4. Launch wrangler dev serving the built Worker + Static Assets on E2E_PORT
  const child = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--local",
      "--ip=127.0.0.1",
      `--port=${E2E_PORT}`,
      `--persist-to=${persistPath}`,
      `--var=PASSWORD_PEPPER:${E2E_PEPPER}`,
    ],
    {
      stdio: "inherit",
      env: wranglerEnv,
    },
  );

  const forwardSignal = (signal: NodeJS.Signals) => {
    child.kill(signal);
  };
  process.on("SIGINT", forwardSignal);
  process.on("SIGTERM", forwardSignal);

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`E2E server setup failed: ${message}\n`);
  process.exit(1);
});
