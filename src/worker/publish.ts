import type { PublicSnapshot } from "../shared/types";
import type { WaitUntilContext } from "./db/tournament";
import type { WorkerEnv } from "./env";

export const KV_LATEST_SNAPSHOT_KEY = "snapshot:latest";

export const PUBLIC_CACHE_PATHS = [
  "/api/public/tournament",
  "/api/public/export/matches.csv",
  "/api/public/export/teams.csv",
] as const;

export function getDefaultCache(): Cache | null {
  if (typeof caches === "undefined") {
    return null;
  }
  return (caches as unknown as { default?: Cache }).default ?? null;
}

export async function purgePublicEdgeCaches(origin: string): Promise<void> {
  const cache = getDefaultCache();
  if (!cache) {
    return;
  }
  await Promise.all(
    PUBLIC_CACHE_PATHS.map(async (path) => {
      try {
        await cache.delete(new Request(`${origin}${path}`, { method: "GET" }));
      } catch (err) {
        console.error(
          JSON.stringify({
            message: "public edge cache purge failed",
            path,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }),
  );
}

/**
 * Post-commit publish pipeline:
 *  1. Strongly consistent Durable Object publish + WebSocket fan-out (awaited inline)
 *  2. Edge cache invalidation for public endpoints (awaited inline, <1 ms)
 *  3. Async error-safe single-key KV backup (`snapshot:latest`, skipped on high-frequency
 *     live-score updates via `skipKv: true` to stay well under Cloudflare Free Tier's
 *     1,000 KV writes/day limit)
 *  4. Async error-safe optional Google Sheets webhook POST (secret in JSON body)
 */
export async function publishAfterCommit(
  env: WorkerEnv,
  ctx: WaitUntilContext | null,
  snapshot: PublicSnapshot,
  options?: { force?: boolean; origin?: string; skipKv?: boolean },
): Promise<void> {
  // 1. Strongly consistent DO publish + live WebSocket broadcast
  try {
    const stub = env.TOURNAMENT_HUB.getByName("primary");
    await stub.publishSnapshot(snapshot, { force: options?.force });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "TournamentHub publish failed after D1 commit",
        revision: snapshot.revision,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // 2. Invalidate 5s edge cache so immediate subsequent HTTP reads see latest revision
  if (options?.origin) {
    await purgePublicEdgeCaches(options.origin);
  }

  const tasks: Array<Promise<unknown>> = [];

  // 3. Single-key KV disaster-recovery snapshot backup (never blocks/breaks admin writes)
  if (!options?.skipKv) {
    const snapshotJson = JSON.stringify(snapshot);
    tasks.push(
      (async () => {
        try {
          await env.SNAPSHOT_KV.put(KV_LATEST_SNAPSHOT_KEY, snapshotJson);
        } catch (err) {
          console.error(
            JSON.stringify({
              message: "SNAPSHOT_KV put failed",
              revision: snapshot.revision,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })(),
    );
  }

  // 4. Optional Google Sheets instant webhook push (secret in JSON body for Apps Script doPost)
  const webhookUrl = env.SHEETS_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    tasks.push(
      (async () => {
        try {
          const response = await fetch(webhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              secret: env.SHEETS_SYNC_SECRET ?? "",
              revision: snapshot.revision,
              snapshot,
            }),
          });
          if (!response.ok) {
            console.error(
              JSON.stringify({
                message: "Google Sheets webhook returned non-2xx",
                status: response.status,
                revision: snapshot.revision,
              }),
            );
          }
        } catch (err) {
          console.error(
            JSON.stringify({
              message: "Google Sheets webhook push failed",
              revision: snapshot.revision,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })(),
    );
  }

  if (tasks.length === 0) {
    return;
  }

  const backgroundWork = Promise.all(tasks).then(() => undefined);

  if (ctx) {
    ctx.waitUntil(backgroundWork);
  } else {
    await backgroundWork;
  }
}
