export type TournamentStatus = "registration" | "in_progress" | "completed";

export type MatchStatus = "pending" | "ready" | "completed" | "bye";

export type MatchSlot = "A" | "B";

export type RoundNumber = 1 | 2 | 3 | 4 | 5 | 6;

export type UserRole = "super_admin" | "team_admin" | "score_admin";

export type AuditEntityType = "team" | "match" | "user" | "tournament";

export type AuditAction =
  | "TEAM_CREATE"
  | "TEAM_UPDATE"
  | "TEAM_SWAP"
  | "TEAM_DELETE"
  | "TEAM_BYE_SET"
  | "TEAM_BYE_CLEAR"
  | "SCORE_SET"
  | "SCORE_UPDATE"
  | "SCORE_UNDO"
  | "CASCADE_RESET"
  | "USER_CREATE"
  | "USER_UPDATE"
  | "USER_DISABLE"
  | "USER_ENABLE"
  | "USER_PASSWORD_RESET"
  | "USER_PASSWORD_CHANGE"
  | "TOURNAMENT_UPDATE"
  | "TOURNAMENT_RESTORE";

export interface PublicTournament {
  id: string;
  name: string;
  status: TournamentStatus;
  revision: number;
  registrationLocked: boolean;
  updatedAt: string;
}

export interface TournamentRecord extends PublicTournament {
  createdAt: string;
}

/**
 * Public team representation.
 * Privacy invariant: NEVER include admin-only fields such as `contactNote`.
 */
export interface PublicTeam {
  id: string;
  name: string;
  players: string | null;
  slotNumber: number;
  isBye: boolean;
}

export interface AdminTeam extends PublicTeam {
  tournamentId: string;
  contactNote: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface MatchSkeleton {
  id: string;
  round: RoundNumber;
  position: number;
  matchNumber: number;
  nextMatchId: string | null;
  nextMatchSlot: MatchSlot | null;
}

export interface PublicMatch extends MatchSkeleton {
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  winnerTeamId: string | null;
  status: MatchStatus;
  version: number;
  scoredAt: string | null;
  updatedAt: string;
}

export interface AdminMatch extends PublicMatch {
  tournamentId: string;
  scoredByUserId: string | null;
}

export interface PublicSnapshot {
  tournament: PublicTournament;
  teams: PublicTeam[];
  matches: PublicMatch[];
  revision: number;
  updatedAt: string;
}

export type LiveWsMessage =
  | {
      type: "snapshot";
      revision: number;
      data: PublicSnapshot;
    }
  | {
      type: "error";
      message: string;
    };

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  mustChangePassword: boolean;
}

export interface AdminUser extends AuthUser {
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: number;
  tournamentId: string | null;
  userId: string | null;
  userEmail: string;
  userRole: UserRole;
  action: AuditAction | string;
  entityType: AuditEntityType;
  entityId: string;
  beforeJson: string | null;
  afterJson: string | null;
  tournamentRevision: number | null;
  createdAt: string;
}

export interface TournamentBackup {
  version: 1;
  exportedAt: string;
  revision: number;
  tournament: TournamentRecord;
  teams: AdminTeam[];
  matches: AdminMatch[];
}

export type BracketErrorCode =
  | "INVALID_SLOT"
  | "INVALID_MATCH"
  | "INVALID_SCORE"
  | "TIED_SCORE"
  | "MATCH_NOT_READY"
  | "MATCH_ALREADY_SCORED"
  | "MATCH_NOT_SCORED"
  | "MATCH_IS_BYE"
  | "VERSION_CONFLICT"
  | "DOWNSTREAM_MATCH_SCORED"
  | "DOUBLE_BYE_NOT_ALLOWED"
  | "SLOT_OCCUPIED"
  | "SLOT_EMPTY"
  | "SLOT_LOCKED"
  | "DUPLICATE_TEAM_NAME"
  | "RESERVED_TEAM_NAME"
  | "NO_AVAILABLE_SLOTS"
  | "REGISTRATION_LOCKED"
  | "INVALID_CONFIRM_PHRASE";

export interface BracketError {
  code: BracketErrorCode;
  message: string;
  httpStatus: 400 | 404 | 409;
  details?: Record<string, unknown>;
}

export type BracketResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: BracketError };

export interface ApiErrorResponse {
  error: string;
  code?: BracketErrorCode | string;
  details?: Record<string, unknown>;
  latestMatch?: PublicMatch;
}
