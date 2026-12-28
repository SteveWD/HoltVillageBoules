import type { Context } from "hono";
import type { BracketState } from "../../shared/bracket";
import type { AuditLogQuery } from "../../shared/schemas";
import type {
  AdminMatch,
  AdminTeam,
  AuditEntityType,
  AuditLogEntry,
  MatchSlot,
  MatchStatus,
  PublicMatch,
  PublicSnapshot,
  PublicTeam,
  PublicTournament,
  RoundNumber,
  TournamentBackup,
  TournamentRecord,
  TournamentStatus,
  UserRole,
} from "../../shared/types";
import type { AppEnv } from "../auth/middleware";

interface TournamentRow {
  id: string;
  name: string;
  status: TournamentStatus;
  revision: number;
  registration_locked: number;
  created_at: string;
  updated_at: string;
}

interface PublicTeamRow {
  id: string;
  name: string;
  players: string | null;
  slot_number: number;
  is_bye: number;
}

interface AdminTeamRow extends PublicTeamRow {
  tournament_id: string;
  contact_note: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface PublicMatchRow {
  id: string;
  round: RoundNumber;
  position: number;
  match_number: number;
  next_match_id: string | null;
  next_match_slot: MatchSlot | null;
  team_a_id: string | null;
  team_b_id: string | null;
  score_a: number | null;
  score_b: number | null;
  winner_team_id: string | null;
  status: MatchStatus;
  version: number;
  scored_at: string | null;
  updated_at: string;
}

interface AdminMatchRow extends PublicMatchRow {
  tournament_id: string;
  scored_by_user_id: string | null;
}

interface AuditLogRow {
  id: number;
  tournament_id: string | null;
  user_id: string | null;
  user_email: string;
  user_role: UserRole;
  action: string;
  entity_type: AuditEntityType;
  entity_id: string;
  before_json: string | null;
  after_json: string | null;
  tournament_revision: number | null;
  created_at: string;
}

export interface IdempotencyRecord {
  statusCode: number;
  responseJson: string;
}

export interface LoadedBracketContext {
  tournament: TournamentRecord;
  teams: AdminTeam[];
  matches: AdminMatch[];
  state: BracketState;
}

export function toPublicTournament(row: TournamentRow): PublicTournament {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    revision: row.revision,
    registrationLocked: row.registration_locked === 1,
    updatedAt: row.updated_at,
  };
}

export function toTournamentRecord(row: TournamentRow): TournamentRecord {
  return {
    ...toPublicTournament(row),
    createdAt: row.created_at,
  };
}

export function toPublicTeam(row: PublicTeamRow): PublicTeam {
  return {
    id: row.id,
    name: row.name,
    players: row.players,
    slotNumber: row.slot_number,
    isBye: row.is_bye === 1,
  };
}

export function toAdminTeam(row: AdminTeamRow): AdminTeam {
  return {
    ...toPublicTeam(row),
    tournamentId: row.tournament_id,
    contactNote: row.contact_note,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toPublicMatch(row: PublicMatchRow): PublicMatch {
  return {
    id: row.id,
    round: row.round,
    position: row.position,
    matchNumber: row.match_number,
    nextMatchId: row.next_match_id,
    nextMatchSlot: row.next_match_slot,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    scoreA: row.score_a,
    scoreB: row.score_b,
    winnerTeamId: row.winner_team_id,
    status: row.status,
    version: row.version,
    scoredAt: row.scored_at,
    updatedAt: row.updated_at,
  };
}

export function toAdminMatch(row: AdminMatchRow): AdminMatch {
  return {
    ...toPublicMatch(row),
    tournamentId: row.tournament_id,
    scoredByUserId: row.scored_by_user_id,
  };
}

export function toAuditLogEntry(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    tournamentId: row.tournament_id,
    userId: row.user_id,
    userEmail: row.user_email,
    userRole: row.user_role,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    beforeJson: row.before_json,
    afterJson: row.after_json,
    tournamentRevision: row.tournament_revision,
    createdAt: row.created_at,
  };
}

export async function getActiveTournament(
  db: D1Database,
): Promise<TournamentRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, name, status, revision, registration_locked, created_at, updated_at
       FROM tournaments
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .first<TournamentRow>();
  return row ? toTournamentRecord(row) : null;
}

/**
 * Builds the canonical public snapshot directly from D1.
 * Privacy invariant: explicitly selects ONLY public team & match columns
 * (`contact_note` and `scored_by_user_id` are never selected).
 */
export async function buildPublicSnapshotFromD1(
  db: D1Database,
): Promise<PublicSnapshot | null> {
  const [tRes, teamsRes, matchesRes] = await db.batch([
    db.prepare(
      `SELECT id, name, status, revision, registration_locked, created_at, updated_at
       FROM tournaments
       ORDER BY created_at ASC
       LIMIT 1`,
    ),
    db.prepare(
      `SELECT id, name, players, slot_number, is_bye
       FROM teams
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY slot_number ASC`,
    ),
    db.prepare(
      `SELECT
         id, round, position, match_number, next_match_id, next_match_slot,
         team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, scored_at, updated_at
       FROM matches
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY match_number ASC`,
    ),
  ]);

  const tournamentRows = (tRes.results ?? []) as TournamentRow[];
  if (tournamentRows.length === 0) {
    return null;
  }

  const tournament = toPublicTournament(tournamentRows[0]);
  const teams = ((teamsRes.results ?? []) as PublicTeamRow[]).map(toPublicTeam);
  const matches = ((matchesRes.results ?? []) as PublicMatchRow[]).map(
    toPublicMatch,
  );

  return {
    tournament,
    teams,
    matches,
    revision: tournament.revision,
    updatedAt: tournament.updatedAt,
  };
}

export async function loadBracketContext(
  db: D1Database,
): Promise<LoadedBracketContext | null> {
  const [tRes, teamsRes, matchesRes] = await db.batch([
    db.prepare(
      `SELECT id, name, status, revision, registration_locked, created_at, updated_at
       FROM tournaments
       ORDER BY created_at ASC
       LIMIT 1`,
    ),
    db.prepare(
      `SELECT
         id, tournament_id, name, players, contact_note, slot_number,
         is_bye, version, created_at, updated_at
       FROM teams
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY slot_number ASC`,
    ),
    db.prepare(
      `SELECT
         id, tournament_id, round, position, match_number, next_match_id, next_match_slot,
         team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, scored_by_user_id, scored_at, updated_at
       FROM matches
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY match_number ASC`,
    ),
  ]);

  const tournamentRows = (tRes.results ?? []) as TournamentRow[];
  if (tournamentRows.length === 0) {
    return null;
  }

  const tournament = toTournamentRecord(tournamentRows[0]);
  const teams = ((teamsRes.results ?? []) as AdminTeamRow[]).map(toAdminTeam);
  const matches = ((matchesRes.results ?? []) as AdminMatchRow[]).map(
    toAdminMatch,
  );

  const state: BracketState = {
    tournamentStatus: tournament.status,
    registrationLocked: tournament.registrationLocked,
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      slotNumber: t.slotNumber,
      isBye: t.isBye,
      version: t.version,
    })),
    matches,
  };

  return { tournament, teams, matches, state };
}

export async function findPublicMatchById(
  db: D1Database,
  tournamentId: string,
  matchId: string,
): Promise<PublicMatch | null> {
  const row = await db
    .prepare(
      `SELECT
         id, round, position, match_number, next_match_id, next_match_slot,
         team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, scored_at, updated_at
       FROM matches
       WHERE tournament_id = ? AND id = ?
       LIMIT 1`,
    )
    .bind(tournamentId, matchId)
    .first<PublicMatchRow>();
  return row ? toPublicMatch(row) : null;
}

/**
 * Updates a match inside a D1 batch while enforcing optimistic locking via a
 * NOT NULL constraint check on `matches.version`. If another writer modified
 * the row concurrently, `CASE WHEN version = ? THEN version + 1 ELSE NULL END`
 * raises a NOT NULL constraint error and rolls back the entire D1 batch!
 */
export function buildGuardedMatchUpdateStatement(
  db: D1Database,
  tournamentId: string,
  updatedMatch: PublicMatch,
  expectedVersion: number,
  options?: { scoredByUserId?: string | null; preserveScoredBy?: boolean },
): D1PreparedStatement {
  if (options?.preserveScoredBy) {
    return db
      .prepare(
        `UPDATE matches
         SET team_a_id = ?,
             team_b_id = ?,
             score_a = ?,
             score_b = ?,
             winner_team_id = ?,
             status = ?,
             scored_at = ?,
             updated_at = ?,
             version = CASE WHEN version = ? THEN version + 1 ELSE NULL END
         WHERE tournament_id = ? AND id = ?`,
      )
      .bind(
        updatedMatch.teamAId,
        updatedMatch.teamBId,
        updatedMatch.scoreA,
        updatedMatch.scoreB,
        updatedMatch.winnerTeamId,
        updatedMatch.status,
        updatedMatch.scoredAt,
        updatedMatch.updatedAt,
        expectedVersion,
        tournamentId,
        updatedMatch.id,
      );
  }

  return db
    .prepare(
      `UPDATE matches
       SET team_a_id = ?,
           team_b_id = ?,
           score_a = ?,
           score_b = ?,
           winner_team_id = ?,
           status = ?,
           scored_by_user_id = ?,
           scored_at = ?,
           updated_at = ?,
           version = CASE WHEN version = ? THEN version + 1 ELSE NULL END
       WHERE tournament_id = ? AND id = ?`,
    )
    .bind(
      updatedMatch.teamAId,
      updatedMatch.teamBId,
      updatedMatch.scoreA,
      updatedMatch.scoreB,
      updatedMatch.winnerTeamId,
      updatedMatch.status,
      options?.scoredByUserId ?? null,
      updatedMatch.scoredAt,
      updatedMatch.updatedAt,
      expectedVersion,
      tournamentId,
      updatedMatch.id,
    );
}

export function buildIncrementRevisionStatement(
  db: D1Database,
  tournamentId: string,
  nowIso: string,
  nextStatus?: TournamentStatus,
): D1PreparedStatement {
  if (nextStatus !== undefined) {
    return db
      .prepare(
        `UPDATE tournaments
         SET revision = revision + 1, status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(nextStatus, nowIso, tournamentId);
  }
  return db
    .prepare(
      `UPDATE tournaments
       SET revision = revision + 1, updated_at = ?
       WHERE id = ?`,
    )
    .bind(nowIso, tournamentId);
}

export async function findIdempotencyRecord(
  db: D1Database,
  key: string,
  userId: string,
  endpoint: string,
): Promise<IdempotencyRecord | null> {
  const row = await db
    .prepare(
      `SELECT status_code, response_json
       FROM idempotency_keys
       WHERE key = ? AND user_id = ? AND endpoint = ?
       LIMIT 1`,
    )
    .bind(key, userId, endpoint)
    .first<{ status_code: number; response_json: string }>();
  if (!row) {
    return null;
  }
  return {
    statusCode: row.status_code,
    responseJson: row.response_json,
  };
}

export function buildInsertIdempotencyStatement(
  db: D1Database,
  params: {
    key: string;
    userId: string;
    endpoint: string;
    statusCode: number;
    responseJson: string;
    createdAt: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO idempotency_keys (key, user_id, endpoint, status_code, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.key,
      params.userId,
      params.endpoint,
      params.statusCode,
      params.responseJson,
      params.createdAt,
    );
}

export async function queryAuditLogs(
  db: D1Database,
  query: AuditLogQuery,
): Promise<{ logs: AuditLogEntry[]; nextBeforeId: number | null }> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (query.beforeId !== undefined) {
    clauses.push("id < ?");
    params.push(query.beforeId);
  }
  if (query.action !== undefined) {
    clauses.push("action = ?");
    params.push(query.action);
  }
  if (query.entityType !== undefined) {
    clauses.push("entity_type = ?");
    params.push(query.entityType);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const fetchLimit = query.limit + 1;
  params.push(fetchLimit);

  const res = await db
    .prepare(
      `SELECT
         id, tournament_id, user_id, user_email, user_role, action,
         entity_type, entity_id, before_json, after_json, tournament_revision, created_at
       FROM audit_logs
       ${whereSql}
       ORDER BY id DESC
       LIMIT ?`,
    )
    .bind(...params)
    .all<AuditLogRow>();

  const rows = res.results ?? [];
  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const logs = pageRows.map(toAuditLogEntry);
  const nextBeforeId =
    hasMore && logs.length > 0 ? logs[logs.length - 1].id : null;

  return { logs, nextBeforeId };
}

export async function buildTournamentBackupFromD1(
  db: D1Database,
): Promise<TournamentBackup | null> {
  const ctx = await loadBracketContext(db);
  if (!ctx) {
    return null;
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    revision: ctx.tournament.revision,
    tournament: ctx.tournament,
    teams: ctx.teams,
    matches: ctx.matches,
  };
}

export function isVersionConflictConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("NOT NULL constraint failed: matches.version") ||
    msg.includes("NOT NULL constraint failed: teams.version")
  );
}

export function isIdempotencyConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed: idempotency_keys.key");
}

export function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.toLowerCase().includes("unique constraint failed");
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export function getExecutionContextSafe(
  c: Context<AppEnv>,
): WaitUntilContext | null {
  try {
    return c.executionCtx;
  } catch {
    return null;
  }
}
