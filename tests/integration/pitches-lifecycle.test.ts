import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  AdminPitch,
  AdminUser,
  PublicMatch,
  PublicSnapshot,
  TournamentBackupV2,
} from "../../src/shared/types";
import { SEED_USERS, apiRequest, loginAs, seedTestDatabase } from "./helpers";

describe("Phase C: Pitches API, 1-to-1 Referee Ownership, Match Lifecycle & Backup v2", () => {
  let superCookie: string;
  let teamCookie: string;
  let ref1Cookie: string;
  let ref2Cookie: string;
  let ref2User: AdminUser;

  let pitch1: AdminPitch;
  let pitch2: AdminPitch;

  beforeAll(async () => {
    await seedTestDatabase();

    superCookie = (
      await loginAs(SEED_USERS.superAdmin.email, SEED_USERS.superAdmin.password)
    ).cookie;
    teamCookie = (
      await loginAs(SEED_USERS.teamAdmin.email, SEED_USERS.teamAdmin.password)
    ).cookie;
    ref1Cookie = (
      await loginAs(SEED_USERS.scoreAdmin.email, SEED_USERS.scoreAdmin.password)
    ).cookie;

    // Create a second Referee (`score_admin`) to verify 1-to-1 pitch isolation
    const createRef2 = await apiRequest("/api/admin/users", {
      method: "POST",
      cookie: superCookie,
      body: {
        email: "ref2@holtboules.test",
        username: "ref_two",
        displayName: "Referee Two",
        role: "score_admin",
        temporaryPassword: "RefTwoPassword123!",
      },
    });
    expect(createRef2.status).toBe(201);
    ref2User = ((await createRef2.json()) as { user: AdminUser }).user;
    ref2Cookie = (await loginAs("ref_two", "RefTwoPassword123!")).cookie;

    // Seed 8 teams across slots 1..8 -> R1-M01, R1-M02, R1-M03, R1-M04 all `ready`
    for (let slot = 1; slot <= 8; slot++) {
      const res = await apiRequest("/api/teams", {
        method: "POST",
        cookie: teamCookie,
        body: { name: `Boules Team ${slot}`, slotNumber: slot },
      });
      expect(res.status).toBe(201);
    }
  });

  async function getSnapshot(): Promise<PublicSnapshot> {
    const res = await apiRequest("/api/public/tournament", {
      headers: { "Cache-Control": "no-cache" },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as PublicSnapshot;
  }

  it("supports Pitches CRUD (SA-003), strict 1-to-1 Referee assignment (SA-005), and privacy isolation", async () => {
    // Create Pitch 1, Pitch 2, and temporary Pitch 3
    const create1 = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "Pitch 1" },
    });
    expect(create1.status).toBe(201);
    pitch1 = ((await create1.json()) as { pitch: AdminPitch }).pitch;

    const create2 = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "Pitch 2" },
    });
    expect(create2.status).toBe(201);
    pitch2 = ((await create2.json()) as { pitch: AdminPitch }).pitch;

    const create3 = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "Pitch Temp" },
    });
    expect(create3.status).toBe(201);
    const pitch3 = ((await create3.json()) as { pitch: AdminPitch }).pitch;

    // Duplicate case-insensitive pitch name rejected with 409 DUPLICATE_PITCH_NAME
    const dupPitch = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "PITCH 1" },
    });
    expect(dupPitch.status).toBe(409);
    expect(((await dupPitch.json()) as { code: string }).code).toBe(
      "DUPLICATE_PITCH_NAME",
    );

    // Rename Pitch 2 with optimistic version check
    const renameRes = await apiRequest(`/api/pitches/${pitch2.id}`, {
      method: "PATCH",
      cookie: superCookie,
      body: { name: "Meadow Pitch 2", expectedVersion: pitch2.version },
    });
    expect(renameRes.status).toBe(200);
    pitch2 = ((await renameRes.json()) as { pitch: AdminPitch }).pitch;
    expect(pitch2.name).toBe("Meadow Pitch 2");
    expect(pitch2.version).toBe(2);

    // Delete unassigned Pitch 3 succeeds
    const del3 = await apiRequest(`/api/pitches/${pitch3.id}`, {
      method: "DELETE",
      cookie: superCookie,
    });
    expect(del3.status).toBe(200);

    // Strict 1-to-1 Referee assignment (SA-005)
    const assignRef1 = await apiRequest(`/api/pitches/${pitch1.id}/referee`, {
      method: "PUT",
      cookie: superCookie,
      body: {
        refereeUserId: SEED_USERS.scoreAdmin.id,
        expectedVersion: pitch1.version,
      },
    });
    expect(assignRef1.status).toBe(200);
    pitch1 = ((await assignRef1.json()) as { pitch: AdminPitch }).pitch;
    expect(pitch1.refereeUserId).toBe(SEED_USERS.scoreAdmin.id);
    expect(pitch1.refereeUsername).toBe(SEED_USERS.scoreAdmin.username);

    // Assigning the SAME Referee to Pitch 2 is rejected with 409 REFEREE_ALREADY_ASSIGNED
    const dupRefAssign = await apiRequest(`/api/pitches/${pitch2.id}/referee`, {
      method: "PUT",
      cookie: superCookie,
      body: {
        refereeUserId: SEED_USERS.scoreAdmin.id,
        expectedVersion: pitch2.version,
      },
    });
    expect(dupRefAssign.status).toBe(409);
    expect(((await dupRefAssign.json()) as { code: string }).code).toBe(
      "REFEREE_ALREADY_ASSIGNED",
    );

    // Assigning a non-Referee (team_admin) is rejected with 400 INVALID_REFEREE
    const badRoleAssign = await apiRequest(`/api/pitches/${pitch2.id}/referee`, {
      method: "PUT",
      cookie: superCookie,
      body: {
        refereeUserId: SEED_USERS.teamAdmin.id,
        expectedVersion: pitch2.version,
      },
    });
    expect(badRoleAssign.status).toBe(400);
    expect(((await badRoleAssign.json()) as { code: string }).code).toBe(
      "INVALID_REFEREE",
    );

    // Assign Referee 2 to Pitch 2
    const assignRef2 = await apiRequest(`/api/pitches/${pitch2.id}/referee`, {
      method: "PUT",
      cookie: superCookie,
      body: {
        refereeUserId: ref2User.id,
        expectedVersion: pitch2.version,
      },
    });
    expect(assignRef2.status).toBe(200);
    pitch2 = ((await assignRef2.json()) as { pitch: AdminPitch }).pitch;
    expect(pitch2.refereeUserId).toBe(ref2User.id);

    // Authenticated GET /api/pitches exposes referee details; public snapshot NEVER does
    const pitchesListRes = await apiRequest("/api/pitches", {
      cookie: ref1Cookie,
    });
    expect(pitchesListRes.status).toBe(200);
    const listed = ((await pitchesListRes.json()) as { pitches: AdminPitch[] })
      .pitches;
    expect(listed).toHaveLength(2);

    const pubRes = await apiRequest("/api/public/tournament", {
      headers: { "Cache-Control": "no-cache" },
    });
    const pubText = await pubRes.text();
    expect(pubText).not.toContain("refereeUserId");
    expect(pubText).not.toContain("referee_user_id");
    expect(pubText).not.toContain("ref_two");
    expect(pubText).not.toContain(ref2User.id);
    const pubSnap = JSON.parse(pubText) as PublicSnapshot;
    expect(pubSnap.pitches).toEqual([
      { id: pitch2.id, name: "Meadow Pitch 2" },
      { id: pitch1.id, name: "Pitch 1" },
    ]);
  });

  it("enforces match pitch assignment (SA-004), pitch-in-use delete guard, and full Referee lifecycle (RE-002..006)", async () => {
    let snap = await getSnapshot();
    const r1m01 = snap.matches.find((m) => m.id === "R1-M01")!;
    const r1m02 = snap.matches.find((m) => m.id === "R1-M02")!;
    const r1m03 = snap.matches.find((m) => m.id === "R1-M03")!;
    const r1m04 = snap.matches.find((m) => m.id === "R1-M04")!;

    // Cannot start a match without an assigned pitch (400 PITCH_REQUIRED for both Super Admin and Referee)
    const startNoPitchSuper = await apiRequest(
      "/api/scores/matches/R1-M01/start",
      {
        method: "POST",
        cookie: superCookie,
        body: { expectedVersion: r1m01.version },
      },
    );
    expect(startNoPitchSuper.status).toBe(400);
    expect(((await startNoPitchSuper.json()) as { code: string }).code).toBe(
      "PITCH_REQUIRED",
    );

    const startNoPitchRef = await apiRequest(
      "/api/scores/matches/R1-M01/start",
      {
        method: "POST",
        cookie: ref1Cookie,
        body: { expectedVersion: r1m01.version },
      },
    );
    expect(startNoPitchRef.status).toBe(400);
    expect(((await startNoPitchRef.json()) as { code: string }).code).toBe(
      "PITCH_REQUIRED",
    );

    // Assign Pitch 1 to R1-M01 & R1-M02, Pitch 2 to R1-M03 & R1-M04
    for (const [match, pitch] of [
      [r1m01, pitch1],
      [r1m02, pitch1],
      [r1m03, pitch2],
      [r1m04, pitch2],
    ] as const) {
      const assignRes = await apiRequest(`/api/pitches/matches/${match.id}`, {
        method: "PUT",
        cookie: superCookie,
        body: { pitchId: pitch.id, expectedVersion: match.version },
      });
      expect(assignRes.status).toBe(200);
    }

    // Deleting a pitch assigned to matches is blocked with 409 PITCH_IN_USE
    const blockedDel = await apiRequest(`/api/pitches/${pitch1.id}`, {
      method: "DELETE",
      cookie: superCookie,
    });
    expect(blockedDel.status).toBe(409);
    expect(((await blockedDel.json()) as { code: string }).code).toBe(
      "PITCH_IN_USE",
    );

    // Verify Pitch column appears right after Match ID in matches.csv
    const csvText = await (
      await apiRequest("/api/public/export/matches.csv")
    ).text();
    const csvLines = csvText.trim().split("\r\n");
    expect(csvLines[0]).toContain("Match ID,Pitch,Team A");
    expect(csvLines[1]).toContain("R1-M01,Pitch 1,Boules Team 1");

    snap = await getSnapshot();
    const m1 = snap.matches.find((m) => m.id === "R1-M01")!;
    const m2 = snap.matches.find((m) => m.id === "R1-M02")!;
    const m3 = snap.matches.find((m) => m.id === "R1-M03")!;
    const m4 = snap.matches.find((m) => m.id === "R1-M04")!;

    // Cannot end or PUT-amend an unstarted match (400 MATCH_NOT_STARTED)
    const endUnstarted = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      cookie: ref1Cookie,
      body: { scoreA: 13, scoreB: 5, expectedVersion: m1.version },
    });
    expect(endUnstarted.status).toBe(400);
    expect(((await endUnstarted.json()) as { code: string }).code).toBe(
      "MATCH_NOT_STARTED",
    );

    const putUnstarted = await apiRequest("/api/scores/matches/R1-M01", {
      method: "PUT",
      cookie: ref1Cookie,
      body: { scoreA: 13, scoreB: 5, expectedVersion: m1.version },
    });
    expect(putUnstarted.status).toBe(400);
    expect(((await putUnstarted.json()) as { code: string }).code).toBe(
      "MATCH_NOT_STARTED",
    );

    // 1-to-1 ownership: Referee 1 CANNOT start R1-M03 on Pitch 2 (owned by Referee 2)
    const wrongPitchStart = await apiRequest(
      "/api/scores/matches/R1-M03/start",
      {
        method: "POST",
        cookie: ref1Cookie,
        body: { expectedVersion: m3.version },
      },
    );
    expect(wrongPitchStart.status).toBe(403);
    expect(((await wrongPitchStart.json()) as { code: string }).code).toBe(
      "NOT_ASSIGNED_TO_PITCH",
    );

    // Referee 1 starts R1-M01 on Pitch 1
    const start1 = await apiRequest("/api/scores/matches/R1-M01/start", {
      method: "POST",
      cookie: ref1Cookie,
      headers: { "Idempotency-Key": "start-r1m01" },
      body: { expectedVersion: m1.version },
    });
    expect(start1.status).toBe(200);
    const startedM1 = ((await start1.json()) as { match: PublicMatch }).match;
    expect(startedM1.status).toBe("in_progress");
    expect(startedM1.scoreA).toBe(0);
    expect(startedM1.scoreB).toBe(0);
    expect(startedM1.startedAt).toBeTruthy();

    // Pitch reassignment is LOCKED once match is started (409 MATCH_ALREADY_STARTED)
    const lockedPitchReassign = await apiRequest("/api/pitches/matches/R1-M01", {
      method: "PUT",
      cookie: superCookie,
      body: { pitchId: pitch2.id, expectedVersion: startedM1.version },
    });
    expect(lockedPitchReassign.status).toBe(409);
    expect(((await lockedPitchReassign.json()) as { code: string }).code).toBe(
      "MATCH_ALREADY_STARTED",
    );

    // While R1-M01 is in_progress on Pitch 1, Referee 1 CANNOT start R1-M02 (409 PITCH_BUSY)
    const busyStart2 = await apiRequest("/api/scores/matches/R1-M02/start", {
      method: "POST",
      cookie: ref1Cookie,
      body: { expectedVersion: m2.version },
    });
    expect(busyStart2.status).toBe(409);
    expect(((await busyStart2.json()) as { code: string }).code).toBe(
      "PITCH_BUSY",
    );

    // Record KV snapshot revision BEFORE live-score update to verify Free-Tier skipKv guardrail
    const kvBeforeLive = JSON.parse(
      (await env.SNAPSHOT_KV.get("snapshot:latest"))!,
    ) as PublicSnapshot;

    // Live mid-game tied score 6-6 succeeds without advancing winner AND skips KV write
    const liveTie = await apiRequest("/api/scores/matches/R1-M01/live-score", {
      method: "PATCH",
      cookie: ref1Cookie,
      body: { scoreA: 6, scoreB: 6, expectedVersion: startedM1.version },
    });
    expect(liveTie.status).toBe(200);
    const liveM1 = ((await liveTie.json()) as { match: PublicMatch }).match;
    expect(liveM1.status).toBe("in_progress");
    expect(liveM1.scoreA).toBe(6);
    expect(liveM1.scoreB).toBe(6);
    expect(liveM1.winnerTeamId).toBeNull();

    // Public snapshot has 6-6 live immediately, while KV was intentionally skipped!
    const snapAfterLive = await getSnapshot();
    expect(snapAfterLive.matches.find((m) => m.id === "R1-M01")?.scoreA).toBe(6);
    expect(snapAfterLive.matches.find((m) => m.id === "R1-M01")?.scoreB).toBe(6);
    expect(snapAfterLive.revision).toBeGreaterThan(kvBeforeLive.revision);
    const kvAfterLive = JSON.parse(
      (await env.SNAPSHOT_KV.get("snapshot:latest"))!,
    ) as PublicSnapshot;
    expect(kvAfterLive.revision).toBe(kvBeforeLive.revision);

    // Pause R1-M01 -> frees Pitch 1 & Referee 1
    const pause1 = await apiRequest("/api/scores/matches/R1-M01/pause", {
      method: "POST",
      cookie: ref1Cookie,
      body: { expectedVersion: liveM1.version },
    });
    expect(pause1.status).toBe(200);
    const pausedM1 = ((await pause1.json()) as { match: PublicMatch }).match;
    expect(pausedM1.status).toBe("paused");
    expect(pausedM1.pausedAt).toBeTruthy();

    // While R1-M01 is paused, Referee 1 CAN start R1-M02 on Pitch 1!
    const start2 = await apiRequest("/api/scores/matches/R1-M02/start", {
      method: "POST",
      cookie: ref1Cookie,
      body: { expectedVersion: m2.version },
    });
    expect(start2.status).toBe(200);
    const startedM2 = ((await start2.json()) as { match: PublicMatch }).match;

    // Resuming R1-M01 while R1-M02 is in_progress is blocked (409 PITCH_BUSY)
    const blockedResume = await apiRequest("/api/scores/matches/R1-M01/resume", {
      method: "POST",
      cookie: ref1Cookie,
      body: { expectedVersion: pausedM1.version },
    });
    expect(blockedResume.status).toBe(409);

    // End R1-M02 (13-9) -> completes and advances winner; now R1-M01 can resume and end!
    const end2 = await apiRequest("/api/scores/matches/R1-M02/end", {
      method: "POST",
      cookie: ref1Cookie,
      body: { scoreA: 13, scoreB: 9, expectedVersion: startedM2.version },
    });
    expect(end2.status).toBe(200);

    const resume1 = await apiRequest("/api/scores/matches/R1-M01/resume", {
      method: "POST",
      cookie: ref1Cookie,
      body: { expectedVersion: pausedM1.version },
    });
    expect(resume1.status).toBe(200);
    const resumedM1 = ((await resume1.json()) as { match: PublicMatch }).match;
    expect(resumedM1.status).toBe("in_progress");
    expect(resumedM1.pausedAt).toBeNull();

    // Ending with tied score is rejected with 400
    const tiedEnd = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      cookie: ref1Cookie,
      body: { scoreA: 8, scoreB: 8, expectedVersion: resumedM1.version },
    });
    expect(tiedEnd.status).toBe(400);

    // End R1-M01 (13-7) -> completes, advances winner to R2-M01, AND writes KV backup
    const end1 = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      cookie: ref1Cookie,
      body: { scoreA: 13, scoreB: 7, expectedVersion: resumedM1.version },
    });
    expect(end1.status).toBe(200);
    const endedM1 = ((await end1.json()) as { match: PublicMatch }).match;
    expect(endedM1.status).toBe("completed");

    const kvAfterEnd = JSON.parse(
      (await env.SNAPSHOT_KV.get("snapshot:latest"))!,
    ) as PublicSnapshot;
    expect(kvAfterEnd.matches.find((m) => m.id === "R1-M01")?.status).toBe(
      "completed",
    );

    // Amend final score on completed R1-M01 via PUT /api/scores/matches/R1-M01
    const amend1 = await apiRequest("/api/scores/matches/R1-M01", {
      method: "PUT",
      cookie: ref1Cookie,
      body: { scoreA: 13, scoreB: 8, expectedVersion: endedM1.version },
    });
    expect(amend1.status).toBe(200);

    // Simultaneous Start Match race condition on Pitch 2 (R1-M03 vs R1-M04):
    // Strictly one succeeds (200) and the other fails with 409 PITCH_BUSY (enforced by DB partial unique index!)
    const [raceA, raceB] = await Promise.all([
      apiRequest("/api/scores/matches/R1-M03/start", {
        method: "POST",
        cookie: ref2Cookie,
        body: { expectedVersion: m3.version },
      }),
      apiRequest("/api/scores/matches/R1-M04/start", {
        method: "POST",
        cookie: superCookie,
        body: { expectedVersion: m4.version },
      }),
    ]);

    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(raceStatuses).toEqual([200, 409]);
    const loser = raceA.status === 409 ? raceA : raceB;
    expect(((await loser.json()) as { code: string }).code).toBe("PITCH_BUSY");
  });

  it("exports and restores Backup v2 (with pitches & match lifecycle) and supports legacy v1 restore", async () => {
    const exportRes = await apiRequest("/api/admin/backup/export", {
      cookie: superCookie,
    });
    expect(exportRes.status).toBe(200);
    const backupV2 = (await exportRes.json()) as TournamentBackupV2;
    expect(backupV2.version).toBe(2);
    expect(backupV2.pitches).toHaveLength(2);
    expect(
      backupV2.matches.find((m) => m.id === "R1-M01")?.pitchId,
    ).toBe(pitch1.id);

    // Mutate state (create an extra pitch) then restore v2 backup
    const extraPitch = await apiRequest("/api/pitches", {
      method: "POST",
      cookie: superCookie,
      body: { name: "Ephemeral Pitch" },
    });
    expect(extraPitch.status).toBe(201);

    const preRestoreRev = (await getSnapshot()).revision;
    const restoreV2Res = await apiRequest("/api/admin/backup/restore", {
      method: "POST",
      cookie: superCookie,
      body: backupV2,
    });
    expect(restoreV2Res.status).toBe(200);
    const restoreV2Body = (await restoreV2Res.json()) as {
      pitchCount: number;
      revision: number;
    };
    expect(restoreV2Body.pitchCount).toBe(2);
    expect(restoreV2Body.revision).toBeGreaterThan(preRestoreRev);

    const postV2Snap = await getSnapshot();
    expect(postV2Snap.pitches).toHaveLength(2);
    expect(postV2Snap.matches.find((m) => m.id === "R1-M01")?.pitchId).toBe(
      pitch1.id,
    );

    // Backup restore sanitizes pitch.refereeUserId if user is not an active score_admin
    // while keeping startedByUserId/scoredByUserId for historical attribution
    const backupWithIneligibleReferee: TournamentBackupV2 = {
      ...backupV2,
      pitches: backupV2.pitches.map((p) =>
        p.id === pitch2.id
          ? { ...p, refereeUserId: SEED_USERS.teamAdmin.id }
          : p,
      ),
    };
    const sanitizedRestoreRes = await apiRequest("/api/admin/backup/restore", {
      method: "POST",
      cookie: superCookie,
      body: backupWithIneligibleReferee,
    });
    expect(sanitizedRestoreRes.status).toBe(200);
    const pitchesAfterSanitized = (
      (await (
        await apiRequest("/api/pitches", { cookie: superCookie })
      ).json()) as { pitches: AdminPitch[] }
    ).pitches;
    expect(
      pitchesAfterSanitized.find((p) => p.id === pitch1.id)?.refereeUserId,
    ).toBe(SEED_USERS.scoreAdmin.id);
    expect(
      pitchesAfterSanitized.find((p) => p.id === pitch2.id)?.refereeUserId,
    ).toBeNull();

    // Restore a legacy v1 backup (without `pitches`) succeeds cleanly
    const legacyV1 = {
      version: 1 as const,
      exportedAt: backupV2.exportedAt,
      revision: backupV2.revision,
      tournament: backupV2.tournament,
      teams: backupV2.teams,
      matches: backupV2.matches.map((m) => ({
        ...m,
        pitchId: null,
        startedByUserId: null,
        startedAt: null,
        pausedAt: null,
        status: m.status === "in_progress" || m.status === "paused" ? "ready" : m.status,
      })),
    };
    const restoreV1Res = await apiRequest("/api/admin/backup/restore", {
      method: "POST",
      cookie: superCookie,
      body: legacyV1,
    });
    expect(restoreV1Res.status).toBe(200);
    const postV1Snap = await getSnapshot();
    expect(postV1Snap.pitches).toEqual([]);
  });
});
