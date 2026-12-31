import { Hono, type Context } from "hono";
import {
  planLiveScoreUpdate,
  planMatchEnd,
  planMatchPause,
  planMatchResume,
  planMatchStart,
  planScoreUndo,
  planScoreUpdate,
} from "../../shared/bracket";
import { PERMISSIONS } from "../../shared/permissions";
import {
  endMatchRequestSchema,
  liveScoreRequestSchema,
  matchIdSchema,
  pauseMatchRequestSchema,
  resumeMatchRequestSchema,
  setScoreRequestSchema,
  startMatchRequestSchema,
  undoScoreRequestSchema,
} from "../../shared/schemas";
import type { BracketError } from "../../shared/types";
import {
  getAuth,
  requireAuth,
  requirePermission,
  type AppEnv,
} from "../auth/middleware";
import { buildAuditLogStatement } from "../db/audit";
import {
  buildGuardedMatchUpdateStatement,
  buildIncrementRevisionStatement,
  buildInsertIdempotencyStatement,
  buildPublicSnapshotFromD1,
  findIdempotencyRecord,
  findPublicMatchById,
  getExecutionContextSafe,
  isActivePitchConstraintError,
  isActiveRefereeConstraintError,
  isIdempotencyConstraintError,
  isVersionConflictConstraintError,
  loadBracketContext,
} from "../db/tournament";
import { publishAfterCommit } from "../publish";

export const scoreRoutes = new Hono<AppEnv>();

scoreRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

scoreRoutes.use("*", requireAuth, requirePermission(PERMISSIONS.MANAGE_SCORES));

function extractIdempotencyKey(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    return null;
  }
  return trimmed;
}

function respondBracketError(c: Context<AppEnv>, error: BracketError) {
  const latestMatch =
    error.code === "VERSION_CONFLICT" ? error.details?.latestMatch : undefined;
  return c.json(
    {
      error: error.message,
      code: error.code,
      details: error.details,
      ...(latestMatch ? { latestMatch } : {}),
    },
    error.httpStatus,
  );
}

async function tryReplayIdempotency(
  c: Context<AppEnv>,
  idempotencyKey: string | null,
  userId: string,
  endpointKey: string,
): Promise<Response | null> {
  if (!idempotencyKey) {
    return null;
  }
  const cached = await findIdempotencyRecord(
    c.env.DB,
    idempotencyKey,
    userId,
    endpointKey,
  );
  if (!cached) {
    return null;
  }
  c.header("X-Idempotent-Replay", "true");
  c.header("Content-Type", "application/json; charset=utf-8");
  return c.body(cached.responseJson, cached.statusCode as 200);
}

async function handleBatchError(
  c: Context<AppEnv>,
  err: unknown,
  options: {
    tournamentId: string;
    matchId: string;
    idempotencyKey: string | null;
    userId: string;
    endpointKey: string;
  },
): Promise<Response> {
  if (
    options.idempotencyKey &&
    (isIdempotencyConstraintError(err) ||
      isVersionConflictConstraintError(err) ||
      isActivePitchConstraintError(err) ||
      isActiveRefereeConstraintError(err))
  ) {
    const replayed = await tryReplayIdempotency(
      c,
      options.idempotencyKey,
      options.userId,
      options.endpointKey,
    );
    if (replayed) {
      return replayed;
    }
  }

  if (isActivePitchConstraintError(err)) {
    return c.json(
      {
        error:
          "Another match is already in progress on this pitch. Pause or end it before starting another.",
        code: "PITCH_BUSY",
      },
      409,
    );
  }

  if (isActiveRefereeConstraintError(err)) {
    return c.json(
      {
        error:
          "You already have a match in progress. Pause or end it before starting another.",
        code: "REFEREE_BUSY",
      },
      409,
    );
  }

  if (isVersionConflictConstraintError(err)) {
    const latestMatch = await findPublicMatchById(
      c.env.DB,
      options.tournamentId,
      options.matchId,
    );
    return c.json(
      {
        error: `Match ${options.matchId} was updated by another admin. Review the latest state and retry.`,
        code: "VERSION_CONFLICT",
        latestMatch,
      },
      409,
    );
  }

  throw err;
}

/**
 * POST /api/scores/matches/:id/start — Start a `ready` match on its assigned pitch.
 */
scoreRoutes.post("/matches/:id/start", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `POST:/api/scores/matches/${matchId}/start`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = startMatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid start match payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planMatchStart(bracket.state, {
    matchId,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const nextRevision = bracket.tournament.revision + 1;
  const responsePayload = {
    match: plan.value.match,
    tournamentStatus: plan.value.tournamentStatus,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { startedByUserId: auth.user.id, preserveScoredBy: true },
    ),
    buildIncrementRevisionStatement(
      c.env.DB,
      bracket.tournament.id,
      nowIso,
      plan.value.tournamentStatus,
    ),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "MATCH_START",
      entityType: "match",
      entityId: matchId,
      before: {
        status: originalMatch.status,
        pitchId: originalMatch.pitchId ?? null,
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
      },
      after: {
        status: plan.value.match.status,
        pitchId: plan.value.match.pitchId ?? null,
        scoreA: plan.value.match.scoreA,
        scoreB: plan.value.match.scoreB,
        startedAt: plan.value.match.startedAt ?? null,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  ];

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * POST /api/scores/matches/:id/pause — Pause an `in_progress` match.
 */
scoreRoutes.post("/matches/:id/pause", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `POST:/api/scores/matches/${matchId}/pause`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = pauseMatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid pause match payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planMatchPause(bracket.state, {
    matchId,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const nextRevision = bracket.tournament.revision + 1;
  const responsePayload = {
    match: plan.value.match,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { preserveScoredBy: true },
    ),
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "MATCH_PAUSE",
      entityType: "match",
      entityId: matchId,
      before: {
        status: originalMatch.status,
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
      },
      after: {
        status: plan.value.match.status,
        pausedAt: plan.value.match.pausedAt ?? null,
        scoreA: plan.value.match.scoreA,
        scoreB: plan.value.match.scoreB,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  ];

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * POST /api/scores/matches/:id/resume — Resume a `paused` match.
 */
scoreRoutes.post("/matches/:id/resume", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `POST:/api/scores/matches/${matchId}/resume`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = resumeMatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid resume match payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planMatchResume(bracket.state, {
    matchId,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const nextRevision = bracket.tournament.revision + 1;
  const responsePayload = {
    match: plan.value.match,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { startedByUserId: auth.user.id, preserveScoredBy: true },
    ),
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "MATCH_RESUME",
      entityType: "match",
      entityId: matchId,
      before: {
        status: originalMatch.status,
        pausedAt: originalMatch.pausedAt ?? null,
      },
      after: {
        status: plan.value.match.status,
        pausedAt: null,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  ];

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * PATCH /api/scores/matches/:id/live-score — Update mid-game scores (ties allowed).
 * Skips KV writes (`skipKv: true`) to stay well under Cloudflare Free Tier's 1,000 KV writes/day cap
 * while keeping D1, Durable Object, and WebSockets 100% real-time.
 */
scoreRoutes.patch("/matches/:id/live-score", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `PATCH:/api/scores/matches/${matchId}/live-score`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = liveScoreRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid live score payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planLiveScoreUpdate(bracket.state, {
    matchId,
    scoreA: parsed.data.scoreA,
    scoreB: parsed.data.scoreB,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const nextRevision = bracket.tournament.revision + 1;
  const responsePayload = {
    match: plan.value.match,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { preserveScoredBy: true },
    ),
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "SCORE_LIVE_UPDATE",
      entityType: "match",
      entityId: matchId,
      before: {
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
        status: originalMatch.status,
      },
      after: {
        scoreA: plan.value.match.scoreA,
        scoreB: plan.value.match.scoreB,
        status: plan.value.match.status,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  ];

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
      skipKv: true,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * POST /api/scores/matches/:id/end — End a started (`in_progress`/`paused`) match and advance winner.
 */
scoreRoutes.post("/matches/:id/end", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `POST:/api/scores/matches/${matchId}/end`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = endMatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid end match payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planMatchEnd(bracket.state, {
    matchId,
    scoreA: parsed.data.scoreA,
    scoreB: parsed.data.scoreB,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const originalParent = plan.value.parentMatch
    ? bracket.matches.find((m) => m.id === plan.value.parentMatch!.id)!
    : null;
  const nextRevision = bracket.tournament.revision + 1;

  const responsePayload = {
    match: plan.value.match,
    parentMatch: plan.value.parentMatch,
    tournamentStatus: plan.value.tournamentStatus,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { scoredByUserId: auth.user.id },
    ),
  ];

  if (plan.value.parentMatch && originalParent) {
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        plan.value.parentMatch,
        originalParent.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(
      c.env.DB,
      bracket.tournament.id,
      nowIso,
      plan.value.tournamentStatus,
    ),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "MATCH_END",
      entityType: "match",
      entityId: matchId,
      before: {
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
        winnerTeamId: originalMatch.winnerTeamId,
        status: originalMatch.status,
      },
      after: {
        scoreA: plan.value.match.scoreA,
        scoreB: plan.value.match.scoreB,
        winnerTeamId: plan.value.match.winnerTeamId,
        status: plan.value.match.status,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * PUT /api/scores/matches/:id — Amend final scores on an already `completed` match.
 * Cannot bypass Start Match + End Match.
 */
scoreRoutes.put("/matches/:id", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `PUT:/api/scores/matches/${matchId}`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = setScoreRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid score payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planScoreUpdate(bracket.state, {
    matchId,
    scoreA: parsed.data.scoreA,
    scoreB: parsed.data.scoreB,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const originalParent = plan.value.parentMatch
    ? bracket.matches.find((m) => m.id === plan.value.parentMatch!.id)!
    : null;
  const nextRevision = bracket.tournament.revision + 1;

  const responsePayload = {
    match: plan.value.match,
    parentMatch: plan.value.parentMatch,
    tournamentStatus: plan.value.tournamentStatus,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { scoredByUserId: auth.user.id },
    ),
  ];

  if (plan.value.parentMatch && originalParent) {
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        plan.value.parentMatch,
        originalParent.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(
      c.env.DB,
      bracket.tournament.id,
      nowIso,
      plan.value.tournamentStatus,
    ),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "SCORE_UPDATE",
      entityType: "match",
      entityId: matchId,
      before: {
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
        winnerTeamId: originalMatch.winnerTeamId,
        status: originalMatch.status,
      },
      after: {
        scoreA: plan.value.match.scoreA,
        scoreB: plan.value.match.scoreB,
        winnerTeamId: plan.value.match.winnerTeamId,
        status: plan.value.match.status,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

/**
 * DELETE /api/scores/matches/:id/score — Undo a `completed` match back to `ready`.
 */
scoreRoutes.delete("/matches/:id/score", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  if (!matchIdSchema.safeParse(matchId).success) {
    return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `DELETE:/api/scores/matches/${matchId}/score`;
  const replayed = await tryReplayIdempotency(
    c,
    idempotencyKey,
    auth.user.id,
    endpointKey,
  );
  if (replayed) {
    return replayed;
  }

  let rawPayload: unknown;
  const queryExpectedVersion = c.req.query("expectedVersion");
  const contentType = c.req.header("Content-Type")?.toLowerCase() ?? "";
  if (contentType.startsWith("application/json")) {
    try {
      rawPayload = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }
  } else if (queryExpectedVersion !== undefined) {
    rawPayload = { expectedVersion: Number(queryExpectedVersion) };
  } else {
    rawPayload = {};
  }

  const parsed = undoScoreRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid undo score payload",
        code: "VALIDATION_ERROR",
        details: { issues: parsed.error.issues },
      },
      400,
    );
  }

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planScoreUndo(bracket.state, {
    matchId,
    expectedVersion: parsed.data.expectedVersion,
    actorUserId: auth.user.id,
    actorRole: auth.user.role,
    nowIso,
  });

  if (!plan.ok) {
    return respondBracketError(c, plan.error);
  }

  const originalMatch = bracket.matches.find((m) => m.id === matchId)!;
  const originalParent = plan.value.parentMatch
    ? bracket.matches.find((m) => m.id === plan.value.parentMatch!.id)!
    : null;
  const nextRevision = bracket.tournament.revision + 1;

  const responsePayload = {
    match: plan.value.match,
    parentMatch: plan.value.parentMatch,
    tournamentStatus: plan.value.tournamentStatus,
    revision: nextRevision,
  };
  const responseJson = JSON.stringify(responsePayload);

  const statements: D1PreparedStatement[] = [
    buildGuardedMatchUpdateStatement(
      c.env.DB,
      bracket.tournament.id,
      plan.value.match,
      parsed.data.expectedVersion,
      { scoredByUserId: null, startedByUserId: null },
    ),
  ];

  if (plan.value.parentMatch && originalParent) {
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        plan.value.parentMatch,
        originalParent.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(
      c.env.DB,
      bracket.tournament.id,
      nowIso,
      plan.value.tournamentStatus,
    ),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "SCORE_UNDO",
      entityType: "match",
      entityId: matchId,
      before: {
        scoreA: originalMatch.scoreA,
        scoreB: originalMatch.scoreB,
        winnerTeamId: originalMatch.winnerTeamId,
        status: originalMatch.status,
      },
      after: {
        scoreA: null,
        scoreB: null,
        winnerTeamId: null,
        status: plan.value.match.status,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  if (idempotencyKey) {
    statements.push(
      buildInsertIdempotencyStatement(c.env.DB, {
        key: idempotencyKey,
        userId: auth.user.id,
        endpoint: endpointKey,
        statusCode: 200,
        responseJson,
        createdAt: nowIso,
      }),
    );
  }

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    return handleBatchError(c, err, {
      tournamentId: bracket.tournament.id,
      matchId,
      idempotencyKey,
      userId: auth.user.id,
      endpointKey,
    });
  }

  const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
  if (snapshot) {
    await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
      origin: new URL(c.req.url).origin,
    });
  }

  return c.json(
    {
      ...responsePayload,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});
