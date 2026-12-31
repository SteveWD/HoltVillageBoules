import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileJson,
  History,
  KeyRound,
  Lock,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  Unlock,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  ROUND_SHORT_NAMES,
  getDownstreamMatchIds,
  isMatchActiveOrCompleted,
} from "../../shared/bracket";
import { tournamentBackupSchema } from "../../shared/schemas";
import type {
  AdminPitch,
  AdminUser,
  AuditAction,
  AuditEntityType,
  AuditLogEntry,
  AuthUser,
  PublicSnapshot,
  RoundNumber,
  TournamentBackup,
  UserRole,
} from "../../shared/types";
import {
  ApiError,
  assignMatchPitchRequest,
  assignPitchRefereeRequest,
  cascadeResetMatchRequest,
  createAdminUserRequest,
  createPitchRequest,
  deletePitchRequest,
  exportBackupRequest,
  fetchAdminUsers,
  fetchAuditLogs,
  fetchPitches,
  renamePitchRequest,
  restoreBackupRequest,
  updateAdminUserRequest,
  updateTournamentRequest,
} from "../lib/api";

export interface SuperAdminPanelProps {
  currentUser: AuthUser;
  snapshot: PublicSnapshot | null;
  onDataChanged: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: "Super Admin",
  team_admin: "Team Admin",
  score_admin: "Referee",
};

const ROUNDS: readonly RoundNumber[] = [1, 2, 3, 4, 5, 6];

const AUDIT_ACTIONS: readonly AuditAction[] = [
  "TEAM_CREATE",
  "TEAM_UPDATE",
  "TEAM_SWAP",
  "TEAM_DELETE",
  "TEAM_BYE_SET",
  "TEAM_BYE_CLEAR",
  "PITCH_CREATE",
  "PITCH_RENAME",
  "PITCH_DELETE",
  "PITCH_REFEREE_ASSIGN",
  "PITCH_REFEREE_CLEAR",
  "MATCH_PITCH_ASSIGN",
  "MATCH_START",
  "MATCH_PAUSE",
  "MATCH_RESUME",
  "SCORE_LIVE_UPDATE",
  "MATCH_END",
  "SCORE_SET",
  "SCORE_UPDATE",
  "SCORE_UNDO",
  "CASCADE_RESET",
  "USER_CREATE",
  "USER_UPDATE",
  "USER_DISABLE",
  "USER_ENABLE",
  "USER_PASSWORD_RESET",
  "USER_PASSWORD_CHANGE",
  "TOURNAMENT_UPDATE",
  "TOURNAMENT_RESTORE",
];

export function SuperAdminPanel({
  currentUser,
  snapshot,
  onDataChanged,
}: SuperAdminPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Tournament settings state
  const [tournamentName, setTournamentName] = useState(
    snapshot?.tournament.name ?? "",
  );
  useEffect(() => {
    if (snapshot?.tournament.name) {
      setTournamentName(snapshot.tournament.name);
    }
  }, [snapshot?.tournament.name]);

  // Users state
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [newEmail, setNewEmail] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("score_admin");
  const [newTempPassword, setNewTempPassword] = useState("");
  const [resetPasswordUser, setResetPasswordUser] = useState<AdminUser | null>(
    null,
  );
  const [resetPasswordValue, setResetPasswordValue] = useState("");

  // Pitches state (SA-003, SA-005)
  const [pitches, setPitches] = useState<AdminPitch[]>([]);
  const [loadingPitches, setLoadingPitches] = useState(true);
  const [newPitchName, setNewPitchName] = useState("");
  const [editingPitchId, setEditingPitchId] = useState<string | null>(null);
  const [editingPitchName, setEditingPitchName] = useState("");

  // Match pitch assignment state (SA-004)
  const [matchPitchRound, setMatchPitchRound] = useState<RoundNumber>(1);
  const [matchPitchSearch, setMatchPitchSearch] = useState("");

  // Audit log state
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [logEntityFilter, setLogEntityFilter] = useState<
    AuditEntityType | ""
  >("");
  const [logActionFilter, setLogActionFilter] = useState<AuditAction | "">("");
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const logRequestSeqRef = useRef(0);

  // Backup restore state (double confirmation)
  const [pendingBackup, setPendingBackup] = useState<TournamentBackup | null>(
    null,
  );
  const [restoreChecked, setRestoreChecked] = useState(false);
  const [restoreConfirmWord, setRestoreConfirmWord] = useState("");

  // Emergency cascade reset state
  const [cascadeMatchId, setCascadeMatchId] = useState("");
  const [cascadePhrase, setCascadePhrase] = useState("");

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const res = await fetchAdminUsers();
      setUsers(res.users);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load admin users.",
      );
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  const loadPitches = useCallback(async () => {
    setLoadingPitches(true);
    try {
      const res = await fetchPitches();
      setPitches(res.pitches);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load pitches.",
      );
    } finally {
      setLoadingPitches(false);
    }
  }, []);

  const loadLogs = useCallback(
    async (opts?: { append?: boolean; beforeId?: number }) => {
      const requestId = ++logRequestSeqRef.current;
      setLoadingLogs(true);
      try {
        const res = await fetchAuditLogs({
          limit: 30,
          beforeId: opts?.beforeId,
          entityType: logEntityFilter || undefined,
          action: logActionFilter || undefined,
        });
        if (requestId !== logRequestSeqRef.current) {
          return;
        }
        setLogs((prev) => (opts?.append ? [...prev, ...res.logs] : res.logs));
        setNextBeforeId(res.nextBeforeId);
      } catch (err) {
        if (requestId !== logRequestSeqRef.current) {
          return;
        }
        setError(
          err instanceof ApiError ? err.message : "Failed to load audit logs.",
        );
      } finally {
        if (requestId === logRequestSeqRef.current) {
          setLoadingLogs(false);
        }
      }
    },
    [logEntityFilter, logActionFilter],
  );

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    void loadPitches();
  }, [loadPitches]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  // Active referees for 1-to-1 assignment dropdowns (SA-005)
  const activeReferees = useMemo(
    () =>
      users
        .filter((u) => u.role === "score_admin" && u.isActive)
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [users],
  );

  const assignedRefereeIds = useMemo(
    () =>
      new Set(
        pitches
          .map((p) => p.refereeUserId)
          .filter((id): id is string => id !== null),
      ),
    [pitches],
  );

  const resettableMatches = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.matches
      .filter((m) => isMatchActiveOrCompleted(m.status))
      .sort((a, b) => a.round - b.round || a.matchNumber - b.matchNumber);
  }, [snapshot]);

  const teamById = useMemo(
    () => new Map((snapshot?.teams ?? []).map((t) => [t.id, t])),
    [snapshot],
  );

  const pitchNameById = useMemo(
    () => new Map(pitches.map((p) => [p.id, p.name])),
    [pitches],
  );

  const filteredMatchesForPitchAssign = useMemo(() => {
    if (!snapshot) return [];
    const q = matchPitchSearch.trim().toLowerCase();
    return snapshot.matches
      .filter((m) => m.round === matchPitchRound && m.status !== "bye")
      .filter((m) => {
        if (!q) return true;
        const nameA = m.teamAId ? (teamById.get(m.teamAId)?.name ?? "") : "";
        const nameB = m.teamBId ? (teamById.get(m.teamBId)?.name ?? "") : "";
        const pitchName = m.pitchId ? (pitchNameById.get(m.pitchId) ?? "") : "";
        return `${m.id} ${nameA} ${nameB} ${pitchName}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => a.position - b.position);
  }, [snapshot, matchPitchRound, matchPitchSearch, teamById, pitchNameById]);

  const cascadePreviewIds = useMemo(() => {
    if (!cascadeMatchId) return [];
    return [cascadeMatchId, ...getDownstreamMatchIds(cascadeMatchId)];
  }, [cascadeMatchId]);

  const showSuccess = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  // --- Tournament Settings ---

  const handleSaveTournamentName = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await updateTournamentRequest({ name: tournamentName.trim() });
      showSuccess("Updated tournament name.");
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to rename tournament.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLock = async () => {
    if (!snapshot) return;
    setBusy(true);
    setError(null);
    try {
      const nextLocked = !snapshot.tournament.registrationLocked;
      await updateTournamentRequest({ registrationLocked: nextLocked });
      showSuccess(
        nextLocked
          ? "Registration locked — bracket slots cannot be moved."
          : "Registration unlocked — Team Admins can edit slots.",
      );
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to toggle registration lock.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Pitches & Referee Assignments (SA-003, SA-005) ---

  const handleCreatePitch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPitchName.trim();
    if (trimmed.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createPitchRequest({ name: trimmed });
      setNewPitchName("");
      showSuccess(`Added pitch "${res.pitch.name}".`);
      await loadPitches();
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to create pitch.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRenamePitch = async (pitch: AdminPitch) => {
    const trimmed = editingPitchName.trim();
    if (trimmed.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const res = await renamePitchRequest(pitch.id, {
        name: trimmed,
        expectedVersion: pitch.version,
      });
      setEditingPitchId(null);
      setEditingPitchName("");
      showSuccess(`Renamed pitch to "${res.pitch.name}".`);
      await loadPitches();
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to rename pitch.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePitch = async (pitch: AdminPitch) => {
    setBusy(true);
    setError(null);
    try {
      await deletePitchRequest(pitch.id);
      showSuccess(`Deleted pitch "${pitch.name}".`);
      await loadPitches();
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to delete pitch.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAssignReferee = async (
    pitch: AdminPitch,
    refereeUserId: string | null,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await assignPitchRefereeRequest(pitch.id, {
        refereeUserId,
        expectedVersion: pitch.version,
      });
      showSuccess(
        refereeUserId
          ? `Assigned ${res.pitch.refereeDisplayName ?? "Referee"} to ${res.pitch.name}.`
          : `Unassigned Referee from ${res.pitch.name}.`,
      );
      await Promise.all([loadPitches(), loadUsers()]);
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to update Referee assignment.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Match Pitch Assignment (SA-004) ---

  const handleAssignMatchPitch = async (
    matchId: string,
    expectedVersion: number,
    pitchId: string | null,
  ) => {
    setBusy(true);
    setError(null);
    try {
      await assignMatchPitchRequest(matchId, { pitchId, expectedVersion });
      const label = pitchId ? (pitchNameById.get(pitchId) ?? "pitch") : "TBD";
      showSuccess(`Assigned ${matchId} to ${label}.`);
      await loadPitches();
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to assign pitch to match.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Users (SA-002) ---

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await createAdminUserRequest({
        email: newEmail.trim(),
        username: newUsername.trim().toLowerCase(),
        displayName: newDisplayName.trim(),
        role: newRole,
        temporaryPassword: newTempPassword,
        mustChangePassword: true,
      });
      setNewEmail("");
      setNewUsername("");
      setNewDisplayName("");
      setNewTempPassword("");
      showSuccess(
        `Created ${ROLE_LABELS[res.user.role]} account @${res.user.username} (${res.user.email}).`,
      );
      await loadUsers();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to create admin user.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleUserActive = async (user: AdminUser) => {
    setBusy(true);
    setError(null);
    try {
      await updateAdminUserRequest(user.id, { isActive: !user.isActive });
      showSuccess(
        user.isActive
          ? `Disabled @${user.username}, revoked active sessions, and cleared any pitch assignment.`
          : `Re-enabled @${user.username}.`,
      );
      await Promise.all([loadUsers(), loadPitches()]);
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to update user status.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (user: AdminUser, role: UserRole) => {
    if (role === user.role) return;
    setBusy(true);
    setError(null);
    try {
      await updateAdminUserRequest(user.id, { role });
      showSuccess(
        `Changed @${user.username} to ${ROLE_LABELS[role]} (sessions revoked).`,
      );
      await Promise.all([loadUsers(), loadPitches()]);
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to change user role.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPasswordUser) return;
    setBusy(true);
    setModalError(null);
    try {
      await updateAdminUserRequest(resetPasswordUser.id, {
        newPassword: resetPasswordValue,
        mustChangePassword: true,
      });
      showSuccess(
        `Reset password for @${resetPasswordUser.username} and revoked active sessions.`,
      );
      setResetPasswordUser(null);
      setResetPasswordValue("");
      setModalError(null);
      await loadUsers();
      void loadLogs();
    } catch (err) {
      setModalError(
        err instanceof ApiError ? err.message : "Failed to reset password.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Backup Export & Restore ---

  const handleExportBackup = async () => {
    setBusy(true);
    setError(null);
    try {
      const backup = await exportBackupRequest();
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `holt-boules-backup-rev-${backup.revision}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showSuccess(`Downloaded JSON backup (Rev ${backup.revision}).`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to export backup.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectBackupFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const json: unknown = JSON.parse(text);
      const validated = tournamentBackupSchema.safeParse(json);
      if (!validated.success) {
        setError(
          `Invalid backup file: ${validated.error.issues[0]?.message ?? "schema check failed"}`,
        );
        return;
      }
      setPendingBackup(validated.data);
      setRestoreChecked(false);
      setRestoreConfirmWord("");
      setModalError(null);
    } catch {
      setError("Could not parse the selected file as valid JSON.");
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup) return;
    setBusy(true);
    setModalError(null);
    try {
      const res = await restoreBackupRequest(pendingBackup);
      setPendingBackup(null);
      setRestoreChecked(false);
      setRestoreConfirmWord("");
      setModalError(null);
      showSuccess(
        `Restored backup (${res.pitchCount ?? 0} pitches, ${res.teamCount} teams, ${res.matchCount} matches) at Rev ${res.revision}.`,
      );
      await Promise.all([loadPitches(), loadUsers()]);
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setModalError(
        err instanceof ApiError ? err.message : "Failed to restore backup.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Cascade Reset ---

  const handleCascadeReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cascadeMatchId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await cascadeResetMatchRequest(
        cascadeMatchId,
        cascadePhrase.trim(),
      );
      showSuccess(
        `Cascade-reset ${res.resetMatchIds.join(", ")} (Rev ${res.revision}).`,
      );
      setCascadeMatchId("");
      setCascadePhrase("");
      onDataChanged();
      void loadLogs();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to cascade reset match.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-900"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="rounded p-0.5 hover:bg-rose-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-700/30 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-950">
          <div className="flex items-center gap-2">
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
            className="rounded p-0.5 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 1. Tournament Settings & Registration Lock */}
      <section className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div className="mb-4 flex items-center gap-2">
          <Settings className="h-5 w-5 text-emerald-800" aria-hidden="true" />
          <h2 className="text-base font-extrabold text-slate-950">
            Tournament Settings & Registration Lock
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <form onSubmit={handleSaveTournamentName} className="flex gap-2">
            <input
              type="text"
              required
              minLength={3}
              maxLength={120}
              value={tournamentName}
              onChange={(e) => setTournamentName(e.target.value)}
              aria-label="Tournament display name"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || tournamentName.trim().length < 3}
              className="shrink-0 rounded-xl bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
            >
              Save Name
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-4 py-2.5">
            <div>
              <p className="text-xs font-extrabold text-slate-900">
                Registration Lock:{" "}
                {snapshot?.tournament.registrationLocked ? "LOCKED" : "OPEN"}
              </p>
              <p className="text-[11px] text-slate-600">
                Prevents adding, removing, or swapping bracket slots once play
                begins.
              </p>
            </div>
            <button
              type="button"
              disabled={busy || !snapshot}
              onClick={() => void handleToggleLock()}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold transition ${
                snapshot?.tournament.registrationLocked
                  ? "border border-stone-300 bg-white text-slate-900 hover:bg-stone-100"
                  : "bg-amber-600 text-white hover:bg-amber-700"
              }`}
            >
              {snapshot?.tournament.registrationLocked ? (
                <>
                  <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                  Unlock Registration
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Lock Registration
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* 2. Pitches & 1-to-1 Referee Assignments (SA-003, SA-005) */}
      <section
        data-testid="pitches-section"
        className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              Pitches & Referee Assignments ({pitches.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadPitches()}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingPitches ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>

        <form
          onSubmit={handleCreatePitch}
          className="mb-4 flex flex-wrap gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3"
        >
          <input
            type="text"
            required
            minLength={2}
            maxLength={40}
            value={newPitchName}
            onChange={(e) => setNewPitchName(e.target.value)}
            placeholder="New pitch name (e.g. Pitch 1, Meadow Court)"
            aria-label="New pitch name"
            className="min-w-[220px] flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium"
          />
          <button
            type="submit"
            disabled={busy || newPitchName.trim().length < 2}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add Pitch
          </button>
        </form>

        {pitches.length === 0 ? (
          <p className="py-4 text-center text-xs font-semibold text-slate-500">
            No pitches added yet. Create pitches here, then assign each pitch a
            Referee and schedule matches onto them below.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                  <th className="py-2 pr-3">Pitch Name</th>
                  <th className="py-2 pr-3">Assigned Referee (1-to-1)</th>
                  <th className="py-2 pr-3">Matches</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200">
                {pitches.map((pitch) => {
                  const isEditing = editingPitchId === pitch.id;
                  const matchCount = pitch.assignedMatchCount ?? 0;
                  // Filter dropdown to unassigned active Referees + THIS pitch's current Referee
                  const availableRefs = activeReferees.filter(
                    (ref) =>
                      ref.id === pitch.refereeUserId ||
                      !assignedRefereeIds.has(ref.id),
                  );

                  return (
                    <tr
                      key={pitch.id}
                      data-testid={`pitch-row-${pitch.id}`}
                    >
                      <td className="py-2.5 pr-3">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editingPitchName}
                              onChange={(e) =>
                                setEditingPitchName(e.target.value)
                              }
                              aria-label={`Rename ${pitch.name}`}
                              className="w-44 rounded-lg border border-emerald-700 px-2 py-1 text-xs font-bold"
                            />
                            <button
                              type="button"
                              disabled={
                                busy || editingPitchName.trim().length < 2
                              }
                              onClick={() => void handleSaveRenamePitch(pitch)}
                              aria-label="Save pitch name"
                              className="rounded-lg bg-emerald-800 p-1.5 text-white hover:bg-emerald-900"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingPitchId(null)}
                              aria-label="Cancel rename"
                              className="rounded-lg border border-stone-300 p-1.5 text-slate-700 hover:bg-stone-100"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="font-extrabold text-slate-950">
                            {pitch.name}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        <select
                          value={pitch.refereeUserId ?? ""}
                          disabled={busy}
                          onChange={(e) =>
                            void handleAssignReferee(
                              pitch,
                              e.target.value === "" ? null : e.target.value,
                            )
                          }
                          aria-label={`Referee for ${pitch.name}`}
                          className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 disabled:bg-stone-100"
                        >
                          <option value="">Unassigned</option>
                          {availableRefs.map((ref) => (
                            <option key={ref.id} value={ref.id}>
                              {ref.displayName} (@{ref.username})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums font-semibold text-slate-700">
                        {matchCount}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setEditingPitchId(pitch.id);
                              setEditingPitchName(pitch.name);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            Rename
                          </button>
                          <button
                            type="button"
                            disabled={busy || matchCount > 0}
                            title={
                              matchCount > 0
                                ? "Unassign matches from this pitch before deleting"
                                : "Delete pitch"
                            }
                            onClick={() => void handleDeletePitch(pitch)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-700/30 bg-rose-50 px-2 py-1 text-xs font-bold text-rose-900 hover:bg-rose-100 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Match Pitch Assignments (SA-004) */}
      <section
        data-testid="match-pitch-assignments-section"
        className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-slate-950">
              Assign Pitches to Matches
            </h2>
            <p className="text-xs font-medium text-slate-600">
              Pitches are publicly visible on every match and automatically lock
              once a Referee starts the match.
            </p>
          </div>
          <div className="relative w-full sm:w-56">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={matchPitchSearch}
              onChange={(e) => setMatchPitchSearch(e.target.value)}
              placeholder="Filter match or team…"
              className="w-full rounded-lg border border-stone-300 bg-stone-50 py-1.5 pl-8 pr-2.5 text-xs font-medium focus:border-emerald-700 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          {ROUNDS.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setMatchPitchRound(r)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                matchPitchRound === r
                  ? "border-emerald-900 bg-emerald-800 text-white"
                  : "border-stone-300 bg-white text-slate-700 hover:bg-stone-100"
              }`}
            >
              {ROUND_SHORT_NAMES[r]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filteredMatchesForPitchAssign.map((match) => {
            const teamA = match.teamAId
              ? (teamById.get(match.teamAId)?.name ?? "Team A")
              : "TBD";
            const teamB = match.teamBId
              ? (teamById.get(match.teamBId)?.name ?? "Team B")
              : "TBD";
            const locked = isMatchActiveOrCompleted(match.status);
            const currentPitchName = match.pitchId
              ? (pitchNameById.get(match.pitchId) ?? "Assigned Pitch")
              : "Pitch TBD";

            return (
              <div
                key={match.id}
                data-testid={`assign-pitch-match-${match.id}`}
                className="flex flex-col justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-slate-950">
                    {match.id}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold uppercase ${
                      match.status === "in_progress"
                        ? "bg-rose-600 text-white"
                        : match.status === "paused"
                          ? "bg-amber-200 text-amber-950"
                          : match.status === "completed"
                            ? "bg-emerald-100 text-emerald-950"
                            : match.status === "ready"
                              ? "bg-amber-100 text-amber-950"
                              : "bg-stone-200 text-slate-700"
                    }`}
                  >
                    {match.status === "in_progress" ? "LIVE" : match.status}
                  </span>
                </div>

                <p className="truncate font-semibold text-slate-800">
                  {teamA} <span className="text-slate-400">vs</span> {teamB}
                </p>

                {locked ? (
                  <div
                    data-testid={`match-pitch-locked-${match.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-200/70 px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {currentPitchName} (Locked)
                    </span>
                  </div>
                ) : (
                  <select
                    value={match.pitchId ?? ""}
                    disabled={busy || pitches.length === 0}
                    onChange={(e) =>
                      void handleAssignMatchPitch(
                        match.id,
                        match.version,
                        e.target.value === "" ? null : e.target.value,
                      )
                    }
                    aria-label={`Pitch for ${match.id}`}
                    className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 disabled:bg-stone-100"
                  >
                    <option value="">No pitch (TBD)</option>
                    {pitches.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Admin & Referee User Management (SA-002) */}
      <section className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              Admin & Referee Accounts ({users.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadUsers()}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingUsers ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>

        {/* Add Account Form */}
        <form
          onSubmit={handleCreateUser}
          className="mb-4 rounded-xl border border-stone-200 bg-stone-50 p-3.5"
        >
          <p className="mb-2.5 flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-slate-700">
            <UserPlus
              className="h-3.5 w-3.5 text-emerald-800"
              aria-hidden="true"
            />
            Add New Admin or Referee Account
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <input
              type="text"
              required
              minLength={3}
              maxLength={32}
              pattern="[a-zA-Z0-9._-]+"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="Username (e.g. ref.bob)"
              aria-label="New admin username"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-2"
            />
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="Email address"
              aria-label="New admin email"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-3"
            />
            <input
              type="text"
              required
              minLength={2}
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              placeholder="Display name"
              aria-label="New admin display name"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-2"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              aria-label="New admin role"
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 sm:col-span-2"
            >
              <option value="score_admin">Referee</option>
              <option value="team_admin">Team Admin</option>
              <option value="super_admin">Super Admin</option>
            </select>
            <input
              type="password"
              required
              minLength={10}
              value={newTempPassword}
              onChange={(e) => setNewTempPassword(e.target.value)}
              placeholder="Temp password (10+)"
              aria-label="Temporary password"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-2"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50 sm:col-span-1"
            >
              Add
            </button>
          </div>
        </form>

        {/* Users Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-stone-200 text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                <th className="py-2 pr-3">Name, Username & Email</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Status & Pitch</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {users.map((u) => {
                const isSelf = u.id === currentUser.id;
                return (
                  <tr key={u.id} data-testid={`admin-user-row-${u.email}`}>
                    <td className="py-2.5 pr-3">
                      <p className="font-extrabold text-slate-950">
                        {u.displayName}{" "}
                        <span className="font-mono text-[11px] font-bold text-emerald-900">
                          @{u.username}
                        </span>{" "}
                        {isSelf && (
                          <span className="text-[11px] font-bold text-emerald-800">
                            (You)
                          </span>
                        )}
                      </p>
                      <p className="text-slate-600">{u.email}</p>
                    </td>
                    <td className="py-2.5 pr-3">
                      <select
                        value={u.role}
                        disabled={busy || isSelf}
                        onChange={(e) =>
                          void handleRoleChange(u, e.target.value as UserRole)
                        }
                        aria-label={`Role for ${u.email}`}
                        className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs font-bold disabled:bg-stone-100"
                      >
                        <option value="score_admin">Referee</option>
                        <option value="team_admin">Team Admin</option>
                        <option value="super_admin">Super Admin</option>
                      </select>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${
                            u.isActive
                              ? "bg-emerald-100 text-emerald-950"
                              : "bg-rose-100 text-rose-900"
                          }`}
                        >
                          {u.isActive ? "Active" : "Disabled"}
                        </span>
                        {u.mustChangePassword && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                            Temp PW
                          </span>
                        )}
                        {u.assignedPitch && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-950">
                            <MapPin className="h-2.5 w-2.5" aria-hidden="true" />
                            {u.assignedPitch.name}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setResetPasswordUser(u);
                            setResetPasswordValue("");
                            setModalError(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100"
                        >
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          Reset PW
                        </button>
                        <button
                          type="button"
                          disabled={busy || isSelf}
                          onClick={() => void handleToggleUserActive(u)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-bold disabled:opacity-40 ${
                            u.isActive
                              ? "border border-rose-700/30 bg-rose-50 text-rose-900 hover:bg-rose-100"
                              : "border border-emerald-700/30 bg-emerald-50 text-emerald-950 hover:bg-emerald-100"
                          }`}
                        >
                          {u.isActive ? "Disable" : "Enable"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Backups & Emergency Cascade Reset */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* JSON Backup Export / Restore */}
        <section className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2">
            <FileJson className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              JSON Backup & Restore
            </h2>
          </div>
          <p className="mb-4 text-xs font-medium text-slate-600">
            Download a canonical v2 snapshot of all pitches, teams, notes, and
            63 matches, or restore a v1/v2 backup atomically.
          </p>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportBackup()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download JSON Backup
            </button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-extrabold text-slate-900 hover:bg-stone-100">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Restore from JSON…</span>
              <input
                type="file"
                accept="application/json,.json"
                onChange={handleSelectBackupFile}
                className="sr-only"
              />
            </label>
          </div>
        </section>

        {/* Emergency Match Cascade Reset */}
        <section className="rounded-2xl border border-rose-700/30 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2 text-rose-900">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              Emergency Match Cascade Reset
            </h2>
          </div>
          <p className="mb-3 text-xs font-medium text-slate-700">
            Clears an active or scored match and every affected downstream round
            along its branch while preserving pitch assignments and sibling
            matches.
          </p>

          <form onSubmit={handleCascadeReset} className="space-y-2.5">
            <select
              value={cascadeMatchId}
              onChange={(e) => {
                setCascadeMatchId(e.target.value);
                setCascadePhrase("");
              }}
              aria-label="Select match to cascade reset"
              className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-bold text-slate-900"
            >
              <option value="">Select an active or scored match…</option>
              {resettableMatches.map((m) => {
                const nameA = m.teamAId
                  ? (teamById.get(m.teamAId)?.name ?? "Team A")
                  : "TBD";
                const nameB = m.teamBId
                  ? (teamById.get(m.teamBId)?.name ?? "Team B")
                  : "TBD";
                return (
                  <option key={m.id} value={m.id}>
                    {m.id} [{m.status}]: {nameA} {m.scoreA ?? 0}–{m.scoreB ?? 0}{" "}
                    {nameB}
                  </option>
                );
              })}
            </select>

            {cascadeMatchId && (
              <>
                <p className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-900">
                  Affected ancestor path:{" "}
                  <strong>{cascadePreviewIds.join(" → ")}</strong>
                </p>
                <input
                  type="text"
                  required
                  value={cascadePhrase}
                  onChange={(e) => setCascadePhrase(e.target.value)}
                  placeholder={`Type "RESET ${cascadeMatchId}" to confirm`}
                  aria-label="Cascade reset confirmation phrase"
                  className="w-full rounded-xl border border-rose-700/40 px-3 py-2 text-xs font-bold focus:border-rose-700 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={
                    busy || cascadePhrase.trim() !== `RESET ${cascadeMatchId}`
                  }
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-700 py-2.5 text-xs font-extrabold text-white hover:bg-rose-800 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Execute Cascade Reset
                </button>
              </>
            )}
          </form>
        </section>
      </div>

      {/* 6. Filterable Audit Log Viewer */}
      <section className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              Audit Log
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={logEntityFilter}
              onChange={(e) =>
                setLogEntityFilter(e.target.value as AuditEntityType | "")
              }
              aria-label="Filter audit log by entity type"
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold"
            >
              <option value="">All Entities</option>
              <option value="match">Matches</option>
              <option value="pitch">Pitches</option>
              <option value="team">Teams</option>
              <option value="user">Users</option>
              <option value="tournament">Tournament</option>
            </select>

            <select
              value={logActionFilter}
              onChange={(e) =>
                setLogActionFilter(e.target.value as AuditAction | "")
              }
              aria-label="Filter audit log by action"
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold"
            >
              <option value="">All Actions</option>
              {AUDIT_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {action}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void loadLogs()}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingLogs ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>
        </div>

        {logs.length === 0 ? (
          <p className="py-6 text-center text-xs font-semibold text-slate-500">
            No audit log entries match the current filter.
          </p>
        ) : (
          <div className="divide-y divide-stone-200">
            {logs.map((entry) => {
              const isExpanded = expandedLogId === entry.id;
              return (
                <div key={entry.id} className="py-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-stone-100 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-800">
                        {entry.action}
                      </span>
                      <span className="font-bold text-slate-950">
                        {entry.entityType}:{entry.entityId}
                      </span>
                      <span className="text-slate-600">
                        by {entry.userEmail} ({ROLE_LABELS[entry.userRole]})
                      </span>
                      {entry.tournamentRevision !== null && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-bold text-emerald-900">
                          Rev {entry.tournamentRevision}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums text-slate-500">
                        {new Date(entry.createdAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedLogId(isExpanded ? null : entry.id)
                        }
                        className="font-bold text-emerald-800 underline"
                      >
                        {isExpanded ? "Hide" : "Details"}
                      </button>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="mt-2 grid grid-cols-1 gap-2 rounded-xl bg-stone-50 p-3 font-mono text-[11px] sm:grid-cols-2">
                      <div>
                        <p className="mb-1 font-sans font-bold text-slate-600">
                          Before
                        </p>
                        <pre className="overflow-x-auto whitespace-pre-wrap text-slate-800">
                          {entry.beforeJson ?? "null"}
                        </pre>
                      </div>
                      <div>
                        <p className="mb-1 font-sans font-bold text-slate-600">
                          After
                        </p>
                        <pre className="overflow-x-auto whitespace-pre-wrap text-slate-800">
                          {entry.afterJson ?? "null"}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {nextBeforeId !== null && (
          <div className="mt-4 text-center">
            <button
              type="button"
              disabled={loadingLogs}
              onClick={() =>
                void loadLogs({ append: true, beforeId: nextBeforeId })
              }
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-bold text-slate-800 hover:bg-stone-100"
            >
              Load Older Entries
            </button>
          </div>
        )}
      </section>

      {/* Reset User Password Modal */}
      {resetPasswordUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-300 bg-white p-6 shadow-xl">
            <h3 className="text-base font-extrabold text-slate-950">
              Reset Password for {resetPasswordUser.displayName} (@
              {resetPasswordUser.username})
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              All active sessions for {resetPasswordUser.email} will be revoked
              immediately.
            </p>
            {modalError && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{modalError}</span>
              </div>
            )}
            <form onSubmit={handleResetPassword} className="mt-4 space-y-3">
              <input
                type="password"
                required
                minLength={10}
                value={resetPasswordValue}
                onChange={(e) => setResetPasswordValue(e.target.value)}
                placeholder="New temporary password (min 10 chars)"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setResetPasswordUser(null);
                    setModalError(null);
                  }}
                  className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-bold text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || resetPasswordValue.length < 10}
                  className="rounded-xl bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
                >
                  {busy ? "Resetting…" : "Reset Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Double-Confirmation Restore Backup Modal */}
      {pendingBackup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          data-testid="restore-backup-modal"
        >
          <div className="w-full max-w-md rounded-2xl border-2 border-rose-700 bg-white p-6 shadow-2xl">
            <div className="mb-3 flex items-center gap-2 text-rose-900">
              <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
              <h3 className="text-base font-extrabold text-slate-950">
                Confirm Tournament Backup Restore
              </h3>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mb-3 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{modalError}</span>
              </div>
            )}

            <div className="space-y-1 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs font-medium text-slate-800">
              <p>
                <strong>Tournament:</strong> {pendingBackup.tournament.name}
              </p>
              <p>
                <strong>Backup Version & Revision:</strong> v
                {pendingBackup.version} · Rev {pendingBackup.revision} (exported{" "}
                {new Date(pendingBackup.exportedAt).toLocaleString()})
              </p>
              <p>
                <strong>Contents:</strong>{" "}
                {"pitches" in pendingBackup ? pendingBackup.pitches.length : 0}{" "}
                pitches · {pendingBackup.teams.length} team/BYE slots ·{" "}
                {
                  pendingBackup.matches.filter((m) => m.status === "completed")
                    .length
                }{" "}
                scored matches
              </p>
            </div>

            <label className="mt-4 flex items-start gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={restoreChecked}
                onChange={(e) => setRestoreChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-rose-700"
              />
              <span>
                I understand this replaces all current pitches, teams, and match
                scores and immediately broadcasts the restored bracket to all
                live viewers.
              </span>
            </label>

            <input
              type="text"
              value={restoreConfirmWord}
              onChange={(e) => setRestoreConfirmWord(e.target.value)}
              placeholder='Type "RESTORE" to confirm'
              className="mt-3 w-full rounded-xl border border-rose-700/40 px-3 py-2 text-xs font-bold focus:border-rose-700 focus:outline-none"
            />

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingBackup(null);
                  setModalError(null);
                }}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-bold text-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  !restoreChecked ||
                  restoreConfirmWord.trim() !== "RESTORE"
                }
                onClick={() => void handleConfirmRestore()}
                className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-rose-800 disabled:opacity-40"
              >
                {busy ? "Restoring…" : "Restore Backup Now"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
