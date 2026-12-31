import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Flag,
  Lock,
  MapPin,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  Trophy,
  WifiOff,
  X,
} from "lucide-react";
import {
  MAX_SCORE,
  MIN_SCORE,
  ROUND_NAMES,
  ROUND_SHORT_NAMES,
  isMatchActiveOrCompleted,
} from "../../shared/bracket";
import type {
  AuthUser,
  PublicMatch,
  PublicSnapshot,
  PublicTeam,
  RoundNumber,
} from "../../shared/types";
import {
  ApiError,
  createIdempotencyKey,
  endMatchRequest,
  pauseMatchRequest,
  resumeMatchRequest,
  setMatchScoreRequest,
  startMatchRequest,
  undoMatchScoreRequest,
  updateLiveScoreRequest,
} from "../lib/api";

export interface ScoreAdminPanelProps {
  currentUser: AuthUser;
  snapshot: PublicSnapshot;
  onDataChanged: () => void;
}

type ScopeFilter = "mine" | "all";
type StatusFilter = "active_ready" | "completed" | "all";
type LifecycleAction =
  | "start"
  | "live"
  | "pause"
  | "resume"
  | "end"
  | "amend"
  | "undo";

const ROUNDS: readonly RoundNumber[] = [1, 2, 3, 4, 5, 6];

interface MatchModalDraft {
  matchId: string;
  match: PublicMatch;
  expectedVersion: number;
  scoreA: string;
  scoreB: string;
  liveKey: string;
  endKey: string;
  pauseKey: string;
  resumeKey: string;
  amendKey: string;
  undoKey: string;
}

interface ConflictState {
  action: LifecycleAction;
  latestMatch: PublicMatch;
  message: string;
}

function parseScoreInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < MIN_SCORE || num > MAX_SCORE) return null;
  return num;
}

function matchSortPriority(match: PublicMatch): number {
  switch (match.status) {
    case "in_progress":
      return 0;
    case "paused":
      return 1;
    case "ready":
      return 2;
    case "completed":
      return 3;
    case "pending":
      return 4;
    default:
      return 5;
  }
}

export function ScoreAdminPanel({
  currentUser,
  snapshot,
  onDataChanged,
}: ScoreAdminPanelProps) {
  const isSuperAdmin = currentUser.role === "super_admin";
  const assignedPitch = currentUser.assignedPitch;

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>(
    isSuperAdmin ? "all" : "mine",
  );
  const [statusFilter, setStatusFilter] =
    useState<StatusFilter>("active_ready");
  const [roundFilter, setRoundFilter] = useState<RoundNumber | "all">("all");
  const [search, setSearch] = useState("");

  // Active match lifecycle / scoring modal state
  const [draft, setDraft] = useState<MatchModalDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startingMatchId, setStartingMatchId] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [topError, setTopError] = useState<string | null>(null);
  const [networkRetryAction, setNetworkRetryAction] =
    useState<LifecycleAction | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);

  // 409 Conflict dialog state
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  // Top-level success toast
  const [notice, setNotice] = useState<string | null>(null);

  // Preserve Start Match Idempotency-Key across retries on dropped mobile signal
  const startIdempotencyKeysRef = useRef<Map<string, string>>(new Map());

  const teamById = useMemo(
    () => new Map<string, PublicTeam>(snapshot.teams.map((t) => [t.id, t])),
    [snapshot.teams],
  );

  const matchById = useMemo(
    () => new Map<string, PublicMatch>(snapshot.matches.map((m) => [m.id, m])),
    [snapshot.matches],
  );

  const pitchNameById = useMemo(
    () => new Map<string, string>((snapshot.pitches ?? []).map((p) => [p.id, p.name])),
    [snapshot.pitches],
  );

  // Map of pitchId -> currently in_progress match on that pitch
  const activeMatchByPitchId = useMemo(() => {
    const map = new Map<string, PublicMatch>();
    for (const m of snapshot.matches) {
      if (m.status === "in_progress" && m.pitchId) {
        map.set(m.pitchId, m);
      }
    }
    return map;
  }, [snapshot.matches]);

  const canManageMatch = (match: PublicMatch): boolean => {
    if (isSuperAdmin) return true;
    return assignedPitch !== null && match.pitchId === assignedPitch.id;
  };

  // Referee's currently active in_progress match (or first live match for Super Admin)
  const myActiveMatch = useMemo(() => {
    if (!isSuperAdmin) {
      if (!assignedPitch) return null;
      return activeMatchByPitchId.get(assignedPitch.id) ?? null;
    }
    return (
      snapshot.matches.find((m) => m.status === "in_progress") ?? null
    );
  }, [isSuperAdmin, assignedPitch, activeMatchByPitchId, snapshot.matches]);

  const scopeMatches = useMemo(() => {
    if (scopeFilter === "all" || isSuperAdmin) {
      return snapshot.matches;
    }
    if (!assignedPitch) {
      return [];
    }
    return snapshot.matches.filter((m) => m.pitchId === assignedPitch.id);
  }, [snapshot.matches, scopeFilter, isSuperAdmin, assignedPitch]);

  const counts = useMemo(() => {
    let activeReady = 0;
    let live = 0;
    let paused = 0;
    let ready = 0;
    let completed = 0;
    for (const m of scopeMatches) {
      if (m.status === "in_progress") {
        live += 1;
        activeReady += 1;
      } else if (m.status === "paused") {
        paused += 1;
        activeReady += 1;
      } else if (m.status === "ready") {
        ready += 1;
        activeReady += 1;
      } else if (m.status === "completed") {
        completed += 1;
      }
    }
    return { activeReady, live, paused, ready, completed, total: scopeMatches.length };
  }, [scopeMatches]);

  const filteredMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopeMatches
      .filter((m) => {
        if (
          statusFilter === "active_ready" &&
          m.status !== "in_progress" &&
          m.status !== "paused" &&
          m.status !== "ready"
        ) {
          return false;
        }
        if (statusFilter === "completed" && m.status !== "completed") {
          return false;
        }
        if (roundFilter !== "all" && m.round !== roundFilter) return false;
        if (q) {
          const teamAName = m.teamAId
            ? (teamById.get(m.teamAId)?.name ?? "")
            : "";
          const teamBName = m.teamBId
            ? (teamById.get(m.teamBId)?.name ?? "")
            : "";
          const pitchName = m.pitchId ? (pitchNameById.get(m.pitchId) ?? "") : "";
          const hay =
            `${m.id} #${m.matchNumber} ${pitchName} ${teamAName} ${teamBName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          matchSortPriority(a) - matchSortPriority(b) ||
          a.round - b.round ||
          a.matchNumber - b.matchNumber,
      );
  }, [scopeMatches, statusFilter, roundFilter, search, teamById, pitchNameById]);

  const openMatchModal = (match: PublicMatch) => {
    setDraft({
      matchId: match.id,
      match,
      expectedVersion: match.version,
      scoreA: match.scoreA !== null ? String(match.scoreA) : "0",
      scoreB: match.scoreB !== null ? String(match.scoreB) : "0",
      liveKey: createIdempotencyKey(),
      endKey: createIdempotencyKey(),
      pauseKey: createIdempotencyKey(),
      resumeKey: createIdempotencyKey(),
      amendKey: createIdempotencyKey(),
      undoKey: createIdempotencyKey(),
    });
    setModalError(null);
    setTopError(null);
    setNetworkRetryAction(null);
    setConfirmEnd(false);
    setConfirmUndo(false);
    setConflict(null);
  };

  const closeModal = () => {
    setDraft(null);
    setModalError(null);
    setNetworkRetryAction(null);
    setConfirmEnd(false);
    setConfirmUndo(false);
    setConflict(null);
  };

  const updateDraftScore = (side: "A" | "B", rawValue: string) => {
    const cleaned = rawValue.replace(/[^\d]/g, "").slice(0, 2);
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            scoreA: side === "A" ? cleaned : prev.scoreA,
            scoreB: side === "B" ? cleaned : prev.scoreB,
            liveKey: createIdempotencyKey(),
            endKey: createIdempotencyKey(),
            amendKey: createIdempotencyKey(),
          }
        : null,
    );
    setModalError(null);
    setNetworkRetryAction(null);
    setConfirmEnd(false);
  };

  const stepScore = (side: "A" | "B", delta: number) => {
    setDraft((prev) => {
      if (!prev) return null;
      const currentRaw = side === "A" ? prev.scoreA : prev.scoreB;
      const currentNum = currentRaw === "" ? 0 : Number(currentRaw);
      const nextNum = Math.min(
        MAX_SCORE,
        Math.max(MIN_SCORE, currentNum + delta),
      );
      return {
        ...prev,
        scoreA: side === "A" ? String(nextNum) : prev.scoreA,
        scoreB: side === "B" ? String(nextNum) : prev.scoreB,
        liveKey: createIdempotencyKey(),
        endKey: createIdempotencyKey(),
        amendKey: createIdempotencyKey(),
      };
    });
    setModalError(null);
    setNetworkRetryAction(null);
    setConfirmEnd(false);
  };

  const handleStartMatch = async (match: PublicMatch) => {
    setStartingMatchId(match.id);
    setTopError(null);
    const cacheKey = `${match.id}:${match.version}`;
    let idempotencyKey = startIdempotencyKeysRef.current.get(cacheKey);
    if (!idempotencyKey) {
      idempotencyKey = createIdempotencyKey();
      startIdempotencyKeysRef.current.set(cacheKey, idempotencyKey);
    }

    try {
      const res = await startMatchRequest(
        match.id,
        match.version,
        idempotencyKey,
      );
      startIdempotencyKeysRef.current.delete(cacheKey);
      const pitchName = match.pitchId
        ? (pitchNameById.get(match.pitchId) ?? "assigned pitch")
        : "pitch";
      setNotice(`Started ${match.id} on ${pitchName}. Match is now LIVE.`);
      onDataChanged();
      // Open live controls immediately with the newly started match state
      openMatchModal(res.match);
    } catch (err) {
      if (err instanceof ApiError) {
        if (!err.isNetworkError) {
          startIdempotencyKeysRef.current.delete(cacheKey);
        }
        setTopError(err.message);
      } else {
        setTopError(
          "Unable to start match. Please check your connection and retry.",
        );
      }
    } finally {
      setStartingMatchId(null);
    }
  };

  const activeMatch = useMemo(() => {
    if (!draft) return null;
    const fromSnapshot = matchById.get(draft.matchId) ?? null;
    if (!fromSnapshot) return draft.match;
    return fromSnapshot.version >= draft.match.version
      ? fromSnapshot
      : draft.match;
  }, [draft, matchById]);
  const activeTeamA = activeMatch?.teamAId
    ? (teamById.get(activeMatch.teamAId) ?? null)
    : null;
  const activeTeamB = activeMatch?.teamBId
    ? (teamById.get(activeMatch.teamBId) ?? null)
    : null;
  const activePitchName = activeMatch?.pitchId
    ? (pitchNameById.get(activeMatch.pitchId) ?? null)
    : null;

  const parsedScoreA = draft ? parseScoreInput(draft.scoreA) : null;
  const parsedScoreB = draft ? parseScoreInput(draft.scoreB) : null;
  const isTied =
    parsedScoreA !== null &&
    parsedScoreB !== null &&
    parsedScoreA === parsedScoreB;

  const previewWinner = useMemo(() => {
    if (
      !activeMatch ||
      parsedScoreA === null ||
      parsedScoreB === null ||
      parsedScoreA === parsedScoreB
    ) {
      return null;
    }
    return parsedScoreA > parsedScoreB ? activeTeamA : activeTeamB;
  }, [activeMatch, parsedScoreA, parsedScoreB, activeTeamA, activeTeamB]);

  const parentMatch = activeMatch?.nextMatchId
    ? (matchById.get(activeMatch.nextMatchId) ?? null)
    : null;

  const willBlockDownstream =
    activeMatch?.status === "completed" &&
    previewWinner !== null &&
    previewWinner.id !== activeMatch.winnerTeamId &&
    parentMatch !== null &&
    isMatchActiveOrCompleted(parentMatch.status);

  const otherActiveOnActivePitch =
    activeMatch?.pitchId
      ? (() => {
          const busy = activeMatchByPitchId.get(activeMatch.pitchId);
          return busy && busy.id !== activeMatch.id ? busy : null;
        })()
      : null;

  const handleModalError = (err: unknown, action: LifecycleAction) => {
    if (err instanceof ApiError) {
      if (err.isNetworkError) {
        setModalError(
          "Signal dropped while saving. Your entry is preserved below — tap Retry to safely resend with the same Idempotency-Key.",
        );
        setNetworkRetryAction(action);
      } else if (
        err.status === 409 &&
        err.code === "VERSION_CONFLICT" &&
        err.latestMatch
      ) {
        setConflict({
          action,
          latestMatch: err.latestMatch,
          message: err.message,
        });
      } else {
        setModalError(err.message);
      }
    } else {
      setModalError("Unexpected error. Please retry.");
      setNetworkRetryAction(action);
    }
  };

  const handleSaveLiveScore = async () => {
    if (!draft || !activeMatch) return;
    if (parsedScoreA === null || parsedScoreB === null) {
      setModalError("Enter integer scores between 0 and 99 for both teams.");
      return;
    }

    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      const res = await updateLiveScoreRequest(
        draft.matchId,
        {
          scoreA: parsedScoreA,
          scoreB: parsedScoreB,
          expectedVersion: draft.expectedVersion,
        },
        draft.liveKey,
      );
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              match: res.match,
              expectedVersion: res.match.version,
              liveKey: createIdempotencyKey(),
              endKey: createIdempotencyKey(),
              pauseKey: createIdempotencyKey(),
              resumeKey: createIdempotencyKey(),
            }
          : null,
      );
      setNotice(
        `Live score updated for ${activeMatch.id}: ${activeTeamA?.name ?? "Team A"} ${parsedScoreA} – ${parsedScoreB} ${activeTeamB?.name ?? "Team B"}.`,
      );
      onDataChanged();
    } catch (err) {
      handleModalError(err, "live");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePauseMatch = async () => {
    if (!draft || !activeMatch) return;
    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      const res = await pauseMatchRequest(
        draft.matchId,
        draft.expectedVersion,
        draft.pauseKey,
      );
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              match: res.match,
              expectedVersion: res.match.version,
              pauseKey: createIdempotencyKey(),
              resumeKey: createIdempotencyKey(),
              liveKey: createIdempotencyKey(),
              endKey: createIdempotencyKey(),
            }
          : null,
      );
      setNotice(`Paused ${activeMatch.id}. Pitch is now free if needed.`);
      onDataChanged();
    } catch (err) {
      handleModalError(err, "pause");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResumeMatch = async () => {
    if (!draft || !activeMatch) return;
    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      const res = await resumeMatchRequest(
        draft.matchId,
        draft.expectedVersion,
        draft.resumeKey,
      );
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              match: res.match,
              expectedVersion: res.match.version,
              pauseKey: createIdempotencyKey(),
              resumeKey: createIdempotencyKey(),
              liveKey: createIdempotencyKey(),
              endKey: createIdempotencyKey(),
            }
          : null,
      );
      setNotice(`Resumed ${activeMatch.id} — match is LIVE again.`);
      onDataChanged();
    } catch (err) {
      handleModalError(err, "resume");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEndMatch = async () => {
    if (!draft || !activeMatch) return;
    if (parsedScoreA === null || parsedScoreB === null) {
      setModalError("Enter integer scores between 0 and 99 for both teams.");
      return;
    }
    if (parsedScoreA === parsedScoreB) {
      setModalError("Knockout matches cannot end in a tie.");
      return;
    }

    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      await endMatchRequest(
        draft.matchId,
        {
          scoreA: parsedScoreA,
          scoreB: parsedScoreB,
          expectedVersion: draft.expectedVersion,
        },
        draft.endKey,
      );
      setNotice(
        `Ended ${activeMatch.id}: ${activeTeamA?.name ?? "Team A"} ${parsedScoreA} – ${parsedScoreB} ${activeTeamB?.name ?? "Team B"}. Winner advanced!`,
      );
      closeModal();
      onDataChanged();
    } catch (err) {
      handleModalError(err, "end");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAmendScore = async () => {
    if (!draft || !activeMatch) return;
    if (parsedScoreA === null || parsedScoreB === null) {
      setModalError("Enter integer scores between 0 and 99 for both teams.");
      return;
    }
    if (parsedScoreA === parsedScoreB) {
      setModalError("Knockout matches cannot end in a tie.");
      return;
    }

    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      await setMatchScoreRequest(
        draft.matchId,
        {
          scoreA: parsedScoreA,
          scoreB: parsedScoreB,
          expectedVersion: draft.expectedVersion,
        },
        draft.amendKey,
      );
      setNotice(
        `Amended final score for ${activeMatch.id}: ${activeTeamA?.name ?? "Team A"} ${parsedScoreA} – ${parsedScoreB} ${activeTeamB?.name ?? "Team B"}.`,
      );
      closeModal();
      onDataChanged();
    } catch (err) {
      handleModalError(err, "amend");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUndoScore = async () => {
    if (!draft || !activeMatch) return;
    setSubmitting(true);
    setModalError(null);
    setNetworkRetryAction(null);
    try {
      await undoMatchScoreRequest(
        draft.matchId,
        draft.expectedVersion,
        draft.undoKey,
      );
      setNotice(`Cleared score for ${activeMatch.id} (reset to Ready).`);
      closeModal();
      onDataChanged();
    } catch (err) {
      handleModalError(err, "undo");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReloadConflict = () => {
    if (!conflict || !draft) return;
    setDraft({
      ...draft,
      match: conflict.latestMatch,
      expectedVersion: conflict.latestMatch.version,
      scoreA:
        conflict.latestMatch.scoreA !== null
          ? String(conflict.latestMatch.scoreA)
          : draft.scoreA,
      scoreB:
        conflict.latestMatch.scoreB !== null
          ? String(conflict.latestMatch.scoreB)
          : draft.scoreB,
      liveKey: createIdempotencyKey(),
      endKey: createIdempotencyKey(),
      pauseKey: createIdempotencyKey(),
      resumeKey: createIdempotencyKey(),
      amendKey: createIdempotencyKey(),
      undoKey: createIdempotencyKey(),
    });
    setConfirmEnd(false);
    setConfirmUndo(false);
    setNetworkRetryAction(null);
    setConflict(null);
    setModalError(null);
    onDataChanged();
  };

  return (
    <div className="space-y-4">
      {/* Assigned Pitch Banner (RE-003) */}
      {!isSuperAdmin ? (
        assignedPitch ? (
          <div
            data-testid="referee-pitch-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-emerald-700 bg-emerald-50 px-4 py-3.5 shadow-xs"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-800 text-white">
                <MapPin className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
                  Your Assigned Pitch
                </p>
                <h2 className="text-lg font-extrabold text-slate-950">
                  {assignedPitch.name}
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={onDataChanged}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-800/30 bg-white px-3 py-1.5 text-xs font-bold text-emerald-950 hover:bg-emerald-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Sync Latest
            </button>
          </div>
        ) : (
          <div
            data-testid="referee-pitch-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-500 bg-amber-50 px-4 py-3.5 shadow-xs"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-sm font-extrabold text-amber-950">
                  No Pitch Assigned Yet
                </h2>
                <p className="text-xs font-medium text-amber-900">
                  Ask a Super Admin to assign you to a pitch before you can
                  start or score matches.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDataChanged}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-700/30 bg-white px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>
          </div>
        )
      ) : (
        <div
          data-testid="referee-pitch-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-300 bg-white p-4 shadow-xs"
        >
          <div className="flex items-center gap-2.5">
            <Shield className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <div>
              <h2 className="text-base font-extrabold text-slate-950">
                Referee & Match Scoring Portal (Super Admin Override)
              </h2>
              <p className="text-xs font-semibold text-slate-600 tabular-nums">
                {counts.live} live · {counts.paused} paused · {counts.ready} ready
                · {counts.completed} completed · Rev {snapshot.revision}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDataChanged}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Sync Latest
          </button>
        </div>
      )}

      {/* Sticky Active Match Banner (RE-004) */}
      {myActiveMatch && (
        <div
          data-testid="active-match-banner"
          className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-rose-500 bg-rose-50 px-4 py-3 shadow-md"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-extrabold uppercase text-white">
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-white"
                aria-hidden="true"
              />
              Active Match
            </span>
            <span className="font-extrabold text-slate-950">
              {myActiveMatch.id}
            </span>
            {myActiveMatch.pitchId && (
              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-950">
                {pitchNameById.get(myActiveMatch.pitchId) ?? "Pitch"}
              </span>
            )}
            <span className="font-bold text-slate-900">
              {myActiveMatch.teamAId
                ? (teamById.get(myActiveMatch.teamAId)?.name ?? "Team A")
                : "TBD"}{" "}
              <span className="mx-1 rounded bg-white px-2 py-0.5 font-extrabold tabular-nums ring-1 ring-rose-300">
                {myActiveMatch.scoreA ?? 0} – {myActiveMatch.scoreB ?? 0}
              </span>{" "}
              {myActiveMatch.teamBId
                ? (teamById.get(myActiveMatch.teamBId)?.name ?? "Team B")
                : "TBD"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openMatchModal(myActiveMatch)}
            className="rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-rose-800"
          >
            Open Live Controls
          </button>
        </div>
      )}

      {topError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-900"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{topError}</span>
          </div>
          <button
            type="button"
            onClick={() => setTopError(null)}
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
            aria-label="Dismiss"
            className="rounded p-0.5 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Filter Bar: My Matches / All Matches + Status + Round + Search */}
      <div className="space-y-2.5 rounded-2xl border border-stone-300 bg-white p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Scope Filter for Referees (RE-002) */}
            {!isSuperAdmin && (
              <div
                className="inline-flex rounded-xl border border-stone-300 bg-stone-100 p-0.5"
                role="group"
                aria-label="Match ownership filter"
              >
                <button
                  type="button"
                  onClick={() => setScopeFilter("mine")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                    scopeFilter === "mine"
                      ? "bg-emerald-800 text-white shadow-xs"
                      : "text-slate-700 hover:bg-stone-200"
                  }`}
                >
                  My Matches
                </button>
                <button
                  type="button"
                  onClick={() => setScopeFilter("all")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                    scopeFilter === "all"
                      ? "bg-emerald-800 text-white shadow-xs"
                      : "text-slate-700 hover:bg-stone-200"
                  }`}
                >
                  All Matches
                </button>
              </div>
            )}

            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Status filter"
            >
              {(
                [
                  ["active_ready", `Active & Ready (${counts.activeReady})`],
                  ["completed", `Completed (${counts.completed})`],
                  ["all", `All (${counts.total})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`rounded-full border px-3 py-1.5 text-xs font-extrabold transition ${
                    statusFilter === key
                      ? "border-emerald-900 bg-emerald-800 text-white"
                      : "border-stone-300 bg-stone-50 text-slate-800 hover:bg-stone-100"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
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
              placeholder="Search team, pitch, or R1-M01…"
              className="w-full rounded-xl border border-stone-300 bg-stone-50 py-1.5 pl-8 pr-3 text-xs font-medium focus:border-emerald-700 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label="Round filter"
        >
          <button
            type="button"
            onClick={() => setRoundFilter("all")}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
              roundFilter === "all"
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-stone-300 bg-white text-slate-700 hover:bg-stone-100"
            }`}
          >
            All Rounds
          </button>
          {ROUNDS.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRoundFilter(r)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                roundFilter === r
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-stone-300 bg-white text-slate-700 hover:bg-stone-100"
              }`}
            >
              {ROUND_SHORT_NAMES[r]}
            </button>
          ))}
        </div>
      </div>

      {/* Match Cards List */}
      {filteredMatches.length === 0 ? (
        <div className="rounded-2xl border border-stone-300 bg-white p-8 text-center text-sm font-semibold text-slate-600">
          {scopeFilter === "mine" && !isSuperAdmin && assignedPitch
            ? `No matches on ${assignedPitch.name} match the current filter.`
            : scopeFilter === "mine" && !isSuperAdmin && !assignedPitch
              ? "No matches assigned yet — once a Super Admin assigns you a pitch and schedules matches on it, they will appear here."
              : "No matches match the current filter."}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filteredMatches.map((match) => {
            const teamA = match.teamAId
              ? (teamById.get(match.teamAId) ?? null)
              : null;
            const teamB = match.teamBId
              ? (teamById.get(match.teamBId) ?? null)
              : null;
            const pitchName = match.pitchId
              ? (pitchNameById.get(match.pitchId) ?? null)
              : null;
            const isMyMatch =
              !isSuperAdmin &&
              assignedPitch !== null &&
              match.pitchId === assignedPitch.id;
            const editable = canManageMatch(match);

            const busyOnPitch =
              match.pitchId ? activeMatchByPitchId.get(match.pitchId) : undefined;
            const blockedStartReason = !match.pitchId
              ? "Assign a pitch first"
              : busyOnPitch && busyOnPitch.id !== match.id
                ? `Finish or pause ${busyOnPitch.id} first`
                : !isSuperAdmin && myActiveMatch && myActiveMatch.id !== match.id
                  ? `Finish or pause ${myActiveMatch.id} first`
                  : null;

            const isDecided =
              match.status === "completed" || match.status === "bye";

            return (
              <div
                key={match.id}
                data-testid={`score-match-${match.id}`}
                data-owned={isMyMatch ? "true" : "false"}
                className={`flex flex-col justify-between overflow-hidden rounded-xl border bg-white shadow-xs ${
                  match.status === "in_progress"
                    ? "border-rose-500 ring-2 ring-rose-200"
                    : isMyMatch
                      ? "border-emerald-700/60 border-l-4 border-l-emerald-700"
                      : "border-stone-300"
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-stone-200 bg-stone-100/80 px-3 py-1.5 text-xs font-bold text-slate-700">
                    <span>
                      #{match.matchNumber} · {match.id} (
                      {ROUND_SHORT_NAMES[match.round]})
                    </span>
                    <div className="flex items-center gap-1.5">
                      {match.status !== "bye" && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${
                            pitchName
                              ? "bg-sky-100 text-sky-950"
                              : "bg-stone-200 text-slate-600"
                          }`}
                        >
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          {pitchName ?? "Pitch TBD"}
                        </span>
                      )}
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase ${
                          match.status === "in_progress"
                            ? "bg-rose-600 text-white"
                            : match.status === "paused"
                              ? "bg-amber-200 text-amber-950"
                              : match.status === "ready"
                                ? "bg-amber-100 text-amber-950"
                                : match.status === "completed"
                                  ? "bg-emerald-100 text-emerald-950"
                                  : "bg-stone-200 text-slate-700"
                        }`}
                      >
                        {match.status === "in_progress"
                          ? "LIVE"
                          : match.status === "completed"
                            ? "FINAL"
                            : match.status}
                      </span>
                    </div>
                  </div>

                  <div className="divide-y divide-stone-200">
                    <div
                      className={`flex items-center justify-between px-3 py-2.5 text-sm ${
                        isDecided &&
                        match.winnerTeamId === match.teamAId &&
                        match.teamAId
                          ? "bg-emerald-50 font-extrabold text-slate-950"
                          : "font-semibold text-slate-900"
                      }`}
                    >
                      <span className="truncate">
                        {teamA ? teamA.name : "TBD"}
                      </span>
                      <span className="ml-2 font-extrabold tabular-nums">
                        {match.scoreA ?? "—"}
                      </span>
                    </div>
                    <div
                      className={`flex items-center justify-between px-3 py-2.5 text-sm ${
                        isDecided &&
                        match.winnerTeamId === match.teamBId &&
                        match.teamBId
                          ? "bg-emerald-50 font-extrabold text-slate-950"
                          : "font-semibold text-slate-900"
                      }`}
                    >
                      <span className="truncate">
                        {teamB ? teamB.name : "TBD"}
                      </span>
                      <span className="ml-2 font-extrabold tabular-nums">
                        {match.scoreB ?? "—"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="border-t border-stone-200 bg-stone-50 p-2.5">
                  {!editable ? (
                    <p className="flex items-center justify-center gap-1 py-1 text-center text-xs font-semibold text-slate-500">
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      {match.pitchId
                        ? "Another pitch (read-only)"
                        : "Pitch not assigned (read-only)"}
                    </p>
                  ) : match.status === "ready" ? (
                    <div>
                      <button
                        type="button"
                        disabled={
                          blockedStartReason !== null ||
                          startingMatchId === match.id
                        }
                        onClick={() => void handleStartMatch(match)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-800 py-2.5 text-xs font-extrabold text-white transition hover:bg-emerald-900 disabled:opacity-45"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        {startingMatchId === match.id
                          ? "Starting Match…"
                          : "Start Match"}
                      </button>
                      {blockedStartReason && (
                        <p className="mt-1.5 text-center text-[11px] font-semibold text-amber-900">
                          {blockedStartReason}
                        </p>
                      )}
                    </div>
                  ) : match.status === "in_progress" ||
                    match.status === "paused" ? (
                    <button
                      type="button"
                      onClick={() => openMatchModal(match)}
                      className={`w-full rounded-xl py-2.5 text-xs font-extrabold text-white transition ${
                        match.status === "in_progress"
                          ? "bg-rose-700 hover:bg-rose-800"
                          : "bg-amber-600 hover:bg-amber-700"
                      }`}
                    >
                      {match.status === "in_progress"
                        ? "Live Score / Pause / End"
                        : "Resume / Score / End"}
                    </button>
                  ) : match.status === "completed" ? (
                    <button
                      type="button"
                      onClick={() => openMatchModal(match)}
                      className="w-full rounded-xl border border-stone-300 bg-white py-2.5 text-xs font-extrabold text-slate-900 transition hover:bg-stone-100"
                    >
                      Amend Final Score / Undo
                    </button>
                  ) : (
                    <p className="py-1 text-center text-xs font-semibold text-slate-500">
                      {match.status === "bye"
                        ? "BYE auto-advance"
                        : "Waiting for both teams"}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Touch-Friendly Match Lifecycle & Scoring Modal */}
      {draft && activeMatch && !conflict && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="score-modal-title"
        >
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl border border-stone-300 bg-white p-5 shadow-2xl sm:p-6">
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">
                    {ROUND_NAMES[activeMatch.round]} · #{activeMatch.matchNumber}
                  </p>
                  {activePitchName && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-950">
                      <MapPin className="h-3 w-3" aria-hidden="true" />
                      {activePitchName}
                    </span>
                  )}
                </div>
                <h3
                  id="score-modal-title"
                  className="mt-0.5 flex items-center gap-2 text-lg font-extrabold text-slate-950"
                >
                  <span>
                    {activeMatch.status === "completed"
                      ? `Amend ${activeMatch.id}`
                      : `Manage ${activeMatch.id}`}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase ${
                      activeMatch.status === "in_progress"
                        ? "bg-rose-600 text-white"
                        : activeMatch.status === "paused"
                          ? "bg-amber-200 text-amber-950"
                          : "bg-emerald-100 text-emerald-950"
                    }`}
                  >
                    {activeMatch.status === "in_progress"
                      ? "LIVE"
                      : activeMatch.status === "paused"
                        ? "PAUSED"
                        : "FINAL"}
                  </span>
                </h3>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close score modal"
                className="rounded-lg p-1.5 text-slate-600 hover:bg-stone-100"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-900"
              >
                {networkRetryAction !== null ? (
                  <WifiOff
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span>{modalError}</span>
              </div>
            )}

            {/* Touch-Friendly Numeric Inputs */}
            <div className="space-y-3">
              {(
                [
                  {
                    side: "A" as const,
                    team: activeTeamA,
                    value: draft.scoreA,
                    inputId: "score-input-a",
                  },
                  {
                    side: "B" as const,
                    team: activeTeamB,
                    value: draft.scoreB,
                    inputId: "score-input-b",
                  },
                ] as const
              ).map(({ side, team, value, inputId }) => (
                <div
                  key={side}
                  className="rounded-xl border border-stone-300 bg-stone-50 p-3"
                >
                  <label
                    htmlFor={inputId}
                    className="mb-2 block text-sm font-extrabold text-slate-950"
                  >
                    {team?.name ?? `Team ${side}`}
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => stepScore(side, -1)}
                      aria-label={`Decrease score for ${team?.name ?? side}`}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-stone-300 bg-white text-slate-900 active:scale-95"
                    >
                      <Minus className="h-5 w-5" aria-hidden="true" />
                    </button>
                    <input
                      id={inputId}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={value}
                      onChange={(e) => updateDraftScore(side, e.target.value)}
                      placeholder="0"
                      className="h-12 w-full rounded-xl border-2 border-stone-300 bg-white text-center text-2xl font-extrabold tabular-nums text-slate-950 focus:border-emerald-700 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => stepScore(side, 1)}
                      aria-label={`Increase score for ${team?.name ?? side}`}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-stone-300 bg-white text-slate-900 active:scale-95"
                    >
                      <Plus className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Active Match Controls (`in_progress` or `paused`) */}
            {activeMatch.status === "in_progress" ||
            activeMatch.status === "paused" ? (
              <div className="mt-4 space-y-3">
                {/* Save Live Score (ties allowed!) + Pause / Resume */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      parsedScoreA === null ||
                      parsedScoreB === null
                    }
                    onClick={() => void handleSaveLiveScore()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-700 py-3 text-xs font-extrabold text-white shadow-xs transition hover:bg-sky-800 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {submitting
                      ? "Saving…"
                      : networkRetryAction === "live"
                        ? "Retry Live Score"
                        : "Save Live Score"}
                  </button>

                  {activeMatch.status === "in_progress" ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handlePauseMatch()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-700/40 bg-amber-100 py-3 text-xs font-extrabold text-amber-950 transition hover:bg-amber-200 disabled:opacity-50"
                    >
                      <Pause className="h-4 w-4" aria-hidden="true" />
                      {networkRetryAction === "pause"
                        ? "Retry Pause"
                        : "Pause Match"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={submitting || otherActiveOnActivePitch !== null}
                      onClick={() => void handleResumeMatch()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 py-3 text-xs font-extrabold text-white transition hover:bg-amber-700 disabled:opacity-45"
                    >
                      <Play className="h-4 w-4" aria-hidden="true" />
                      {networkRetryAction === "resume"
                        ? "Retry Resume"
                        : "Resume Match"}
                    </button>
                  )}
                </div>

                {activeMatch.status === "paused" && otherActiveOnActivePitch && (
                  <p className="text-center text-[11px] font-semibold text-amber-900">
                    Cannot resume while {otherActiveOnActivePitch.id} is active on{" "}
                    {activePitchName ?? "this pitch"}.
                  </p>
                )}

                <p className="text-center text-[11px] font-medium text-slate-600">
                  Live score updates broadcast immediately to spectators (tied
                  scores like 6–6 are allowed while playing).
                </p>

                {/* End Match & Advance Winner Section (RE-006) */}
                <div className="border-t border-stone-200 pt-3">
                  {isTied ? (
                    <div className="mb-2.5 rounded-xl border border-amber-700/30 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-950">
                      Scores are currently tied — enter a winning score before
                      ending the match.
                    </div>
                  ) : previewWinner ? (
                    <div
                      data-testid="winner-preview"
                      className="mb-2.5 flex items-center gap-2 rounded-xl border border-emerald-700/30 bg-emerald-50 px-3 py-2 text-xs font-extrabold text-emerald-950"
                    >
                      <Trophy
                        className="h-4 w-4 shrink-0 text-emerald-700"
                        aria-hidden="true"
                      />
                      <span>
                        {activeMatch.round === 6
                          ? `Tournament Champion: ${previewWinner.name}!`
                          : `Winner: ${previewWinner.name} → advances to ${activeMatch.nextMatchId}`}
                      </span>
                    </div>
                  ) : null}

                  {!confirmEnd ? (
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        parsedScoreA === null ||
                        parsedScoreB === null ||
                        isTied
                      }
                      onClick={() => setConfirmEnd(true)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-800 py-3 text-sm font-extrabold text-white shadow-xs transition hover:bg-emerald-900 disabled:opacity-45"
                    >
                      <Flag className="h-4 w-4" aria-hidden="true" />
                      End Match & Advance Winner
                    </button>
                  ) : (
                    <div className="rounded-xl border-2 border-emerald-700 bg-emerald-50 p-3">
                      <p className="text-xs font-extrabold text-emerald-950">
                        Finalize {activeMatch.id} at{" "}
                        {activeTeamA?.name ?? "Team A"} {parsedScoreA} –{" "}
                        {parsedScoreB} {activeTeamB?.name ?? "Team B"} and
                        advance {previewWinner?.name}?
                      </p>
                      <div className="mt-2.5 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmEnd(false)}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleEndMatch()}
                          className="rounded-lg bg-emerald-800 px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-50"
                        >
                          {submitting
                            ? "Ending Match…"
                            : networkRetryAction === "end"
                              ? "Retry End Match"
                              : "Confirm End Match"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* Completed Match: Amend Final Score & Undo */
              <div className="mt-4 space-y-3">
                {isTied ? (
                  <div className="rounded-xl border border-amber-700/30 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-950">
                    Knockout matches cannot end in a tie — enter winning score.
                  </div>
                ) : previewWinner ? (
                  <div
                    data-testid="winner-preview"
                    className="flex items-center gap-2 rounded-xl border border-emerald-700/30 bg-emerald-50 px-3.5 py-2.5 text-xs font-extrabold text-emerald-950"
                  >
                    <Trophy
                      className="h-4 w-4 shrink-0 text-emerald-700"
                      aria-hidden="true"
                    />
                    <span>
                      {activeMatch.round === 6
                        ? `Tournament Champion: ${previewWinner.name}!`
                        : `Winner: ${previewWinner.name} → advances to ${activeMatch.nextMatchId}`}
                    </span>
                  </div>
                ) : null}

                {willBlockDownstream && parentMatch && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      Changing the winner is blocked because {parentMatch.id} has
                      already started or been scored. Undo {parentMatch.id} first
                      or contact a Super Admin.
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    submitting ||
                    parsedScoreA === null ||
                    parsedScoreB === null ||
                    isTied ||
                    willBlockDownstream
                  }
                  onClick={() => void handleAmendScore()}
                  className="w-full rounded-xl bg-emerald-800 py-3 text-sm font-extrabold text-white shadow-xs transition hover:bg-emerald-900 disabled:opacity-50"
                >
                  {submitting
                    ? "Saving Amended Score…"
                    : networkRetryAction === "amend"
                      ? "Retry Amend Score"
                      : "Save Amended Final Score"}
                </button>

                <div className="border-t border-stone-200 pt-3">
                  {!confirmUndo ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setConfirmUndo(true)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-700/30 bg-rose-50 py-2.5 text-xs font-extrabold text-rose-900 hover:bg-rose-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Undo Score
                    </button>
                  ) : (
                    <div className="rounded-xl border border-rose-700/40 bg-rose-50 p-3">
                      <p className="text-xs font-bold text-rose-950">
                        Clear score for {activeMatch.id}, reset it to Ready, and
                        remove its winner from{" "}
                        {activeMatch.nextMatchId ?? "the Final"}?
                      </p>
                      <div className="mt-2.5 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmUndo(false);
                            if (networkRetryAction === "undo") {
                              setNetworkRetryAction(null);
                            }
                          }}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleUndoScore()}
                          className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-rose-800"
                        >
                          {submitting
                            ? "Clearing…"
                            : networkRetryAction === "undo"
                              ? "Retry Clear Score"
                              : "Confirm Clear Score"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 409 Optimistic Concurrency Conflict Resolution Dialog */}
      {conflict && draft && activeMatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="conflict-dialog-title"
          data-testid="score-conflict-dialog"
        >
          <div className="w-full max-w-lg rounded-2xl border-2 border-amber-700 bg-white p-6 shadow-2xl">
            <div className="mb-3 flex items-center gap-2.5 text-amber-900">
              <AlertTriangle className="h-6 w-6 shrink-0" aria-hidden="true" />
              <h3
                id="conflict-dialog-title"
                className="text-lg font-extrabold text-slate-950"
              >
                Score Conflict on {activeMatch.id}
              </h3>
            </div>

            <p className="text-sm font-medium text-slate-700">
              Another Referee or Admin updated this match while you were making
              changes. Review both versions before deciding how to proceed.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-stone-300 bg-stone-50 p-3.5">
                <p className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
                  Your Entry
                </p>
                {conflict.action === "undo" ? (
                  <p className="mt-2 text-sm font-bold text-rose-900">
                    Clear / Undo Score
                  </p>
                ) : conflict.action === "pause" ? (
                  <p className="mt-2 text-sm font-bold text-amber-950">
                    Pause Match
                  </p>
                ) : conflict.action === "resume" ? (
                  <p className="mt-2 text-sm font-bold text-amber-950">
                    Resume Match
                  </p>
                ) : conflict.action === "start" ? (
                  <p className="mt-2 text-sm font-bold text-emerald-950">
                    Start Match
                  </p>
                ) : (
                  <div className="mt-2 space-y-1 text-sm font-bold text-slate-950">
                    <div className="flex justify-between">
                      <span className="truncate">
                        {activeTeamA?.name ?? "Team A"}
                      </span>
                      <span className="tabular-nums">{draft.scoreA}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="truncate">
                        {activeTeamB?.name ?? "Team B"}
                      </span>
                      <span className="tabular-nums">{draft.scoreB}</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border-2 border-emerald-800 bg-emerald-50/70 p-3.5">
                <p className="text-xs font-extrabold uppercase tracking-wide text-emerald-900">
                  Current Saved State (v{conflict.latestMatch.version})
                </p>
                <div className="mt-2 space-y-1 text-sm font-extrabold text-slate-950">
                  <div className="flex justify-between">
                    <span className="truncate">
                      {activeTeamA?.name ?? "Team A"}
                    </span>
                    <span className="tabular-nums">
                      {conflict.latestMatch.scoreA ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="truncate">
                      {activeTeamB?.name ?? "Team B"}
                    </span>
                    <span className="tabular-nums">
                      {conflict.latestMatch.scoreB ?? "—"}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] font-semibold uppercase text-emerald-900">
                  Status: {conflict.latestMatch.status}
                </p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
              >
                Discard My Entry
              </button>
              <button
                type="button"
                onClick={handleReloadConflict}
                className="rounded-xl bg-emerald-800 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-900"
              >
                Reload & Update
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
