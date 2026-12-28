import { Hono } from "hono";
import { planScoreUndo, planScoreUpdate } from "../../shared/bracket";
import { PERMISSIONS } from "../../shared/permissions";
import {
  matchIdSchema,
  setScoreRequestSchema,
  undoScoreRequestSchema,
} from "../../shared/schemas";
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

scoreRoutes.put("/matches/:id", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  const validId = matchIdSchema.safeParse(matchId);
  if (!validId.success) {
    return c.json(
      { error: "Invalid match ID", code: "INVALID_MATCH" },
      400,
    );
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `PUT:/api/scores/matches/${matchId}`;

  if (idempotencyKey) {
    const cached = await findIdempotencyRecord(
      c.env.DB,
      idempotencyKey,
      auth.user.id,
      endpointKey,
    );
    if (cached) {
      c.header("X-Idempotent-Replay", "true");
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(cached.responseJson, cached.statusCode as 200);
    }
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
    nowIso,
  });

  if (!plan.ok) {
    const latestMatch =
      plan.error.code === "VERSION_CONFLICT"
        ? plan.error.details?.latestMatch
        : undefined;
    return c.json(
      {
        error: plan.error.message,
        code: plan.error.code,
        details: plan.error.details,
        ...(latestMatch ? { latestMatch } : {}),
      },
      plan.error.httpStatus,
    );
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
      action: plan.value.isEdit ? "SCORE_UPDATE" : "SCORE_SET",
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
    // Handle concurrent duplicate retry with the exact same Idempotency-Key
    if (
      idempotencyKey &&
      (isIdempotencyConstraintError(err) ||
        isVersionConflictConstraintError(err))
    ) {
      const replayed = await findIdempotencyRecord(
        c.env.DB,
        idempotencyKey,
        auth.user.id,
        endpointKey,
      );
      if (replayed) {
        c.header("X-Idempotent-Replay", "true");
        c.header("Content-Type", "application/json; charset=utf-8");
        return c.body(replayed.responseJson, replayed.statusCode as 200);
      }
    }

    if (isVersionConflictConstraintError(err)) {
      const latestMatch = await findPublicMatchById(
        c.env.DB,
        bracket.tournament.id,
        matchId,
      );
      return c.json(
        {
          error: `Match ${matchId} was updated by another admin. Review the latest score and retry.`,
          code: "VERSION_CONFLICT",
          latestMatch,
        },
        409,
      );
    }

    throw err;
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

scoreRoutes.delete("/matches/:id/score", async (c) => {
  const auth = getAuth(c);
  const matchId = c.req.param("id");

  const validId = matchIdSchema.safeParse(matchId);
  if (!validId.success) {
    return c.json(
      { error: "Invalid match ID", code: "INVALID_MATCH" },
      400,
    );
  }

  const idempotencyKey = extractIdempotencyKey(c.req.header("Idempotency-Key"));
  const endpointKey = `DELETE:/api/scores/matches/${matchId}/score`;

  if (idempotencyKey) {
    const cached = await findIdempotencyRecord(
      c.env.DB,
      idempotencyKey,
      auth.user.id,
      endpointKey,
    );
    if (cached) {
      c.header("X-Idempotent-Replay", "true");
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(cached.responseJson, cached.statusCode as 200);
    }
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
    nowIso,
  });

  if (!plan.ok) {
    const latestMatch =
      plan.error.code === "VERSION_CONFLICT"
        ? plan.error.details?.latestMatch
        : undefined;
    return c.json(
      {
        error: plan.error.message,
        code: plan.error.code,
        details: plan.error.details,
        ...(latestMatch ? { latestMatch } : {}),
      },
      plan.error.httpStatus,
    );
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
      { scoredByUserId: null },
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
    if (
      idempotencyKey &&
      (isIdempotencyConstraintError(err) ||
        isVersionConflictConstraintError(err))
    ) {
      const replayed = await findIdempotencyRecord(
        c.env.DB,
        idempotencyKey,
        auth.user.id,
        endpointKey,
      );
      if (replayed) {
        c.header("X-Idempotent-Replay", "true");
        c.header("Content-Type", "application/json; charset=utf-8");
        return c.body(replayed.responseJson, replayed.statusCode as 200);
      }
    }

    if (isVersionConflictConstraintError(err)) {
      const latestMatch = await findPublicMatchById(
        c.env.DB,
        bracket.tournament.id,
        matchId,
      );
      return c.json(
        {
          error: `Match ${matchId} was updated by another admin. Review the latest score and retry.`,
          code: "VERSION_CONFLICT",
          latestMatch,
        },
        409,
      );
    }

    throw err;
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
