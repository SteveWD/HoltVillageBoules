import { Hono } from "hono";
import type { WorkerEnv } from "./env";
import { TournamentHub } from "./durable-objects/tournament-hub";

export { TournamentHub };

const app = new Hono<{ Bindings: WorkerEnv }>();

app.get("/api/health", async (c) => {
  const components: {
    worker: "ok";
    d1: { status: "ok" | "error"; revision?: number | null; error?: string };
    durableObject: { status: "ok" | "error"; error?: string };
    kv: { status: "ok" | "error"; error?: string };
  } = {
    worker: "ok",
    d1: { status: "ok", revision: null },
    durableObject: { status: "ok" },
    kv: { status: "ok" },
  };

  try {
    const row = await c.env.DB.prepare(
      "SELECT revision FROM tournaments LIMIT 1",
    ).first<{ revision: number }>();
    components.d1.revision = row?.revision ?? null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    components.d1 = { status: "error", error: message };
    console.error(
      JSON.stringify({ message: "health check D1 failed", error: message }),
    );
  }

  try {
    const stub = c.env.TOURNAMENT_HUB.getByName("primary");
    await stub.ping();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    components.durableObject = { status: "error", error: message };
    console.error(
      JSON.stringify({ message: "health check DO failed", error: message }),
    );
  }

  try {
    await c.env.SNAPSHOT_KV.get("snapshot:latest");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    components.kv = { status: "error", error: message };
    console.error(
      JSON.stringify({ message: "health check KV failed", error: message }),
    );
  }

  const healthy =
    components.d1.status === "ok" &&
    components.durableObject.status === "ok" &&
    components.kv.status === "ok";

  return c.json(
    {
      status: healthy ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      components,
    },
    healthy ? 200 : 503,
  );
});

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Not found" }, 404);
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<WorkerEnv>;
