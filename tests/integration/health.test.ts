import {
  applyD1Migrations,
  createExecutionContext,
  type D1Migration,
  SELF,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../../src/worker/index";
import type { WorkerEnv } from "../../src/worker/env";

interface HealthResponse {
  status: string;
  timestamp: string;
  components: {
    worker: string;
    d1: { status: string; revision?: number | null; error?: string };
    durableObject: { status: string; error?: string };
    kv: { status: string; error?: string };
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

  it("returns 503 degraded without leaking internal exception messages when components fail", async () => {
    const brokenEnv = {
      ...(env as WorkerEnv),
      DB: {
        prepare: () => ({
          first: async () => {
            throw new Error("INTERNAL_D1_SECRET_TRACE");
          },
        }),
      },
      TOURNAMENT_HUB: {
        getByName: () => ({
          ping: async () => {
            throw new Error("INTERNAL_DO_SECRET_TRACE");
          },
        }),
      },
      SNAPSHOT_KV: {
        get: async () => {
          throw new Error("INTERNAL_KV_SECRET_TRACE");
        },
      },
    } as unknown as WorkerEnv;

    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request("https://example.com/api/health"),
      brokenEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(503);
    const rawText = await response.text();
    expect(rawText).not.toContain("INTERNAL_D1_SECRET_TRACE");
    expect(rawText).not.toContain("INTERNAL_DO_SECRET_TRACE");
    expect(rawText).not.toContain("INTERNAL_KV_SECRET_TRACE");

    const body = JSON.parse(rawText) as HealthResponse;
    expect(body.status).toBe("degraded");
    expect(body.components.d1).toEqual({ status: "error" });
    expect(body.components.durableObject).toEqual({ status: "error" });
    expect(body.components.kv).toEqual({ status: "error" });
  });
});
