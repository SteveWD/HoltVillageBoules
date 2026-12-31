import { Hono } from "hono";
import { planCascadeReset } from "../../shared/bracket";
import { PERMISSIONS } from "../../shared/permissions";
import {
  auditLogQuerySchema,
  cascadeResetRequestSchema,
  createUserRequestSchema,
  matchIdSchema,
  tournamentBackupSchema,
  updateTournamentRequestSchema,
  updateUserRequestSchema,
} from "../../shared/schemas";
import type { AdminUser, AuditAction } from "../../shared/types";
import { hashPassword } from "../auth/crypto";
import {
  getAuth,
  getPasswordPepper,
  requireAuth,
  requirePermission,
  type AppEnv,
} from "../auth/middleware";
import { buildAuditLogStatement } from "../db/audit";
import {
  buildGuardedMatchUpdateStatement,
  buildIncrementRevisionStatement,
  buildPublicSnapshotFromD1,
  buildTournamentBackupFromD1,
  getActiveTournament,
  getExecutionContextSafe,
  isVersionConflictConstraintError,
  loadBracketContext,
  queryAuditLogs,
} from "../db/tournament";
import {
  buildClearRefereePitchesStatement,
  buildCreateUserStatement,
  buildDeleteUserSessionsStatement,
  countActiveSuperAdmins,
  findUserByEmail,
  findUserById,
  findUserByUsername,
  listUsers,
  toAdminUser,
} from "../db/users";
import { publishAfterCommit } from "../publish";

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

adminRoutes.use("*", requireAuth);

adminRoutes.get(
  "/users",
  requirePermission(PERMISSIONS.MANAGE_USERS),
  async (c) => {
    const users = await listUsers(c.env.DB);
    return c.json({ users }, 200);
  },
);

adminRoutes.post(
  "/users",
  requirePermission(PERMISSIONS.MANAGE_USERS),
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

    const parsed = createUserRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid user payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const pepper = getPasswordPepper(c);
    if (!pepper) {
      console.error(
        JSON.stringify({ message: "PASSWORD_PEPPER secret is not configured" }),
      );
      return c.json(
        {
          error: "Server authentication is not configured",
          code: "AUTH_NOT_CONFIGURED",
        },
        500,
      );
    }

    const {
      email,
      username,
      displayName,
      role,
      temporaryPassword,
      mustChangePassword,
    } = parsed.data;

    const existingEmail = await findUserByEmail(c.env.DB, email);
    if (existingEmail) {
      return c.json(
        {
          error: "An account with that email already exists",
          code: "DUPLICATE_EMAIL",
        },
        409,
      );
    }

    const existingUsername = await findUserByUsername(c.env.DB, username);
    if (existingUsername) {
      return c.json(
        {
          error: "An account with that username already exists",
          code: "DUPLICATE_USERNAME",
        },
        409,
      );
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(temporaryPassword, pepper);
    const nowIso = new Date().toISOString();

    const createdUser: AdminUser = {
      id: userId,
      email,
      username,
      displayName,
      role,
      isActive: true,
      mustChangePassword,
      assignedPitch: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await c.env.DB.batch([
        buildCreateUserStatement(c.env.DB, {
          id: userId,
          email,
          username,
          displayName,
          role,
          passwordHash,
          mustChangePassword,
          nowIso,
        }),
        buildAuditLogStatement(c.env.DB, {
          userId: auth.user.id,
          userEmail: auth.user.email,
          userRole: auth.user.role,
          action: "USER_CREATE",
          entityType: "user",
          entityId: userId,
          after: {
            id: createdUser.id,
            email: createdUser.email,
            username: createdUser.username,
            displayName: createdUser.displayName,
            role: createdUser.role,
            isActive: createdUser.isActive,
            mustChangePassword: createdUser.mustChangePassword,
          },
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (message.includes("unique")) {
        if (message.includes("username")) {
          return c.json(
            {
              error: "An account with that username already exists",
              code: "DUPLICATE_USERNAME",
            },
            409,
          );
        }
        return c.json(
          {
            error: "An account with that email already exists",
            code: "DUPLICATE_EMAIL",
          },
          409,
        );
      }
      throw err;
    }

    return c.json({ user: createdUser }, 201);
  },
);

adminRoutes.patch(
  "/users/:id",
  requirePermission(PERMISSIONS.MANAGE_USERS),
  async (c) => {
    const auth = getAuth(c);
    const targetId = c.req.param("id");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = updateUserRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid user update payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const target = await findUserById(c.env.DB, targetId);
    if (!target) {
      return c.json({ error: "User not found", code: "USER_NOT_FOUND" }, 404);
    }

    const updates = parsed.data;

    if (target.id === auth.user.id && updates.isActive === false) {
      return c.json(
        {
          error: "You cannot disable your own account",
          code: "CANNOT_DISABLE_SELF",
        },
        409,
      );
    }

    const nextRole = updates.role ?? target.role;
    const nextIsActive =
      updates.isActive !== undefined
        ? updates.isActive
        : target.is_active === 1;

    const losesSuperAdmin =
      target.role === "super_admin" &&
      target.is_active === 1 &&
      (!nextIsActive || nextRole !== "super_admin");

    if (losesSuperAdmin) {
      const superAdminCount = await countActiveSuperAdmins(c.env.DB);
      if (superAdminCount <= 1) {
        return c.json(
          {
            error: "Cannot disable or demote the last active Super Admin",
            code: "LAST_SUPER_ADMIN",
          },
          409,
        );
      }
    }

    let nextPasswordHash = target.password_hash;
    let nextMustChangePassword =
      updates.mustChangePassword !== undefined
        ? updates.mustChangePassword
        : target.must_change_password === 1;

    if (updates.newPassword !== undefined) {
      const pepper = getPasswordPepper(c);
      if (!pepper) {
        console.error(
          JSON.stringify({
            message: "PASSWORD_PEPPER secret is not configured",
          }),
        );
        return c.json(
          {
            error: "Server authentication is not configured",
            code: "AUTH_NOT_CONFIGURED",
          },
          500,
        );
      }
      nextPasswordHash = await hashPassword(updates.newPassword, pepper);
      if (updates.mustChangePassword === undefined) {
        nextMustChangePassword = true;
      }
    }

    const beforeSnapshot = toAdminUser(target);
    const nextUsername = updates.username ?? beforeSnapshot.username;

    if (
      updates.username !== undefined &&
      updates.username !== beforeSnapshot.username.toLowerCase()
    ) {
      const existingUsername = await findUserByUsername(
        c.env.DB,
        updates.username,
      );
      if (existingUsername && existingUsername.id !== target.id) {
        return c.json(
          {
            error: "An account with that username already exists",
            code: "DUPLICATE_USERNAME",
          },
          409,
        );
      }
    }

    const nextDisplayName = updates.displayName ?? target.display_name;
    const nowIso = new Date().toISOString();

    let action: AuditAction = "USER_UPDATE";
    if (target.is_active === 1 && !nextIsActive) {
      action = "USER_DISABLE";
    } else if (target.is_active === 0 && nextIsActive) {
      action = "USER_ENABLE";
    } else if (updates.newPassword !== undefined) {
      action = "USER_PASSWORD_RESET";
    }

    const shouldClearRefereePitch = !nextIsActive || nextRole !== "score_admin";
    const clearedPitch =
      shouldClearRefereePitch && beforeSnapshot.assignedPitch
        ? beforeSnapshot.assignedPitch
        : null;

    const updatedUser: AdminUser = {
      id: target.id,
      email: target.email,
      username: nextUsername,
      displayName: nextDisplayName,
      role: nextRole,
      isActive: nextIsActive,
      mustChangePassword: nextMustChangePassword,
      assignedPitch: shouldClearRefereePitch
        ? null
        : beforeSnapshot.assignedPitch,
      createdAt: target.created_at,
      updatedAt: nowIso,
    };

    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `UPDATE users
         SET username = ?,
             display_name = ?,
             role = ?,
             is_active = ?,
             password_hash = ?,
             must_change_password = ?,
             updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextUsername,
        nextDisplayName,
        nextRole,
        nextIsActive ? 1 : 0,
        nextPasswordHash,
        nextMustChangePassword ? 1 : 0,
        nowIso,
        target.id,
      ),
    ];

    if (shouldClearRefereePitch) {
      statements.push(
        buildClearRefereePitchesStatement(c.env.DB, target.id, nowIso),
      );
      if (clearedPitch) {
        statements.push(
          buildAuditLogStatement(c.env.DB, {
            tournamentId: target.pitch_tournament_id ?? null,
            userId: auth.user.id,
            userEmail: auth.user.email,
            userRole: auth.user.role,
            action: "PITCH_REFEREE_CLEAR",
            entityType: "pitch",
            entityId: clearedPitch.id,
            before: {
              pitchId: clearedPitch.id,
              pitchName: clearedPitch.name,
              refereeUserId: target.id,
            },
            after: {
              pitchId: clearedPitch.id,
              pitchName: clearedPitch.name,
              refereeUserId: null,
              reason: !nextIsActive ? "user_disabled" : "role_changed",
            },
            createdAt: nowIso,
          }),
        );
      }
    }

    const shouldRevokeSessions =
      !nextIsActive ||
      updates.newPassword !== undefined ||
      nextRole !== target.role;

    if (shouldRevokeSessions) {
      statements.push(buildDeleteUserSessionsStatement(c.env.DB, target.id));
    }

    statements.push(
      buildAuditLogStatement(c.env.DB, {
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action,
        entityType: "user",
        entityId: target.id,
        before: {
          username: beforeSnapshot.username,
          displayName: beforeSnapshot.displayName,
          role: beforeSnapshot.role,
          isActive: beforeSnapshot.isActive,
          mustChangePassword: beforeSnapshot.mustChangePassword,
          assignedPitch: beforeSnapshot.assignedPitch,
        },
        after: {
          username: updatedUser.username,
          displayName: updatedUser.displayName,
          role: updatedUser.role,
          isActive: updatedUser.isActive,
          mustChangePassword: updatedUser.mustChangePassword,
          assignedPitch: updatedUser.assignedPitch,
          passwordReset: updates.newPassword !== undefined,
        },
        createdAt: nowIso,
      }),
    );

    try {
      await c.env.DB.batch(statements);
    } catch (err) {
      const message = (
        err instanceof Error ? err.message : String(err)
      ).toLowerCase();
      if (message.includes("unique") && message.includes("username")) {
        return c.json(
          {
            error: "An account with that username already exists",
            code: "DUPLICATE_USERNAME",
          },
          409,
        );
      }
      throw err;
    }

    return c.json({ user: updatedUser }, 200);
  },
);

adminRoutes.get(
  "/audit-logs",
  requirePermission(PERMISSIONS.VIEW_AUDIT_LOGS),
  async (c) => {
    const parsed = auditLogQuerySchema.safeParse({
      limit: c.req.query("limit"),
      beforeId: c.req.query("beforeId"),
      action: c.req.query("action"),
      entityType: c.req.query("entityType"),
    });
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid audit log query parameters",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const result = await queryAuditLogs(c.env.DB, parsed.data);
    return c.json(result, 200);
  },
);

adminRoutes.patch(
  "/tournament",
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

    const parsed = updateTournamentRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid tournament update payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const current = await getActiveTournament(c.env.DB);
    if (!current) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    const nextName = parsed.data.name ?? current.name;
    const nextLocked =
      parsed.data.registrationLocked ?? current.registrationLocked;
    const nowIso = new Date().toISOString();
    const nextRevision = current.revision + 1;

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE tournaments
         SET name = ?,
             registration_locked = ?,
             revision = revision + 1,
             updated_at = ?
         WHERE id = ?`,
      ).bind(nextName, nextLocked ? 1 : 0, nowIso, current.id),
      buildAuditLogStatement(c.env.DB, {
        tournamentId: current.id,
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action: "TOURNAMENT_UPDATE",
        entityType: "tournament",
        entityId: current.id,
        before: {
          name: current.name,
          registrationLocked: current.registrationLocked,
        },
        after: {
          name: nextName,
          registrationLocked: nextLocked,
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
        tournament: snapshot?.tournament ?? {
          ...current,
          name: nextName,
          registrationLocked: nextLocked,
          revision: nextRevision,
          updatedAt: nowIso,
        },
        revision: snapshot?.revision ?? nextRevision,
      },
      200,
    );
  },
);

adminRoutes.post(
  "/matches/:id/cascade-reset",
  requirePermission(PERMISSIONS.CASCADE_RESET),
  async (c) => {
    const auth = getAuth(c);
    const matchId = c.req.param("id");

    const validId = matchIdSchema.safeParse(matchId);
    if (!validId.success) {
      return c.json({ error: "Invalid match ID", code: "INVALID_MATCH" }, 400);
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

    const parsed = cascadeResetRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid cascade reset payload",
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
    const plan = planCascadeReset(bracket.state, {
      matchId,
      confirmPhrase: parsed.data.confirmPhrase,
      nowIso,
    });
    if (!plan.ok) {
      return c.json(
        {
          error: plan.error.message,
          code: plan.error.code,
          details: plan.error.details,
        },
        plan.error.httpStatus,
      );
    }

    const matchById = new Map(bracket.matches.map((m) => [m.id, m]));
    const nextRevision = bracket.tournament.revision + 1;

    const beforeMatches = plan.value.updatedMatches.map((m) => {
      const orig = matchById.get(m.id)!;
      return {
        id: orig.id,
        teamAId: orig.teamAId,
        teamBId: orig.teamBId,
        scoreA: orig.scoreA,
        scoreB: orig.scoreB,
        winnerTeamId: orig.winnerTeamId,
        status: orig.status,
      };
    });

    const statements: D1PreparedStatement[] = plan.value.updatedMatches.map(
      (updatedMatch) => {
        const original = matchById.get(updatedMatch.id)!;
        return buildGuardedMatchUpdateStatement(
          c.env.DB,
          bracket.tournament.id,
          updatedMatch,
          original.version,
          { scoredByUserId: null, startedByUserId: null },
        );
      },
    );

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
        action: "CASCADE_RESET",
        entityType: "match",
        entityId: matchId,
        before: { matches: beforeMatches },
        after: {
          resetMatchIds: plan.value.resetMatchIds,
          clearedScoreMatchIds: plan.value.clearedScoreMatchIds,
          tournamentStatus: plan.value.tournamentStatus,
        },
        tournamentRevision: nextRevision,
        createdAt: nowIso,
      }),
    );

    try {
      await c.env.DB.batch(statements);
    } catch (err) {
      if (isVersionConflictConstraintError(err)) {
        return c.json(
          {
            error:
              "One or more downstream matches changed concurrently. Refresh and retry cascade reset.",
            code: "VERSION_CONFLICT",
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
        resetMatchIds: plan.value.resetMatchIds,
        clearedScoreMatchIds: plan.value.clearedScoreMatchIds,
        tournamentStatus: plan.value.tournamentStatus,
        revision: snapshot?.revision ?? nextRevision,
      },
      200,
    );
  },
);

adminRoutes.get(
  "/backup/export",
  requirePermission(PERMISSIONS.MANAGE_TOURNAMENT),
  async (c) => {
    const backup = await buildTournamentBackupFromD1(c.env.DB);
    if (!backup) {
      return c.json(
        {
          error: "Tournament has not been initialized",
          code: "NOT_INITIALIZED",
        },
        404,
      );
    }

    c.header(
      "Content-Disposition",
      `attachment; filename="holt-boules-backup-rev-${backup.revision}.json"`,
    );
    return c.json(backup, 200);
  },
);

adminRoutes.post(
  "/backup/restore",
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

    const parsed = tournamentBackupSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid tournament backup file",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const backup = parsed.data;
    const current = await getActiveTournament(c.env.DB);
    const existingUsersRes = await c.env.DB.prepare(
      "SELECT id, role, is_active FROM users",
    ).all<{
      id: string;
      role: string;
      is_active: number;
    }>();
    const existingUsers = existingUsersRes.results ?? [];
    const existingUserIds = new Set(existingUsers.map((u) => u.id));
    const activeRefereeUserIds = new Set(
      existingUsers
        .filter((u) => u.role === "score_admin" && u.is_active === 1)
        .map((u) => u.id),
    );

    const nowIso = new Date().toISOString();
    // Strictly advance revision past both current live revision and backup revision so
    // monotonic guards in DO, browser clients, and Google Sheets immediately accept restore.
    const restoredRevision =
      Math.max(current?.revision ?? 0, backup.revision) + 1;

    const matchesParentFirst = [...backup.matches].sort(
      (a, b) => b.round - a.round || a.position - b.position,
    );

    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare("DELETE FROM matches"),
      c.env.DB.prepare("DELETE FROM pitches"),
      c.env.DB.prepare("DELETE FROM teams"),
      c.env.DB.prepare("DELETE FROM tournaments"),
      c.env.DB.prepare(
        `INSERT INTO tournaments (
           id, name, status, revision, registration_locked, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        backup.tournament.id,
        backup.tournament.name,
        backup.tournament.status,
        restoredRevision,
        backup.tournament.registrationLocked ? 1 : 0,
        backup.tournament.createdAt,
        nowIso,
      ),
    ];

    for (const pitch of backup.pitches) {
      const refereeUserId =
        pitch.refereeUserId && activeRefereeUserIds.has(pitch.refereeUserId)
          ? pitch.refereeUserId
          : null;
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO pitches (
             id, tournament_id, name, referee_user_id, version, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          pitch.id,
          backup.tournament.id,
          pitch.name,
          refereeUserId,
          pitch.version,
          pitch.createdAt,
          pitch.updatedAt,
        ),
      );
    }

    for (const team of backup.teams) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO teams (
             id, tournament_id, name, players, contact_note, slot_number,
             is_bye, version, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          team.id,
          backup.tournament.id,
          team.name,
          team.players,
          team.contactNote,
          team.slotNumber,
          team.isBye ? 1 : 0,
          team.version,
          team.createdAt,
          team.updatedAt,
        ),
      );
    }

    for (const match of matchesParentFirst) {
      const startedByUserId =
        match.startedByUserId && existingUserIds.has(match.startedByUserId)
          ? match.startedByUserId
          : null;
      const scoredByUserId =
        match.scoredByUserId && existingUserIds.has(match.scoredByUserId)
          ? match.scoredByUserId
          : null;
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO matches (
             id, tournament_id, round, position, match_number, next_match_id, next_match_slot,
             pitch_id, team_a_id, team_b_id, score_a, score_b, winner_team_id,
             status, version, started_by_user_id, started_at, paused_at,
             scored_by_user_id, scored_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          match.id,
          backup.tournament.id,
          match.round,
          match.position,
          match.matchNumber,
          match.nextMatchId,
          match.nextMatchSlot,
          match.pitchId ?? null,
          match.teamAId,
          match.teamBId,
          match.scoreA,
          match.scoreB,
          match.winnerTeamId,
          match.status,
          match.version,
          startedByUserId,
          match.startedAt ?? null,
          match.pausedAt ?? null,
          scoredByUserId,
          match.scoredAt,
          match.updatedAt,
        ),
      );
    }

    statements.push(
      buildAuditLogStatement(c.env.DB, {
        tournamentId: backup.tournament.id,
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action: "TOURNAMENT_RESTORE",
        entityType: "tournament",
        entityId: backup.tournament.id,
        before: current
          ? { id: current.id, revision: current.revision, status: current.status }
          : null,
        after: {
          id: backup.tournament.id,
          sourceVersion: backup.version,
          sourceRevision: backup.revision,
          restoredRevision,
          pitchCount: backup.pitches.length,
          teamCount: backup.teams.length,
        },
        tournamentRevision: restoredRevision,
        createdAt: nowIso,
      }),
    );

    await c.env.DB.batch(statements);

    const snapshot = await buildPublicSnapshotFromD1(c.env.DB);
    if (snapshot) {
      await publishAfterCommit(c.env, getExecutionContextSafe(c), snapshot, {
        force: true,
        origin: new URL(c.req.url).origin,
      });
    }

    return c.json(
      {
        restored: true,
        tournament: snapshot?.tournament,
        pitchCount: backup.pitches.length,
        teamCount: backup.teams.length,
        matchCount: backup.matches.length,
        revision: snapshot?.revision ?? restoredRevision,
      },
      200,
    );
  },
);
