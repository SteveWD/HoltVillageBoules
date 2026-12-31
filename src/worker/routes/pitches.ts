import { Hono } from "hono";
import { planMatchPitchAssign } from "../../shared/bracket";
import { PERMISSIONS } from "../../shared/permissions";
import {
  assignMatchPitchRequestSchema,
  assignPitchRefereeRequestSchema,
  createPitchRequestSchema,
  matchIdSchema,
  renamePitchRequestSchema,
} from "../../shared/schemas";
import type { AdminPitch } from "../../shared/types";
import {
  getAuth,
  requireAuth,
  requirePermission,
  type AppEnv,
} from "../auth/middleware";
import { buildAuditLogStatement } from "../db/audit";
import {
  buildGuardedMatchUpdateStatement,
  buildGuardedPitchUpdateStatement,
  buildIncrementRevisionStatement,
  buildPublicSnapshotFromD1,
  findAdminPitchById,
  findPublicMatchById,
  getActiveTournament,
  getExecutionContextSafe,
  isPitchNameUniqueConstraintError,
  isPitchRefereeUniqueConstraintError,
  isVersionConflictConstraintError,
  listAdminPitches,
  loadBracketContext,
} from "../db/tournament";
import { findUserById } from "../db/users";
import { publishAfterCommit } from "../publish";

export const pitchRoutes = new Hono<AppEnv>();

pitchRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

pitchRoutes.use("*", requireAuth);

/**
 * GET /api/pitches — Any authenticated admin/referee can list all pitches.
 */
pitchRoutes.get("/", async (c) => {
  const tournament = await getActiveTournament(c.env.DB);
  if (!tournament) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }
  const pitches = await listAdminPitches(c.env.DB, tournament.id);
  return c.json({ pitches }, 200);
});

/**
 * POST /api/pitches — Super Admin creates a pitch (unique name per tournament).
 */
pitchRoutes.post(
  "/",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const auth = getAuth(c);

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = createPitchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid pitch payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const tournament = await getActiveTournament(c.env.DB);
    if (!tournament) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const existing = await c.env.DB.prepare(
      `SELECT id FROM pitches WHERE tournament_id = ? AND name = ? COLLATE NOCASE LIMIT 1`,
    )
      .bind(tournament.id, parsed.data.name)
      .first<{ id: string }>();

    if (existing) {
      return c.json(
        {
          error: `A pitch named "${parsed.data.name}" already exists`,
          code: "DUPLICATE_PITCH_NAME",
        },
        409,
      );
    }

    const pitchId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const nextRevision = tournament.revision + 1;

    const createdPitch: AdminPitch = {
      id: pitchId,
      tournamentId: tournament.id,
      name: parsed.data.name,
      refereeUserId: null,
      refereeDisplayName: null,
      refereeUsername: null,
      assignedMatchCount: 0,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO pitches (id, tournament_id, name, referee_user_id, version, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 1, ?, ?)`,
        ).bind(pitchId, tournament.id, parsed.data.name, nowIso, nowIso),
        buildIncrementRevisionStatement(c.env.DB, tournament.id, nowIso),
        buildAuditLogStatement(c.env.DB, {
          tournamentId: tournament.id,
          userId: auth.user.id,
          userEmail: auth.user.email,
          userRole: auth.user.role,
          action: "PITCH_CREATE",
          entityType: "pitch",
          entityId: pitchId,
          after: {
            id: pitchId,
            name: parsed.data.name,
            refereeUserId: null,
          },
          tournamentRevision: nextRevision,
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      if (isPitchNameUniqueConstraintError(err)) {
        return c.json(
          {
            error: `A pitch named "${parsed.data.name}" already exists`,
            code: "DUPLICATE_PITCH_NAME",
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
        pitch: createdPitch,
        revision: snapshot?.revision ?? nextRevision,
      },
      201,
    );
  },
);

/**
 * PUT /api/pitches/matches/:matchId — Super Admin assigns, changes, or clears a match's pitch.
 * Locked once match is in_progress, paused, or completed.
 */
pitchRoutes.put(
  "/matches/:matchId",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const auth = getAuth(c);
    const matchId = c.req.param("matchId");

    const validId = matchIdSchema.safeParse(matchId);
    if (!validId.success) {
      return c.json(
        { error: "Invalid match ID", code: "INVALID_MATCH" },
        400,
      );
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

    const parsed = assignMatchPitchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid match pitch assignment payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const bracket = await loadBracketContext(c.env.DB);
    if (!bracket) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const nowIso = new Date().toISOString();
    const plan = planMatchPitchAssign(bracket.state, {
      matchId,
      pitchId: parsed.data.pitchId,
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
    const nextRevision = bracket.tournament.revision + 1;

    try {
      await c.env.DB.batch([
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
          action: "MATCH_PITCH_ASSIGN",
          entityType: "match",
          entityId: matchId,
          before: { pitchId: originalMatch.pitchId ?? null },
          after: { pitchId: plan.value.match.pitchId ?? null },
          tournamentRevision: nextRevision,
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      if (isVersionConflictConstraintError(err)) {
        const latestMatch = await findPublicMatchById(
          c.env.DB,
          bracket.tournament.id,
          matchId,
        );
        return c.json(
          {
            error: `Match ${matchId} was updated concurrently. Refresh and retry pitch assignment.`,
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
        match: plan.value.match,
        revision: snapshot?.revision ?? nextRevision,
      },
      200,
    );
  },
);

/**
 * PATCH /api/pitches/:id — Super Admin renames a pitch.
 */
pitchRoutes.patch(
  "/:id",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const auth = getAuth(c);
    const pitchId = c.req.param("id");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = renamePitchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid pitch rename payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const tournament = await getActiveTournament(c.env.DB);
    if (!tournament) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const existing = await findAdminPitchById(c.env.DB, tournament.id, pitchId);
    if (!existing) {
      return c.json(
        { error: "Pitch not found", code: "PITCH_NOT_FOUND" },
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      return c.json(
        {
          error: `Pitch "${existing.name}" was updated by another admin. Refresh and try again.`,
          code: "VERSION_CONFLICT",
          details: {
            expectedVersion: parsed.data.expectedVersion,
            currentVersion: existing.version,
          },
        },
        409,
      );
    }

    const duplicate = await c.env.DB.prepare(
      `SELECT id FROM pitches WHERE tournament_id = ? AND name = ? COLLATE NOCASE AND id != ? LIMIT 1`,
    )
      .bind(tournament.id, parsed.data.name, pitchId)
      .first<{ id: string }>();
    if (duplicate) {
      return c.json(
        {
          error: `A pitch named "${parsed.data.name}" already exists`,
          code: "DUPLICATE_PITCH_NAME",
        },
        409,
      );
    }

    const nowIso = new Date().toISOString();
    const nextRevision = tournament.revision + 1;

    try {
      await c.env.DB.batch([
        buildGuardedPitchUpdateStatement(
          c.env.DB,
          tournament.id,
          pitchId,
          parsed.data.expectedVersion,
          { name: parsed.data.name, nowIso },
        ),
        buildIncrementRevisionStatement(c.env.DB, tournament.id, nowIso),
        buildAuditLogStatement(c.env.DB, {
          tournamentId: tournament.id,
          userId: auth.user.id,
          userEmail: auth.user.email,
          userRole: auth.user.role,
          action: "PITCH_RENAME",
          entityType: "pitch",
          entityId: pitchId,
          before: { name: existing.name },
          after: { name: parsed.data.name },
          tournamentRevision: nextRevision,
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      if (isVersionConflictConstraintError(err)) {
        return c.json(
          {
            error: "Pitch was updated concurrently. Refresh and retry.",
            code: "VERSION_CONFLICT",
          },
          409,
        );
      }
      if (isPitchNameUniqueConstraintError(err)) {
        return c.json(
          {
            error: `A pitch named "${parsed.data.name}" already exists`,
            code: "DUPLICATE_PITCH_NAME",
          },
          409,
        );
      }
      throw err;
    }

    const updated = await findAdminPitchById(c.env.DB, tournament.id, pitchId);
    const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
    if (snapshot) {
      await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
        origin: new URL(c.req.url).origin,
      });
    }

    return c.json(
      {
        pitch: updated ?? {
          ...existing,
          name: parsed.data.name,
          version: existing.version + 1,
          updatedAt: nowIso,
        },
        revision: snapshot?.revision ?? nextRevision,
      },
      200,
    );
  },
);

/**
 * DELETE /api/pitches/:id — Super Admin deletes an unassigned pitch.
 */
pitchRoutes.delete(
  "/:id",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const auth = getAuth(c);
    const pitchId = c.req.param("id");

    const tournament = await getActiveTournament(c.env.DB);
    if (!tournament) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const existing = await findAdminPitchById(c.env.DB, tournament.id, pitchId);
    if (!existing) {
      return c.json(
        { error: "Pitch not found", code: "PITCH_NOT_FOUND" },
        404,
      );
    }

    const assignedCountRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS count FROM matches WHERE tournament_id = ? AND pitch_id = ?`,
    )
      .bind(tournament.id, pitchId)
      .first<{ count: number }>();

    if ((assignedCountRow?.count ?? 0) > 0) {
      return c.json(
        {
          error: `Pitch "${existing.name}" cannot be deleted while assigned to ${assignedCountRow!.count} match(es). Unassign matches first.`,
          code: "PITCH_IN_USE",
          details: { assignedMatchCount: assignedCountRow!.count },
        },
        409,
      );
    }

    const nowIso = new Date().toISOString();
    const nextRevision = tournament.revision + 1;

    await c.env.DB.batch([
      c.env.DB.prepare(
        `DELETE FROM pitches WHERE tournament_id = ? AND id = ?`,
      ).bind(tournament.id, pitchId),
      buildIncrementRevisionStatement(c.env.DB, tournament.id, nowIso),
      buildAuditLogStatement(c.env.DB, {
        tournamentId: tournament.id,
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action: "PITCH_DELETE",
        entityType: "pitch",
        entityId: pitchId,
        before: {
          id: existing.id,
          name: existing.name,
          refereeUserId: existing.refereeUserId,
        },
        tournamentRevision: nextRevision,
        createdAt: nowIso,
      }),
    ]);

    const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
    if (snapshot) {
      await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
        origin: new URL(c.req.url).origin,
      });
    }

    return c.json(
      {
        deletedId: pitchId,
        revision: snapshot?.revision ?? nextRevision,
      },
      200,
    );
  },
);

/**
 * PUT /api/pitches/:id/referee — Super Admin assigns or clears a pitch's Referee (strict 1-to-1).
 */
pitchRoutes.put(
  "/:id/referee",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const auth = getAuth(c);
    const pitchId = c.req.param("id");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = assignPitchRefereeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid referee assignment payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const tournament = await getActiveTournament(c.env.DB);
    if (!tournament) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const existing = await findAdminPitchById(c.env.DB, tournament.id, pitchId);
    if (!existing) {
      return c.json(
        { error: "Pitch not found", code: "PITCH_NOT_FOUND" },
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      return c.json(
        {
          error: `Pitch "${existing.name}" was updated by another admin. Refresh and try again.`,
          code: "VERSION_CONFLICT",
          details: {
            expectedVersion: parsed.data.expectedVersion,
            currentVersion: existing.version,
          },
        },
        409,
      );
    }

    const { refereeUserId } = parsed.data;
    if (refereeUserId !== null) {
      const targetUser = await findUserById(c.env.DB, refereeUserId);
      if (!targetUser) {
        return c.json(
          { error: "Selected user was not found", code: "USER_NOT_FOUND" },
          404,
        );
      }
      if (targetUser.role !== "score_admin") {
        return c.json(
          {
            error: "Only users with the Referee role can be assigned to a pitch",
            code: "INVALID_REFEREE",
          },
          400,
        );
      }
      if (targetUser.is_active !== 1) {
        return c.json(
          {
            error: "Disabled Referee accounts cannot be assigned to a pitch",
            code: "INVALID_REFEREE",
          },
          400,
        );
      }

      const otherPitch = await c.env.DB.prepare(
        `SELECT id, name FROM pitches WHERE tournament_id = ? AND referee_user_id = ? AND id != ? LIMIT 1`,
      )
        .bind(tournament.id, refereeUserId, pitchId)
        .first<{ id: string; name: string }>();

      if (otherPitch) {
        return c.json(
          {
            error: `Referee "${targetUser.display_name}" is already assigned to pitch "${otherPitch.name}". Unassign them first.`,
            code: "REFEREE_ALREADY_ASSIGNED",
            details: { existingPitchId: otherPitch.id, existingPitchName: otherPitch.name },
          },
          409,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const action =
      refereeUserId === null ? "PITCH_REFEREE_CLEAR" : "PITCH_REFEREE_ASSIGN";

    try {
      await c.env.DB.batch([
        buildGuardedPitchUpdateStatement(
          c.env.DB,
          tournament.id,
          pitchId,
          parsed.data.expectedVersion,
          { refereeUserId, nowIso },
        ),
        buildAuditLogStatement(c.env.DB, {
          tournamentId: tournament.id,
          userId: auth.user.id,
          userEmail: auth.user.email,
          userRole: auth.user.role,
          action,
          entityType: "pitch",
          entityId: pitchId,
          before: {
            pitchName: existing.name,
            refereeUserId: existing.refereeUserId,
          },
          after: {
            pitchName: existing.name,
            refereeUserId,
          },
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      if (isVersionConflictConstraintError(err)) {
        return c.json(
          {
            error: "Pitch was updated concurrently. Refresh and retry.",
            code: "VERSION_CONFLICT",
          },
          409,
        );
      }
      if (isPitchRefereeUniqueConstraintError(err)) {
        return c.json(
          {
            error: "That Referee is already assigned to another pitch.",
            code: "REFEREE_ALREADY_ASSIGNED",
          },
          409,
        );
      }
      throw err;
    }

    const updated = await findAdminPitchById(c.env.DB, tournament.id, pitchId);
    return c.json({ pitch: updated ?? existing }, 200);
  },
);
