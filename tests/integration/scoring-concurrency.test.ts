import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  AdminPitch,
  AdminTeam,
  AuditLogEntry,
  PublicMatch,
  PublicSnapshot,
  TournamentBackup,
} from "../../src/shared/types";
import type { WorkerEnv } from "../../src/worker/env";
import worker from "../../src/worker/index";
import {
  SEED_USERS,
  TEST_BASE_URL,
  apiRequest,
  loginAs,
  seedTestDatabase,
} from "./helpers";

describe("Authoritative Writes, Optimistic Concurrency, Idempotency & Super Admin Ops", () => {
  let superCookie: string;
  let teamCookie: string;
  let scoreCookie: string;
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

    // Create Pitch 1 and assign Referee (scoreAdmin) so scoring lifecycle tests run cleanly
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
  });

  async function getSnapshot(): Promise<PublicSnapshot> {
    const res = await apiRequest("/api/public/tournament", {
      headers: { "Cache-Control": "no-cache" },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as PublicSnapshot;
  }

  it("handles Team Admin add, edit, BYE auto-advance, swap, and remove cleanly", async () => {
    const add1 = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Alpha Boules", slotNumber: 1 },
    });
    expect(add1.status).toBe(201);
    const team1 = ((await add1.json()) as { team: AdminTeam }).team;

    const add2 = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Beta Boules", slotNumber: 2 },
    });
    expect(add2.status).toBe(201);

    const add3 = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Gamma Boules", slotNumber: 3 },
    });
    expect(add3.status).toBe(201);

    // Mark slot 4 as BYE -> Gamma Boules auto-advances to R2-M01 slot B!
    const byeRes = await apiRequest("/api/teams/bye", {
      method: "POST",
      cookie: teamCookie,
      body: { slotNumber: 4, isBye: true },
    });
    expect(byeRes.status).toBe(200);

    let snap = await getSnapshot();
    expect(snap.matches.find((m) => m.id === "R1-M01")?.status).toBe("ready");
    expect(snap.matches.find((m) => m.id === "R1-M02")?.status).toBe("bye");
    expect(snap.matches.find((m) => m.id === "R2-M01")?.teamBId).toBe(
      snap.teams.find((t) => t.name === "Gamma Boules")?.id,
    );

    // Swap slot 1 (Alpha) and slot 2 (Beta) in the same match
    const swapRes = await apiRequest("/api/teams/swap", {
      method: "POST",
      cookie: teamCookie,
      body: { slotA: 1, slotB: 2 },
    });
    expect(swapRes.status).toBe(200);

    snap = await getSnapshot();
    const r1m01 = snap.matches.find((m) => m.id === "R1-M01")!;
    expect(r1m01.teamBId).toBe(team1.id);

    // Rename Alpha Boules (typo fix) with optimistic version check
    const patchRes = await apiRequest(`/api/teams/${team1.id}`, {
      method: "PATCH",
      cookie: teamCookie,
      body: { name: "Alpha Flyers", expectedVersion: 2 },
    });
    expect(patchRes.status).toBe(200);

    // Add and remove a temporary team in slot 5
    const tempAdd = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Temp Team", slotNumber: 5 },
    });
    expect(tempAdd.status).toBe(201);
    const tempId = ((await tempAdd.json()) as { team: AdminTeam }).team.id;

    const delRes = await apiRequest(`/api/teams/${tempId}`, {
      method: "DELETE",
      cookie: teamCookie,
    });
    expect(delRes.status).toBe(200);
  });

  it("prevents silent lost updates when a team rename commits between swap's read and batch write", async () => {
    const addA = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Swap Race Alpha", slotNumber: 7 },
    });
    expect(addA.status).toBe(201);
    const teamA = ((await addA.json()) as { team: AdminTeam }).team;

    const addB = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Swap Race Beta", slotNumber: 8 },
    });
    expect(addB.status).toBe(201);
    const teamB = ((await addB.json()) as { team: AdminTeam }).team;

    // Deterministically interleave a concurrent PATCH rename on `teamB` (which is `toDelete`
    // in `POST /api/teams/swap`) right AFTER swap's `loadBracketContext` read and BEFORE its
    // atomic `DB.batch()` write.
    let batchCalls = 0;
    let interleavedRenameStatus: number | null = null;
    const realDb = env.DB;
    const interleavedDb = new Proxy(realDb, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            batchCalls += 1;
            // Call #1 is `loadBracketContext`; Call #2 is swap's write batch.
            if (batchCalls === 2) {
              const patchRes = await apiRequest(`/api/teams/${teamB.id}`, {
                method: "PATCH",
                cookie: teamCookie,
                body: {
                  name: "Swap Race Beta Renamed",
                  expectedVersion: teamB.version,
                },
              });
              interleavedRenameStatus = patchRes.status;
            }
            return target.batch(statements);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const racingEnv = {
      ...(env as WorkerEnv),
      DB: interleavedDb,
    } as WorkerEnv;

    const ctx = createExecutionContext();
    const swapRes = await worker.fetch(
      new Request(`${TEST_BASE_URL}/api/teams/swap`, {
        method: "POST",
        headers: {
          Origin: TEST_BASE_URL,
          "Content-Type": "application/json",
          Cookie: superCookie,
        },
        body: JSON.stringify({ slotA: 7, slotB: 8 }),
      }),
      racingEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(interleavedRenameStatus).toBe(200);
    expect(swapRes.status).toBe(409);
    expect(((await swapRes.json()) as { code: string }).code).toBe(
      "VERSION_CONFLICT",
    );

    // Rename MUST be preserved and slots MUST remain untouched (batch rolled back cleanly)
    const snap = await getSnapshot();
    const persistedA = snap.teams.find((t) => t.id === teamA.id)!;
    const persistedB = snap.teams.find((t) => t.id === teamB.id)!;
    expect(persistedB.name).toBe("Swap Race Beta Renamed");
    expect(persistedB.slotNumber).toBe(8);
    expect(persistedA.slotNumber).toBe(7);
  });

  it("enforces optimistic concurrency (1 succeeds 200, 1 fails 409) and Idempotency-Key replays", async () => {
    let beforeSnap = await getSnapshot();
    let r1m01 = beforeSnap.matches.find((m) => m.id === "R1-M01")!;
    expect(r1m01.status).toBe("ready");

    // Assign Pitch 1 and start R1-M01 before testing simultaneous End Match race
    const assignRes = await apiRequest("/api/pitches/matches/R1-M01", {
      method: "PUT",
      cookie: superCookie,
      body: { pitchId: pitch1Id, expectedVersion: r1m01.version },
    });
    expect(assignRes.status).toBe(200);
    r1m01 = ((await assignRes.json()) as { match: PublicMatch }).match;

    const startRes = await apiRequest("/api/scores/matches/R1-M01/start", {
      method: "POST",
      cookie: scoreCookie,
      body: { expectedVersion: r1m01.version },
    });
    expect(startRes.status).toBe(200);
    beforeSnap = await getSnapshot();
    r1m01 = beforeSnap.matches.find((m) => m.id === "R1-M01")!;
    expect(r1m01.status).toBe("in_progress");

    // Fire two simultaneous End Match updates with the EXACT same expectedVersion
    const [resA, resB] = await Promise.all([
      apiRequest("/api/scores/matches/R1-M01/end", {
        method: "POST",
        cookie: scoreCookie,
        headers: { "Idempotency-Key": "score-r1m01-adminA" },
        body: { scoreA: 13, scoreB: 6, expectedVersion: r1m01.version },
      }),
      apiRequest("/api/scores/matches/R1-M01/end", {
        method: "POST",
        cookie: superCookie,
        headers: { "Idempotency-Key": "score-r1m01-adminB" },
        body: { scoreA: 8, scoreB: 13, expectedVersion: r1m01.version },
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winnerRes = resA.status === 200 ? resA : resB;
    const conflictRes = resA.status === 409 ? resA : resB;
    const winnerKey =
      resA.status === 200 ? "score-r1m01-adminA" : "score-r1m01-adminB";
    const winnerCookie = resA.status === 200 ? scoreCookie : superCookie;
    const winnerPayload =
      resA.status === 200
        ? { scoreA: 13, scoreB: 6, expectedVersion: r1m01.version }
        : { scoreA: 8, scoreB: 13, expectedVersion: r1m01.version };

    const winnerBody = (await winnerRes.json()) as {
      match: PublicMatch;
      revision: number;
    };
    const conflictBody = (await conflictRes.json()) as {
      code: string;
      latestMatch?: PublicMatch;
    };
    expect(conflictBody.code).toBe("VERSION_CONFLICT");
    expect(conflictBody.latestMatch).toBeDefined();
    expect(conflictBody.latestMatch!.version).toBe(r1m01.version + 1);

    // Revision incremented by EXACTLY 1 (rolled-back conflict did NOT bump revision!)
    const afterSnap = await getSnapshot();
    expect(afterSnap.revision).toBe(beforeSnap.revision + 1);

    // Duplicate mobile retry with the exact same Idempotency-Key returns cached 200 without re-mutating
    const replayRes = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      cookie: winnerCookie,
      headers: { "Idempotency-Key": winnerKey },
      body: winnerPayload,
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get("X-Idempotent-Replay")).toBe("true");
    const replayBody = (await replayRes.json()) as { revision: number };
    expect(replayBody.revision).toBe(winnerBody.revision);

    const afterReplaySnap = await getSnapshot();
    expect(afterReplaySnap.revision).toBe(afterSnap.revision);
  });

  it("blocks winner-change/undo when downstream is scored, supports cascade reset, audit logs, and backup export/restore", async () => {
    let snap = await getSnapshot();
    let r2m01 = snap.matches.find((m) => m.id === "R2-M01")!;
    expect(r2m01.status).toBe("ready");

    // Assign Pitch 1 to R2-M01 BEFORE exporting backup
    const assignR2 = await apiRequest("/api/pitches/matches/R2-M01", {
      method: "PUT",
      cookie: superCookie,
      body: { pitchId: pitch1Id, expectedVersion: r2m01.version },
    });
    expect(assignR2.status).toBe(200);
    r2m01 = ((await assignR2.json()) as { match: PublicMatch }).match;

    // Export a JSON backup BEFORE scoring R2-M01
    const exportRes = await apiRequest("/api/admin/backup/export", {
      cookie: superCookie,
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("Content-Disposition")).toContain(
      "holt-boules-backup-rev-",
    );
    const backup = (await exportRes.json()) as TournamentBackup;
    expect(backup.version).toBe(2);
    expect(backup.matches).toHaveLength(63);

    // Start + End R2-M01 -> advances winner to R3-M01 slot A
    const startR2 = await apiRequest("/api/scores/matches/R2-M01/start", {
      method: "POST",
      cookie: scoreCookie,
      body: { expectedVersion: r2m01.version },
    });
    expect(startR2.status).toBe(200);
    r2m01 = ((await startR2.json()) as { match: PublicMatch }).match;

    const scoreR2 = await apiRequest("/api/scores/matches/R2-M01/end", {
      method: "POST",
      cookie: scoreCookie,
      body: { scoreA: 13, scoreB: 9, expectedVersion: r2m01.version },
    });
    expect(scoreR2.status).toBe(200);

    // Attempting to undo R1-M01 is now BLOCKED with 409 DOWNSTREAM_MATCH_SCORED
    snap = await getSnapshot();
    const r1m01 = snap.matches.find((m) => m.id === "R1-M01")!;
    const blockedUndo = await apiRequest("/api/scores/matches/R1-M01/score", {
      method: "DELETE",
      cookie: scoreCookie,
      body: { expectedVersion: r1m01.version },
    });
    expect(blockedUndo.status).toBe(409);
    expect(((await blockedUndo.json()) as { code: string }).code).toBe(
      "DOWNSTREAM_MATCH_SCORED",
    );

    // Same-winner typo fix on R1-M01 is STILL allowed even though R2-M01 is scored!
    const sameWinnerFix = await apiRequest("/api/scores/matches/R1-M01", {
      method: "PUT",
      cookie: scoreCookie,
      body: {
        scoreA: r1m01.scoreA! > r1m01.scoreB! ? 13 : 5,
        scoreB: r1m01.scoreA! > r1m01.scoreB! ? 5 : 13,
        expectedVersion: r1m01.version,
      },
    });
    expect(sameWinnerFix.status).toBe(200);

    // Super Admin emergency cascade-reset from R1-M01 clears R1-M01, R2-M01, and R3-M01 slot A
    const badCascade = await apiRequest(
      "/api/admin/matches/R1-M01/cascade-reset",
      {
        method: "POST",
        cookie: superCookie,
        body: { confirmPhrase: "WRONG PHRASE" },
      },
    );
    expect(badCascade.status).toBe(400);

    const cascadeRes = await apiRequest(
      "/api/admin/matches/R1-M01/cascade-reset",
      {
        method: "POST",
        cookie: superCookie,
        body: { confirmPhrase: "RESET R1-M01" },
      },
    );
    expect(cascadeRes.status).toBe(200);
    const cascadeBody = (await cascadeRes.json()) as {
      resetMatchIds: string[];
      clearedScoreMatchIds: string[];
    };
    expect(cascadeBody.resetMatchIds).toEqual(["R1-M01", "R2-M01", "R3-M01"]);
    expect(cascadeBody.clearedScoreMatchIds).toEqual(["R1-M01", "R2-M01"]);

    // Verify cascade reset cleared started_by_user_id in D1 while preserving pitch_id
    const r1AfterCascade = await env.DB.prepare(
      "SELECT pitch_id, started_by_user_id, started_at, paused_at FROM matches WHERE id = 'R1-M01'",
    ).first<{
      pitch_id: string | null;
      started_by_user_id: string | null;
      started_at: string | null;
      paused_at: string | null;
    }>();
    expect(r1AfterCascade).toEqual({
      pitch_id: pitch1Id,
      started_by_user_id: null,
      started_at: null,
      paused_at: null,
    });

    // Restore from the earlier backup -> R1-M01 is scored again, R2-M01 is ready again, revision strictly increases!
    const preRestoreRev = (await getSnapshot()).revision;
    const restoreRes = await apiRequest("/api/admin/backup/restore", {
      method: "POST",
      cookie: superCookie,
      body: backup,
    });
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as { revision: number };
    expect(restoreBody.revision).toBeGreaterThan(preRestoreRev);

    const postRestoreSnap = await getSnapshot();
    expect(postRestoreSnap.matches.find((m) => m.id === "R1-M01")?.status).toBe(
      "completed",
    );
    expect(postRestoreSnap.matches.find((m) => m.id === "R2-M01")?.status).toBe(
      "ready",
    );

    // Audit log pagination & filtering works
    const logsPage1 = (await (
      await apiRequest("/api/admin/audit-logs?limit=3", {
        cookie: superCookie,
      })
    ).json()) as { logs: AuditLogEntry[]; nextBeforeId: number | null };
    expect(logsPage1.logs).toHaveLength(3);
    expect(logsPage1.logs[0].action).toBe("TOURNAMENT_RESTORE");
    expect(logsPage1.nextBeforeId).not.toBeNull();

    const logsPage2 = (await (
      await apiRequest(
        `/api/admin/audit-logs?limit=3&beforeId=${logsPage1.nextBeforeId}`,
        { cookie: superCookie },
      )
    ).json()) as { logs: AuditLogEntry[] };
    expect(logsPage2.logs.length).toBeGreaterThan(0);
    expect(logsPage2.logs[0].id).toBeLessThan(logsPage1.nextBeforeId!);

    // Registration lock toggle via PATCH /api/admin/tournament blocks team creation
    const lockRes = await apiRequest("/api/admin/tournament", {
      method: "PATCH",
      cookie: superCookie,
      body: {
        name: "Holt Village Boules 2026 — Official",
        registrationLocked: true,
      },
    });
    expect(lockRes.status).toBe(200);

    const blockedAdd = await apiRequest("/api/teams", {
      method: "POST",
      cookie: teamCookie,
      body: { name: "Latecomer Team", slotNumber: 10 },
    });
    expect(blockedAdd.status).toBe(409);
    expect(((await blockedAdd.json()) as { code: string }).code).toBe(
      "REGISTRATION_LOCKED",
    );

    // Verify D1 stored the KV backup key cleanly
    const kvBackup = await env.SNAPSHOT_KV.get("snapshot:latest");
    expect(kvBackup).not.toBeNull();
  });
});
