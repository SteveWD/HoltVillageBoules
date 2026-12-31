import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  MapPin,
  RotateCcw,
  Search,
  Trophy,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ROUND_NAMES,
  ROUND_SHORT_NAMES,
  getProjectedRouteToFinal,
  getTeamMatchHistory,
  getTeamNextMatch,
} from "../../shared/bracket";
import type {
  PublicMatch,
  PublicSnapshot,
  RoundNumber,
} from "../../shared/types";

export interface PublicBracketViewProps {
  snapshot: PublicSnapshot;
  recentlyUpdatedMatchIds: ReadonlySet<string>;
  highlightedTeamId: string | null;
  onSelectHighlightTeam: (teamId: string | null) => void;
}

const ROUNDS: readonly RoundNumber[] = [1, 2, 3, 4, 5, 6];
const CARD_WIDTH = 236;
const CARD_HEIGHT = 82;
const COL_GAP = 48;
const COL_PITCH = CARD_WIDTH + COL_GAP;
const UNIT_HEIGHT = 96;
const HEADER_HEIGHT = 44;
const CANVAS_PAD_X = 24;
const CANVAS_WIDTH =
  CANVAS_PAD_X * 2 + ROUNDS.length * CARD_WIDTH + (ROUNDS.length - 1) * COL_GAP;
const CANVAS_HEIGHT = HEADER_HEIGHT + 32 * UNIT_HEIGHT + 24;

const ZOOM_STEPS = [0.55, 0.7, 0.85, 1, 1.15, 1.3];

function getMatchCoords(round: RoundNumber, position: number) {
  const x = CANVAS_PAD_X + (round - 1) * COL_PITCH;
  const centerY =
    HEADER_HEIGHT + (position - 0.5) * UNIT_HEIGHT * 2 ** (round - 1);
  const topY = centerY - CARD_HEIGHT / 2;
  return { x, topY, centerY };
}

export function PublicBracketView({
  snapshot,
  recentlyUpdatedMatchIds,
  highlightedTeamId,
  onSelectHighlightTeam,
}: PublicBracketViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [zoomIndex, setZoomIndex] = useState(3); // 1.0x default
  const [teamFilter, setTeamFilter] = useState("");
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const zoom = ZOOM_STEPS[zoomIndex];
  const matchesRef = useRef(snapshot.matches);
  matchesRef.current = snapshot.matches;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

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
        .sort((a, b) => a.name.localeCompare(b.name)),
    [snapshot.teams],
  );

  const matchById = useMemo(
    () => new Map(snapshot.matches.map((m) => [m.id, m])),
    [snapshot.matches],
  );

  const highlightedTeam = highlightedTeamId
    ? (teamById.get(highlightedTeamId) ?? null)
    : null;

  // Full projected route to the Final R6-M01 (ST-003)
  const routeInfo = useMemo(() => {
    if (!highlightedTeamId) {
      return null;
    }
    return getProjectedRouteToFinal(snapshot.matches, highlightedTeamId);
  }, [snapshot.matches, highlightedTeamId]);

  const playedMatchIdSet = useMemo(
    () => new Set(routeInfo?.playedMatchIds ?? []),
    [routeInfo],
  );

  const projectedMatchIdSet = useMemo(
    () => new Set(routeInfo?.projectedMatchIds ?? []),
    [routeInfo],
  );

  // Next Match for highlighted team (ST-005)
  const highlightedNextMatch = useMemo(() => {
    if (!highlightedTeamId) return null;
    return getTeamNextMatch(snapshot.matches, highlightedTeamId);
  }, [snapshot.matches, highlightedTeamId]);

  const trimmedFilter = teamFilter.trim().toLowerCase();
  const filteredDropdownTeams = useMemo(() => {
    if (!trimmedFilter) return [];
    return realTeams
      .filter(
        (t) =>
          t.name.toLowerCase().includes(trimmedFilter) ||
          (t.players && t.players.toLowerCase().includes(trimmedFilter)),
      )
      .slice(0, 8);
  }, [realTeams, trimmedFilter]);

  // Smoothly scroll to a highlighted team's Round 1 match ONLY when highlightedTeamId changes
  useEffect(() => {
    if (!highlightedTeamId || !scrollContainerRef.current) {
      return;
    }
    const history = getTeamMatchHistory(matchesRef.current, highlightedTeamId);
    if (history.length === 0) return;
    const focusMatch = history[0];
    const currentZoom = zoomRef.current;
    const { x, centerY } = getMatchCoords(focusMatch.round, focusMatch.position);
    const el = scrollContainerRef.current;
    const targetLeft = Math.max(0, x * currentZoom - 40);
    const targetTop = Math.max(0, centerY * currentZoom - el.clientHeight / 2);
    el.scrollTo({ left: targetLeft, top: targetTop, behavior: "smooth" });
  }, [highlightedTeamId]);

  const jumpToRound = (round: RoundNumber) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const targetX = (CANVAS_PAD_X + (round - 1) * COL_PITCH) * zoom - 16;
    el.scrollTo({ left: Math.max(0, targetX), behavior: "smooth" });
  };

  // Precompute SVG connector paths: base, solid played path, and dashed projected route
  const connectors = useMemo(() => {
    const basePaths: Array<{ id: string; d: string }> = [];
    const playedPaths: Array<{ id: string; d: string }> = [];
    const projectedPaths: Array<{ id: string; d: string }> = [];

    for (const match of snapshot.matches) {
      if (!match.nextMatchId) continue;
      const parent = matchById.get(match.nextMatchId);
      if (!parent) continue;

      const childCoords = getMatchCoords(match.round, match.position);
      const parentCoords = getMatchCoords(parent.round, parent.position);

      const startX = childCoords.x + CARD_WIDTH;
      const endX = parentCoords.x;
      const midX = startX + COL_GAP / 2;
      const d = `M ${startX} ${childCoords.centerY} H ${midX} V ${parentCoords.centerY} H ${endX}`;

      const isPlayedEdge =
        highlightedTeamId !== null &&
        (match.status === "completed" || match.status === "bye") &&
        match.winnerTeamId === highlightedTeamId &&
        playedMatchIdSet.has(match.id) &&
        playedMatchIdSet.has(parent.id);

      const isProjectedEdge =
        highlightedTeamId !== null &&
        !isPlayedEdge &&
        (playedMatchIdSet.has(match.id) || projectedMatchIdSet.has(match.id)) &&
        projectedMatchIdSet.has(parent.id);

      if (isPlayedEdge) {
        playedPaths.push({ id: `${match.id}->${parent.id}`, d });
      } else if (isProjectedEdge) {
        projectedPaths.push({ id: `${match.id}->${parent.id}`, d });
      } else {
        basePaths.push({ id: `${match.id}->${parent.id}`, d });
      }
    }

    return { basePaths, playedPaths, projectedPaths };
  }, [
    snapshot.matches,
    matchById,
    highlightedTeamId,
    playedMatchIdSet,
    projectedMatchIdSet,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) {
      return;
    }
    const el = scrollContainerRef.current;
    if (!el) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active || !scrollContainerRef.current) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    scrollContainerRef.current.scrollLeft = dragStateRef.current.scrollLeft - dx;
    scrollContainerRef.current.scrollTop = dragStateRef.current.scrollTop - dy;
  };

  const stopDragging = () => {
    dragStateRef.current.active = false;
  };

  const renderTeamRow = (
    match: PublicMatch,
    teamId: string | null,
    score: number | null,
    isBottom: boolean,
  ) => {
    const team = teamId ? (teamById.get(teamId) ?? null) : null;
    const isDecided = match.status === "completed" || match.status === "bye";
    const isWinner =
      isDecided && match.winnerTeamId !== null && match.winnerTeamId === teamId;
    const isSelectedTeam =
      highlightedTeamId !== null && teamId === highlightedTeamId;

    const rowBg = isSelectedTeam
      ? "bg-emerald-100 text-emerald-950"
      : isWinner
        ? "bg-emerald-50/80 text-slate-950"
        : "bg-white text-slate-900";

    const canSelect = team !== null && !team.isBye;

    return (
      <div
        className={`flex h-[28px] items-center justify-between gap-1.5 px-2 text-xs ${rowBg} ${
          isBottom ? "" : "border-b border-stone-200"
        }`}
      >
        <div className="min-w-0 flex-1">
          {team ? (
            team.isBye ? (
              <span className="italic text-slate-400">BYE</span>
            ) : canSelect ? (
              <button
                type="button"
                onClick={() =>
                  onSelectHighlightTeam(
                    highlightedTeamId === team.id ? null : team.id,
                  )
                }
                title={`Highlight ${team.name}'s route to the Final`}
                className={`flex w-full items-center gap-1 truncate text-left hover:underline ${
                  isWinner || isSelectedTeam ? "font-extrabold" : "font-semibold"
                }`}
              >
                {isWinner && (
                  <CheckCircle2
                    className="h-3 w-3 shrink-0 text-emerald-700"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">{team.name}</span>
              </button>
            ) : null
          ) : (
            <span className="text-slate-400">TBD</span>
          )}
        </div>
        <span
          className={`shrink-0 rounded px-1 text-[11px] tabular-nums ${
            isWinner
              ? "bg-emerald-800 font-extrabold text-white"
              : match.status === "in_progress" && score !== null
                ? "bg-rose-100 font-extrabold text-rose-950"
                : match.status === "paused" && score !== null
                  ? "bg-amber-100 font-extrabold text-amber-950"
                  : score !== null
                    ? "font-bold text-slate-700"
                    : "text-slate-400"
          }`}
        >
          {score !== null ? score : match.status === "bye" && isWinner ? "W" : "–"}
        </span>
      </div>
    );
  };

  const nextOpponentId =
    highlightedNextMatch && highlightedTeamId
      ? highlightedNextMatch.teamAId === highlightedTeamId
        ? highlightedNextMatch.teamBId
        : highlightedNextMatch.teamBId === highlightedTeamId
          ? highlightedNextMatch.teamAId
          : null
      : null;
  const nextOpponent = nextOpponentId
    ? (teamById.get(nextOpponentId) ?? null)
    : null;
  const nextPitchName = highlightedNextMatch?.pitchId
    ? (pitchNameById.get(highlightedNextMatch.pitchId) ?? null)
    : null;

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 py-4 sm:px-6">
      {/* Bracket Controls Bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-300 bg-white p-2.5 shadow-xs">
        {/* Team Path Finder */}
        <div className="relative flex flex-wrap items-center gap-2">
          <div className="relative w-56 sm:w-64">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              placeholder="Highlight team route…"
              aria-label="Highlight team path in bracket"
              className="w-full rounded-lg border border-stone-300 bg-stone-50 py-1.5 pl-8 pr-7 text-xs font-medium text-slate-900 placeholder:text-slate-500 focus:border-emerald-700 focus:bg-white focus:outline-none"
            />
            {teamFilter && (
              <button
                type="button"
                onClick={() => setTeamFilter("")}
                aria-label="Clear filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:bg-stone-200"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            {/* Search Dropdown + Explicit Empty State (ST-002) */}
            {trimmedFilter.length > 0 && (
              <div
                data-testid="bracket-search-dropdown"
                className="absolute left-0 top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-stone-300 bg-white py-1 shadow-lg"
              >
                {filteredDropdownTeams.length === 0 ? (
                  <p className="px-3 py-2 text-xs font-medium text-slate-600">
                    No team matches{" "}
                    <strong className="text-slate-900">
                      "{teamFilter.trim()}"
                    </strong>
                    .
                  </p>
                ) : (
                  <ul>
                    {filteredDropdownTeams.map((team) => (
                      <li key={team.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectHighlightTeam(team.id);
                            setTeamFilter("");
                          }}
                          className="block w-full px-3 py-1.5 text-left text-xs hover:bg-emerald-50"
                        >
                          <span className="font-bold text-slate-900">
                            {team.name}
                          </span>
                          {team.players && (
                            <span className="ml-1.5 text-slate-500">
                              ({team.players})
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {highlightedTeam && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-800 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-950">
              <span>Route: {highlightedTeam.name}</span>
              <button
                type="button"
                onClick={() => onSelectHighlightTeam(null)}
                aria-label="Clear team path highlight"
                className="rounded-full p-0.5 hover:bg-emerald-200"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          )}
        </div>

        {/* Round Jump Pills */}
        <div
          className="flex flex-wrap items-center gap-1"
          aria-label="Jump to round"
        >
          {ROUNDS.map((round) => (
            <button
              key={round}
              type="button"
              onClick={() => jumpToRound(round)}
              className="rounded-md border border-stone-300 bg-stone-50 px-2 py-1 text-xs font-bold text-slate-800 transition hover:border-emerald-700 hover:bg-emerald-50 hover:text-emerald-950"
            >
              {ROUND_SHORT_NAMES[round]}
            </button>
          ))}
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
            disabled={zoomIndex === 0}
            aria-label="Zoom out"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-300 bg-white text-slate-800 hover:bg-stone-100 disabled:opacity-40"
          >
            <ZoomOut className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="w-11 text-center text-xs font-bold tabular-nums text-slate-700">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() =>
              setZoomIndex((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1))
            }
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            aria-label="Zoom in"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-300 bg-white text-slate-800 hover:bg-stone-100 disabled:opacity-40"
          >
            <ZoomIn className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setZoomIndex(3)}
            aria-label="Reset zoom"
            title="Reset zoom to 100%"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-300 bg-white text-slate-800 hover:bg-stone-100"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Selected Team Route & Next Match Summary Card (ST-003, ST-004, ST-005) */}
      {highlightedTeam && routeInfo && (
        <div
          data-testid="bracket-next-match-card"
          className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-emerald-700 bg-emerald-50/90 px-4 py-2.5 shadow-xs"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
            <CalendarClock
              className="h-4 w-4 shrink-0 text-emerald-800"
              aria-hidden="true"
            />
            <span className="font-extrabold text-slate-950">
              {highlightedTeam.name}
            </span>
            {highlightedNextMatch ? (
              <>
                <span className="text-slate-400">·</span>
                <span className="font-bold text-emerald-950">
                  {highlightedNextMatch.status === "in_progress"
                    ? "LIVE NOW"
                    : highlightedNextMatch.status === "paused"
                      ? "PAUSED"
                      : "Next Match"}
                  : {highlightedNextMatch.id} (
                  {ROUND_NAMES[highlightedNextMatch.round]})
                </span>
                <span className="text-slate-700">
                  vs{" "}
                  <strong>
                    {nextOpponent ? nextOpponent.name : "TBD"}
                  </strong>
                </span>
                {(highlightedNextMatch.status === "in_progress" ||
                  highlightedNextMatch.status === "paused") &&
                  highlightedNextMatch.scoreA !== null &&
                  highlightedNextMatch.scoreB !== null && (
                    <span className="rounded-md bg-white px-2 py-0.5 text-xs font-extrabold tabular-nums text-slate-950 ring-1 ring-stone-300">
                      {highlightedNextMatch.scoreA} –{" "}
                      {highlightedNextMatch.scoreB}
                    </span>
                  )}
              </>
            ) : routeInfo.isChampion ? (
              <span className="font-extrabold text-emerald-900">
                · Tournament Champion!
              </span>
            ) : (
              <span className="font-semibold text-slate-700">
                · Eliminated from the tournament
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {highlightedNextMatch && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-extrabold ${
                  nextPitchName
                    ? "bg-sky-700 text-white"
                    : "bg-stone-200 text-slate-700"
                }`}
              >
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                {nextPitchName ?? "Pitch TBD"}
              </span>
            )}
            {!routeInfo.isEliminated && routeInfo.projectedMatchIds.length > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/30 bg-white px-2.5 py-0.5 font-semibold text-emerald-950">
                <span
                  className="inline-block w-4 border-t-2 border-dashed border-emerald-600"
                  aria-hidden="true"
                />
                Projected route to Final ({routeInfo.projectedMatchIds.length}{" "}
                {routeInfo.projectedMatchIds.length === 1 ? "round" : "rounds"}{" "}
                ahead)
              </span>
            )}
          </div>
        </div>
      )}

      {/* Scrollable & Pannable 64-Team Knockout Canvas */}
      <div
        ref={scrollContainerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDragging}
        onMouseLeave={stopDragging}
        data-testid="bracket-canvas"
        className="h-[calc(100vh-215px)] min-h-[480px] w-full cursor-grab overflow-auto rounded-2xl border border-stone-300 bg-stone-100/70 shadow-inner active:cursor-grabbing"
      >
        <div
          style={{
            width: `${CANVAS_WIDTH * zoom}px`,
            height: `${CANVAS_HEIGHT * zoom}px`,
            position: "relative",
          }}
        >
          <div
            style={{
              width: `${CANVAS_WIDTH}px`,
              height: `${CANVAS_HEIGHT}px`,
              transform: `scale(${zoom})`,
              transformOrigin: "0 0",
              position: "relative",
            }}
          >
            {/* Round Column Headers */}
            {ROUNDS.map((round) => (
              <div
                key={round}
                style={{
                  position: "absolute",
                  left: `${CANVAS_PAD_X + (round - 1) * COL_PITCH}px`,
                  top: "10px",
                  width: `${CARD_WIDTH}px`,
                }}
                className="flex items-center justify-between rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-extrabold text-emerald-950 shadow-2xs"
              >
                <span>{ROUND_NAMES[round]}</span>
                {round === 6 && (
                  <Trophy
                    className="h-3.5 w-3.5 text-amber-600"
                    aria-hidden="true"
                  />
                )}
              </div>
            ))}

            {/* SVG Connector Lines Layer */}
            <svg
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              className="pointer-events-none absolute inset-0"
              aria-hidden="true"
            >
              {connectors.basePaths.map((line) => (
                <path
                  key={line.id}
                  d={line.d}
                  fill="none"
                  stroke="#a8a29e"
                  strokeWidth={1.5}
                  opacity={highlightedTeamId ? 0.3 : 0.85}
                />
              ))}
              {connectors.projectedPaths.map((line) => (
                <path
                  key={line.id}
                  d={line.d}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth={2.5}
                  strokeDasharray="6 4"
                />
              ))}
              {connectors.playedPaths.map((line) => (
                <path
                  key={line.id}
                  d={line.d}
                  fill="none"
                  stroke="#047857"
                  strokeWidth={3}
                />
              ))}
            </svg>

            {/* Match Nodes Layer */}
            {snapshot.matches.map((match) => {
              const { x, topY } = getMatchCoords(match.round, match.position);
              const isPlayedNode =
                highlightedTeamId !== null && playedMatchIdSet.has(match.id);
              const isProjectedNode =
                highlightedTeamId !== null &&
                !isPlayedNode &&
                projectedMatchIdSet.has(match.id);
              const isDimmed =
                highlightedTeamId !== null && !isPlayedNode && !isProjectedNode;
              const isUpdated = recentlyUpdatedMatchIds.has(match.id);
              const pitchName = match.pitchId
                ? (pitchNameById.get(match.pitchId) ?? null)
                : null;

              const routeState = isPlayedNode
                ? "played"
                : isProjectedNode
                  ? "projected"
                  : "none";

              const statusLabel =
                match.status === "in_progress"
                  ? "● LIVE"
                  : match.status === "paused"
                    ? "⏸ PAUSED"
                    : match.status === "completed"
                      ? "FINAL"
                      : match.status.toUpperCase();

              return (
                <div
                  key={match.id}
                  data-testid={`bracket-node-${match.id}`}
                  data-route-state={routeState}
                  style={{
                    position: "absolute",
                    left: `${x}px`,
                    top: `${topY}px`,
                    width: `${CARD_WIDTH}px`,
                    height: `${CARD_HEIGHT}px`,
                  }}
                  className={`overflow-hidden rounded-lg border bg-white shadow-2xs transition ${
                    isUpdated
                      ? "hvb-match-updated border-emerald-600"
                      : isPlayedNode
                        ? "border-emerald-800 ring-2 ring-emerald-700"
                        : isProjectedNode
                          ? "border-dashed border-emerald-600 ring-2 ring-emerald-400/75"
                          : match.status === "in_progress"
                            ? "border-rose-500 ring-1 ring-rose-300"
                            : "border-stone-300"
                  } ${isDimmed ? "opacity-40" : "opacity-100"}`}
                >
                  <div className="flex h-[24px] items-center justify-between gap-1 border-b border-stone-200 bg-stone-100 px-2 text-[10px] font-bold text-slate-700">
                    <span className="truncate tabular-nums">
                      {match.id}
                      {match.status !== "bye" && (
                        <span
                          className={`ml-1 rounded px-1 py-0.25 ${
                            pitchName
                              ? "bg-sky-100 text-sky-950"
                              : "text-slate-500"
                          }`}
                        >
                          {pitchName ?? "Pitch TBD"}
                        </span>
                      )}
                    </span>
                    <span
                      className={`shrink-0 uppercase ${
                        match.status === "in_progress"
                          ? "font-extrabold text-rose-700"
                          : match.status === "paused"
                            ? "font-extrabold text-amber-800"
                            : ""
                      }`}
                    >
                      {statusLabel}
                    </span>
                  </div>
                  {renderTeamRow(match, match.teamAId, match.scoreA, false)}
                  {renderTeamRow(match, match.teamBId, match.scoreB, true)}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
