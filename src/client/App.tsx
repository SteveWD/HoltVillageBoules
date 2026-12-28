import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, Loader2, RefreshCw, Shield } from "lucide-react";
import { Header, type PublicViewMode } from "./components/Header";
import { PublicBracketView } from "./components/PublicBracketView";
import { PublicRoundView } from "./components/PublicRoundView";
import { useTournamentLive } from "./hooks/useTournamentLive";

function getInitialViewMode(): PublicViewMode {
  if (typeof window !== "undefined" && window.innerWidth >= 1024) {
    return "bracket";
  }
  return "rounds";
}

function getCurrentPath(): string {
  return typeof window !== "undefined" ? window.location.pathname : "/";
}

export default function App() {
  const [pathname, setPathname] = useState<string>(getCurrentPath);
  const [viewMode, setViewMode] = useState<PublicViewMode>(getInitialViewMode);
  const [highlightedTeamId, setHighlightedTeamId] = useState<string | null>(
    null,
  );

  const {
    snapshot,
    connectionState,
    lastUpdatedAt,
    isLoading,
    isRefreshing,
    error,
    recentlyUpdatedMatchIds,
    refreshNow,
  } = useTournamentLive();

  const navigate = useCallback((nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPathname(nextPath);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setPathname(getCurrentPath());
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const handleInspectTeamInBracket = useCallback((teamId: string) => {
    setHighlightedTeamId(teamId);
    setViewMode("bracket");
  }, []);

  // Admin portal shell (full role-scoped panels are implemented in Phase 6)
  if (pathname.startsWith("/admin")) {
    return (
      <div className="min-h-screen bg-stone-50 text-slate-900">
        <div className="mx-auto max-w-2xl px-4 py-10">
          <button
            type="button"
            onClick={() => navigate("/")}
            className="mb-6 inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to Live Draw
          </button>

          <div className="rounded-2xl border border-stone-300 bg-white p-6 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-800 text-white">
                <Shield className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-slate-950">
                  Tournament Admin Portal
                </h1>
                <p className="text-sm text-slate-600">
                  Admin login & role-scoped panels are coming in Phase 6.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-slate-900">
      <Header
        snapshot={snapshot}
        connectionState={connectionState}
        lastUpdatedAt={lastUpdatedAt}
        isRefreshing={isRefreshing}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        onRefresh={() => void refreshNow()}
        onNavigateAdmin={() => navigate("/admin")}
      />

      <main className="flex-1">
        {isLoading && !snapshot ? (
          <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
            <Loader2
              className="h-8 w-8 animate-spin text-emerald-800"
              aria-hidden="true"
            />
            <p className="mt-3 text-sm font-bold text-slate-800">
              Loading live tournament bracket…
            </p>
          </div>
        ) : !snapshot ? (
          <div className="mx-auto max-w-md px-4 py-16">
            <div className="rounded-2xl border border-stone-300 bg-white p-6 text-center shadow-xs">
              <AlertTriangle
                className="mx-auto h-8 w-8 text-amber-700"
                aria-hidden="true"
              />
              <h2 className="mt-3 text-base font-extrabold text-slate-950">
                Tournament Data Unavailable
              </h2>
              <p className="mt-1.5 text-sm text-slate-700">
                {error ??
                  "Check your mobile signal and try refreshing the bracket."}
              </p>
              <button
                type="button"
                onClick={() => void refreshNow()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-900"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Try Again
              </button>
            </div>
          </div>
        ) : (
          <>
            {error && connectionState !== "live" && (
              <div className="mx-auto max-w-6xl px-3 pt-3 sm:px-6">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-700/30 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-950">
                  <span>
                    Showing cached bracket (Rev {snapshot.revision}). Live
                    updates will resume automatically when signal returns.
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshNow()}
                    className="font-extrabold underline"
                  >
                    Retry now
                  </button>
                </div>
              </div>
            )}

            {viewMode === "rounds" ? (
              <PublicRoundView
                snapshot={snapshot}
                recentlyUpdatedMatchIds={recentlyUpdatedMatchIds}
                onInspectTeamInBracket={handleInspectTeamInBracket}
              />
            ) : (
              <PublicBracketView
                snapshot={snapshot}
                recentlyUpdatedMatchIds={recentlyUpdatedMatchIds}
                highlightedTeamId={highlightedTeamId}
                onSelectHighlightTeam={setHighlightedTeamId}
              />
            )}
          </>
        )}
      </main>

      <footer className="border-t border-stone-200 bg-white py-3 text-center text-xs font-medium text-slate-600">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4">
          <span>Holt Village Boules Tournament</span>
          {snapshot && (
            <span className="tabular-nums text-slate-500">
              Rev {snapshot.revision}
            </span>
          )}
          <a
            href="/api/public/export/matches.csv"
            className="font-semibold text-emerald-800 underline hover:text-emerald-950"
          >
            Download Matches CSV
          </a>
        </div>
      </footer>
    </div>
  );
}
