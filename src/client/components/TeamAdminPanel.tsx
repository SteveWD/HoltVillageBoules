import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  Edit3,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  BRACKET_SIZE,
  formatMatchId,
  getSlotLockStatus,
  round1MatchToSlots,
  type BracketState,
} from "../../shared/bracket";
import type { AdminTeam } from "../../shared/types";
import {
  ApiError,
  createTeamRequest,
  deleteTeamRequest,
  fetchAdminTeams,
  swapSlotsRequest,
  toggleByeRequest,
  updateTeamRequest,
  type AdminTeamsResponse,
} from "../lib/api";

export interface TeamAdminPanelProps {
  onDataChanged: () => void;
}

type SlotFilter = "all" | "open" | "filled" | "locked";

export function TeamAdminPanel({ onDataChanged }: TeamAdminPanelProps) {
  const [data, setData] = useState<AdminTeamsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Quick-add form state
  const [newName, setNewName] = useState("");
  const [newPlayers, setNewPlayers] = useState("");
  const [newContact, setNewContact] = useState("");
  const [newSlot, setNewSlot] = useState<string>("");

  // Filter & search
  const [filter, setFilter] = useState<SlotFilter>("all");
  const [search, setSearch] = useState("");

  // Swap state
  const [swapSourceSlot, setSwapSourceSlot] = useState<number | null>(null);

  // Edit modal state
  const [editingTeam, setEditingTeam] = useState<AdminTeam | null>(null);
  const [editName, setEditName] = useState("");
  const [editPlayers, setEditPlayers] = useState("");
  const [editContact, setEditContact] = useState("");

  // Delete confirmation state
  const [confirmDeleteTeam, setConfirmDeleteTeam] = useState<AdminTeam | null>(
    null,
  );
  const [modalError, setModalError] = useState<string | null>(null);

  const loadTeams = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminTeams();
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to load team slots. Please retry.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  const bracketState = useMemo<BracketState | null>(() => {
    if (!data) return null;
    return {
      tournamentStatus: data.tournament.status,
      registrationLocked: data.tournament.registrationLocked,
      teams: data.teams.map((t) => ({
        id: t.id,
        name: t.name,
        slotNumber: t.slotNumber,
        isBye: t.isBye,
        version: t.version,
      })),
      matches: data.matches,
    };
  }, [data]);

  const teamBySlot = useMemo(() => {
    const map = new Map<number, AdminTeam>();
    for (const t of data?.teams ?? []) {
      map.set(t.slotNumber, t);
    }
    return map;
  }, [data]);

  const matchById = useMemo(() => {
    return new Map((data?.matches ?? []).map((m) => [m.id, m]));
  }, [data]);

  const stats = useMemo(() => {
    const teams = data?.teams ?? [];
    const realCount = teams.filter((t) => !t.isBye).length;
    const byeCount = teams.filter((t) => t.isBye).length;
    const openCount = BRACKET_SIZE - realCount - byeCount;
    return { realCount, byeCount, openCount };
  }, [data]);

  const showSuccess = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const slotNum =
        newSlot.trim().length > 0 ? Number(newSlot.trim()) : undefined;
      const res = await createTeamRequest({
        name: newName.trim(),
        players: newPlayers.trim() || null,
        contactNote: newContact.trim() || null,
        slotNumber: slotNum,
      });
      setNewName("");
      setNewPlayers("");
      setNewContact("");
      setNewSlot("");
      showSuccess(
        `Added "${res.team.name}" to Slot #${res.team.slotNumber}.`,
      );
      await loadTeams();
      onDataChanged();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to add team.",
      );
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = (team: AdminTeam) => {
    setEditingTeam(team);
    setEditName(team.name);
    setEditPlayers(team.players ?? "");
    setEditContact(team.contactNote ?? "");
    setModalError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeam) return;
    setBusy(true);
    setModalError(null);
    try {
      const res = await updateTeamRequest(editingTeam.id, {
        name: editName.trim(),
        players: editPlayers.trim() || null,
        contactNote: editContact.trim() || null,
        expectedVersion: editingTeam.version,
      });
      setEditingTeam(null);
      setModalError(null);
      showSuccess(`Updated "${res.team.name}".`);
      await loadTeams();
      onDataChanged();
    } catch (err) {
      setModalError(
        err instanceof ApiError ? err.message : "Failed to update team.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTeam = async (team: AdminTeam) => {
    setBusy(true);
    setModalError(null);
    try {
      await deleteTeamRequest(team.id);
      setConfirmDeleteTeam(null);
      setModalError(null);
      showSuccess(`Removed "${team.name}" from Slot #${team.slotNumber}.`);
      await loadTeams();
      onDataChanged();
    } catch (err) {
      setModalError(
        err instanceof ApiError ? err.message : "Failed to remove team.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBye = async (slotNumber: number, isBye: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await toggleByeRequest(slotNumber, isBye);
      showSuccess(
        isBye
          ? `Marked Slot #${slotNumber} as BYE.`
          : `Cleared BYE from Slot #${slotNumber}.`,
      );
      await loadTeams();
      onDataChanged();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to toggle BYE slot.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSlotSwapClick = async (targetSlot: number) => {
    if (swapSourceSlot === null) {
      setSwapSourceSlot(targetSlot);
      setError(null);
      return;
    }
    if (swapSourceSlot === targetSlot) {
      setSwapSourceSlot(null);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await swapSlotsRequest(swapSourceSlot, targetSlot);
      showSuccess(`Swapped Slot #${swapSourceSlot} and Slot #${targetSlot}.`);
      setSwapSourceSlot(null);
      await loadTeams();
      onDataChanged();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to swap slots.",
      );
    } finally {
      setBusy(false);
    }
  };

  const round1Positions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list: number[] = [];

    for (let pos = 1; pos <= 32; pos++) {
      const [slotA, slotB] = round1MatchToSlots(pos);
      const teamA = teamBySlot.get(slotA);
      const teamB = teamBySlot.get(slotB);
      const matchId = formatMatchId(1, pos);

      if (q) {
        const hay = [
          matchId,
          String(slotA),
          String(slotB),
          teamA?.name ?? "",
          teamA?.players ?? "",
          teamA?.contactNote ?? "",
          teamB?.name ?? "",
          teamB?.players ?? "",
          teamB?.contactNote ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }

      if (filter === "open" && teamA && teamB) continue;
      if (filter === "filled" && !teamA && !teamB) continue;
      if (filter === "locked" && bracketState) {
        const lockA = getSlotLockStatus(bracketState, slotA);
        const lockB = getSlotLockStatus(bracketState, slotB);
        if (!lockA.locked && !lockB.locked) continue;
      }

      list.push(pos);
    }

    return list;
  }, [search, filter, teamBySlot, bracketState]);

  if (loading && !data) {
    return (
      <div className="py-12 text-center text-sm font-semibold text-slate-600">
        Loading 64-slot team board…
      </div>
    );
  }

  const registrationLocked = data?.tournament.registrationLocked ?? false;

  return (
    <div className="space-y-5">
      {/* Progress Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-300 bg-white p-4 shadow-xs">
        <div>
          <h2 className="text-base font-extrabold text-slate-950">
            Team Registration & Round 1 Draw
          </h2>
          <p className="mt-0.5 text-sm font-semibold text-slate-700 tabular-nums">
            <span className="text-emerald-900">
              {stats.realCount} / {BRACKET_SIZE} teams entered
            </span>{" "}
            · {stats.byeCount} BYEs · {stats.openCount} open slots
          </p>
        </div>

        <div className="flex items-center gap-2">
          {registrationLocked && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-700/40 bg-amber-50 px-3 py-1 text-xs font-bold text-amber-950">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Registration Locked (typo edits still allowed)
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadTeams()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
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
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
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

      {/* Active Swap Mode Sticky Banner */}
      {swapSourceSlot !== null && (
        <div className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-emerald-800 bg-emerald-900 px-4 py-3 text-sm font-bold text-white shadow-md">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Swapping Slot #{swapSourceSlot} (
              {teamBySlot.get(swapSourceSlot)?.name ?? "Open Slot"}) — click
              "Swap Here" on any other unlocked slot.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSwapSourceSlot(null)}
            className="rounded-lg bg-white px-3 py-1 text-xs font-extrabold text-emerald-950 hover:bg-emerald-50"
          >
            Cancel Swap
          </button>
        </div>
      )}

      {/* Quick-Add Team Bar */}
      <form
        onSubmit={handleQuickAdd}
        className="rounded-2xl border border-stone-300 bg-white p-4 shadow-xs"
      >
        <div className="mb-3 flex items-center gap-2 text-sm font-extrabold text-slate-950">
          <UserPlus className="h-4 w-4 text-emerald-800" aria-hidden="true" />
          <span>Quick-Add Team</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label
              htmlFor="quick-team-name"
              className="mb-1 block text-xs font-bold text-slate-700"
            >
              Team Name *
            </label>
            <input
              id="quick-team-name"
              type="text"
              required
              minLength={2}
              maxLength={60}
              disabled={registrationLocked || busy}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Holt Flyers"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div className="sm:col-span-3">
            <label
              htmlFor="quick-team-players"
              className="mb-1 block text-xs font-bold text-slate-700"
            >
              Players (public)
            </label>
            <input
              id="quick-team-players"
              type="text"
              maxLength={120}
              disabled={registrationLocked || busy}
              value={newPlayers}
              onChange={(e) => setNewPlayers(e.target.value)}
              placeholder="Alice & Bob"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div className="sm:col-span-3">
            <label
              htmlFor="quick-team-contact"
              className="mb-1 block text-xs font-bold text-slate-700"
            >
              Contact Note (admin-only)
            </label>
            <input
              id="quick-team-contact"
              type="text"
              maxLength={500}
              disabled={registrationLocked || busy}
              value={newContact}
              onChange={(e) => setNewContact(e.target.value)}
              placeholder="Phone / paid note"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="quick-team-slot"
              className="mb-1 block text-xs font-bold text-slate-700"
            >
              Slot (auto)
            </label>
            <input
              id="quick-team-slot"
              type="number"
              min={1}
              max={64}
              disabled={registrationLocked || busy}
              value={newSlot}
              onChange={(e) => setNewSlot(e.target.value)}
              placeholder="Next"
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium tabular-nums focus:border-emerald-700 focus:outline-none disabled:bg-stone-100"
            />
          </div>
        </div>

        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            disabled={registrationLocked || busy || newName.trim().length < 2}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-emerald-900 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Team</span>
          </button>
        </div>
      </form>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", "All 32 Matches"],
              ["open", "Open Slots"],
              ["filled", "Filled"],
              ["locked", "Locked"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                filter === key
                  ? "border-emerald-900 bg-emerald-800 text-white"
                  : "border-stone-300 bg-white text-slate-800 hover:bg-stone-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by team, note, or R1-M…"
            className="w-full rounded-xl border border-stone-300 bg-white py-1.5 pl-8 pr-3 text-xs font-medium focus:border-emerald-700 focus:outline-none"
          />
        </div>
      </div>

      {/* 32-Pair Round 1 Matchup Grid */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {round1Positions.map((pos) => {
          const [slotA, slotB] = round1MatchToSlots(pos);
          const matchId = formatMatchId(1, pos);
          const match = matchById.get(matchId);
          const lockA = bracketState
            ? getSlotLockStatus(bracketState, slotA)
            : { locked: false };
          const lockB = bracketState
            ? getSlotLockStatus(bracketState, slotB)
            : { locked: false };
          const matchLocked = lockA.locked || lockB.locked;
          const lockReason = lockA.reason ?? lockB.reason;

          const renderSlotRow = (slotNum: number, pairedSlotNum: number) => {
            const team = teamBySlot.get(slotNum) ?? null;
            const pairedTeam = teamBySlot.get(pairedSlotNum) ?? null;
            const slotLock = bracketState
              ? getSlotLockStatus(bracketState, slotNum)
              : { locked: false };
            const isSwapSource = swapSourceSlot === slotNum;
            const canSwapTarget =
              swapSourceSlot !== null &&
              swapSourceSlot !== slotNum &&
              !slotLock.locked &&
              !busy;

            return (
              <div
                key={slotNum}
                data-testid={`team-slot-${slotNum}`}
                className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 ${
                  isSwapSource
                    ? "bg-emerald-50 ring-2 ring-inset ring-emerald-700"
                    : "bg-white"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <span className="mt-0.5 inline-flex h-6 w-8 shrink-0 items-center justify-center rounded-md bg-stone-100 text-xs font-extrabold tabular-nums text-slate-700">
                    #{slotNum}
                  </span>

                  <div className="min-w-0 flex-1">
                    {team ? (
                      team.isBye ? (
                        <span className="inline-flex items-center rounded-md bg-stone-200 px-2 py-0.5 text-xs font-extrabold text-slate-800">
                          {team.name}
                        </span>
                      ) : (
                        <>
                          <p className="truncate text-sm font-extrabold text-slate-950">
                            {team.name}
                          </p>
                          {team.players && (
                            <p className="truncate text-xs text-slate-600">
                              {team.players}
                            </p>
                          )}
                          {team.contactNote && (
                            <p className="mt-0.5 truncate text-[11px] font-medium text-amber-900">
                              Admin note: {team.contactNote}
                            </p>
                          )}
                        </>
                      )
                    ) : (
                      <span className="text-sm font-medium italic text-slate-400">
                        Open slot
                      </span>
                    )}
                  </div>
                </div>

                {/* Slot Actions */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {canSwapTarget ? (
                    <button
                      type="button"
                      onClick={() => void handleSlotSwapClick(slotNum)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-800 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-emerald-900"
                    >
                      <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                      Swap Here
                    </button>
                  ) : team ? (
                    team.isBye ? (
                      <>
                        <button
                          type="button"
                          disabled={slotLock.locked || busy}
                          onClick={() => void handleSlotSwapClick(slotNum)}
                          className="rounded-lg border border-stone-300 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100 disabled:opacity-40"
                        >
                          {isSwapSource ? "Cancel" : "Swap"}
                        </button>
                        <button
                          type="button"
                          disabled={slotLock.locked || busy}
                          onClick={() => void handleToggleBye(slotNum, false)}
                          className="rounded-lg border border-rose-700/30 bg-rose-50 px-2 py-1 text-xs font-bold text-rose-900 hover:bg-rose-100 disabled:opacity-40"
                        >
                          Clear BYE
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openEditModal(team)}
                          title="Edit team details"
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100 disabled:opacity-40"
                        >
                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={slotLock.locked || busy}
                          onClick={() => void handleSlotSwapClick(slotNum)}
                          title={slotLock.reason ?? "Swap with another slot"}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-100 disabled:opacity-40"
                        >
                          <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                          {isSwapSource ? "Cancel" : "Swap"}
                        </button>
                        <button
                          type="button"
                          disabled={slotLock.locked || busy}
                          onClick={() => {
                            setModalError(null);
                            setConfirmDeleteTeam(team);
                          }}
                          title={slotLock.reason ?? "Remove team"}
                          className="inline-flex items-center rounded-lg border border-rose-700/30 bg-rose-50 p-1.5 text-rose-900 hover:bg-rose-100 disabled:opacity-40"
                          aria-label={`Remove ${team.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    )
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={slotLock.locked || busy}
                        onClick={() => {
                          setNewSlot(String(slotNum));
                          document.getElementById("quick-team-name")?.focus();
                        }}
                        className="rounded-lg border border-emerald-800/40 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-950 hover:bg-emerald-100 disabled:opacity-40"
                      >
                        Add Here
                      </button>
                      <button
                        type="button"
                        disabled={
                          slotLock.locked || busy || pairedTeam?.isBye === true
                        }
                        title={
                          pairedTeam?.isBye
                            ? "Paired slot is already a BYE"
                            : (slotLock.reason ?? "Mark slot as BYE")
                        }
                        onClick={() => void handleToggleBye(slotNum, true)}
                        className="rounded-lg border border-stone-300 bg-stone-50 px-2 py-1 text-xs font-bold text-slate-800 hover:bg-stone-200/70 disabled:opacity-40"
                      >
                        Mark BYE
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          };

          return (
            <div
              key={matchId}
              className="overflow-hidden rounded-xl border border-stone-300 bg-white shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-100/80 px-3 py-1.5">
                <span className="text-xs font-extrabold text-slate-800">
                  {matchId} · Slots #{slotA} vs #{slotB}
                </span>
                <div className="flex items-center gap-1.5">
                  {matchLocked && (
                    <span
                      title={lockReason}
                      className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-950"
                    >
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      Locked
                    </span>
                  )}
                  <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold uppercase text-slate-700">
                    {match?.status ?? "pending"}
                  </span>
                </div>
              </div>
              {matchLocked && lockReason && (
                <div className="border-b border-stone-200 bg-amber-50/70 px-3 py-1 text-[11px] font-semibold text-amber-950">
                  {lockReason}
                </div>
              )}
              <div className="divide-y divide-stone-200">
                {renderSlotRow(slotA, slotB)}
                {renderSlotRow(slotB, slotA)}
              </div>
            </div>
          );
        })}
      </div>

      {/* Edit Team Modal */}
      {editingTeam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-team-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-300 bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3
                id="edit-team-title"
                className="text-lg font-extrabold text-slate-950"
              >
                Edit Slot #{editingTeam.slotNumber}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setEditingTeam(null);
                  setModalError(null);
                }}
                aria-label="Close"
                className="rounded-lg p-1 text-slate-600 hover:bg-stone-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveEdit} className="space-y-3.5">
              <div>
                <label
                  htmlFor="edit-team-name"
                  className="mb-1 block text-xs font-bold uppercase text-slate-700"
                >
                  Team Name
                </label>
                <input
                  id="edit-team-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={60}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="edit-team-players"
                  className="mb-1 block text-xs font-bold uppercase text-slate-700"
                >
                  Players (public)
                </label>
                <input
                  id="edit-team-players"
                  type="text"
                  maxLength={120}
                  value={editPlayers}
                  onChange={(e) => setEditPlayers(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="edit-team-contact"
                  className="mb-1 block text-xs font-bold uppercase text-slate-700"
                >
                  Contact Note (admin-only)
                </label>
                <input
                  id="edit-team-contact"
                  type="text"
                  maxLength={500}
                  value={editContact}
                  onChange={(e) => setEditContact(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingTeam(null);
                    setModalError(null);
                  }}
                  className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-bold text-slate-800 hover:bg-stone-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-xl bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
                >
                  {busy ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove Team Confirmation Modal */}
      {confirmDeleteTeam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl border border-stone-300 bg-white p-6 shadow-xl">
            <h3 className="text-base font-extrabold text-slate-950">
              Remove "{confirmDeleteTeam.name}"?
            </h3>
            <p className="mt-1.5 text-sm text-slate-700">
              This will empty Slot #{confirmDeleteTeam.slotNumber}. You can add
              another team or mark it as a BYE afterward.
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
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteTeam(null);
                  setModalError(null);
                }}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-bold text-slate-800 hover:bg-stone-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeleteTeam(confirmDeleteTeam)}
                className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {busy ? "Removing…" : "Confirm Remove"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
