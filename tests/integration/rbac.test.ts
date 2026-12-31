import { beforeAll, describe, expect, it } from "vitest";
import type {
  AdminPitch,
  AdminTeam,
  PublicMatch,
  PublicSnapshot,
} from "../../src/shared/types";
import { SEED_USERS, apiRequest, loginAs, seedTestDatabase } from "./helpers";

describe("RBAC Matrix & Public Privacy Enforcement", () => {
  let superCookie: string;
  let teamCookie: string;
  let scoreCookie: string;
  let team1Id: string;
  let pitch1Id: string;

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

    // Seed Pitch 1 assigned to scoreAdmin and R1-M01 so scoreAdmin can run R1-M01
    const p1Res = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "Pitch 1" },
    });
    expect(p1Res.status).toBe(201);
    const p1 = ((await p1Res.json()) as { pitch: AdminPitch }).pitch;
    pitch1Id = p1.id;

    expect(
      (
        await apiRequest(`/api/pitches/${pitch1Id}/referee`, {
          method: "PUT",
          cookie: superCookie,
          body: {
            refereeUserId: SEED_USERS.scoreAdmin.id,
            expectedVersion: p1.version,
          },
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await apiRequest("/api/pitches/matches/R1-M01", {
          method: "PUT",
          cookie: superCookie,
          body: { pitchId: pitch1Id, expectedVersion: 3 },
        })
      ).status,
    ).toBe(200);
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

  it("enforces strict 401/403 across Score Admin & Match Lifecycle endpoints (/api/scores/*)", async () => {
    const startPayload = { expectedVersion: 4 };

    // Unauthenticated -> 401
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/start", {
          method: "POST",
          body: startPayload,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/live-score", {
          method: "PATCH",
          body: { scoreA: 3, scoreB: 3, expectedVersion: 5 },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/end", {
          method: "POST",
          body: { scoreA: 13, scoreB: 7, expectedVersion: 5 },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01", {
          method: "PUT",
          body: { scoreA: 13, scoreB: 7, expectedVersion: 6 },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/score", {
          method: "DELETE",
          body: { expectedVersion: 6 },
        })
      ).status,
    ).toBe(401);

    // team_admin -> 403
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/start", {
          method: "POST",
          body: startPayload,
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/end", {
          method: "POST",
          body: { scoreA: 13, scoreB: 7, expectedVersion: 5 },
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01", {
          method: "PUT",
          body: { scoreA: 13, scoreB: 7, expectedVersion: 5 },
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await apiRequest("/api/scores/matches/R1-M01/score", {
          method: "DELETE",
          body: { expectedVersion: 5 },
          cookie: teamCookie,
        })
      ).status,
    ).toBe(403);

    // score_admin (assigned Referee on Pitch 1) -> 200 across start -> end -> amend
    const startRes = await apiRequest("/api/scores/matches/R1-M01/start", {
      method: "POST",
      body: startPayload,
      cookie: scoreCookie,
    });
    expect(startRes.status).toBe(200);
    const started = ((await startRes.json()) as { match: PublicMatch }).match;

    const endRes = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      body: { scoreA: 13, scoreB: 7, expectedVersion: started.version },
      cookie: scoreCookie,
    });
    expect(endRes.status).toBe(200);
    const ended = ((await endRes.json()) as { match: PublicMatch }).match;

    const amendRes = await apiRequest("/api/scores/matches/R1-M01", {
      method: "PUT",
      body: { scoreA: 13, scoreB: 6, expectedVersion: ended.version },
      cookie: scoreCookie,
    });
    expect(amendRes.status).toBe(200);
  });

  it("enforces strict 401/403 across Super Admin & Pitch endpoints (/api/admin/*, /api/pitches/*)", async () => {
    // GET /api/pitches: 401 unauth, 200 for all authenticated roles
    expect((await apiRequest("/api/pitches")).status).toBe(401);
    expect((await apiRequest("/api/pitches", { cookie: teamCookie })).status).toBe(
      200,
    );
    expect(
      (await apiRequest("/api/pitches", { cookie: scoreCookie })).status,
    ).toBe(200);
    expect(
      (await apiRequest("/api/pitches", { cookie: superCookie })).status,
    ).toBe(200);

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
      { method: "POST", path: "/api/pitches", body: { name: "Blocked Pitch" } },
      {
        method: "PATCH",
        path: `/api/pitches/${pitch1Id}`,
        body: { name: "Renamed", expectedVersion: 2 },
      },
      {
        method: "PUT",
        path: `/api/pitches/${pitch1Id}/referee`,
        body: { refereeUserId: null, expectedVersion: 2 },
      },
      {
        method: "PUT",
        path: "/api/pitches/matches/R1-M02",
        body: { pitchId: pitch1Id, expectedVersion: 1 },
      },
      { method: "DELETE", path: `/api/pitches/${pitch1Id}` },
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
      "startedByUserId",
      "started_by_user_id",
      "refereeUserId",
      "referee_user_id",
      SEED_USERS.superAdmin.email,
      SEED_USERS.teamAdmin.email,
      SEED_USERS.scoreAdmin.email,
      SEED_USERS.scoreAdmin.username,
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
