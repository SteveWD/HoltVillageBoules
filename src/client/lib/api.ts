import type {
  AdminMatch,
  AdminTeam,
  AdminUser,
  ApiErrorResponse,
  AuditEntityType,
  AuditLogEntry,
  AuthUser,
  PublicMatch,
  PublicTournament,
  TournamentBackup,
  TournamentRecord,
  TournamentStatus,
  UserRole,
} from "../../shared/types";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;
  readonly latestMatch?: PublicMatch;
  readonly isNetworkError: boolean;

  constructor(params: {
    message: string;
    status: number;
    code?: string;
    details?: Record<string, unknown>;
    latestMatch?: PublicMatch;
    isNetworkError?: boolean;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
    this.latestMatch = params.latestMatch;
    this.isNetworkError = params.isNetworkError ?? false;
  }
}

export function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function apiFetch<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    "X-Requested-With": "fetch",
  };

  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers,
      body,
    });
  } catch (err) {
    throw new ApiError({
      message:
        err instanceof Error && err.message
          ? `Connection failed: ${err.message}`
          : "Network connection unavailable. Check your mobile signal and retry.",
      status: 0,
      code: "NETWORK_ERROR",
      isNetworkError: true,
    });
  }

  let parsedBody: unknown = null;
  const contentType = response.headers.get("Content-Type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
  }

  if (!response.ok) {
    const errPayload = (parsedBody ?? {}) as Partial<ApiErrorResponse>;
    throw new ApiError({
      message:
        errPayload.error ??
        `Request failed with status ${response.status}`,
      status: response.status,
      code: errPayload.code,
      details: errPayload.details,
      latestMatch: errPayload.latestMatch,
    });
  }

  return parsedBody as T;
}

// --- Auth API ---

export function fetchMe(): Promise<AuthUser> {
  return apiFetch<AuthUser>("/api/auth/me");
}

export function loginRequest(
  email: string,
  password: string,
): Promise<{ user: AuthUser }> {
  return apiFetch<{ user: AuthUser }>("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
}

export function logoutRequest(): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>("/api/auth/logout", {
    method: "POST",
  });
}

export function changePasswordRequest(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>("/api/auth/change-password", {
    method: "POST",
    body: { currentPassword, newPassword },
  });
}

// --- Team Admin API ---

export interface AdminTeamsResponse {
  tournament: TournamentRecord;
  teams: AdminTeam[];
  matches: AdminMatch[];
  revision: number;
}

export function fetchAdminTeams(): Promise<AdminTeamsResponse> {
  return apiFetch<AdminTeamsResponse>("/api/teams");
}

export function createTeamRequest(payload: {
  name: string;
  players?: string | null;
  contactNote?: string | null;
  slotNumber?: number;
}): Promise<{ team: AdminTeam; updatedMatches: PublicMatch[]; revision: number }> {
  return apiFetch("/api/teams", {
    method: "POST",
    body: payload,
  });
}

export function updateTeamRequest(
  teamId: string,
  payload: {
    name?: string;
    players?: string | null;
    contactNote?: string | null;
    expectedVersion: number;
  },
): Promise<{ team: AdminTeam; revision: number }> {
  return apiFetch(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function swapSlotsRequest(
  slotA: number,
  slotB: number,
): Promise<{
  slotA: number;
  slotB: number;
  updatedMatches: PublicMatch[];
  revision: number;
}> {
  return apiFetch("/api/teams/swap", {
    method: "POST",
    body: { slotA, slotB },
  });
}

export function toggleByeRequest(
  slotNumber: number,
  isBye: boolean,
): Promise<{
  slotNumber: number;
  isBye: boolean;
  updatedMatches: PublicMatch[];
  revision: number;
}> {
  return apiFetch("/api/teams/bye", {
    method: "POST",
    body: { slotNumber, isBye },
  });
}

export function deleteTeamRequest(
  teamId: string,
): Promise<{
  removedTeamId: string;
  updatedMatches: PublicMatch[];
  revision: number;
}> {
  return apiFetch(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "DELETE",
  });
}

// --- Score Admin API ---

export interface ScoreMutationResponse {
  match: PublicMatch;
  parentMatch: PublicMatch | null;
  tournamentStatus: TournamentStatus;
  revision: number;
}

export function setMatchScoreRequest(
  matchId: string,
  payload: { scoreA: number; scoreB: number; expectedVersion: number },
  idempotencyKey: string,
): Promise<ScoreMutationResponse> {
  return apiFetch<ScoreMutationResponse>(
    `/api/scores/matches/${encodeURIComponent(matchId)}`,
    {
      method: "PUT",
      body: payload,
      idempotencyKey,
    },
  );
}

export function undoMatchScoreRequest(
  matchId: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ScoreMutationResponse> {
  return apiFetch<ScoreMutationResponse>(
    `/api/scores/matches/${encodeURIComponent(matchId)}/score`,
    {
      method: "DELETE",
      body: { expectedVersion },
      idempotencyKey,
    },
  );
}

// --- Super Admin API ---

export function fetchAdminUsers(): Promise<{ users: AdminUser[] }> {
  return apiFetch<{ users: AdminUser[] }>("/api/admin/users");
}

export function createAdminUserRequest(payload: {
  email: string;
  displayName: string;
  role: UserRole;
  temporaryPassword: string;
  mustChangePassword?: boolean;
}): Promise<{ user: AdminUser }> {
  return apiFetch<{ user: AdminUser }>("/api/admin/users", {
    method: "POST",
    body: payload,
  });
}

export function updateAdminUserRequest(
  userId: string,
  payload: {
    displayName?: string;
    role?: UserRole;
    isActive?: boolean;
    newPassword?: string;
    mustChangePassword?: boolean;
  },
): Promise<{ user: AdminUser }> {
  return apiFetch<{ user: AdminUser }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      body: payload,
    },
  );
}

export function fetchAuditLogs(params: {
  limit?: number;
  beforeId?: number;
  action?: string;
  entityType?: AuditEntityType;
}): Promise<{ logs: AuditLogEntry[]; nextBeforeId: number | null }> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.beforeId !== undefined)
    search.set("beforeId", String(params.beforeId));
  if (params.action) search.set("action", params.action);
  if (params.entityType) search.set("entityType", params.entityType);
  const qs = search.toString();
  return apiFetch<{ logs: AuditLogEntry[]; nextBeforeId: number | null }>(
    `/api/admin/audit-logs${qs ? `?${qs}` : ""}`,
  );
}

export function updateTournamentRequest(payload: {
  name?: string;
  registrationLocked?: boolean;
}): Promise<{ tournament: PublicTournament; revision: number }> {
  return apiFetch("/api/admin/tournament", {
    method: "PATCH",
    body: payload,
  });
}

export function cascadeResetMatchRequest(
  matchId: string,
  confirmPhrase: string,
): Promise<{
  resetMatchIds: string[];
  clearedScoreMatchIds: string[];
  tournamentStatus: TournamentStatus;
  revision: number;
}> {
  return apiFetch(
    `/api/admin/matches/${encodeURIComponent(matchId)}/cascade-reset`,
    {
      method: "POST",
      body: { confirmPhrase },
    },
  );
}

export function exportBackupRequest(): Promise<TournamentBackup> {
  return apiFetch<TournamentBackup>("/api/admin/backup/export");
}

export function restoreBackupRequest(
  backup: TournamentBackup,
): Promise<{
  restored: true;
  tournament?: PublicTournament;
  teamCount: number;
  matchCount: number;
  revision: number;
}> {
  return apiFetch("/api/admin/backup/restore", {
    method: "POST",
    body: backup,
  });
}
