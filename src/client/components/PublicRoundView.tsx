import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  GitBranch,
  MapPin,
  Pause,
  Search,
  Sparkles,
  Trophy,
  X,
} from "lucide-react";
import {
  ROUND_NAMES,
  ROUND_SHORT_NAMES,
  TOTAL_ROUNDS,
  getActiveRound,
  getTeamMatchHistory,
  getTeamNextMatch,
  matchesInRound,
} from "../../shared/bracket";
import type {
  PublicMatch,
  PublicSnapshot,
  PublicTeam,
  RoundNumber,
} from "../../shared/types";

export interface PublicRoundViewProps {
  snapshot: PublicSnapshot;
  recentlyUpdatedMatchIds: ReadonlySet<string>;
  onInspectTeamInBracket: (teamId: string) => void;
}

const ROUNDS: readonly RoundNumber[] = [1, 2, 3, 4, 5, 6];

function getTeamCurrentStatus(
  team: PublicTeam,
  history: readonly PublicMatch[],
  pitchNameById: ReadonlyMap<string, string>,
): { label: string; tone: "emerald" | "amber" | "rose" | "slate" } {
  if (history.length === 0) {
    return { label: `Slot #${team.slotNumber}`, tone: "slate" };
  }
  const latest = history[history.length - 1];
  const pitchLabel = latest.pitchId
    ? (pitchNameById.get(latest.pitchId) ?? "Assigned Pitch")
    : "Pitch TBD";

  if (latest.status === "in_progress") {
    return {
      label: `LIVE NOW · ${ROUND_SHORT_NAMES[latest.round]} (${pitchLabel})`,
      tone: "rose",
    };
  }
  if (latest.status === "paused") {
    return {
      label: `PAUSED · ${ROUND_SHORT_NAMES[latest.round]} (${pitchLabel})`,
      tone: "amber",
    };
  }
  if (latest.round === 6 && latest.status === "completed") {
    if (latest.winnerTeamId === team.id) {
      return { label: "Tournament Champion", tone: "emerald" };
    }
    return { label: "Runner-Up (Final)", tone: "slate" };
  }
  if (latest.status === "completed") {
    if (latest.winnerTeamId === team.id) {
      return {
        label: `Advanced to ${ROUND_SHORT_NAMES[(latest.round + 1) as RoundNumber]}`,
        tone: "emerald",
      };
    }
    return {
      label: `Eliminated in ${ROUND_SHORT_NAMES[latest.round]}`,
      tone: "slate",
    };
  }
  if (latest.status === "bye") {
    return {
      label: `BYE → ${ROUND_SHORT_NAMES[2]}`,
      tone: "emerald",
    };
  }
  if (latest.status === "ready") {
    return {
      label: `Next: ${ROUND_SHORT_NAMES[latest.round]} (${pitchLabel})`,
      tone: "amber",
    };
  }
  return {
    label: `Waiting in ${ROUND_SHORT_NAMES[latest.round]}`,
    tone: "slate",
  };
}

interface MatchCardProps {
  match: PublicMatch;
  teamById: ReadonlyMap<string, PublicTeam>;
  pitchNameById: ReadonlyMap<string, string>;
  isUpdated: boolean;
  highlightTeamId?: string | null;
  onSelectTeam?: (teamId: string) => void;
  showRoundBadge?: boolean;
}

function MatchCard({
  match,
  teamById,
  pitchNameById,
  isUpdated,
  highlightTeamId,
  onSelectTeam,
  showRoundBadge = false,
}: MatchCardProps) {
  const teamA = match.teamAId ? (teamById.get(match.teamAId) ?? null) : null;
  const teamB = match.teamBId ? (teamById.get(match.teamBId) ?? null) : null;

  const isDecided = match.status === "completed" || match.status === "bye";
  const isWinnerA =
    isDecided && match.winnerTeamId !== null && match.winnerTeamId === match.teamAId;
  const isWinnerB =
    isDecided && match.winnerTeamId !== null && match.winnerTeamId === match.teamBId;

  const pitchName = match.pitchId
    ? (pitchNameById.get(match.pitchId) ?? null)
    : null;

  const statusBadge = (() => {
    switch (match.status) {
      case "in_progress":
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-white"
          >
            <span
              className="h-1.5 w-1.5 animate-pulse rounded-full bg-white"
              aria-hidden="true"
            />
            LIVE
          </span>
        );
      case "paused":
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="inline-flex items-center gap-1 rounded-md bg-amber-200 px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-amber-950"
          >
            <Pause className="h-2.5 w-2.5" aria-hidden="true" />
            PAUSED
          </span>
        );
      case "completed":
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-emerald-950"
          >
            Final
          </span>
        );
      case "ready":
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-950"
          >
            Ready
          </span>
        );
      case "bye":
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="rounded-md bg-stone-200 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-800"
          >
            BYE
          </span>
        );
      default:
        return (
          <span
            data-testid={`match-status-${match.id}`}
            className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600"
          >
            Pending
          </span>
        );
    }
  })();

  const renderTeamRow = (
    team: PublicTeam | null,
    score: number | null,
    isWinner: boolean,
    side: "A" | "B",
  ) => {
    const isHighlighted =
      highlightTeamId !== null &&
      highlightTeamId !== undefined &&
      team?.id === highlightTeamId;

    const rowBg = isWinner
      ? "bg-emerald-50/90 border-l-4 border-l-emerald-700"
      : isHighlighted
        ? "bg-amber-50/70 border-l-4 border-l-amber-600"
        : "border-l-4 border-l-transparent";

    const canClick = team !== null && !team.isBye && onSelectTeam !== undefined;

    return (
      <div
        className={`flex items-center justify-between gap-2 px-3 py-2.5 ${rowBg} ${
          side === "A" ? "border-b border-stone-200" : ""
        }`}
      >
        <div className="min-w-0 flex-1">
          {team ? (
            team.isBye ? (
              <span className="text-sm font-semibold italic text-slate-500">
                BYE
              </span>
            ) : canClick ? (
              <button
                type="button"
                onClick={() => onSelectTeam(team.id)}
                className="group block w-full text-left"
              >
                <div className="flex items-center gap-1.5">
                  {isWinner && (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-emerald-700"
                      aria-label="Winner"
                    />
                  )}
                  <span
                    className={`truncate text-sm group-hover:underline ${
                      isWinner
                        ? "font-extrabold text-slate-950"
                        : "font-semibold text-slate-900"
                    }`}
                  >
                    {team.name}
                  </span>
                </div>
                {team.players && (
                  <p className="truncate pl-0.5 text-xs text-slate-600">
                    {team.players}
                  </p>
                )}
              </button>
            ) : (
              <div>
                <div className="flex items-center gap-1.5">
                  {isWinner && (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-emerald-700"
                      aria-label="Winner"
                    />
                  )}
                  <span
                    className={`truncate text-sm ${
                      isWinner
                        ? "font-extrabold text-slate-950"
                        : "font-semibold text-slate-900"
                    }`}
                  >
                    {team.name}
                  </span>
                </div>
                {team.players && (
                  <p className="truncate text-xs text-slate-600">
                    {team.players}
                  </p>
                )}
              </div>
            )
          ) : (
            <span className="text-sm font-medium text-slate-400">TBD</span>
          )}
        </div>

        <div
          className={`flex h-8 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-base tabular-nums ${
            isWinner
              ? "bg-emerald-800 font-extrabold text-white"
              : match.status === "in_progress" && score !== null
                ? "bg-rose-50 font-extrabold text-rose-950 ring-1 ring-rose-300"
                : match.status === "paused" && score !== null
                  ? "bg-amber-50 font-extrabold text-amber-950 ring-1 ring-amber-300"
                  : score !== null
                    ? "bg-stone-100 font-bold text-slate-800"
                    : "text-slate-400"
          }`}
        >
          {score !== null ? score : match.status === "bye" && isWinner ? "W" : "—"}
        </div>
      </div>
    );
  };

  return (
    <article
      data-testid={`match-card-${match.id}`}
      className={`overflow-hidden rounded-xl border bg-white shadow-xs transition ${
        isUpdated
          ? "hvb-match-updated border-emerald-600"
          : match.status === "in_progress"
            ? "border-rose-400 ring-1 ring-rose-200"
            : match.status === "paused"
              ? "border-amber-400"
              : "border-stone-300"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-stone-200 bg-stone-100/80 px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
          <span className="tabular-nums">#{match.matchNumber}</span>
          <span className="text-slate-400">·</span>
          <span>{match.id}</span>
          {showRoundBadge && (
            <>
              <span className="text-slate-400">·</span>
              <span className="text-emerald-900">
                {ROUND_SHORT_NAMES[match.round]}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {match.status !== "bye" && (
            <span
              data-testid={`match-pitch-${match.id}`}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${
                pitchName
                  ? "bg-sky-100 text-sky-950"
                  : "bg-stone-200/80 text-slate-600"
              }`}
            >
              <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{pitchName ?? "Pitch TBD"}</span>
            </span>
          )}
          {isUpdated && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-1.5 py-0.5 text-[11px] font-bold text-white">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Updated
            </span>
          )}
          {statusBadge}
        </div>
      </div>

      <div>
        {renderTeamRow(teamA, match.scoreA, isWinnerA, "A")}
        {renderTeamRow(teamB, match.scoreB, isWinnerB, "B")}
      </div>
    </article>
  );
}

export function PublicRoundView({
  snapshot,
  recentlyUpdatedMatchIds,
  onInspectTeamInBracket,
}: PublicRoundViewProps) {
  const activeRound = useMemo(
    () => getActiveRound(snapshot.matches),
    [snapshot.matches],
  );
  const [selectedRound, setSelectedRound] = useState<RoundNumber>(activeRound);
  const hasUserSelectedRoundRef = useRef(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Auto-follow active round until the user manually picks a round tab
  useEffect(() => {
    if (!hasUserSelectedRoundRef.current) {
      setSelectedRound(activeRound);
    }
  }, [activeRound]);

  const teamById = useMemo(
    () => new Map(snapshot.teams.map((t) => [t.id, t])),
    [snapshot.teams],
  );

  const pitchNameById = useMemo(
    () => new Map((snapshot.pitches ?? []).map((p) => [p.id, p.name])),
    [snapshot.pitches],
  );

  const realTeams = useMemo(
    () =>
      snapshot.teams
        .filter((t) => !t.isBye)
        .sort((a, b) => a.slotNumber - b.slotNumber),
    [snapshot.teams],
  );

  const finalMatch = snapshot.matches.find((m) => m.round === TOTAL_ROUNDS);
  const championTeam =
    finalMatch?.status === "completed" && finalMatch.winnerTeamId
      ? (teamById.get(finalMatch.winnerTeamId) ?? null)
      : null;

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const matchingTeams = useMemo(() => {
    if (!trimmedSearch) {
      return [];
    }
    return realTeams.filter((team) => {
      if (team.name.toLowerCase().includes(trimmedSearch)) {
        return true;
      }
      if (team.players && team.players.toLowerCase().includes(trimmedSearch)) {
        return true;
      }
      return false;
    });
  }, [realTeams, trimmedSearch]);

  const matchesInSelectedRound = useMemo(
    () =>
      snapshot.matches
        .filter((m) => m.round === selectedRound)
        .sort((a, b) => a.position - b.position),
    [snapshot.matches, selectedRound],
  );

  const roundProgress = useMemo(() => {
    const counts = new Map<RoundNumber, { done: number; total: number }>();
    for (const r of ROUNDS) {
      const list = snapshot.matches.filter((m) => m.round === r);
      const done = list.filter(
        (m) => m.status === "completed" || m.status === "bye",
      ).length;
      counts.set(r, { done, total: matchesInRound(r) });
    }
    return counts;
  }, [snapshot.matches]);

  return (
    <div className="mx-auto w-full max-w-6xl px-3 py-4 sm:px-6 sm:py-6">
      {/* Champion Celebration Banner */}
      {championTeam && finalMatch && (
        <section className="mb-5 rounded-2xl border-2 border-emerald-800 bg-gradient-to-r from-emerald-900 to-emerald-800 p-4 text-white shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-emerald-950 shadow-xs">
                <Trophy className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-emerald-200">
                  Tournament Champion
                </p>
                <h2 className="text-xl font-extrabold tracking-tight sm:text-2xl">
                  {championTeam.name}
                </h2>
                {championTeam.players && (
                  <p className="text-sm text-emerald-100">
                    {championTeam.players}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-white/15 px-3 py-1.5 text-sm font-bold tabular-nums">
                Final: {finalMatch.scoreA} – {finalMatch.scoreB}
              </span>
              <button
                type="button"
                onClick={() => onInspectTeamInBracket(championTeam.id)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-emerald-950 transition hover:bg-emerald-50"
              >
                <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                View Path
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Prominent Find-a-Team Search Bar */}
      <section className="mb-4" aria-label="Find a team">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Find a team or player name…"
            aria-label="Find a team or player name"
            className="w-full rounded-xl border border-stone-300 bg-white py-3 pl-10 pr-10 text-base font-medium text-slate-950 placeholder:text-slate-500 shadow-xs focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-slate-600 hover:bg-stone-200"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      {/* Instant Team Search Results */}
      {trimmedSearch.length > 0 ? (
        <section aria-label="Team search results" className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold uppercase tracking-wide text-slate-700">
              {matchingTeams.length === 0
                ? "No matching teams"
                : `${matchingTeams.length} matching ${
                    matchingTeams.length === 1 ? "team" : "teams"
                  }`}
            </h2>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="text-xs font-bold text-emerald-800 underline hover:text-emerald-950"
            >
              Back to all rounds
            </button>
          </div>

          {matchingTeams.length === 0 ? (
            <div className="rounded-xl border border-stone-300 bg-white p-6 text-center text-sm text-slate-700">
              No team or player matches <strong>"{searchQuery.trim()}"</strong>.
            </div>
          ) : (
            matchingTeams.map((team) => {
              const history = getTeamMatchHistory(snapshot.matches, team.id);
              const nextMatch = getTeamNextMatch(snapshot.matches, team.id);
              const status = getTeamCurrentStatus(team, history, pitchNameById);
              const badgeClasses =
                status.tone === "emerald"
                  ? "bg-emerald-100 text-emerald-950 border-emerald-700/30"
                  : status.tone === "rose"
                    ? "bg-rose-100 text-rose-950 border-rose-700/30"
                    : status.tone === "amber"
                      ? "bg-amber-100 text-amber-950 border-amber-700/30"
                      : "bg-stone-100 text-slate-800 border-stone-300";

              const nextOpponentId =
                nextMatch && nextMatch.teamAId === team.id
                  ? nextMatch.teamBId
                  : nextMatch && nextMatch.teamBId === team.id
                    ? nextMatch.teamAId
                    : null;
              const nextOpponent = nextOpponentId
                ? (teamById.get(nextOpponentId) ?? null)
                : null;
              const nextPitchName = nextMatch?.pitchId
                ? (pitchNameById.get(nextMatch.pitchId) ?? null)
                : null;

              return (
                <div
                  key={team.id}
                  className="rounded-2xl border border-stone-300 bg-white p-4 shadow-xs"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-base font-extrabold text-slate-950">
                        {team.name}
                      </h3>
                      {team.players && (
                        <p className="text-xs font-medium text-slate-600">
                          {team.players}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${badgeClasses}`}
                      >
                        {status.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => onInspectTeamInBracket(team.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-800 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-950 hover:bg-emerald-100"
                      >
                        <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                        Route to Final
                      </button>
                    </div>
                  </div>

                  {/* Highlighted Next Match Card (ST-004, ST-005) */}
                  {nextMatch && (
                    <div
                      data-testid={`next-match-card-${team.id}`}
                      className={`mb-3 rounded-xl border-2 p-3 ${
                        nextMatch.status === "in_progress"
                          ? "border-rose-500 bg-rose-50/70"
                          : nextMatch.status === "paused"
                            ? "border-amber-500 bg-amber-50/70"
                            : "border-emerald-700 bg-emerald-50/70"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-emerald-950">
                          <CalendarClock
                            className="h-4 w-4 shrink-0 text-emerald-800"
                            aria-hidden="true"
                          />
                          <span>
                            {nextMatch.status === "in_progress"
                              ? "Playing Live Now"
                              : nextMatch.status === "paused"
                                ? "Paused Match"
                                : "Next Match"}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span>
                            {nextMatch.id} ({ROUND_NAMES[nextMatch.round]})
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                            nextPitchName
                              ? "bg-sky-700 text-white"
                              : "bg-stone-200 text-slate-700"
                          }`}
                        >
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                          {nextPitchName ?? "Pitch TBD"}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <p className="font-bold text-slate-950">
                          vs{" "}
                          <span className="font-extrabold">
                            {nextOpponent ? nextOpponent.name : "TBD (awaiting opponent)"}
                          </span>
                        </p>
                        {(nextMatch.status === "in_progress" ||
                          nextMatch.status === "paused") &&
                          nextMatch.scoreA !== null &&
                          nextMatch.scoreB !== null && (
                            <span className="rounded-lg bg-white px-2.5 py-0.5 text-xs font-extrabold tabular-nums text-slate-950 ring-1 ring-stone-300">
                              Score: {nextMatch.scoreA} – {nextMatch.scoreB}
                            </span>
                          )}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {history.map((match) => (
                      <MatchCard
                        key={match.id}
                        match={match}
                        teamById={teamById}
                        pitchNameById={pitchNameById}
                        isUpdated={recentlyUpdatedMatchIds.has(match.id)}
                        highlightTeamId={team.id}
                        onSelectTeam={onInspectTeamInBracket}
                        showRoundBadge
                      />
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </section>
      ) : (
        <>
          {/* Horizontal Round Pill Tabs */}
          <nav
            aria-label="Tournament rounds"
            className="hvb-no-scrollbar -mx-3 mb-4 flex gap-2 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0"
          >
            {ROUNDS.map((round) => {
              const isSelected = round === selectedRound;
              const isCurrentActive = round === activeRound;
              const progress = roundProgress.get(round)!;

              return (
                <button
                  key={round}
                  type="button"
                  onClick={() => {
                    hasUserSelectedRoundRef.current = true;
                    setSelectedRound(round);
                  }}
                  aria-current={isSelected ? "page" : undefined}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-extrabold transition ${
                    isSelected
                      ? "border-emerald-900 bg-emerald-800 text-white shadow-xs"
                      : "border-stone-300 bg-white text-slate-900 hover:bg-stone-100"
                  }`}
                >
                  {isCurrentActive && (
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isSelected ? "bg-emerald-300" : "bg-emerald-600"
                      }`}
                      aria-hidden="true"
                    />
                  )}
                  <span>{ROUND_SHORT_NAMES[round]}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                      isSelected
                        ? "bg-emerald-950/50 text-emerald-100"
                        : "bg-stone-100 text-slate-700"
                    }`}
                  >
                    {progress.done}/{progress.total}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Selected Round Header */}
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-slate-950">
              {ROUND_NAMES[selectedRound]}
            </h2>
            <p className="text-xs font-semibold text-slate-600">
              Tap any team to highlight their full route to the Final
            </p>
          </div>

          {/* Match Cards Grid */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {matchesInSelectedRound.map((match) => (
              <MatchCard
                key={match.id}
                match={match}
                teamById={teamById}
                pitchNameById={pitchNameById}
                isUpdated={recentlyUpdatedMatchIds.has(match.id)}
                onSelectTeam={onInspectTeamInBracket}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
