import {
  GitBranch,
  LayoutList,
  Lock,
  RefreshCw,
  Shield,
  Trophy,
  WifiOff,
} from "lucide-react";
import { ROUND_NAMES, getActiveRound } from "../../shared/bracket";
import type { PublicSnapshot } from "../../shared/types";
import type { LiveConnectionState } from "../hooks/useTournamentLive";
import { formatClockHHMM } from "../lib/snapshot-store";

export type PublicViewMode = "rounds" | "bracket";

export interface HeaderProps {
  snapshot: PublicSnapshot | null;
  connectionState: LiveConnectionState;
  lastUpdatedAt: string | null;
  isRefreshing: boolean;
  viewMode: PublicViewMode;
  onChangeViewMode: (mode: PublicViewMode) => void;
  onRefresh: () => void;
  onNavigateAdmin: () => void;
}

export function Header({
  snapshot,
  connectionState,
  lastUpdatedAt,
  isRefreshing,
  viewMode,
  onChangeViewMode,
  onRefresh,
  onNavigateAdmin,
}: HeaderProps) {
  const title =
    snapshot?.tournament.name ?? "Holt Village Boules Tournament";

  const completedCount = snapshot
    ? snapshot.matches.filter(
        (m) => m.status === "completed" || m.status === "bye",
      ).length
    : 0;

  const liveMatchCount = snapshot
    ? snapshot.matches.filter((m) => m.status === "in_progress").length
    : 0;

  const activeRound = snapshot ? getActiveRound(snapshot.matches) : 1;
  const finalMatch = snapshot?.matches.find((m) => m.round === 6);
  const championName =
    finalMatch?.status === "completed" && finalMatch.winnerTeamId
      ? snapshot?.teams.find((t) => t.id === finalMatch.winnerTeamId)?.name
      : null;

  const statusPill = (() => {
    if (connectionState === "live") {
      return (
        <span
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/30 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-900"
          data-testid="connection-status"
        >
          <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
          <span>Live</span>
        </span>
      );
    }
    if (connectionState === "offline") {
      return (
        <span
          className="inline-flex items-center gap-1.5 rounded-full border border-rose-700/30 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-900"
          data-testid="connection-status"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Offline — last updated {formatClockHHMM(lastUpdatedAt)}
          </span>
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-700/30 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-950"
        data-testid="connection-status"
      >
        <span
          className="h-2 w-2 animate-pulse rounded-full bg-amber-600"
          aria-hidden="true"
        />
        <span>
          {connectionState === "connecting" ? "Connecting…" : "Reconnecting…"}
        </span>
      </span>
    );
  })();

  return (
    <header className="sticky top-0 z-30 border-b border-stone-300 bg-white/95 shadow-xs backdrop-blur">
      <div className="mx-auto max-w-[1440px] px-3 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Brand & Tournament Status */}
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-800 text-white shadow-xs">
              <Trophy className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-extrabold tracking-tight text-slate-950 sm:text-lg">
                {title}
              </h1>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-700">
                {championName ? (
                  <span className="font-bold text-emerald-900">
                    Champion: {championName}
                  </span>
                ) : snapshot ? (
                  <>
                    <span>{ROUND_NAMES[activeRound]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {completedCount}/63 decided
                    </span>
                    {liveMatchCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 font-bold text-rose-700 tabular-nums">
                          <span
                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-600"
                            aria-hidden="true"
                          />
                          {liveMatchCount} live now
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  <span>64-Team Knockout Draw</span>
                )}
                {snapshot?.tournament.registrationLocked && (
                  <span className="inline-flex items-center gap-0.5 text-slate-600">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Draw locked
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right Controls: Status Pill, Refresh, View Toggle, Admin */}
          <div className="flex flex-wrap items-center gap-2">
            {statusPill}

            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              aria-label="Refresh scores now"
              title="Refresh scores now"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-300 bg-white text-slate-800 transition hover:bg-stone-100 active:scale-95 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>

            <div
              className="inline-flex rounded-lg border border-stone-300 bg-stone-100 p-0.5"
              role="tablist"
              aria-label="Tournament view mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "rounds"}
                onClick={() => onChangeViewMode("rounds")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition ${
                  viewMode === "rounds"
                    ? "bg-emerald-800 text-white shadow-xs"
                    : "text-slate-800 hover:bg-stone-200/70"
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Rounds</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "bracket"}
                onClick={() => onChangeViewMode("bracket")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition ${
                  viewMode === "bracket"
                    ? "bg-emerald-800 text-white shadow-xs"
                    : "text-slate-800 hover:bg-stone-200/70"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Bracket</span>
              </button>
            </div>

            <a
              href="/admin"
              onClick={(e) => {
                e.preventDefault();
                onNavigateAdmin();
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 text-xs font-bold text-slate-800 transition hover:bg-stone-100"
            >
              <Shield className="h-3.5 w-3.5 text-emerald-800" aria-hidden="true" />
              <span className="hidden sm:inline">Admin</span>
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
