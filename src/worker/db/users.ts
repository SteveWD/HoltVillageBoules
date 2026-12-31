import type {
  AdminUser,
  AuthUser,
  PublicPitch,
  UserRole,
} from "../../shared/types";

export interface UserRow {
  id: string;
  email: string;
  username: string | null;
  display_name: string;
  role: UserRole;
  password_hash: string;
  is_active: number;
  must_change_password: number;
  created_at: string;
  updated_at: string;
  pitch_id?: string | null;
  pitch_name?: string | null;
  pitch_tournament_id?: string | null;
}

export interface SessionWithUserRow {
  session_id: string;
  session_expires_at: string;
  session_last_seen_at: string;
  user_id: string;
  user_email: string;
  user_username: string | null;
  user_display_name: string;
  user_role: UserRole;
  user_is_active: number;
  user_must_change_password: number;
  pitch_id: string | null;
  pitch_name: string | null;
}

export interface ActiveSessionLookup {
  sessionId: string;
  expiresAt: string;
  lastSeenAt: string;
  user: AuthUser;
}

export interface LoginRateLimitResult {
  allowed: boolean;
  attempts: number;
  retryAfterSeconds: number;
}

export const LOGIN_MAX_FAILED_ATTEMPTS = 10;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

const USER_WITH_PITCH_SELECT = `SELECT
  u.id,
  u.email,
  u.username,
  u.display_name,
  u.role,
  u.password_hash,
  u.is_active,
  u.must_change_password,
  u.created_at,
  u.updated_at,
  p.id AS pitch_id,
  p.name AS pitch_name,
  p.tournament_id AS pitch_tournament_id
FROM users u
LEFT JOIN pitches p
  ON p.referee_user_id = u.id
 AND p.tournament_id = (SELECT id FROM tournaments ORDER BY created_at DESC LIMIT 1)`;

function extractAssignedPitch(
  pitchId: string | null | undefined,
  pitchName: string | null | undefined,
): PublicPitch | null {
  return pitchId && pitchName ? { id: pitchId, name: pitchName } : null;
}

function resolveUsername(username: string | null, email: string): string {
  if (username && username.trim().length > 0) {
    return username;
  }
  const atIndex = email.indexOf("@");
  return atIndex > 0 ? email.slice(0, atIndex).toLowerCase() : email.toLowerCase();
}

export function toAdminUser(row: UserRow): AdminUser {
  return {
    id: row.id,
    email: row.email,
    username: resolveUsername(row.username, row.email),
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active === 1,
    mustChangePassword: row.must_change_password === 1,
    assignedPitch: extractAssignedPitch(row.pitch_id, row.pitch_name),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    username: resolveUsername(row.username, row.email),
    displayName: row.display_name,
    role: row.role,
    mustChangePassword: row.must_change_password === 1,
    assignedPitch: extractAssignedPitch(row.pitch_id, row.pitch_name),
  };
}

export async function findUserByEmail(
  db: D1Database,
  email: string,
): Promise<UserRow | null> {
  return db
    .prepare(
      `${USER_WITH_PITCH_SELECT}
       WHERE u.email = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .bind(email.trim().toLowerCase())
    .first<UserRow>();
}

export async function findUserByUsername(
  db: D1Database,
  username: string,
): Promise<UserRow | null> {
  return db
    .prepare(
      `${USER_WITH_PITCH_SELECT}
       WHERE u.username = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .bind(username.trim().toLowerCase())
    .first<UserRow>();
}

export async function findUserByIdentifier(
  db: D1Database,
  identifier: string,
): Promise<UserRow | null> {
  const normalized = identifier.trim().toLowerCase();
  return db
    .prepare(
      `${USER_WITH_PITCH_SELECT}
       WHERE u.email = ? COLLATE NOCASE OR u.username = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .bind(normalized, normalized)
    .first<UserRow>();
}

export async function findUserById(
  db: D1Database,
  id: string,
): Promise<UserRow | null> {
  return db
    .prepare(
      `${USER_WITH_PITCH_SELECT}
       WHERE u.id = ?
       LIMIT 1`,
    )
    .bind(id)
    .first<UserRow>();
}

export async function listUsers(db: D1Database): Promise<AdminUser[]> {
  const result = await db
    .prepare(
      `${USER_WITH_PITCH_SELECT}
       ORDER BY u.created_at ASC, u.email ASC`,
    )
    .all<UserRow>();
  return (result.results ?? []).map(toAdminUser);
}

export async function countActiveSuperAdmins(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM users
       WHERE role = 'super_admin' AND is_active = 1`,
    )
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export function buildCreateUserStatement(
  db: D1Database,
  params: {
    id: string;
    email: string;
    username: string;
    displayName: string;
    role: UserRole;
    passwordHash: string;
    mustChangePassword: boolean;
    nowIso: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO users (
        id, email, username, display_name, role, password_hash, is_active, must_change_password, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .bind(
      params.id,
      params.email.trim().toLowerCase(),
      params.username.trim().toLowerCase(),
      params.displayName.trim(),
      params.role,
      params.passwordHash,
      params.mustChangePassword ? 1 : 0,
      params.nowIso,
      params.nowIso,
    );
}

export function buildClearRefereePitchesStatement(
  db: D1Database,
  userId: string,
  nowIso = new Date().toISOString(),
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE pitches
       SET referee_user_id = NULL,
           version = version + 1,
           updated_at = ?
       WHERE referee_user_id = ?`,
    )
    .bind(nowIso, userId);
}

export function buildCreateSessionStatement(
  db: D1Database,
  params: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: string;
    nowIso: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.id,
      params.userId,
      params.tokenHash,
      params.expiresAt,
      params.nowIso,
      params.nowIso,
    );
}

export async function findActiveSessionByTokenHash(
  db: D1Database,
  tokenHash: string,
  nowMs = Date.now(),
): Promise<ActiveSessionLookup | null> {
  const row = await db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.expires_at AS session_expires_at,
         s.last_seen_at AS session_last_seen_at,
         u.id AS user_id,
         u.email AS user_email,
         u.username AS user_username,
         u.display_name AS user_display_name,
         u.role AS user_role,
         u.is_active AS user_is_active,
         u.must_change_password AS user_must_change_password,
         p.id AS pitch_id,
         p.name AS pitch_name
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       LEFT JOIN pitches p
         ON p.referee_user_id = u.id
        AND p.tournament_id = (SELECT id FROM tournaments ORDER BY created_at DESC LIMIT 1)
       WHERE s.token_hash = ?
       LIMIT 1`,
    )
    .bind(tokenHash)
    .first<SessionWithUserRow>();

  if (!row) {
    return null;
  }

  const expiresAtMs = Date.parse(row.session_expires_at);
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= nowMs ||
    row.user_is_active !== 1
  ) {
    return null;
  }

  return {
    sessionId: row.session_id,
    expiresAt: row.session_expires_at,
    lastSeenAt: row.session_last_seen_at,
    user: {
      id: row.user_id,
      email: row.user_email,
      username: resolveUsername(row.user_username, row.user_email),
      displayName: row.user_display_name,
      role: row.user_role,
      mustChangePassword: row.user_must_change_password === 1,
      assignedPitch: extractAssignedPitch(row.pitch_id, row.pitch_name),
    },
  };
}

export async function touchSession(
  db: D1Database,
  sessionId: string,
  expiresAt: string,
  lastSeenAt: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE sessions
       SET expires_at = ?, last_seen_at = ?
       WHERE id = ?`,
    )
    .bind(expiresAt, lastSeenAt, sessionId)
    .run();
}

export async function deleteSessionById(
  db: D1Database,
  sessionId: string,
): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
}

export function buildDeleteUserSessionsStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId);
}

export function buildDeleteOtherUserSessionsStatement(
  db: D1Database,
  userId: string,
  keepSessionId: string,
): D1PreparedStatement {
  return db
    .prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?")
    .bind(userId, keepSessionId);
}

export async function checkLoginRateLimit(
  db: D1Database,
  rateKey: string,
  nowMs = Date.now(),
): Promise<LoginRateLimitResult> {
  const row = await db
    .prepare(
      `SELECT attempts, window_started_at
       FROM login_attempts
       WHERE rate_key = ?
       LIMIT 1`,
    )
    .bind(rateKey)
    .first<{ attempts: number; window_started_at: string }>();

  if (!row) {
    return { allowed: true, attempts: 0, retryAfterSeconds: 0 };
  }

  const windowStartMs = Date.parse(row.window_started_at);
  if (
    !Number.isFinite(windowStartMs) ||
    nowMs - windowStartMs >= LOGIN_RATE_LIMIT_WINDOW_MS
  ) {
    return { allowed: true, attempts: 0, retryAfterSeconds: 0 };
  }

  if (row.attempts >= LOGIN_MAX_FAILED_ATTEMPTS) {
    const windowEndMs = windowStartMs + LOGIN_RATE_LIMIT_WINDOW_MS;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowEndMs - nowMs) / 1000),
    );
    return {
      allowed: false,
      attempts: row.attempts,
      retryAfterSeconds,
    };
  }

  return {
    allowed: true,
    attempts: row.attempts,
    retryAfterSeconds: 0,
  };
}

export async function recordFailedLoginAttempt(
  db: D1Database,
  rateKey: string,
  nowMs = Date.now(),
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - LOGIN_RATE_LIMIT_WINDOW_MS).toISOString();

  await db
    .prepare(
      `INSERT INTO login_attempts (rate_key, attempts, window_started_at, updated_at)
       VALUES (?, 1, ?, ?)
       ON CONFLICT(rate_key) DO UPDATE SET
         attempts = CASE
           WHEN login_attempts.window_started_at <= ? THEN 1
           ELSE login_attempts.attempts + 1
         END,
         window_started_at = CASE
           WHEN login_attempts.window_started_at <= ? THEN excluded.window_started_at
           ELSE login_attempts.window_started_at
         END,
         updated_at = excluded.updated_at`,
    )
    .bind(rateKey, nowIso, nowIso, cutoffIso, cutoffIso)
    .run();
}

export async function clearLoginRateLimit(
  db: D1Database,
  rateKey: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM login_attempts WHERE rate_key = ?")
    .bind(rateKey)
    .run();
}
