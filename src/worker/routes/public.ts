import { Hono } from "hono";
import { BRACKET_SIZE, ROUND_NAMES } from "../../shared/bracket";
import type { PublicSnapshot, PublicTeam } from "../../shared/types";
import type { AppEnv } from "../auth/middleware";
import {
  buildPublicSnapshotFromD1,
  getExecutionContextSafe,
  type WaitUntilContext,
} from "../db/tournament";
import type { WorkerEnv } from "../env";
import { KV_LATEST_SNAPSHOT_KEY, getDefaultCache } from "../publish";

export type PublicDataSource = "do" | "d1-warm" | "d1-fallback" | "kv-fallback";

export interface ResolvedPublicSnapshot {
  snapshotJson: string;
  revision: number;
  source: PublicDataSource;
}

const PUBLIC_CACHE_CONTROL =
  "public, max-age=2, s-maxage=5, stale-while-revalidate=30, stale-if-error=86400";

export function formatRevisionEtag(revision: number): string {
  return `"rev-${revision}"`;
}

export function matchesIfNoneMatch(
  ifNoneMatchHeader: string | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatchHeader) {
    return false;
  }
  const candidates = ifNoneMatchHeader
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  for (const candidate of candidates) {
    if (candidate === "*") {
      return true;
    }
    const normalized = candidate.startsWith("W/")
      ? candidate.slice(2).trim()
      : candidate;
    if (normalized === etag) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes a CSV cell against spreadsheet formula injection (CSV/DDE injection)
 * and applies RFC 4180 quoting.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (
    /^[\t\r=+\-@]/.test(text) ||
    /^\s+[=+\-@]/.test(text)
  ) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildMatchesCsv(snapshot: PublicSnapshot): string {
  const teamById = new Map<string, PublicTeam>(
    snapshot.teams.map((t) => [t.id, t]),
  );
  const pitchNameById = new Map<string, string>(
    (snapshot.pitches ?? []).map((p) => [p.id, p.name]),
  );

  const header = [
    "Match #",
    "Round",
    "Round Name",
    "Match ID",
    "Pitch",
    "Team A",
    "Score A",
    "Score B",
    "Team B",
    "Winner",
    "Status",
    "Feeds Into",
    "Updated At",
  ];

  const rows: string[] = [header.map(sanitizeCsvCell).join(",")];

  const sortedMatches = [...snapshot.matches].sort(
    (a, b) => a.matchNumber - b.matchNumber,
  );

  for (const m of sortedMatches) {
    const pitchName = m.pitchId ? (pitchNameById.get(m.pitchId) ?? "") : "";
    const teamAName = m.teamAId ? (teamById.get(m.teamAId)?.name ?? "") : "";
    const teamBName = m.teamBId ? (teamById.get(m.teamBId)?.name ?? "") : "";
    const winnerName = m.winnerTeamId
      ? (teamById.get(m.winnerTeamId)?.name ?? "")
      : "";
    const feedsInto = m.nextMatchId
      ? `${m.nextMatchId} (${m.nextMatchSlot ?? ""})`
      : "Champion";

    rows.push(
      [
        m.matchNumber,
        m.round,
        ROUND_NAMES[m.round],
        m.id,
        pitchName,
        teamAName,
        m.scoreA ?? "",
        m.scoreB ?? "",
        teamBName,
        winnerName,
        m.status,
        feedsInto,
        m.updatedAt,
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }

  return `${rows.join("\r\n")}\r\n`;
}

export function buildTeamsCsv(snapshot: PublicSnapshot): string {
  const teamBySlot = new Map<number, PublicTeam>(
    snapshot.teams.map((t) => [t.slotNumber, t]),
  );

  const header = ["Slot", "Team Name", "Players", "BYE"];
  const rows: string[] = [header.map(sanitizeCsvCell).join(",")];

  for (let slot = 1; slot <= BRACKET_SIZE; slot++) {
    const team = teamBySlot.get(slot);
    rows.push(
      [
        slot,
        team?.name ?? "",
        team?.players ?? "",
        team ? (team.isBye ? "TRUE" : "FALSE") : "",
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }

  return `${rows.join("\r\n")}\r\n`;
}

/**
 * Multi-layer public read fallback chain:
 *   1. Primary: TournamentHub Durable Object (strongly consistent in-memory/SQLite cache)
 *   2. Fallback 1: Cloudflare D1 (also warms DO & KV if DO was cold)
 *   3. Fallback 2: Cloudflare KV (`snapshot:latest` disaster-recovery backup)
 */
export async function resolvePublicSnapshot(
  env: WorkerEnv,
  ctx: WaitUntilContext | null,
): Promise<
  | { ok: true; data: ResolvedPublicSnapshot }
  | { ok: false; status: 404 | 503; error: string }
> {
  let doFailed = false;
  let d1Failed = false;

  // 1. Primary: TournamentHub Durable Object
  try {
    const stub = env.TOURNAMENT_HUB.getByName("primary");
    const cached = await stub.getSnapshot();
    if (cached) {
      return {
        ok: true,
        data: {
          snapshotJson: cached.snapshotJson,
          revision: cached.revision,
          source: "do",
        },
      };
    }
  } catch (err) {
    doFailed = true;
    console.error(
      JSON.stringify({
        message: "public snapshot read: DO primary failed, falling back to D1",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // 2. Fallback 1: Cloudflare D1
  try {
    const snapshot = await buildPublicSnapshotFromD1(env.DB);
    if (snapshot) {
      const snapshotJson = JSON.stringify(snapshot);
      // Warm cold DO asynchronously when DO did not error
      if (!doFailed) {
        const warmTask = (async () => {
          try {
            const stub = env.TOURNAMENT_HUB.getByName("primary");
            await stub.publishSnapshot(snapshot);
          } catch (err) {
            console.error(
              JSON.stringify({
                message: "cold DO warm failed",
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }
        })();
        if (ctx) {
          ctx.waitUntil(warmTask);
        } else {
          await warmTask;
        }
      }

      return {
        ok: true,
        data: {
          snapshotJson,
          revision: snapshot.revision,
          source: doFailed ? "d1-fallback" : "d1-warm",
        },
      };
    }
  } catch (err) {
    d1Failed = true;
    console.error(
      JSON.stringify({
        message: "public snapshot read: D1 fallback failed, falling back to KV",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // 3. Fallback 2: Cloudflare KV disaster-recovery snapshot
  try {
    const kvJson = await env.SNAPSHOT_KV.get(KV_LATEST_SNAPSHOT_KEY);
    if (kvJson) {
      const parsed = JSON.parse(kvJson) as { revision?: unknown };
      const revision =
        typeof parsed.revision === "number" && Number.isInteger(parsed.revision)
          ? parsed.revision
          : 1;
      return {
        ok: true,
        data: {
          snapshotJson: kvJson,
          revision,
          source: "kv-fallback",
        },
      };
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "public snapshot read: KV fallback failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  if (doFailed || d1Failed) {
    return {
      ok: false,
      status: 503,
      error: "Tournament snapshot is temporarily unavailable",
    };
  }

  return {
    ok: false,
    status: 404,
    error: "Tournament has not been initialized yet",
  };
}

export const publicRoutes = new Hono<AppEnv>();

publicRoutes.get("/tournament", async (c) => {
  const ifNoneMatch = c.req.header("If-None-Match");
  const requestCacheControl = c.req.header("Cache-Control")?.toLowerCase() ?? "";
  const bypassCache = requestCacheControl.includes("no-cache");
  const cache = getDefaultCache();
  const cacheKey = new Request(
    `${new URL(c.req.url).origin}/api/public/tournament`,
    { method: "GET" },
  );

  if (cache && !bypassCache) {
    try {
      const cachedResponse = await cache.match(cacheKey);
      if (cachedResponse) {
        const cachedEtag = cachedResponse.headers.get("ETag");
        if (cachedEtag && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ETag: cachedEtag,
              "Cache-Control": PUBLIC_CACHE_CONTROL,
              "X-Data-Source":
                cachedResponse.headers.get("X-Data-Source") ?? "edge-cache",
            },
          });
        }
        return cachedResponse;
      }
    } catch {
      // Proceed to origin fallback chain if edge cache lookup fails
    }
  }

  const execCtx = getExecutionContextSafe(c);
  const resolved = await resolvePublicSnapshot(c.env, execCtx);
  if (!resolved.ok) {
    return c.json({ error: resolved.error }, resolved.status);
  }

  const etag = formatRevisionEtag(resolved.data.revision);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    ETag: etag,
    "Cache-Control": PUBLIC_CACHE_CONTROL,
    "X-Data-Source": resolved.data.source,
  };

  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, { status: 304, headers });
  }

  const response = new Response(resolved.data.snapshotJson, {
    status: 200,
    headers,
  });

  if (
    cache &&
    (resolved.data.source === "do" || resolved.data.source === "d1-warm")
  ) {
    const putTask = cache.put(cacheKey, response.clone()).catch(() => undefined);
    if (execCtx) {
      execCtx.waitUntil(putTask);
    } else {
      await putTask;
    }
  }

  return response;
});

publicRoutes.get("/live", async (c) => {
  const upgradeHeader = c.req.header("Upgrade");
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
    return c.json(
      { error: "Expected Upgrade: websocket", code: "UPGRADE_REQUIRED" },
      426,
    );
  }

  const stub = c.env.TOURNAMENT_HUB.getByName("primary");

  // Warm cold DO from D1 before upgrading so the client immediately receives the latest snapshot
  try {
    const existing = await stub.getSnapshot();
    if (!existing) {
      const d1Snapshot = await buildPublicSnapshotFromD1(c.env.DB);
      if (d1Snapshot) {
        await stub.publishSnapshot(d1Snapshot);
      }
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "live WebSocket pre-warm failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  return stub.fetch(c.req.raw);
});

publicRoutes.get("/export/matches.csv", async (c) => {
  const execCtx = getExecutionContextSafe(c);
  const resolved = await resolvePublicSnapshot(c.env, execCtx);
  if (!resolved.ok) {
    return c.json({ error: resolved.error }, resolved.status);
  }

  const etag = formatRevisionEtag(resolved.data.revision);
  const baseHeaders = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="holt-boules-matches.csv"',
    ETag: etag,
    "Cache-Control": PUBLIC_CACHE_CONTROL,
    "X-Data-Source": resolved.data.source,
  };

  if (matchesIfNoneMatch(c.req.header("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const snapshot = JSON.parse(resolved.data.snapshotJson) as PublicSnapshot;
  const csv = buildMatchesCsv(snapshot);
  return new Response(csv, { status: 200, headers: baseHeaders });
});

publicRoutes.get("/export/teams.csv", async (c) => {
  const execCtx = getExecutionContextSafe(c);
  const resolved = await resolvePublicSnapshot(c.env, execCtx);
  if (!resolved.ok) {
    return c.json({ error: resolved.error }, resolved.status);
  }

  const etag = formatRevisionEtag(resolved.data.revision);
  const baseHeaders = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="holt-boules-teams.csv"',
    ETag: etag,
    "Cache-Control": PUBLIC_CACHE_CONTROL,
    "X-Data-Source": resolved.data.source,
  };

  if (matchesIfNoneMatch(c.req.header("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const snapshot = JSON.parse(resolved.data.snapshotJson) as PublicSnapshot;
  const csv = buildTeamsCsv(snapshot);
  return new Response(csv, { status: 200, headers: baseHeaders });
});
