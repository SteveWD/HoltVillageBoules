import { beforeAll, describe, expect, it } from "vitest";
import type { AdminTeam, PublicSnapshot } from "../../src/shared/types";
import { SEED_USERS, apiRequest, loginAs, seedTestDatabase } from "./helpers";

describe("RBAC Matrix & Public Privacy Enforcement", () => {
  let superCookie: string;
  let teamCookie: string;
  let scoreCookie: string;
  let team1Id: string;

  beforeAll(async () => {
    await seedTestDatabase();
    superCookie = (
      await loginAs(SEED_USERS.superAdmin.email, SEED_USERS.superAdmin.password)
    ).cookie;
    teamCookie = (
      await loginAs(SEED_USERS.teamAdmin.email, SEED_USERS.teamAdmin.password)
    ).cookie;
    scoreCookie = (
      await loginAs(SEED_USERS.scoreAdmin.email, SEED_USERS.scoreAdmin.password)
    ).cookie;

    // Seed two teams (with private contactNote) so R1-M01 is ready
    const t1 = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: {
        name: "Holt Flyers",
        players: "Alice & Bob",
        contactNote: "PRIVATE_PHONE_07700_900111",
        slotNumber: 1,
      },
    });
    expect(t1.status).toBe(201);
    team1Id = ((await t1.json()) as { team: AdminTeam }).team.id;

    const t2 = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: {
        name: "Green Rollers",
        players: "Carol & Dave",
        contactNote: "PRIVATE_EMAIL_SECRET@example.org",
        slotNumber: 2,
      },
    });
    expect(t2.status).toBe(201);
  });

  it("enforces strict 401/403 across Team Admin endpoints (/api/teams/*)", async () => {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/teams" },
      { method: "POST", path: "/api/teams", body: { name: "Blocked Team" } },
      {
        method: "PATCH",
        path: `/api/teams/${team1Id}`,
        body: { name: "Renamed", expectedVersion: 1 },
      },
      { method: "POST", path: "/api/teams/swap", body: { slotA: 1, slotB: 3 } },
      {
        method: "POST",
        path: "/api/teams/bye",
        body: { slotNumber: 4, isBye: true },
      },
      { method: "DELETE", path: `/api/teams/${team1Id}` },
    ];

    for (const ep of endpoints) {
      // Unauthenticated -> 401
      const unauth = await apiRequest(ep.path, {
        method: ep.method,
        body: ep.body,
      });
      expect(unauth.status).toBe(401);

      // score_admin -> 403
      const asScore = await apiRequest(ep.path, {
        method: ep.method,
        body: ep.body,
        cookie: scoreCookie,
      });
      expect(asScore.status).toBe(403);
    }

    // team_admin and super_admin can GET /api/teams (including contactNote)
    const asTeam = await apiRequest("/api/teams", { cookie: teamCookie });
    expect(asTeam.status).toBe(200);
    expect(await asTeam.text()).toContain("PRIVATE_PHONE_07700_900111");

    const asSuper = await apiRequest("/api/teams", { cookie: superCookie });
    expect(asSuper.status).toBe(200);
  });

  it("enforces strict 401/403 across Score Admin endpoints (/api/scores/*)", async () => {
    const scorePayload = { scoreA: 13, scoreB: 7, expectedVersion: 3 };

    // Unauthenticated -> 401
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01", {
          method: "PUT",
          body: scorePayload,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/score", {
          method: "DELETE",
          body: { expectedVersion: 3 },
        })
      ).status,
    ).toBe(401);

    // team_admin -> 403
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01", {
          method: "PUT",
          body: scorePayload,
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/score", {
          method: "DELETE",
          body: { expectedVersion: 3 },
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);

    // score_admin -> 200
    const scoreRes = await apiRequest("/api/scores/matches/R1-M01", {
      method: "PUT",
      body: scorePayload,
      cookie: scoreCookie,
    });
    expect(scoreRes.status).toBe(200);
  });

  it("enforces strict 401/403 across Super Admin endpoints (/api/admin/*)", async () => {
    const superOnlyEndpoints: Array<{
      method: string;
      path: string;
      body?: unknown;
    }> = [
      { method: "GET", path: "/api/admin/users" },
      { method: "GET", path: "/api/admin/audit-logs" },
      {
        method: "PATCH",
        path: "/api/admin/tournament",
        body: { registrationLocked: true },
      },
      {
        method: "POST",
        path: "/api/admin/matches/R1-M01/cascade-reset",
        body: { confirmPhrase: "RESET R1-M01" },
      },
      { method: "GET", path: "/api/admin/backup/export" },
      { method: "POST", path: "/api/admin/backup/restore", body: {} },
    ];

    for (const ep of superOnlyEndpoints) {
      expect(
        (await apiRequest(ep.path, { method: ep.method, body: ep.body })).status,
      ).toBe(401);
      expect(
        (
          await apiRequest(ep.path, {
            method: ep.method,
            body: ep.body,
            cookie: teamCookie,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(ep.path, {
            method: ep.method,
            body: ep.body,
            cookie: scoreCookie,
          })
        ).status,
      ).toBe(403);
    }

    // super_admin succeeds
    expect(
      (await apiRequest("/api/admin/audit-logs", { cookie: superCookie }))
        .status,
    ).toBe(200);
    expect(
      (await apiRequest("/api/admin/backup/export", { cookie: superCookie }))
        .status,
    ).toBe(200);
  });

  it("never leaks contact_note, admin emails, or password hashes in public JSON or CSV endpoints", async () => {
    const pubRes = await apiRequest("/api/public/tournament");
    expect(pubRes.status).toBe(200);
    const pubText = await pubRes.text();

    const forbiddenSecrets = [
      "PRIVATE_PHONE_07700_900111",
      "PRIVATE_EMAIL_SECRET@example.org",
      "contactNote",
      "contact_note",
      "scoredByUserId",
      "scored_by_user_id",
      SEED_USERS.superAdmin.email,
      SEED_USERS.teamAdmin.email,
      SEED_USERS.scoreAdmin.email,
      "pbkdf2_sha256",
    ];

    for (const forbidden of forbiddenSecrets) {
      expect(pubText).not.toContain(forbidden);
    }

    const parsed = JSON.parse(pubText) as PublicSnapshot;
    expect(parsed.teams).toHaveLength(2);
    expect(parsed.matches).toHaveLength(63);

    const teamsCsv = await (
      await apiRequest("/api/public/export/teams.csv")
    ).text();
    const matchesCsv = await (
      await apiRequest("/api/public/export/matches.csv")
    ).text();

    for (const forbidden of forbiddenSecrets) {
      expect(teamsCsv).not.toContain(forbidden);
      expect(matchesCsv).not.toContain(forbidden);
    }
  });
});
