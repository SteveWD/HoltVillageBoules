import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createIdempotencyKey,
  loginRequest,
  setMatchScoreRequest,
  startMatchRequest,
  updateLiveScoreRequest,
} from "../../src/client/lib/api";

describe("Typed API client wrapper (src/client/lib/api.ts)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends CSRF headers, same-origin credentials, and Idempotency-Key on score mutations", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          match: { id: "R1-M01", version: 2, scoreA: 13, scoreB: 7 },
          parentMatch: null,
          tournamentStatus: "in_progress",
          revision: 4,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const idemKey = createIdempotencyKey();
    const res = await setMatchScoreRequest(
      "R1-M01",
      { scoreA: 13, scoreB: 7, expectedVersion: 1 },
      idemKey,
    );

    expect(res.revision).toBe(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/scores/matches/R1-M01");
    expect(init?.method).toBe("PUT");
    expect(init?.credentials).toBe("same-origin");
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-Requested-With"]).toBe("fetch");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Idempotency-Key"]).toBe(idemKey);
  });

  it("surfaces 409 VERSION_CONFLICT with latestMatch on ApiError", async () => {
    const latestMatch = {
      id: "R1-M01",
      round: 1,
      position: 1,
      matchNumber: 1,
      nextMatchId: "R2-M01",
      nextMatchSlot: "A",
      teamAId: "t1",
      teamBId: "t2",
      scoreA: 13,
      scoreB: 5,
      winnerTeamId: "t1",
      status: "completed",
      version: 3,
      scoredAt: "2026-07-01T10:00:00.000Z",
      updatedAt: "2026-07-01T10:00:00.000Z",
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Match R1-M01 was updated by another admin",
          code: "VERSION_CONFLICT",
          latestMatch,
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    await expect(
      setMatchScoreRequest(
        "R1-M01",
        { scoreA: 10, scoreB: 13, expectedVersion: 2 },
        "idem-conflict",
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 409,
      code: "VERSION_CONFLICT",
      isNetworkError: false,
      latestMatch,
    });
  });

  it("classifies dropped network failures as retryable ApiError.isNetworkError", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("Failed to fetch"),
    );

    let caught: unknown;
    try {
      await setMatchScoreRequest(
        "R1-M01",
        { scoreA: 13, scoreB: 4, expectedVersion: 1 },
        "idem-retry",
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).isNetworkError).toBe(true);
    expect((caught as ApiError).status).toBe(0);
    expect((caught as ApiError).code).toBe("NETWORK_ERROR");
  });

  it("sends identifier on loginRequest and Idempotency-Key on match lifecycle requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            user: { id: "u1", username: "ref.bob" },
            match: { id: "R1-M01", version: 2, status: "in_progress" },
            revision: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    await loginRequest("ref.bob", "RefPass123!");
    expect(fetchSpy.mock.calls[0][0]).toBe("/api/auth/login");
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({
      identifier: "ref.bob",
      password: "RefPass123!",
    });

    await startMatchRequest("R1-M01", 1, "idem-start-1");
    expect(fetchSpy.mock.calls[1][0]).toBe("/api/scores/matches/R1-M01/start");
    expect(
      (fetchSpy.mock.calls[1][1]?.headers as Record<string, string>)[
        "Idempotency-Key"
      ],
    ).toBe("idem-start-1");

    await updateLiveScoreRequest(
      "R1-M01",
      { scoreA: 6, scoreB: 6, expectedVersion: 2 },
      "idem-live-1",
    );
    expect(fetchSpy.mock.calls[2][0]).toBe(
      "/api/scores/matches/R1-M01/live-score",
    );
    expect(fetchSpy.mock.calls[2][1]?.method).toBe("PATCH");
  });
});
