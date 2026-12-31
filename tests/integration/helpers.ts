import { applyD1Migrations, type D1Migration, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { generateSeedSql } from "../../scripts/seed-admin";
import { hashPassword } from "../../src/worker/auth/crypto";
import type { AuthUser, UserRole } from "../../src/shared/types";

export const TEST_BASE_URL = "https://example.com";
export const TEST_PEPPER = "vitest-test-only-pepper-never-use-in-production";

export const SEED_USERS = {
  superAdmin: {
    id: "10000000-0000-4000-8000-000000000001",
    email: "super@holtboules.test",
    username: "super-admin",
    password: "SuperSecretPass123!",
    displayName: "Super Admin",
    role: "super_admin" as UserRole,
  },
  teamAdmin: {
    id: "10000000-0000-4000-8000-000000000002",
    email: "team@holtboules.test",
    username: "team-admin",
    password: "TeamSecretPass123!",
    displayName: "Team Admin",
    role: "team_admin" as UserRole,
  },
  scoreAdmin: {
    id: "10000000-0000-4000-8000-000000000003",
    email: "score@holtboules.test",
    username: "score-admin",
    password: "ScoreSecretPass123!",
    displayName: "Score Admin",
    role: "score_admin" as UserRole,
  },
} as const;

export async function seedTestDatabase(): Promise<void> {
  const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

  const superHash = await hashPassword(
    SEED_USERS.superAdmin.password,
    TEST_PEPPER,
  );
  const teamHash = await hashPassword(
    SEED_USERS.teamAdmin.password,
    TEST_PEPPER,
  );
  const scoreHash = await hashPassword(
    SEED_USERS.scoreAdmin.password,
    TEST_PEPPER,
  );

  const seedSql = generateSeedSql({
    tournamentId: "holt-2026",
    tournamentName: "Holt Village Boules Tournament 2026",
    adminId: SEED_USERS.superAdmin.id,
    adminEmail: SEED_USERS.superAdmin.email,
    adminUsername: SEED_USERS.superAdmin.username,
    adminDisplayName: SEED_USERS.superAdmin.displayName,
    passwordHash: superHash,
  });

  const statements = seedSql
    .split(";\n")
    .map((s) =>
      s
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => s.length > 0);

  const nowIso = new Date().toISOString();
  await testEnv.DB.batch([
    ...statements.map((sql) => testEnv.DB.prepare(sql)),
    testEnv.DB.prepare(
      `INSERT OR IGNORE INTO users (id, email, username, display_name, role, password_hash, is_active, must_change_password, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'team_admin', ?, 1, 0, ?, ?)`,
    ).bind(
      SEED_USERS.teamAdmin.id,
      SEED_USERS.teamAdmin.email,
      SEED_USERS.teamAdmin.username,
      SEED_USERS.teamAdmin.displayName,
      teamHash,
      nowIso,
      nowIso,
    ),
    testEnv.DB.prepare(
      `INSERT OR IGNORE INTO users (id, email, username, display_name, role, password_hash, is_active, must_change_password, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'score_admin', ?, 1, 0, ?, ?)`,
    ).bind(
      SEED_USERS.scoreAdmin.id,
      SEED_USERS.scoreAdmin.email,
      SEED_USERS.scoreAdmin.username,
      SEED_USERS.scoreAdmin.displayName,
      scoreHash,
      nowIso,
      nowIso,
    ),
  ]);
}

export function extractSessionCookie(response: Response): string {
  const setCookie = response.headers.get("Set-Cookie");
  if (!setCookie) {
    throw new Error("Expected Set-Cookie header on response");
  }
  const match = /hvb_session=([^;]+)/.exec(setCookie);
  if (!match) {
    throw new Error(`No hvb_session cookie found in: ${setCookie}`);
  }
  return `hvb_session=${match[1]}`;
}

export async function apiRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
    baseUrl?: string;
  } = {},
): Promise<Response> {
  const method = options.method ?? "GET";
  const baseUrl = options.baseUrl ?? TEST_BASE_URL;
  const headers: Record<string, string> = {
    Origin: new URL(baseUrl).origin,
    ...(options.headers ?? {}),
  };

  if (options.cookie) {
    headers.Cookie = options.cookie;
  }

  let body: string | undefined;
  if (options.body !== undefined) {
    if (!("Content-Type" in headers)) {
      headers["Content-Type"] = "application/json";
    }
    body =
      typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body);
  } else if (method !== "GET" && method !== "HEAD") {
    if (!("X-Requested-With" in headers) && !("Content-Type" in headers)) {
      headers["X-Requested-With"] = "fetch";
    }
  }

  return SELF.fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body,
  });
}

export async function loginAs(
  identifier: string,
  password: string,
): Promise<{ cookie: string; user: AuthUser }> {
  const res = await apiRequest("/api/auth/login", {
    method: "POST",
    body: { identifier, password },
  });
  if (res.status !== 200) {
    throw new Error(`Login failed for ${identifier}: status ${res.status}`);
  }
  const cookie = extractSessionCookie(res);
  const data = (await res.json()) as { user: AuthUser };
  return { cookie, user: data.user };
}
