import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AdminPitch,
  LiveWsMessage,
  PublicMatch,
  PublicSnapshot,
} from "../../src/shared/types";
import type { WorkerEnv } from "../../src/worker/env";
import { publishAfterCommit } from "../../src/worker/publish";
import {
  resolvePublicSnapshot,
  sanitizeCsvCell,
} from "../../src/worker/routes/public";
import { SEED_USERS, apiRequest, loginAs, seedTestDatabase } from "./helpers";

function waitForNextWsMessage(ws: WebSocket, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
    }, timeoutMs);
    ws.addEventListener(
      "message",
      (event) => {
        clearTimeout(timer);
        resolve(String(event.data));
      },
      { once: true },
    );
  });
}

describe("Resilience: DO->D1->KV Fallback, WebSockets, ETag/304, CSV Sanitization & Webhook Isolation", () => {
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

  it("streams initial snapshot on WebSocket connect, auto-responds ping->pong, and broadcasts score commits live", async () => {
    // Seed two teams so R1-M01 is ready and DO has a snapshot
    expect(
      (
        await apiRequest("/api/teams", {
          method: "POST",
          cookie: teamCookie,
          body: { name: "Live Team A", slotNumber: 1 },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await apiRequest("/api/teams", {
          method: "POST",
          cookie: teamCookie,
          body: { name: "Live Team B", slotNumber: 2 },
        })
      ).status,
    ).toBe(201);

    // Assign Pitch 1 to R1-M01 so scoreAdmin can start and score it live
    const preSnap = (await (
      await apiRequest("/api/public/tournament", {
        headers: { "Cache-Control": "no-cache" },
      })
    ).json()) as PublicSnapshot;
    const preR1 = preSnap.matches.find((m) => m.id === "R1-M01")!;
    expect(
      (
        await apiRequest("/api/pitches/matches/R1-M01", {
          method: "PUT",
          cookie: superCookie,
          body: { pitchId: pitch1Id, expectedVersion: preR1.version },
        })
      ).status,
    ).toBe(200);

    // Connect WebSocket client to /api/public/live
    const wsRes = await apiRequest("/api/public/live", {
      headers: { Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket;
    expect(ws).toBeDefined();

    const firstMsgPromise = waitForNextWsMessage(ws!);
    ws!.accept();

    // 1. Immediately receives current snapshot upon connecting
    const initialFrame = JSON.parse(await firstMsgPromise) as LiveWsMessage;
    expect(initialFrame.type).toBe("snapshot");
    if (initialFrame.type !== "snapshot") return;
    const startRevision = initialFrame.revision;
    const r1m01 = initialFrame.data.matches.find((m) => m.id === "R1-M01")!;

    // 2. Hibernatable WebSocket auto-response: plain text "ping" -> "pong"
    const pongPromise = waitForNextWsMessage(ws!);
    ws!.send("ping");
    expect(await pongPromise).toBe("pong");

    // 3. Start R1-M01 -> connected WebSocket receives instant in_progress broadcast
    const startBroadcastPromise = waitForNextWsMessage(ws!);
    const startRes = await apiRequest("/api/scores/matches/R1-M01/start", {
      method: "POST",
      cookie: scoreCookie,
      body: { expectedVersion: r1m01.version },
    });
    expect(startRes.status).toBe(200);
    const startedMatch = ((await startRes.json()) as { match: PublicMatch })
      .match;

    const startFrame = JSON.parse(await startBroadcastPromise) as LiveWsMessage;
    expect(startFrame.type).toBe("snapshot");
    if (startFrame.type !== "snapshot") return;
    expect(startFrame.revision).toBe(startRevision + 1);
    expect(
      startFrame.data.matches.find((m) => m.id === "R1-M01")?.status,
    ).toBe("in_progress");

    // 4. End R1-M01 -> connected WebSocket receives instant broadcast with final score
    const broadcastPromise = waitForNextWsMessage(ws!);
    const scoreRes = await apiRequest("/api/scores/matches/R1-M01/end", {
      method: "POST",
      cookie: scoreCookie,
      body: { scoreA: 13, scoreB: 4, expectedVersion: startedMatch.version },
    });
    expect(scoreRes.status).toBe(200);

    const broadcastFrame = JSON.parse(await broadcastPromise) as LiveWsMessage;
    expect(broadcastFrame.type).toBe("snapshot");
    if (broadcastFrame.type !== "snapshot") return;
    expect(broadcastFrame.revision).toBe(startRevision + 2);
    expect(
      broadcastFrame.data.matches.find((m) => m.id === "R1-M01")?.scoreA,
    ).toBe(13);

    ws!.close(1000, "test complete");
  });

  it("supports ETag / If-None-Match (304) and monotonic revisions across JSON & CSV endpoints", async () => {
    const first = await apiRequest("/api/public/tournament");
    expect(first.status).toBe(200);
    const etag = first.headers.get("ETag");
    expect(etag).toMatch(/^"rev-\d+"$/);
    expect(first.headers.get("Cache-Control")).toContain("stale-if-error=86400");
    expect(first.headers.get("X-Data-Source")).toBe("do");

    // Matching ETag returns 304 Not Modified
    const notModified = await apiRequest("/api/public/tournament", {
      headers: { "If-None-Match": etag! },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("ETag")).toBe(etag);

    // Same ETag/304 support on CSV exports
    const matchesCsvRes = await apiRequest("/api/public/export/matches.csv");
    expect(matchesCsvRes.status).toBe(200);
    expect(matchesCsvRes.headers.get("ETag")).toBe(etag);
    const matchesCsv304 = await apiRequest("/api/public/export/matches.csv", {
      headers: { "If-None-Match": etag! },
    });
    expect(matchesCsv304.status).toBe(304);

    const teamsCsvRes = await apiRequest("/api/public/export/teams.csv");
    expect(teamsCsvRes.status).toBe(200);
    expect(teamsCsvRes.headers.get("ETag")).toBe(etag);
    const teamsCsv304 = await apiRequest("/api/public/export/teams.csv", {
      headers: { "If-None-Match": etag! },
    });
    expect(teamsCsv304.status).toBe(304);
  });

  it("falls back cleanly across DO -> D1 -> KV when upstream layers fail", async () => {
    // Ensure latest snapshot is published to both DO and KV
    const liveRes = await apiRequest("/api/public/tournament", {
      headers: { "Cache-Control": "no-cache" },
    });
    const liveSnap = (await liveRes.json()) as PublicSnapshot;
    await env.SNAPSHOT_KV.put("snapshot:latest", JSON.stringify(liveSnap));

    // Layer 1 healthy -> DO
    const fromDo = await resolvePublicSnapshot(env as WorkerEnv, null);
    expect(fromDo.ok).toBe(true);
    if (fromDo.ok) {
      expect(fromDo.data.source).toBe("do");
      expect(fromDo.data.revision).toBe(liveSnap.revision);
    }

    // Simulate DO failure -> falls back to D1 (`d1-fallback`)
    const brokenDoEnv = {
      ...(env as WorkerEnv),
      TOURNAMENT_HUB: {
        getByName: () => ({
          getSnapshot: async () => {
            throw new Error("Simulated DO outage");
          },
        }),
      },
    } as unknown as WorkerEnv;

    const fromD1 = await resolvePublicSnapshot(brokenDoEnv, null);
    expect(fromD1.ok).toBe(true);
    if (fromD1.ok) {
      expect(fromD1.data.source).toBe("d1-fallback");
      expect(fromD1.data.revision).toBe(liveSnap.revision);
    }

    // Simulate BOTH DO and D1 failure -> falls back to KV (`kv-fallback`)
    const brokenDoAndD1Env = {
      ...brokenDoEnv,
      DB: {
        prepare: () => ({}),
        batch: async () => {
          throw new Error("Simulated D1 outage");
        },
      },
    } as unknown as WorkerEnv;

    const fromKv = await resolvePublicSnapshot(brokenDoAndD1Env, null);
    expect(fromKv.ok).toBe(true);
    if (fromKv.ok) {
      expect(fromKv.data.source).toBe("kv-fallback");
      expect(fromKv.data.revision).toBe(liveSnap.revision);
      expect(JSON.parse(fromKv.data.snapshotJson)).toEqual(liveSnap);
    }
  });

  it("sanitizes CSV formula-injection payloads in teams.csv and matches.csv", async () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeCsvCell("+1+2")).toBe("'+1+2");
    expect(sanitizeCsvCell("-5+10")).toBe("'-5+10");
    expect(sanitizeCsvCell("@SUM(A1:A5)")).toBe("'@SUM(A1:A5)");
    expect(sanitizeCsvCell(" =1+1")).toBe("' =1+1");
    expect(sanitizeCsvCell('Holt, "Best" Team')).toBe('"Holt, ""Best"" Team"');

    // Add real teams with formula-like names and players
    expect(
      (
        await apiRequest("/api/teams", {
          method: "POST",
          cookie: teamCookie,
          body: {
            name: "=HYPERLINK(\"http://evil\",\"Click\")",
            players: "+Alice & -Bob",
            contactNote: "SECRET_SHOULD_NOT_EXPORT",
            slotNumber: 3,
          },
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await apiRequest("/api/teams", {
          method: "POST",
          cookie: teamCookie,
          body: {
            name: "@SUM(A1:A9)",
            players: "Normal Players",
            slotNumber: 4,
          },
        })
      ).status,
    ).toBe(201);

    const teamsCsv = await (
      await apiRequest("/api/public/export/teams.csv")
    ).text();
    const matchesCsv = await (
      await apiRequest("/api/public/export/matches.csv")
    ).text();

    // Formula characters are neutralized with leading apostrophe
    expect(teamsCsv).toContain("\"'=HYPERLINK(\"\"http://evil\"\",\"\"Click\"\")\"");
    expect(teamsCsv).toContain("'+Alice & -Bob");
    expect(teamsCsv).toContain("'@SUM(A1:A9)");
    expect(teamsCsv).not.toContain("SECRET_SHOULD_NOT_EXPORT");

    expect(matchesCsv).toContain("Match ID,Pitch,Team A");
    expect(matchesCsv).toContain("R1-M01,Pitch 1,Live Team A");
    expect(matchesCsv).toContain("\"'=HYPERLINK(\"\"http://evil\"\",\"\"Click\"\")\"");
    expect(matchesCsv).toContain("'@SUM(A1:A9)");
  });

  it("isolates Google Sheets webhook failures so admin saves never break and sends secret in JSON body", async () => {
    const snapRes = await apiRequest("/api/public/tournament", {
      headers: { "Cache-Control": "no-cache" },
    });
    const snapshot = (await snapRes.json()) as PublicSnapshot;

    const capturedRequests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        capturedRequests.push({ url: String(input), init });
        throw new Error("Simulated Google Apps Script network outage");
      });

    try {
      const envWithWebhook: WorkerEnv = {
        ...(env as WorkerEnv),
        SHEETS_WEBHOOK_URL: "https://script.google.com/macros/s/fake/exec",
        SHEETS_SYNC_SECRET: "top-secret-sheets-token",
      };

      // Must NOT throw even though webhook fetch rejects
      await expect(
        publishAfterCommit(envWithWebhook, null, snapshot),
      ).resolves.toBeUndefined();

      expect(capturedRequests).toHaveLength(1);
      expect(capturedRequests[0].url).toBe(
        "https://script.google.com/macros/s/fake/exec",
      );
      expect(capturedRequests[0].init?.method).toBe("POST");

      const sentBody = JSON.parse(
        String(capturedRequests[0].init?.body),
      ) as { secret: string; revision: number; snapshot: PublicSnapshot };
      expect(sentBody.secret).toBe("top-secret-sheets-token");
      expect(sentBody.revision).toBe(snapshot.revision);
      expect(sentBody.snapshot.tournament.id).toBe(snapshot.tournament.id);

      // KV backup still succeeded despite webhook failure
      const kvData = await env.SNAPSHOT_KV.get("snapshot:latest");
      expect(kvData).not.toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
