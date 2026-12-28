import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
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
  getTeamMatchHistory,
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
const CARD_WIDTH = 224;
const CARD_HEIGHT = 78;
const COL_GAP = 48;
const COL_PITCH = CARD_WIDTH + COL_GAP;
const UNIT_HEIGHT = 92;
const HEADER_HEIGHT = 44;
const CANVAS_PAD_X = 24;
const CANVAS_WIDTH = CANVAS_PAD_X * 2 + ROUNDS.length * CARD_WIDTH + (ROUNDS.length - 1) * COL_GAP;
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

  const highlightedPathMatchIds = useMemo(() => {
    if (!highlightedTeamId) {
      return new Set<string>();
    }
    return new Set(
      getTeamMatchHistory(snapshot.matches, highlightedTeamId).map((m) => m.id),
    );
  }, [snapshot.matches, highlightedTeamId]);

  const filteredDropdownTeams = useMemo(() => {
    const q = teamFilter.trim().toLowerCase();
    if (!q) return [];
    return realTeams
      .filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          (t.players && t.players.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [realTeams, teamFilter]);

  // Smoothly scroll to a highlighted team's Round 1 match ONLY when highlightedTeamId changes
  // (never snap back on live score arrivals or zoom clicks)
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

  // Precompute SVG connector paths (base + highlighted overlay)
  const connectors = useMemo(() => {
    const basePaths: Array<{ id: string; d: string }> = [];
    const highlightPaths: Array<{ id: string; d: string }> = [];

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

      const isPathHighlighted =
        highlightedTeamId !== null &&
        match.winnerTeamId === highlightedTeamId &&
        highlightedPathMatchIds.has(match.id) &&
        highlightedPathMatchIds.has(parent.id);

      if (isPathHighlighted) {
        highlightPaths.push({ id: `${match.id}->${parent.id}`, d });
      } else {
        basePaths.push({ id: `${match.id}->${parent.id}`, d });
      }
    }

    return { basePaths, highlightPaths };
  }, [snapshot.matches, matchById, highlightedTeamId, highlightedPathMatchIds]);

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
    const isWinner =
      match.winnerTeamId !== null && match.winnerTeamId === teamId;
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
        className={`flex h-[26px] items-center justify-between gap-1.5 px-2 text-xs ${rowBg} ${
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
                title={`Highlight ${team.name}'s path`}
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
              placeholder="Highlight team path…"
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

            {filteredDropdownTeams.length > 0 && (
              <ul className="absolute left-0 top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-stone-300 bg-white py-1 shadow-lg">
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

          {highlightedTeam && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-800 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-950">
              <span>Path: {highlightedTeam.name}</span>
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

      {/* Scrollable & Pannable 64-Team Knockout Canvas */}
      <div
        ref={scrollContainerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDragging}
        onMouseLeave={stopDragging}
        data-testid="bracket-canvas"
        className="h-[calc(100vh-195px)] min-h-[480px] w-full cursor-grab overflow-auto rounded-2xl border border-stone-300 bg-stone-100/70 shadow-inner active:cursor-grabbing"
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
                  opacity={highlightedTeamId ? 0.35 : 0.85}
                />
              ))}
              {connectors.highlightPaths.map((line) => (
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
              const isHighlighted =
                highlightedTeamId !== null &&
                highlightedPathMatchIds.has(match.id);
              const isDimmed = highlightedTeamId !== null && !isHighlighted;
              const isUpdated = recentlyUpdatedMatchIds.has(match.id);

              return (
                <div
                  key={match.id}
                  data-testid={`bracket-node-${match.id}`}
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
                      : isHighlighted
                        ? "border-emerald-800 ring-2 ring-emerald-700"
                        : "border-stone-300"
                  } ${isDimmed ? "opacity-45" : "opacity-100"}`}
                >
                  <div className="flex h-[22px] items-center justify-between border-b border-stone-200 bg-stone-100 px-2 text-[10px] font-bold text-slate-600">
                    <span className="tabular-nums">
                      #{match.matchNumber} · {match.id}
                    </span>
                    <span className="uppercase">{match.status}</span>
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
