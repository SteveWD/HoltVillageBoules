import type {
  AuditAction,
  AuditEntityType,
  UserRole,
} from "../../shared/types";

export interface AuditLogInput {
  tournamentId?: string | null;
  userId: string | null;
  userEmail: string;
  userRole: UserRole;
  action: AuditAction | string;
  entityType: AuditEntityType;
  entityId: string;
  before?: unknown;
  after?: unknown;
  tournamentRevision?: number | null;
  createdAt?: string;
}

function serializeJson(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return JSON.stringify(value);
}

export function buildAuditLogStatement(
  db: D1Database,
  input: AuditLogInput,
): D1PreparedStatement {
  const createdAt = input.createdAt ?? new Date().toISOString();
  return db
    .prepare(
      `INSERT INTO audit_logs (
        tournament_id,
        user_id,
        user_email,
        user_role,
        action,
        entity_type,
        entity_id,
        before_json,
        after_json,
        tournament_revision,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.tournamentId ?? null,
      input.userId,
      input.userEmail,
      input.userRole,
      input.action,
      input.entityType,
      input.entityId,
      serializeJson(input.before),
      serializeJson(input.after),
      input.tournamentRevision ?? null,
      createdAt,
    );
}

export async function insertAuditLog(
  db: D1Database,
  input: AuditLogInput,
): Promise<void> {
  await buildAuditLogStatement(db, input).run();
}
