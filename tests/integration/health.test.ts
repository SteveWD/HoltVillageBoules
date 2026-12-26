import { applyD1Migrations, type D1Migration, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

interface HealthResponse {
  status: string;
  timestamp: string;
  components: {
    worker: string;
    d1: { status: string; revision: number | null };
    durableObject: { status: string };
    kv: { status: string };
  };
}

describe("GET /api/health", () => {
  beforeAll(async () => {
    const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it("returns 200 OK with all bindings healthy", async () => {
    const response = await SELF.fetch("http://example.com/api/health");
    expect(response.status).toBe(200);

    const body = (await response.json()) as HealthResponse;
    expect(body.status).toBe("ok");
    expect(body.components.worker).toBe("ok");
    expect(body.components.d1.status).toBe("ok");
    expect(body.components.durableObject.status).toBe("ok");
    expect(body.components.kv.status).toBe("ok");
  });
});
