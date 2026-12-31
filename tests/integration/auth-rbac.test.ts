import { applyD1Migrations, type D1Migration, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { generateSeedSql } from "../../scripts/seed-admin";
import { hashPassword, hashSessionToken } from "../../src/worker/auth/crypto";
import type { AdminUser, AuthUser } from "../../src/shared/types";

const BASE_URL = "https://example.com";
const TEST_PEPPER = "vitest-test-only-pepper-never-use-in-production";

const SUPER_ADMIN_EMAIL = "super@holtboules.test";
const SUPER_ADMIN_USERNAME = "super-boss";
const SUPER_ADMIN_PASS = "SuperSecretPass123!";

function extractSessionCookie(response: Response): string {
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

function extractRawSessionToken(cookieHeader: string): string {
  const match = /hvb_session=([^;]+)/.exec(cookieHeader);
  if (!match) {
    throw new Error(`Invalid cookie header: ${cookieHeader}`);
  }
  return match[1];
}

async function apiRequest(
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
  const baseUrl = options.baseUrl ?? BASE_URL;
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
  }

  return SELF.fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body,
  });
}

async function loginAs(
  identifier: string,
  password: string,
  extraHeaders?: Record<string, string>,
  useLegacyEmailKey = false,
): Promise<{ response: Response; cookie: string; user: AuthUser }> {
  const response = await apiRequest("/api/auth/login", {
    method: "POST",
    body: useLegacyEmailKey
      ? { email: identifier, password }
      : { identifier, password },
    headers: extraHeaders,
  });
  expect(response.status).toBe(200);
  const cookie = extractSessionCookie(response);
  const data = (await response.json()) as { user: AuthUser };
  return { response, cookie, user: data.user };
}

describe("Phase 3: Auth, Sessions, RBAC, CSRF, Rate Limiting & Seed SQL", () => {
  beforeAll(async () => {
    const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    const passwordHash = await hashPassword(SUPER_ADMIN_PASS, TEST_PEPPER);
    const seedSql = generateSeedSql({
      tournamentId: "holt-2026",
      tournamentName: "Holt Village Boules Tournament 2026",
      adminId: "10000000-0000-4000-8000-000000000001",
      adminEmail: SUPER_ADMIN_EMAIL,
      adminUsername: SUPER_ADMIN_USERNAME,
      adminDisplayName: "Primary Super Admin",
      passwordHash,
    });

    // Execute every SQL statement from generateSeedSql against D1 (with foreign keys)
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

    await testEnv.DB.batch(statements.map((sql) => testEnv.DB.prepare(sql)));
  });

  it("seeded 1 tournament, 63 matches, and the initial super_admin cleanly", async () => {
    const tournament = await env.DB.prepare(
      "SELECT id, revision FROM tournaments WHERE id = 'holt-2026'",
    ).first<{ id: string; revision: number }>();
    expect(tournament).toEqual({ id: "holt-2026", revision: 1 });

    const matchCount = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM matches WHERE tournament_id = 'holt-2026'",
    ).first<{ count: number }>();
    expect(matchCount?.count).toBe(63);

    // Verify migration 0003 preserved self-referencing next_match_id linkage R1 -> R6
    const r1Match = await env.DB.prepare(
      "SELECT id, next_match_id, next_match_slot FROM matches WHERE id = 'R1-M01'",
    ).first<{
      id: string;
      next_match_id: string | null;
      next_match_slot: string | null;
    }>();
    expect(r1Match).toEqual({
      id: "R1-M01",
      next_match_id: "R2-M01",
      next_match_slot: "A",
    });

    const superUser = await env.DB.prepare(
      "SELECT username FROM users WHERE email = ?",
    )
      .bind(SUPER_ADMIN_EMAIL)
      .first<{ username: string }>();
    expect(superUser?.username).toBe(SUPER_ADMIN_USERNAME);
  });

  it("logs in via email OR username, sets HttpOnly/Secure cookie, stores only SHA-256 token hash, serves /me, and logs out", async () => {
    const { response, cookie, user } = await loginAs(
      SUPER_ADMIN_EMAIL,
      SUPER_ADMIN_PASS,
      undefined,
      true,
    );

    expect(user.email).toBe(SUPER_ADMIN_EMAIL);
    expect(user.username).toBe(SUPER_ADMIN_USERNAME);
    expect(user.role).toBe("super_admin");
    expect(user.assignedPitch).toBeNull();

    const setCookie = response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=86400");

    // Verify raw session token is NEVER stored in D1; only its SHA-256 hex digest is stored
    const rawToken = extractRawSessionToken(cookie);
    const expectedHash = await hashSessionToken(rawToken);
    const rawRow = await env.DB.prepare(
      "SELECT id FROM sessions WHERE token_hash = ?",
    )
      .bind(rawToken)
      .first();
    expect(rawRow).toBeNull();
    const hashedRow = await env.DB.prepare(
      "SELECT id FROM sessions WHERE token_hash = ?",
    )
      .bind(expectedHash)
      .first<{ id: string }>();
    expect(hashedRow).not.toBeNull();

    // GET /api/auth/me returns AuthUser profile including username and assignedPitch
    const meRes = await apiRequest("/api/auth/me", { cookie });
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("Cache-Control")).toBe("no-store");
    const meBody = (await meRes.json()) as AuthUser;
    expect(meBody).toEqual({
      id: user.id,
      email: SUPER_ADMIN_EMAIL,
      username: SUPER_ADMIN_USERNAME,
      displayName: "Primary Super Admin",
      role: "super_admin",
      mustChangePassword: false,
      assignedPitch: null,
    });

    // Login using case-insensitive username via `identifier`
    const usernameLogin = await loginAs(
      SUPER_ADMIN_USERNAME.toUpperCase(),
      SUPER_ADMIN_PASS,
    );
    expect(usernameLogin.user.id).toBe(user.id);
    expect(usernameLogin.user.username).toBe(SUPER_ADMIN_USERNAME);

    // POST /api/auth/logout with X-Requested-With: fetch (no JSON body) deletes session
    const logoutRes = await apiRequest("/api/auth/logout", {
      method: "POST",
      cookie,
      headers: { "X-Requested-With": "fetch" },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");

    // Subsequent /me returns 401
    const meAfterLogout = await apiRequest("/api/auth/me", { cookie });
    expect(meAfterLogout.status).toBe(401);
  });

  it("omits Secure flag on http://localhost dev origin only", async () => {
    const res = await apiRequest("/api/auth/login", {
      method: "POST",
      baseUrl: "http://localhost:5173",
      body: { email: SUPER_ADMIN_EMAIL, password: SUPER_ADMIN_PASS },
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("Secure");
  });

  it("enforces CSRF origin check and JSON / X-Requested-With header requirement on mutating endpoints", async () => {
    // Cross-origin Origin rejected
    const badOrigin = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { email: SUPER_ADMIN_EMAIL, password: SUPER_ADMIN_PASS },
      headers: { Origin: "https://evil.example" },
    });
    expect(badOrigin.status).toBe(403);
    expect(((await badOrigin.json()) as { code: string }).code).toBe(
      "CSRF_ORIGIN_MISMATCH",
    );

    // Form-encoded body without X-Requested-With rejected
    const badContentType = await apiRequest("/api/auth/login", {
      method: "POST",
      body: "email=a@b.com&password=secret",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(badContentType.status).toBe(403);
    expect(((await badContentType.json()) as { code: string }).code).toBe(
      "CSRF_HEADER_REQUIRED",
    );
  });

  it("allows Super Admin to create/list users and strictly isolates team_admin and score_admin with 403", async () => {
    const superSession = await loginAs(SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASS);

    // Create team_admin with required unique username
    const createTeamAdmin = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superSession.cookie,
      body: {
        email: "teams@holtboules.test",
        username: "Alice_Teams",
        displayName: "Alice Team Admin",
        role: "team_admin",
        temporaryPassword: "TeamAdminPass123!",
      },
    });
    expect(createTeamAdmin.status).toBe(201);
    const teamAdminBody = (await createTeamAdmin.json()) as { user: AdminUser };
    expect(teamAdminBody.user.role).toBe("team_admin");
    expect(teamAdminBody.user.username).toBe("alice_teams");
    expect(teamAdminBody.user.assignedPitch).toBeNull();
    expect(teamAdminBody.user.mustChangePassword).toBe(true);
    expect("password_hash" in teamAdminBody.user).toBe(false);
    expect("passwordHash" in teamAdminBody.user).toBe(false);

    // Duplicate email rejected with 409 DUPLICATE_EMAIL
    const dupRes = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superSession.cookie,
      body: {
        email: "TEAMS@holtboules.test",
        username: "unique_other",
        displayName: "Duplicate User",
        role: "team_admin",
        temporaryPassword: "TeamAdminPass123!",
      },
    });
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { code: string }).code).toBe(
      "DUPLICATE_EMAIL",
    );

    // Duplicate case-insensitive username rejected with 409 DUPLICATE_USERNAME
    const dupUsernameRes = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superSession.cookie,
      body: {
        email: "other@holtboules.test",
        username: "ALICE_TEAMS",
        displayName: "Duplicate Username",
        role: "score_admin",
        temporaryPassword: "TeamAdminPass123!",
      },
    });
    expect(dupUsernameRes.status).toBe(409);
    expect(((await dupUsernameRes.json()) as { code: string }).code).toBe(
      "DUPLICATE_USERNAME",
    );

    // Create score_admin (Referee)
    const createScoreAdmin = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superSession.cookie,
      body: {
        email: "scores@holtboules.test",
        username: "ref.bob",
        displayName: "Bob Score Admin",
        role: "score_admin",
        temporaryPassword: "ScoreAdminPass123!",
      },
    });
    expect(createScoreAdmin.status).toBe(201);
    const scoreAdminBody = (await createScoreAdmin.json()) as {
      user: AdminUser;
    };
    expect(scoreAdminBody.user.username).toBe("ref.bob");

    // PATCH username enforces uniqueness with 409 DUPLICATE_USERNAME
    const dupPatchUsername = await apiRequest(
      `/api/admin/users/${scoreAdminBody.user.id}`,
      {
        method: "PATCH",
        cookie: superSession.cookie,
        body: { username: "alice_teams" },
      },
    );
    expect(dupPatchUsername.status).toBe(409);
    expect(((await dupPatchUsername.json()) as { code: string }).code).toBe(
      "DUPLICATE_USERNAME",
    );

    // Unauthenticated gets 401 on /api/admin/users
    expect((await apiRequest("/api/admin/users")).status).toBe(401);

    // team_admin gets 403 on all /api/admin/users endpoints (logged in by username)
    const teamSession = await loginAs("alice_teams", "TeamAdminPass123!");
    expect(
      (await apiRequest("/api/admin/users", { cookie: teamSession.cookie }))
        .status,
    ).toBe(403);
    expect(
      (
        await apiRequest("/api/admin/users", {
          method: "POST",
          cookie: teamSession.cookie,
          body: {
            email: "rogue@holtboules.test",
            username: "rogue_admin",
            displayName: "Rogue",
            role: "super_admin",
            temporaryPassword: "RoguePassword123!",
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await apiRequest(`/api/admin/users/${scoreAdminBody.user.id}`, {
          method: "PATCH",
          cookie: teamSession.cookie,
          body: { isActive: false },
        })
      ).status,
    ).toBe(403);

    // score_admin gets 403 on /api/admin/users endpoints
    const scoreSession = await loginAs(
      "scores@holtboules.test",
      "ScoreAdminPass123!",
    );
    expect(
      (await apiRequest("/api/admin/users", { cookie: scoreSession.cookie }))
        .status,
    ).toBe(403);

    // Super Admin can list all users (never exposing password hashes)
    const listRes = await apiRequest("/api/admin/users", {
      cookie: superSession.cookie,
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain("pbkdf2_sha256");
    const listData = JSON.parse(listText) as { users: AdminUser[] };
    expect(listData.users.length).toBeGreaterThanOrEqual(3);

    // Audit log recorded USER_CREATE without leaking passwords
    const audit = await env.DB.prepare(
      "SELECT action, after_json FROM audit_logs WHERE entity_id = ? AND action = 'USER_CREATE'",
    )
      .bind(teamAdminBody.user.id)
      .first<{ action: string; after_json: string }>();
    expect(audit).not.toBeNull();
    expect(audit!.after_json).not.toContain("TeamAdminPass123!");
  });

  it("immediately revokes active sessions when a user is disabled and blocks re-login", async () => {
    const superSession = await loginAs(SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASS);
    const listData = (await (
      await apiRequest("/api/admin/users", { cookie: superSession.cookie })
    ).json()) as { users: AdminUser[] };
    const teamAdmin = listData.users.find(
      (u) => u.email === "teams@holtboules.test",
    )!;

    // Team Admin logs in and has a live session
    const teamSession = await loginAs(
      "teams@holtboules.test",
      "TeamAdminPass123!",
    );
    expect(
      (await apiRequest("/api/auth/me", { cookie: teamSession.cookie })).status,
    ).toBe(200);

    // Super Admin disables Team Admin
    const disableRes = await apiRequest(`/api/admin/users/${teamAdmin.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { isActive: false },
    });
    expect(disableRes.status).toBe(200);
    expect(
      ((await disableRes.json()) as { user: AdminUser }).user.isActive,
    ).toBe(false);

    // Existing session is immediately invalidated
    expect(
      (await apiRequest("/api/auth/me", { cookie: teamSession.cookie })).status,
    ).toBe(401);

    // Re-login blocked with 403 ACCOUNT_DISABLED
    const blockedLogin = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { email: "teams@holtboules.test", password: "TeamAdminPass123!" },
    });
    expect(blockedLogin.status).toBe(403);
    expect(((await blockedLogin.json()) as { code: string }).code).toBe(
      "ACCOUNT_DISABLED",
    );

    // Re-enable allows login again
    const enableRes = await apiRequest(`/api/admin/users/${teamAdmin.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { isActive: true },
    });
    expect(enableRes.status).toBe(200);
    const relogin = await loginAs("teams@holtboules.test", "TeamAdminPass123!");
    expect(relogin.user.email).toBe("teams@holtboules.test");
  });

  it("prevents Super Admin from disabling themselves or demoting the last active Super Admin", async () => {
    const superSession = await loginAs(SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASS);

    const disableSelf = await apiRequest(
      `/api/admin/users/${superSession.user.id}`,
      {
        method: "PATCH",
        cookie: superSession.cookie,
        body: { isActive: false },
      },
    );
    expect(disableSelf.status).toBe(409);
    expect(((await disableSelf.json()) as { code: string }).code).toBe(
      "CANNOT_DISABLE_SELF",
    );

    const demoteLast = await apiRequest(
      `/api/admin/users/${superSession.user.id}`,
      {
        method: "PATCH",
        cookie: superSession.cookie,
        body: { role: "score_admin" },
      },
    );
    expect(demoteLast.status).toBe(409);
    expect(((await demoteLast.json()) as { code: string }).code).toBe(
      "LAST_SUPER_ADMIN",
    );
  });

  it("changes password, clears mustChangePassword, and invalidates other active sessions", async () => {
    const sessionA = await loginAs("scores@holtboules.test", "ScoreAdminPass123!");
    const sessionB = await loginAs("scores@holtboules.test", "ScoreAdminPass123!");

    // Wrong current password rejected
    const badChange = await apiRequest("/api/auth/change-password", {
      method: "POST",
      cookie: sessionA.cookie,
      body: {
        currentPassword: "WrongCurrentPassword!",
        newPassword: "NewScoreAdminPass456!",
      },
    });
    expect(badChange.status).toBe(401);

    // Valid password change keeps sessionA alive and revokes sessionB
    const changeRes = await apiRequest("/api/auth/change-password", {
      method: "POST",
      cookie: sessionA.cookie,
      body: {
        currentPassword: "ScoreAdminPass123!",
        newPassword: "NewScoreAdminPass456!",
      },
    });
    expect(changeRes.status).toBe(200);

    const meA = await apiRequest("/api/auth/me", { cookie: sessionA.cookie });
    expect(meA.status).toBe(200);
    expect(((await meA.json()) as AuthUser).mustChangePassword).toBe(false);

    const meB = await apiRequest("/api/auth/me", { cookie: sessionB.cookie });
    expect(meB.status).toBe(401);

    // Old password fails; new password succeeds
    const oldLogin = await apiRequest("/api/auth/login", {
      method: "POST",
      body: {
        email: "scores@holtboules.test",
        password: "ScoreAdminPass123!",
      },
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await loginAs(
      "scores@holtboules.test",
      "NewScoreAdminPass456!",
    );
    expect(newLogin.user.role).toBe("score_admin");

    // Super Admin password reset revokes active sessions and sets mustChangePassword = true
    const superSession = await loginAs(SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASS);
    const resetRes = await apiRequest(`/api/admin/users/${newLogin.user.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { newPassword: "ResetTempPassword789!" },
    });
    expect(resetRes.status).toBe(200);
    expect(
      ((await resetRes.json()) as { user: AdminUser }).user.mustChangePassword,
    ).toBe(true);
    expect(
      (await apiRequest("/api/auth/me", { cookie: newLogin.cookie })).status,
    ).toBe(401);
  });

  it("rate limits failed login attempts in D1 (429 after 10 failures) without touching KV", async () => {
    const ipHeader = { "CF-Connecting-IP": "203.0.113.42" };
    const email = "ratelimited@holtboules.test";

    for (let i = 0; i < 10; i++) {
      const res = await apiRequest("/api/auth/login", {
        method: "POST",
        body: { email, password: `wrong-attempt-${i}` },
        headers: ipHeader,
      });
      expect(res.status).toBe(401);
    }

    // 11th attempt from same IP + email returns 429 with Retry-After
    const blocked = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { email, password: "another-attempt" },
      headers: ipHeader,
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);

    // Different IP is not blocked
    const otherIp = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { email, password: "wrong-password" },
      headers: { "CF-Connecting-IP": "203.0.113.99" },
    });
    expect(otherIp.status).toBe(401);

    // Verify KV was NEVER used for rate limiting (Free-Tier 1,000 writes/day guardrail)
    const kvKeys = await env.SNAPSHOT_KV.list();
    expect(kvKeys.keys).toHaveLength(0);
  });

  it("attaches assignedPitch to Referee login/me and auto-clears pitch when Referee is disabled or changes role", async () => {
    const superSession = await loginAs(SUPER_ADMIN_USERNAME, SUPER_ADMIN_PASS);

    // Create a dedicated Referee user
    const createRefRes = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superSession.cookie,
      body: {
        email: "ref.pitch@holtboules.test",
        username: "ref_pitch1",
        displayName: "Referee Pitch 1",
        role: "score_admin",
        temporaryPassword: "RefPassword123!",
      },
    });
    expect(createRefRes.status).toBe(201);
    const refUser = ((await createRefRes.json()) as { user: AdminUser }).user;

    // Seed a pitch assigned to this Referee directly in D1 (Pitches API arrives in Phase C)
    const pitchId = "20000000-0000-4000-8000-000000000001";
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO pitches (id, tournament_id, name, referee_user_id, version, created_at, updated_at)
       VALUES (?, 'holt-2026', 'Pitch 1', ?, 1, ?, ?)`,
    )
      .bind(pitchId, refUser.id, nowIso, nowIso)
      .run();

    // Referee logs in via username and sees assignedPitch on /login and /me
    const refLogin = await loginAs("ref_pitch1", "RefPassword123!");
    expect(refLogin.user.username).toBe("ref_pitch1");
    expect(refLogin.user.assignedPitch).toEqual({
      id: pitchId,
      name: "Pitch 1",
    });

    const refMeRes = await apiRequest("/api/auth/me", {
      cookie: refLogin.cookie,
    });
    expect(refMeRes.status).toBe(200);
    const refMe = (await refMeRes.json()) as AuthUser;
    expect(refMe.assignedPitch).toEqual({ id: pitchId, name: "Pitch 1" });

    // 1) Disabling Referee auto-clears pitches.referee_user_id in the same batch
    const disableRes = await apiRequest(`/api/admin/users/${refUser.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { isActive: false },
    });
    expect(disableRes.status).toBe(200);
    const disabledBody = (await disableRes.json()) as { user: AdminUser };
    expect(disabledBody.user.isActive).toBe(false);
    expect(disabledBody.user.assignedPitch).toBeNull();

    const pitchAfterDisable = await env.DB.prepare(
      "SELECT referee_user_id, version FROM pitches WHERE id = ?",
    )
      .bind(pitchId)
      .first<{ referee_user_id: string | null; version: number }>();
    expect(pitchAfterDisable).toEqual({ referee_user_id: null, version: 2 });

    const clearAudit = await env.DB.prepare(
      "SELECT action, entity_type, entity_id FROM audit_logs WHERE entity_id = ? AND action = 'PITCH_REFEREE_CLEAR'",
    )
      .bind(pitchId)
      .first<{ action: string; entity_type: string; entity_id: string }>();
    expect(clearAudit).toEqual({
      action: "PITCH_REFEREE_CLEAR",
      entity_type: "pitch",
      entity_id: pitchId,
    });

    // 2) Re-enable, re-assign pitch, then change role away from score_admin -> auto-clears pitch
    await apiRequest(`/api/admin/users/${refUser.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { isActive: true },
    });
    await env.DB.prepare(
      "UPDATE pitches SET referee_user_id = ?, version = version + 1 WHERE id = ?",
    )
      .bind(refUser.id, pitchId)
      .run();

    const roleChangeRes = await apiRequest(`/api/admin/users/${refUser.id}`, {
      method: "PATCH",
      cookie: superSession.cookie,
      body: { role: "team_admin" },
    });
    expect(roleChangeRes.status).toBe(200);
    const roleChangedBody = (await roleChangeRes.json()) as {
      user: AdminUser;
    };
    expect(roleChangedBody.user.role).toBe("team_admin");
    expect(roleChangedBody.user.assignedPitch).toBeNull();

    const pitchAfterRoleChange = await env.DB.prepare(
      "SELECT referee_user_id, version FROM pitches WHERE id = ?",
    )
      .bind(pitchId)
      .first<{ referee_user_id: string | null; version: number }>();
    expect(pitchAfterRoleChange).toEqual({
      referee_user_id: null,
      version: 4,
    });
  });
});
