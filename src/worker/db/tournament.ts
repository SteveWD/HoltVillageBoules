import type { Context } from "hono";
import type { BracketState } from "../../shared/bracket";
import type { AuditLogQuery } from "../../shared/schemas";
import type {
  AdminMatch,
  AdminPitch,
  AdminTeam,
  AuditEntityType,
  AuditLogEntry,
  MatchSlot,
  MatchStatus,
  PublicMatch,
  PublicPitch,
  PublicSnapshot,
  PublicTeam,
  PublicTournament,
  RoundNumber,
  TournamentBackupV2,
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

interface PublicPitchRow {
  id: string;
  name: string;
}

interface AdminPitchRow extends PublicPitchRow {
  tournament_id: string;
  referee_user_id: string | null;
  referee_display_name?: string | null;
  referee_username?: string | null;
  assigned_match_count?: number;
  version: number;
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
  pitch_id: string | null;
  team_a_id: string | null;
  team_b_id: string | null;
  score_a: number | null;
  score_b: number | null;
  winner_team_id: string | null;
  status: MatchStatus;
  version: number;
  started_at: string | null;
  paused_at: string | null;
  scored_at: string | null;
  updated_at: string;
}

interface AdminMatchRow extends PublicMatchRow {
  tournament_id: string;
  started_by_user_id: string | null;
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
  pitches: AdminPitch[];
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

export function toPublicPitch(row: PublicPitchRow): PublicPitch {
  return {
    id: row.id,
    name: row.name,
  };
}

export function toAdminPitch(row: AdminPitchRow): AdminPitch {
  const base: AdminPitch = {
    id: row.id,
    tournamentId: row.tournament_id,
    name: row.name,
    refereeUserId: row.referee_user_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.referee_display_name !== undefined) {
    base.refereeDisplayName = row.referee_display_name;
  }
  if (row.referee_username !== undefined) {
    base.refereeUsername = row.referee_username;
  }
  if (row.assigned_match_count !== undefined) {
    base.assignedMatchCount = Number(row.assigned_match_count);
  }
  return base;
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
    pitchId: row.pitch_id ?? null,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    scoreA: row.score_a,
    scoreB: row.score_b,
    winnerTeamId: row.winner_team_id,
    status: row.status,
    version: row.version,
    startedAt: row.started_at ?? null,
    pausedAt: row.paused_at ?? null,
    scoredAt: row.scored_at,
    updatedAt: row.updated_at,
  };
}

export function toAdminMatch(row: AdminMatchRow): AdminMatch {
  return {
    ...toPublicMatch(row),
    tournamentId: row.tournament_id,
    startedByUserId: row.started_by_user_id ?? null,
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

export async function listAdminPitches(
  db: D1Database,
  tournamentId: string,
): Promise<AdminPitch[]> {
  const res = await db
    .prepare(
      `SELECT
         p.id,
         p.tournament_id,
         p.name,
         p.referee_user_id,
         u.display_name AS referee_display_name,
         u.username AS referee_username,
         (
           SELECT COUNT(*)
           FROM matches m
           WHERE m.tournament_id = p.tournament_id AND m.pitch_id = p.id
         ) AS assigned_match_count,
         p.version,
         p.created_at,
         p.updated_at
       FROM pitches p
       LEFT JOIN users u ON u.id = p.referee_user_id
       WHERE p.tournament_id = ?
       ORDER BY p.name COLLATE NOCASE ASC`,
    )
    .bind(tournamentId)
    .all<AdminPitchRow>();
  return (res.results ?? []).map(toAdminPitch);
}

export async function findAdminPitchById(
  db: D1Database,
  tournamentId: string,
  pitchId: string,
): Promise<AdminPitch | null> {
  const row = await db
    .prepare(
      `SELECT
         p.id,
         p.tournament_id,
         p.name,
         p.referee_user_id,
         u.display_name AS referee_display_name,
         u.username AS referee_username,
         (
           SELECT COUNT(*)
           FROM matches m
           WHERE m.tournament_id = p.tournament_id AND m.pitch_id = p.id
         ) AS assigned_match_count,
         p.version,
         p.created_at,
         p.updated_at
       FROM pitches p
       LEFT JOIN users u ON u.id = p.referee_user_id
       WHERE p.tournament_id = ? AND p.id = ?
       LIMIT 1`,
    )
    .bind(tournamentId, pitchId)
    .first<AdminPitchRow>();
  return row ? toAdminPitch(row) : null;
}

/**
 * Builds the canonical public snapshot directly from D1.
 * Privacy invariant: explicitly selects ONLY public pitch, team & match columns
 * (`referee_user_id`, `contact_note`, `started_by_user_id`, and `scored_by_user_id`
 * are NEVER selected).
 */
export async function buildPublicSnapshotFromD1(
  db: D1Database,
): Promise<PublicSnapshot | null> {
  const [tRes, pitchesRes, teamsRes, matchesRes] = await db.batch([
    db.prepare(
      `SELECT id, name, status, revision, registration_locked, created_at, updated_at
       FROM tournaments
       ORDER BY created_at ASC
       LIMIT 1`,
    ),
    db.prepare(
      `SELECT id, name
       FROM pitches
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY name COLLATE NOCASE ASC`,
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
         pitch_id, team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, started_at, paused_at, scored_at, updated_at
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
  const pitches = ((pitchesRes.results ?? []) as PublicPitchRow[]).map(
    toPublicPitch,
  );
  const teams = ((teamsRes.results ?? []) as PublicTeamRow[]).map(toPublicTeam);
  const matches = ((matchesRes.results ?? []) as PublicMatchRow[]).map(
    toPublicMatch,
  );

  return {
    tournament,
    pitches,
    teams,
    matches,
    revision: tournament.revision,
    updatedAt: tournament.updatedAt,
  };
}

export async function loadBracketContext(
  db: D1Database,
): Promise<LoadedBracketContext | null> {
  const [tRes, pitchesRes, teamsRes, matchesRes] = await db.batch([
    db.prepare(
      `SELECT id, name, status, revision, registration_locked, created_at, updated_at
       FROM tournaments
       ORDER BY created_at ASC
       LIMIT 1`,
    ),
    db.prepare(
      `SELECT
         id, tournament_id, name, referee_user_id, version, created_at, updated_at
       FROM pitches
       WHERE tournament_id = (SELECT id FROM tournaments ORDER BY created_at ASC LIMIT 1)
       ORDER BY name COLLATE NOCASE ASC`,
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
         pitch_id, team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, started_by_user_id, started_at, paused_at,
         scored_by_user_id, scored_at, updated_at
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
  const pitches = ((pitchesRes.results ?? []) as AdminPitchRow[]).map(
    toAdminPitch,
  );
  const teams = ((teamsRes.results ?? []) as AdminTeamRow[]).map(toAdminTeam);
  const matches = ((matchesRes.results ?? []) as AdminMatchRow[]).map(
    toAdminMatch,
  );

  const state: BracketState = {
    tournamentStatus: tournament.status,
    registrationLocked: tournament.registrationLocked,
    pitches: pitches.map((p) => ({
      id: p.id,
      name: p.name,
      refereeUserId: p.refereeUserId,
    })),
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      slotNumber: t.slotNumber,
      isBye: t.isBye,
      version: t.version,
    })),
    matches,
  };

  return { tournament, pitches, teams, matches, state };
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
         pitch_id, team_a_id, team_b_id, score_a, score_b, winner_team_id,
         status, version, started_at, paused_at, scored_at, updated_at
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
  options?: {
    scoredByUserId?: string | null;
    preserveScoredBy?: boolean;
    startedByUserId?: string | null;
  },
): D1PreparedStatement {
  const setClauses = [
    "pitch_id = ?",
    "team_a_id = ?",
    "team_b_id = ?",
    "score_a = ?",
    "score_b = ?",
    "winner_team_id = ?",
    "status = ?",
    "started_at = ?",
    "paused_at = ?",
    "scored_at = ?",
    "updated_at = ?",
  ];
  const values: unknown[] = [
    updatedMatch.pitchId ?? null,
    updatedMatch.teamAId,
    updatedMatch.teamBId,
    updatedMatch.scoreA,
    updatedMatch.scoreB,
    updatedMatch.winnerTeamId,
    updatedMatch.status,
    updatedMatch.startedAt ?? null,
    updatedMatch.pausedAt ?? null,
    updatedMatch.scoredAt,
    updatedMatch.updatedAt,
  ];

  if (options && "startedByUserId" in options) {
    setClauses.push("started_by_user_id = ?");
    values.push(options.startedByUserId ?? null);
  }

  if (!options?.preserveScoredBy) {
    setClauses.push("scored_by_user_id = ?");
    values.push(options?.scoredByUserId ?? null);
  }

  setClauses.push(
    "version = CASE WHEN version = ? THEN version + 1 ELSE NULL END",
  );
  values.push(expectedVersion, tournamentId, updatedMatch.id);

  return db
    .prepare(
      `UPDATE matches
       SET ${setClauses.join(", ")}
       WHERE tournament_id = ? AND id = ?`,
    )
    .bind(...values);
}

export function buildGuardedPitchUpdateStatement(
  db: D1Database,
  tournamentId: string,
  pitchId: string,
  expectedVersion: number,
  fields: {
    name?: string;
    refereeUserId?: string | null;
    nowIso: string;
  },
): D1PreparedStatement {
  const setClauses: string[] = [];
  const values: unknown[] = [];

  if (fields.name !== undefined) {
    setClauses.push("name = ?");
    values.push(fields.name);
  }
  if ("refereeUserId" in fields) {
    setClauses.push("referee_user_id = ?");
    values.push(fields.refereeUserId ?? null);
  }

  setClauses.push(
    "updated_at = ?",
    "version = CASE WHEN version = ? THEN version + 1 ELSE NULL END",
  );
  values.push(fields.nowIso, expectedVersion, tournamentId, pitchId);

  return db
    .prepare(
      `UPDATE pitches
       SET ${setClauses.join(", ")}
       WHERE tournament_id = ? AND id = ?`,
    )
    .bind(...values);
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
): Promise<TournamentBackupV2 | null> {
  const ctx = await loadBracketContext(db);
  if (!ctx) {
    return null;
  }
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    revision: ctx.tournament.revision,
    tournament: ctx.tournament,
    pitches: ctx.pitches,
    teams: ctx.teams,
    matches: ctx.matches,
  };
}

export function isVersionConflictConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("NOT NULL constraint failed: matches.version") ||
    msg.includes("NOT NULL constraint failed: teams.version") ||
    msg.includes("NOT NULL constraint failed: pitches.version")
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

export function isActivePitchConstraintError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("idx_matches_one_active_per_pitch") ||
    (msg.includes("unique constraint failed") &&
      msg.includes("matches.pitch_id"))
  );
}

export function isActiveRefereeConstraintError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("idx_matches_one_active_per_referee") ||
    (msg.includes("unique constraint failed") &&
      msg.includes("matches.started_by_user_id"))
  );
}

export function isPitchRefereeUniqueConstraintError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("idx_pitches_referee_unique") ||
    (msg.includes("unique constraint failed") &&
      msg.includes("pitches.referee_user_id"))
  );
}

export function isPitchNameUniqueConstraintError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("unique constraint failed") && msg.includes("pitches.name")
  );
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
