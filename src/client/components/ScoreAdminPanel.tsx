import { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trophy,
  WifiOff,
  X,
} from "lucide-react";
import {
  MAX_SCORE,
  MIN_SCORE,
  ROUND_NAMES,
  ROUND_SHORT_NAMES,
} from "../../shared/bracket";
import type {
  PublicMatch,
  PublicSnapshot,
  PublicTeam,
  RoundNumber,
} from "../../shared/types";
import {
  ApiError,
  createIdempotencyKey,
  setMatchScoreRequest,
  undoMatchScoreRequest,
} from "../lib/api";

export interface ScoreAdminPanelProps {
  snapshot: PublicSnapshot;
  onDataChanged: () => void;
}

type StatusFilter = "ready" | "completed" | "all";
const ROUNDS: readonly RoundNumber[] = [1, 2, 3, 4, 5, 6];

interface ScoreDraft {
  matchId: string;
  expectedVersion: number;
  scoreA: string;
  scoreB: string;
  idempotencyKey: string;
}

interface ConflictState {
  action: "save" | "undo";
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

export function ScoreAdminPanel({
  snapshot,
  onDataChanged,
}: ScoreAdminPanelProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ready");
  const [roundFilter, setRoundFilter] = useState<RoundNumber | "all">("all");
  const [search, setSearch] = useState("");

  // Active score entry modal state
  const [draft, setDraft] = useState<ScoreDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [networkRetryAction, setNetworkRetryAction] = useState<
    "save" | "undo" | null
  >(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoIdempotencyKey, setUndoIdempotencyKey] = useState<string>(() =>
    createIdempotencyKey(),
  );

  // 409 Conflict dialog state
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  // Top-level success toast
  const [notice, setNotice] = useState<string | null>(null);

  const teamById = useMemo(
    () => new Map<string, PublicTeam>(snapshot.teams.map((t) => [t.id, t])),
    [snapshot.teams],
  );

  const matchById = useMemo(
    () => new Map<string, PublicMatch>(snapshot.matches.map((m) => [m.id, m])),
    [snapshot.matches],
  );

  const counts = useMemo(() => {
    let ready = 0;
    let completed = 0;
    for (const m of snapshot.matches) {
      if (m.status === "ready") ready += 1;
      if (m.status === "completed") completed += 1;
    }
    return { ready, completed, total: snapshot.matches.length };
  }, [snapshot.matches]);

  const filteredMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshot.matches
      .filter((m) => {
        if (statusFilter === "ready" && m.status !== "ready") return false;
        if (statusFilter === "completed" && m.status !== "completed")
          return false;
        if (roundFilter !== "all" && m.round !== roundFilter) return false;
        if (q) {
          const teamAName = m.teamAId
            ? (teamById.get(m.teamAId)?.name ?? "")
            : "";
          const teamBName = m.teamBId
            ? (teamById.get(m.teamBId)?.name ?? "")
            : "";
          const hay =
            `${m.id} #${m.matchNumber} ${teamAName} ${teamBName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.round - b.round || a.matchNumber - b.matchNumber);
  }, [snapshot.matches, statusFilter, roundFilter, search, teamById]);

  const openScoreModal = (match: PublicMatch) => {
    setDraft({
      matchId: match.id,
      expectedVersion: match.version,
      scoreA: match.scoreA !== null ? String(match.scoreA) : "",
      scoreB: match.scoreB !== null ? String(match.scoreB) : "",
      idempotencyKey: createIdempotencyKey(),
    });
    setUndoIdempotencyKey(createIdempotencyKey());
    setModalError(null);
    setNetworkRetryAction(null);
    setConfirmUndo(false);
    setConflict(null);
  };

  const closeModal = () => {
    setDraft(null);
    setModalError(null);
    setNetworkRetryAction(null);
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
            // Generate a new Idempotency-Key whenever the score values genuinely change
            idempotencyKey: createIdempotencyKey(),
          }
        : null,
    );
    setModalError(null);
    setNetworkRetryAction(null);
  };

  const stepScore = (side: "A" | "B", delta: number) => {
    setDraft((prev) => {
      if (!prev) return null;
      const currentRaw = side === "A" ? prev.scoreA : prev.scoreB;
      const currentNum = currentRaw === "" ? 0 : Number(currentRaw);
      const nextNum = Math.min(MAX_SCORE, Math.max(MIN_SCORE, currentNum + delta));
      return {
        ...prev,
        scoreA: side === "A" ? String(nextNum) : prev.scoreA,
        scoreB: side === "B" ? String(nextNum) : prev.scoreB,
        idempotencyKey: createIdempotencyKey(),
      };
    });
    setModalError(null);
    setNetworkRetryAction(null);
  };

  const activeMatch = draft ? (matchById.get(draft.matchId) ?? null) : null;
  const activeTeamA =
    activeMatch?.teamAId ? (teamById.get(activeMatch.teamAId) ?? null) : null;
  const activeTeamB =
    activeMatch?.teamBId ? (teamById.get(activeMatch.teamBId) ?? null) : null;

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
    parentMatch?.status === "completed";

  const handleSubmitScore = async () => {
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
        draft.idempotencyKey,
      );
      setNotice(
        `Saved ${activeMatch.id}: ${activeTeamA?.name ?? "Team A"} ${parsedScoreA} – ${parsedScoreB} ${activeTeamB?.name ?? "Team B"}.`,
      );
      closeModal();
      onDataChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isNetworkError) {
          setModalError(
            "Signal dropped while saving. Your scores are preserved below — tap Retry Save (uses the same Idempotency-Key safely).",
          );
          setNetworkRetryAction("save");
        } else if (
          err.status === 409 &&
          err.code === "VERSION_CONFLICT" &&
          err.latestMatch
        ) {
          setConflict({
            action: "save",
            latestMatch: err.latestMatch,
            message: err.message,
          });
        } else {
          setModalError(err.message);
        }
      } else {
        setModalError("Unexpected error saving score. Please retry.");
        setNetworkRetryAction("save");
      }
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
        undoIdempotencyKey,
      );
      setNotice(`Cleared score for ${activeMatch.id}.`);
      closeModal();
      onDataChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isNetworkError) {
          setModalError(
            "Signal dropped while clearing score. Tap Retry Clear Score below to retry safely.",
          );
          setNetworkRetryAction("undo");
        } else if (
          err.status === 409 &&
          err.code === "VERSION_CONFLICT" &&
          err.latestMatch
        ) {
          setConflict({
            action: "undo",
            latestMatch: err.latestMatch,
            message: err.message,
          });
        } else {
          setModalError(err.message);
        }
      } else {
        setModalError("Failed to undo score. Please retry.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReloadConflict = () => {
    if (!conflict || !draft) return;
    setDraft({
      ...draft,
      expectedVersion: conflict.latestMatch.version,
      idempotencyKey: createIdempotencyKey(),
    });
    setUndoIdempotencyKey(createIdempotencyKey());
    setConfirmUndo(false);
    setNetworkRetryAction(null);
    setConflict(null);
    setModalError(null);
    onDataChanged();
  };

  return (
    <div className="space-y-4">
      {/* Header Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-300 bg-white p-4 shadow-xs">
        <div>
          <h2 className="text-base font-extrabold text-slate-950">
            Score Entry & Match Progression
          </h2>
          <p className="mt-0.5 text-sm font-semibold text-slate-700 tabular-nums">
            <span className="text-amber-900">{counts.ready} ready to score</span>{" "}
            · <span className="text-emerald-900">{counts.completed} completed</span>{" "}
            · Rev {snapshot.revision}
          </p>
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

      {/* Filter Pills + Round Filter + Team Search */}
      <div className="space-y-2.5 rounded-2xl border border-stone-300 bg-white p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status filter">
            {(
              [
                ["ready", `Ready to Score (${counts.ready})`],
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

          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team or R1-M04…"
              className="w-full rounded-xl border border-stone-300 bg-stone-50 py-1.5 pl-8 pr-3 text-xs font-medium focus:border-emerald-700 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Round filter">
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
          No matches match the current filter.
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
            const canScore =
              match.status === "ready" || match.status === "completed";

            return (
              <div
                key={match.id}
                data-testid={`score-match-${match.id}`}
                className="flex flex-col justify-between overflow-hidden rounded-xl border border-stone-300 bg-white shadow-xs"
              >
                <div>
                  <div className="flex items-center justify-between border-b border-stone-200 bg-stone-100/80 px-3 py-1.5 text-xs font-bold text-slate-700">
                    <span>
                      #{match.matchNumber} · {match.id} ({ROUND_SHORT_NAMES[match.round]})
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] uppercase ${
                        match.status === "ready"
                          ? "bg-amber-100 text-amber-950"
                          : match.status === "completed"
                            ? "bg-emerald-100 text-emerald-950"
                            : "bg-stone-200 text-slate-700"
                      }`}
                    >
                      {match.status}
                    </span>
                  </div>

                  <div className="divide-y divide-stone-200">
                    <div
                      className={`flex items-center justify-between px-3 py-2.5 text-sm ${
                        match.winnerTeamId === match.teamAId && match.teamAId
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
                        match.winnerTeamId === match.teamBId && match.teamBId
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
                  {canScore ? (
                    <button
                      type="button"
                      onClick={() => openScoreModal(match)}
                      className={`w-full rounded-xl py-2.5 text-xs font-extrabold transition ${
                        match.status === "ready"
                          ? "bg-emerald-800 text-white hover:bg-emerald-900"
                          : "border border-stone-300 bg-white text-slate-900 hover:bg-stone-100"
                      }`}
                    >
                      {match.status === "ready"
                        ? "Enter Score"
                        : "Edit / Undo Score"}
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

      {/* Touch-Friendly Score Entry Modal */}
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
                <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">
                  {ROUND_NAMES[activeMatch.round]} · Match #{activeMatch.matchNumber}
                </p>
                <h3
                  id="score-modal-title"
                  className="text-lg font-extrabold text-slate-950"
                >
                  Score {activeMatch.id}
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
                  <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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

            {/* Live Winner Preview */}
            <div className="mt-4">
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
              ) : (
                <p className="text-center text-xs font-semibold text-slate-500">
                  Enter both scores to preview the advancing winner.
                </p>
              )}

              {willBlockDownstream && parentMatch && (
                <div className="mt-2 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    Changing the winner is blocked because {parentMatch.id} has
                    already been scored. Undo {parentMatch.id} first or contact
                    a Super Admin.
                  </span>
                </div>
              )}
            </div>

            {/* Primary Save / Retry Button */}
            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                disabled={
                  submitting ||
                  parsedScoreA === null ||
                  parsedScoreB === null ||
                  isTied ||
                  willBlockDownstream
                }
                onClick={() => void handleSubmitScore()}
                className="w-full rounded-xl bg-emerald-800 py-3 text-sm font-extrabold text-white shadow-xs transition hover:bg-emerald-900 disabled:opacity-50"
              >
                {submitting
                  ? "Saving Score…"
                  : networkRetryAction === "save"
                    ? "Retry Save"
                    : "Confirm & Save Score"}
              </button>

              {/* Safe Undo Score section for completed matches */}
              {activeMatch.status === "completed" && (
                <div className="mt-2 border-t border-stone-200 pt-3">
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
                        Clear score for {activeMatch.id} and remove its winner
                        from {activeMatch.nextMatchId ?? "the Final"}?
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
              )}
            </div>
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
              Another Score Admin updated this match while you were entering
              scores. Review both versions before deciding how to proceed.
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
                ) : (
                  <div className="mt-2 space-y-1 text-sm font-bold text-slate-950">
                    <div className="flex justify-between">
                      <span className="truncate">{activeTeamA?.name ?? "Team A"}</span>
                      <span className="tabular-nums">{draft.scoreA}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="truncate">{activeTeamB?.name ?? "Team B"}</span>
                      <span className="tabular-nums">{draft.scoreB}</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border-2 border-emerald-800 bg-emerald-50/70 p-3.5">
                <p className="text-xs font-extrabold uppercase tracking-wide text-emerald-900">
                  Current Saved Score (v{conflict.latestMatch.version})
                </p>
                <div className="mt-2 space-y-1 text-sm font-extrabold text-slate-950">
                  <div className="flex justify-between">
                    <span className="truncate">{activeTeamA?.name ?? "Team A"}</span>
                    <span className="tabular-nums">
                      {conflict.latestMatch.scoreA ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="truncate">{activeTeamB?.name ?? "Team B"}</span>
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
