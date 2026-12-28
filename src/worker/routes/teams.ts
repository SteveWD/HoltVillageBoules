import { Hono } from "hono";
import {
  planByeToggle,
  planSlotSwap,
  planTeamAdd,
  planTeamRemove,
  planTeamUpdate,
  slotToRound1Match,
} from "../../shared/bracket";
import { PERMISSIONS } from "../../shared/permissions";
import {
  createTeamRequestSchema,
  swapSlotsRequestSchema,
  toggleByeRequestSchema,
  updateTeamRequestSchema,
} from "../../shared/schemas";
import type { AdminTeam } from "../../shared/types";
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
  buildPublicSnapshotFromD1,
  getExecutionContextSafe,
  isUniqueConstraintError,
  isVersionConflictConstraintError,
  loadBracketContext,
} from "../db/tournament";
import { publishAfterCommit } from "../publish";

export const teamRoutes = new Hono<AppEnv>();

teamRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

teamRoutes.use("*", requireAuth, requirePermission(PERMISSIONS.MANAGE_TEAMS));

teamRoutes.get("/", async (c) => {
  const ctx = await loadBracketContext(c.env.DB);
  if (!ctx) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }
  return c.json(
    {
      tournament: ctx.tournament,
      teams: ctx.teams,
      matches: ctx.matches,
      revision: ctx.tournament.revision,
    },
    200,
  );
});

teamRoutes.post("/", async (c) => {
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

  const parsed = createTeamRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid team payload",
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
  const teamId = crypto.randomUUID();
  const plan = planTeamAdd(bracket.state, {
    teamId,
    name: parsed.data.name,
    slotNumber: parsed.data.slotNumber,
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

  const createdTeam: AdminTeam = {
    id: teamId,
    tournamentId: bracket.tournament.id,
    name: plan.value.team.name,
    players: parsed.data.players ?? null,
    contactNote: parsed.data.contactNote ?? null,
    slotNumber: plan.value.slotNumber,
    isBye: false,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO teams (
         id, tournament_id, name, players, contact_note, slot_number,
         is_bye, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
    ).bind(
      createdTeam.id,
      createdTeam.tournamentId,
      createdTeam.name,
      createdTeam.players,
      createdTeam.contactNote,
      createdTeam.slotNumber,
      nowIso,
      nowIso,
    ),
  ];

  for (const updatedMatch of plan.value.updatedMatches) {
    const original = matchById.get(updatedMatch.id)!;
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        updatedMatch,
        original.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "TEAM_CREATE",
      entityType: "team",
      entityId: createdTeam.id,
      after: {
        id: createdTeam.id,
        name: createdTeam.name,
        players: createdTeam.players,
        slotNumber: createdTeam.slotNumber,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    if (isVersionConflictConstraintError(err) || isUniqueConstraintError(err)) {
      return c.json(
        {
          error:
            "Team slot or name conflicted with a concurrent update. Refresh and try again.",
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
      team: createdTeam,
      updatedMatches: plan.value.updatedMatches,
      revision: snapshot?.revision ?? nextRevision,
    },
    201,
  );
});

teamRoutes.patch("/:id", async (c) => {
  const auth = getAuth(c);
  const teamId = c.req.param("id");

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = updateTeamRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid team update payload",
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

  const existing = bracket.teams.find((t) => t.id === teamId);
  if (!existing) {
    return c.json({ error: "Team not found", code: "SLOT_EMPTY" }, 404);
  }

  const plan = planTeamUpdate(bracket.state, {
    teamId,
    name: parsed.data.name,
    expectedVersion: parsed.data.expectedVersion,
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

  const nowIso = new Date().toISOString();
  const nextRevision = bracket.tournament.revision + 1;
  const nextPlayers =
    parsed.data.players !== undefined ? parsed.data.players : existing.players;
  const nextContactNote =
    parsed.data.contactNote !== undefined
      ? parsed.data.contactNote
      : existing.contactNote;

  const updatedTeam: AdminTeam = {
    ...existing,
    name: plan.value.team.name,
    players: nextPlayers,
    contactNote: nextContactNote,
    version: existing.version + 1,
    updatedAt: nowIso,
  };

  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE teams
         SET name = ?,
             players = ?,
             contact_note = ?,
             updated_at = ?,
             version = CASE WHEN version = ? THEN version + 1 ELSE NULL END
         WHERE tournament_id = ? AND id = ?`,
      ).bind(
        updatedTeam.name,
        updatedTeam.players,
        updatedTeam.contactNote,
        nowIso,
        parsed.data.expectedVersion,
        bracket.tournament.id,
        existing.id,
      ),
      buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
      buildAuditLogStatement(c.env.DB, {
        tournamentId: bracket.tournament.id,
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action: "TEAM_UPDATE",
        entityType: "team",
        entityId: existing.id,
        before: {
          name: existing.name,
          players: existing.players,
          contactNote: existing.contactNote,
        },
        after: {
          name: updatedTeam.name,
          players: updatedTeam.players,
          contactNote: updatedTeam.contactNote,
        },
        tournamentRevision: nextRevision,
        createdAt: nowIso,
      }),
    ]);
  } catch (err) {
    if (isVersionConflictConstraintError(err)) {
      return c.json(
        {
          error: "Team was modified by another admin. Refresh and try again.",
          code: "VERSION_CONFLICT",
        },
        409,
      );
    }
    if (isUniqueConstraintError(err)) {
      return c.json(
        {
          error: `A team named "${updatedTeam.name}" already exists.`,
          code: "DUPLICATE_TEAM_NAME",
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
      team: updatedTeam,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

teamRoutes.post("/swap", async (c) => {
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

  const parsed = swapSlotsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid slot swap payload",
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
  const plan = planSlotSwap(bracket.state, {
    slotA: parsed.data.slotA,
    slotB: parsed.data.slotB,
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

  const teamAtA =
    bracket.teams.find((t) => t.slotNumber === parsed.data.slotA) ?? null;
  const teamAtB =
    bracket.teams.find((t) => t.slotNumber === parsed.data.slotB) ?? null;
  const swappedById = new Map(plan.value.swappedTeams.map((t) => [t.id, t]));
  const matchById = new Map(bracket.matches.map((m) => [m.id, m]));
  const nextRevision = bracket.tournament.revision + 1;

  const statements: D1PreparedStatement[] = [];
  let deletedTeamForSwap: AdminTeam | null = null;

  if (teamAtA && teamAtB) {
    // Delete the BYE row if one of them is a BYE (a BYE is never referenced by R2),
    // otherwise delete teamAtB, move the other team, then re-insert the deleted row
    // with its original id/metadata at its new slot so UNIQUE(tournament_id, slot_number)
    // and CHECK(slot_number BETWEEN 1 AND 64) always hold even when all 64 slots are full.
    const toDelete = teamAtA.isBye ? teamAtA : teamAtB;
    const toMove = toDelete.id === teamAtA.id ? teamAtB : teamAtA;
    deletedTeamForSwap = toDelete;

    const movedTarget = swappedById.get(toMove.id)!;
    const reinsertedTarget = swappedById.get(toDelete.id)!;

    statements.push(
      c.env.DB.prepare(
        `UPDATE teams
         SET version = CASE WHEN version = ? THEN version ELSE NULL END
         WHERE tournament_id = ? AND id = ?`,
      ).bind(toDelete.version, bracket.tournament.id, toDelete.id),
      c.env.DB.prepare(
        `DELETE FROM teams WHERE tournament_id = ? AND id = ?`,
      ).bind(bracket.tournament.id, toDelete.id),
      c.env.DB.prepare(
        `UPDATE teams
         SET slot_number = ?,
             name = ?,
             updated_at = ?,
             version = CASE WHEN version = ? THEN version + 1 ELSE NULL END
         WHERE tournament_id = ? AND id = ?`,
      ).bind(
        movedTarget.slotNumber,
        movedTarget.name,
        nowIso,
        toMove.version,
        bracket.tournament.id,
        toMove.id,
      ),
      c.env.DB.prepare(
        `INSERT INTO teams (
           id, tournament_id, name, players, contact_note, slot_number,
           is_bye, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        toDelete.id,
        toDelete.tournamentId,
        reinsertedTarget.name,
        toDelete.players,
        toDelete.contactNote,
        reinsertedTarget.slotNumber,
        toDelete.isBye ? 1 : 0,
        toDelete.version + 1,
        toDelete.createdAt,
        nowIso,
      ),
    );
  } else {
    const onlyTeam = (teamAtA ?? teamAtB)!;
    const movedTarget = swappedById.get(onlyTeam.id)!;
    statements.push(
      c.env.DB.prepare(
        `UPDATE teams
         SET slot_number = ?,
             name = ?,
             updated_at = ?,
             version = CASE WHEN version = ? THEN version + 1 ELSE NULL END
         WHERE tournament_id = ? AND id = ?`,
      ).bind(
        movedTarget.slotNumber,
        movedTarget.name,
        nowIso,
        onlyTeam.version,
        bracket.tournament.id,
        onlyTeam.id,
      ),
    );
  }

  const updatedMatchIds = new Set<string>();
  for (const updatedMatch of plan.value.updatedMatches) {
    const original = matchById.get(updatedMatch.id)!;
    updatedMatchIds.add(updatedMatch.id);
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        updatedMatch,
        original.version,
        { preserveScoredBy: true },
      ),
    );
  }

  // Defensive re-assertion: if `DELETE FROM teams` nulled any R2 match reference to
  // `deletedTeamForSwap` that wasn't already in `updatedMatches`, restore it cleanly.
  if (deletedTeamForSwap) {
    const { matchId } = slotToRound1Match(deletedTeamForSwap.slotNumber);
    const r1 = matchById.get(matchId);
    if (r1?.nextMatchId && !updatedMatchIds.has(r1.nextMatchId)) {
      const r2 = matchById.get(r1.nextMatchId);
      if (
        r2 &&
        (r2.teamAId === deletedTeamForSwap.id ||
          r2.teamBId === deletedTeamForSwap.id)
      ) {
        statements.push(
          buildGuardedMatchUpdateStatement(
            c.env.DB,
            bracket.tournament.id,
            r2,
            r2.version,
            { preserveScoredBy: true },
          ),
        );
      }
    }
  }

  statements.push(
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "TEAM_SWAP",
      entityType: "team",
      entityId: `slots:${parsed.data.slotA}<->${parsed.data.slotB}`,
      before: {
        slotA: teamAtA ? { id: teamAtA.id, name: teamAtA.name } : null,
        slotB: teamAtB ? { id: teamAtB.id, name: teamAtB.name } : null,
      },
      after: {
        slotA: teamAtB ? { id: teamAtB.id, name: swappedById.get(teamAtB.id)?.name } : null,
        slotB: teamAtA ? { id: teamAtA.id, name: swappedById.get(teamAtA.id)?.name } : null,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    if (isVersionConflictConstraintError(err) || isUniqueConstraintError(err)) {
      return c.json(
        {
          error:
            "Slots were modified concurrently by another admin. Refresh and try again.",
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
      slotA: parsed.data.slotA,
      slotB: parsed.data.slotB,
      updatedMatches: plan.value.updatedMatches,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

teamRoutes.post("/bye", async (c) => {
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

  const parsed = toggleByeRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid BYE toggle payload",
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
  const byeTeamId = crypto.randomUUID();
  const plan = planByeToggle(bracket.state, {
    slotNumber: parsed.data.slotNumber,
    isBye: parsed.data.isBye,
    byeTeamId,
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
  const statements: D1PreparedStatement[] = [];

  if (plan.value.addedByeTeam) {
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO teams (
           id, tournament_id, name, players, contact_note, slot_number,
           is_bye, version, created_at, updated_at
         ) VALUES (?, ?, ?, NULL, NULL, ?, 1, 1, ?, ?)`,
      ).bind(
        plan.value.addedByeTeam.id,
        bracket.tournament.id,
        plan.value.addedByeTeam.name,
        plan.value.addedByeTeam.slotNumber,
        nowIso,
        nowIso,
      ),
    );
  } else if (plan.value.removedByeTeam) {
    statements.push(
      c.env.DB.prepare(
        `DELETE FROM teams WHERE tournament_id = ? AND id = ? AND is_bye = 1`,
      ).bind(bracket.tournament.id, plan.value.removedByeTeam.id),
    );
  }

  for (const updatedMatch of plan.value.updatedMatches) {
    const original = matchById.get(updatedMatch.id)!;
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        updatedMatch,
        original.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: parsed.data.isBye ? "TEAM_BYE_SET" : "TEAM_BYE_CLEAR",
      entityType: "team",
      entityId:
        plan.value.addedByeTeam?.id ??
        plan.value.removedByeTeam?.id ??
        `slot:${parsed.data.slotNumber}`,
      after: {
        slotNumber: parsed.data.slotNumber,
        isBye: parsed.data.isBye,
      },
      tournamentRevision: nextRevision,
      createdAt: nowIso,
    }),
  );

  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    if (isVersionConflictConstraintError(err) || isUniqueConstraintError(err)) {
      return c.json(
        {
          error:
            "Slot state changed concurrently by another admin. Refresh and try again.",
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
      slotNumber: parsed.data.slotNumber,
      isBye: parsed.data.isBye,
      byeTeam: plan.value.addedByeTeam,
      updatedMatches: plan.value.updatedMatches,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});

teamRoutes.delete("/:id", async (c) => {
  const auth = getAuth(c);
  const teamId = c.req.param("id");

  const bracket = await loadBracketContext(c.env.DB);
  if (!bracket) {
    return c.json(
      { error: "Tournament has not been initialized", code: "NOT_INITIALIZED" },
      404,
    );
  }

  const nowIso = new Date().toISOString();
  const plan = planTeamRemove(bracket.state, { teamId, nowIso });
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

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `DELETE FROM teams WHERE tournament_id = ? AND id = ?`,
    ).bind(bracket.tournament.id, teamId),
  ];

  for (const updatedMatch of plan.value.updatedMatches) {
    const original = matchById.get(updatedMatch.id)!;
    statements.push(
      buildGuardedMatchUpdateStatement(
        c.env.DB,
        bracket.tournament.id,
        updatedMatch,
        original.version,
        { preserveScoredBy: true },
      ),
    );
  }

  statements.push(
    buildIncrementRevisionStatement(c.env.DB, bracket.tournament.id, nowIso),
    buildAuditLogStatement(c.env.DB, {
      tournamentId: bracket.tournament.id,
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "TEAM_DELETE",
      entityType: "team",
      entityId: teamId,
      before: {
        id: plan.value.removedTeam.id,
        name: plan.value.removedTeam.name,
        slotNumber: plan.value.removedTeam.slotNumber,
        isBye: plan.value.removedTeam.isBye,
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
            "Match state changed concurrently by another admin. Refresh and try again.",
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
      removedTeamId: teamId,
      updatedMatches: plan.value.updatedMatches,
      revision: snapshot?.revision ?? nextRevision,
    },
    200,
  );
});
