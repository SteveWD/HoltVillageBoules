export type TournamentStatus = "registration" | "in_progress" | "completed";

export type MatchStatus =
  | "pending"
  | "ready"
  | "in_progress"
  | "paused"
  | "completed"
  | "bye";

export type MatchSlot = "A" | "B";

export type RoundNumber = 1 | 2 | 3 | 4 | 5 | 6;

export type UserRole = "super_admin" | "team_admin" | "score_admin";

export type AuditEntityType =
  | "team"
  | "match"
  | "user"
  | "tournament"
  | "pitch";

export type AuditAction =
  | "TEAM_CREATE"
  | "TEAM_UPDATE"
  | "TEAM_SWAP"
  | "TEAM_DELETE"
  | "TEAM_BYE_SET"
  | "TEAM_BYE_CLEAR"
  | "PITCH_CREATE"
  | "PITCH_RENAME"
  | "PITCH_DELETE"
  | "PITCH_REFEREE_ASSIGN"
  | "PITCH_REFEREE_CLEAR"
  | "MATCH_PITCH_ASSIGN"
  | "MATCH_START"
  | "MATCH_PAUSE"
  | "MATCH_RESUME"
  | "SCORE_LIVE_UPDATE"
  | "MATCH_END"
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
 * Public pitch representation.
 * Privacy invariant: NEVER expose referee emails or user IDs in public snapshots.
 */
export interface PublicPitch {
  id: string;
  name: string;
}

export interface AdminPitch extends PublicPitch {
  tournamentId: string;
  refereeUserId: string | null;
  refereeDisplayName?: string | null;
  refereeUsername?: string | null;
  assignedMatchCount?: number;
  version: number;
  createdAt: string;
  updatedAt: string;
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
  pitchId?: string | null;
  teamAId: string | null;
  teamBId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  winnerTeamId: string | null;
  status: MatchStatus;
  version: number;
  startedAt?: string | null;
  pausedAt?: string | null;
  scoredAt: string | null;
  updatedAt: string;
}

export interface AdminMatch extends PublicMatch {
  tournamentId: string;
  startedByUserId?: string | null;
  scoredByUserId: string | null;
}

export interface PublicSnapshot {
  tournament: PublicTournament;
  pitches?: PublicPitch[];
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
  username?: string;
  displayName: string;
  role: UserRole;
  mustChangePassword: boolean;
  assignedPitch?: PublicPitch | null;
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

export interface TournamentBackupV1 {
  version: 1;
  exportedAt: string;
  revision: number;
  tournament: TournamentRecord;
  teams: AdminTeam[];
  matches: AdminMatch[];
}

export interface TournamentBackupV2 {
  version: 2;
  exportedAt: string;
  revision: number;
  tournament: TournamentRecord;
  pitches: AdminPitch[];
  teams: AdminTeam[];
  matches: AdminMatch[];
}

export type TournamentBackup = TournamentBackupV1 | TournamentBackupV2;

export type BracketErrorCode =
  | "INVALID_SLOT"
  | "INVALID_MATCH"
  | "INVALID_SCORE"
  | "TIED_SCORE"
  | "MATCH_NOT_READY"
  | "MATCH_NOT_STARTED"
  | "MATCH_ALREADY_STARTED"
  | "MATCH_NOT_IN_PROGRESS"
  | "MATCH_NOT_PAUSED"
  | "MATCH_ALREADY_SCORED"
  | "MATCH_NOT_SCORED"
  | "MATCH_IS_BYE"
  | "PITCH_REQUIRED"
  | "PITCH_BUSY"
  | "REFEREE_BUSY"
  | "NOT_ASSIGNED_TO_PITCH"
  | "REFEREE_ALREADY_ASSIGNED"
  | "PITCH_IN_USE"
  | "DUPLICATE_PITCH_NAME"
  | "DUPLICATE_USERNAME"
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
  httpStatus: 400 | 403 | 404 | 409;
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
