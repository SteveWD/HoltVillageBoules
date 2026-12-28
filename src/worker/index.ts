import { Hono } from "hono";
import type { WorkerEnv } from "./env";
import { TournamentHub } from "./durable-objects/tournament-hub";
import { csrfProtection, type AppEnv } from "./auth/middleware";
import { KV_LATEST_SNAPSHOT_KEY } from "./publish";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { publicRoutes } from "./routes/public";
import { scoreRoutes } from "./routes/scores";
import { teamRoutes } from "./routes/teams";

export { TournamentHub };

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify({
      message: "unhandled worker error",
      path: new URL(c.req.url).pathname,
      method: c.req.method,
      error: message,
    }),
  );
  return c.json(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    500,
  );
});

app.use("/api/*", csrfProtection);

app.get("/api/health", async (c) => {
  const components: {
    worker: "ok";
    d1: { status: "ok" | "error"; revision?: number | null; error?: string };
    durableObject: {
      status: "ok" | "error";
      revision?: number | null;
      connectedClients?: number;
      error?: string;
    };
    kv: { status: "ok" | "error"; hasSnapshot?: boolean; error?: string };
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
    const pong = await stub.ping();
    components.durableObject.revision = pong.revision;
    components.durableObject.connectedClients = pong.connectedClients;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    components.durableObject = { status: "error", error: message };
    console.error(
      JSON.stringify({ message: "health check DO failed", error: message }),
    );
  }

  try {
    const kvSnapshot = await c.env.SNAPSHOT_KV.get(KV_LATEST_SNAPSHOT_KEY);
    components.kv.hasSnapshot = kvSnapshot !== null;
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

  c.header("Cache-Control", "no-store");
  return c.json(
    {
      status: healthy ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      components,
    },
    healthy ? 200 : 503,
  );
});

app.route("/api/public", publicRoutes);
app.route("/api/auth", authRoutes);
app.route("/api/teams", teamRoutes);
app.route("/api/scores", scoreRoutes);
app.route("/api/admin", adminRoutes);

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404);
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<WorkerEnv>;
