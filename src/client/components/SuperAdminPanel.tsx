import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  History,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Settings,
  Unlock,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { getDownstreamMatchIds } from "../../shared/bracket";
import { tournamentBackupSchema } from "../../shared/schemas";
import type {
  AdminUser,
  AuditAction,
  AuditEntityType,
  AuditLogEntry,
  AuthUser,
  PublicSnapshot,
  TournamentBackup,
  UserRole,
} from "../../shared/types";
import {
  ApiError,
  cascadeResetMatchRequest,
  createAdminUserRequest,
  exportBackupRequest,
  fetchAdminUsers,
  fetchAuditLogs,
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
  score_admin: "Score Admin",
};

const AUDIT_ACTIONS: readonly AuditAction[] = [
  "TEAM_CREATE",
  "TEAM_UPDATE",
  "TEAM_SWAP",
  "TEAM_DELETE",
  "TEAM_BYE_SET",
  "TEAM_BYE_CLEAR",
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
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("score_admin");
  const [newTempPassword, setNewTempPassword] = useState("");
  const [resetPasswordUser, setResetPasswordUser] = useState<AdminUser | null>(
    null,
  );
  const [resetPasswordValue, setResetPasswordValue] = useState("");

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
    void loadLogs();
  }, [loadLogs]);

  const scoredMatches = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.matches
      .filter((m) => m.status === "completed")
      .sort((a, b) => a.round - b.round || a.matchNumber - b.matchNumber);
  }, [snapshot]);

  const teamById = useMemo(
    () => new Map((snapshot?.teams ?? []).map((t) => [t.id, t])),
    [snapshot],
  );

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

  // --- Users ---

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await createAdminUserRequest({
        email: newEmail.trim(),
        displayName: newDisplayName.trim(),
        role: newRole,
        temporaryPassword: newTempPassword,
        mustChangePassword: true,
      });
      setNewEmail("");
      setNewDisplayName("");
      setNewTempPassword("");
      showSuccess(
        `Created ${ROLE_LABELS[res.user.role]} account for ${res.user.email}.`,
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
          ? `Disabled ${user.email} and revoked active sessions.`
          : `Re-enabled ${user.email}.`,
      );
      await loadUsers();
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
        `Changed ${user.email} to ${ROLE_LABELS[role]} (sessions revoked).`,
      );
      await loadUsers();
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
        `Reset password for ${resetPasswordUser.email} and revoked active sessions.`,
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
        `Restored backup (${res.teamCount} teams, ${res.matchCount} matches) at Rev ${res.revision}.`,
      );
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

      {/* 2. Admin User Management */}
      <section className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-slate-950">
              Admin Accounts ({users.length})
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

        {/* Add Admin Form */}
        <form
          onSubmit={handleCreateUser}
          className="mb-4 rounded-xl border border-stone-200 bg-stone-50 p-3.5"
        >
          <p className="mb-2.5 flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-slate-700">
            <UserPlus className="h-3.5 w-3.5 text-emerald-800" aria-hidden="true" />
            Add New Admin Account
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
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
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-3"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              aria-label="New admin role"
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-900 sm:col-span-2"
            >
              <option value="team_admin">Team Admin</option>
              <option value="score_admin">Score Admin</option>
              <option value="super_admin">Super Admin</option>
            </select>
            <input
              type="password"
              required
              minLength={10}
              value={newTempPassword}
              onChange={(e) => setNewTempPassword(e.target.value)}
              placeholder="Temp password (10+ chars)"
              aria-label="Temporary password"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium sm:col-span-2"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50 sm:col-span-2"
            >
              Add Admin
            </button>
          </div>
        </form>

        {/* Users Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-stone-200 text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                <th className="py-2 pr-3">Name & Email</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Status</th>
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
                        <option value="team_admin">Team Admin</option>
                        <option value="score_admin">Score Admin</option>
                        <option value="super_admin">Super Admin</option>
                      </select>
                    </td>
                    <td className="py-2.5 pr-3">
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
                        <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                          Temp PW
                        </span>
                      )}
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

      {/* 3. Backups & Emergency Cascade Reset */}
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
            Download a canonical snapshot of all teams, notes, and 63 matches,
            or restore a previously exported backup atomically.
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
            Clears a scored match and every affected downstream round along its
            branch while preserving unrelated sibling matches.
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
              <option value="">Select a scored match…</option>
              {scoredMatches.map((m) => {
                const nameA = m.teamAId
                  ? (teamById.get(m.teamAId)?.name ?? "Team A")
                  : "TBD";
                const nameB = m.teamBId
                  ? (teamById.get(m.teamBId)?.name ?? "Team B")
                  : "TBD";
                return (
                  <option key={m.id} value={m.id}>
                    {m.id}: {nameA} {m.scoreA}–{m.scoreB} {nameB}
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

      {/* 4. Filterable Audit Log Viewer */}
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
                        by {entry.userEmail} ({entry.userRole})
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
              Reset Password for {resetPasswordUser.displayName}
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

            <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs font-medium text-slate-800 space-y-1">
              <p>
                <strong>Tournament:</strong> {pendingBackup.tournament.name}
              </p>
              <p>
                <strong>Backup Revision:</strong> {pendingBackup.revision} (exported{" "}
                {new Date(pendingBackup.exportedAt).toLocaleString()})
              </p>
              <p>
                <strong>Contents:</strong> {pendingBackup.teams.length} team/BYE
                slots ·{" "}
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
                I understand this replaces all current teams and match scores
                and immediately broadcasts the restored bracket to all live
                viewers.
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
