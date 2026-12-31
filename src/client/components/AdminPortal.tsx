import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ClipboardCheck,
  KeyRound,
  Loader2,
  LogOut,
  Shield,
  Users,
} from "lucide-react";
import {
  canManageScores,
  canManageTeams,
  isSuperAdmin,
} from "../../shared/permissions";
import type { PublicSnapshot, UserRole } from "../../shared/types";
import { useAuth } from "../hooks/useAuth";
import { ChangePasswordModal, LoginModal } from "./LoginModal";
import { ScoreAdminPanel } from "./ScoreAdminPanel";
import { SuperAdminPanel } from "./SuperAdminPanel";
import { TeamAdminPanel } from "./TeamAdminPanel";

export interface AdminPortalProps {
  snapshot: PublicSnapshot | null;
  onDataChanged: () => void;
  onBackToPublic: () => void;
}

type AdminTab = "teams" | "scores" | "super";

const ROLE_BADGE_LABELS: Record<UserRole, string> = {
  super_admin: "Super Admin",
  team_admin: "Team Admin",
  score_admin: "Referee",
};

export function AdminPortal({
  snapshot,
  onDataChanged,
  onBackToPublic,
}: AdminPortalProps) {
  const { user, isLoading, refreshUser, login, logout, changePassword } =
    useAuth(true);
  const [showChangePassword, setShowChangePassword] = useState(false);

  const allowedTabs = useMemo<AdminTab[]>(() => {
    if (!user) return [];
    const tabs: AdminTab[] = [];
    if (canManageTeams(user.role)) tabs.push("teams");
    if (canManageScores(user.role)) tabs.push("scores");
    if (isSuperAdmin(user.role)) tabs.push("super");
    return tabs;
  }, [user]);

  const [activeTab, setActiveTab] = useState<AdminTab>("teams");

  useEffect(() => {
    if (allowedTabs.length > 0 && !allowedTabs.includes(activeTab)) {
      setActiveTab(allowedTabs[0]);
    }
  }, [allowedTabs, activeTab]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-stone-50 px-4">
        <Loader2
          className="h-7 w-7 animate-spin text-emerald-800"
          aria-hidden="true"
        />
        <p className="mt-2 text-sm font-semibold text-slate-700">
          Checking admin session…
        </p>
      </div>
    );
  }

  if (!user) {
    return <LoginModal onLogin={login} onBackToPublic={onBackToPublic} />;
  }

  return (
    <div className="min-h-screen bg-stone-50 text-slate-900">
      {/* Admin Header */}
      <header className="sticky top-0 z-30 border-b border-stone-300 bg-white/95 shadow-xs backdrop-blur">
        <div className="mx-auto max-w-6xl px-3 py-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-800 text-white">
                <Shield className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base font-extrabold text-slate-950">
                    Tournament Admin
                  </h1>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-950">
                    {ROLE_BADGE_LABELS[user.role]}
                  </span>
                </div>
                <p className="text-xs font-medium text-slate-600">
                  Signed in as{" "}
                  <strong className="text-slate-800">{user.displayName}</strong>{" "}
                  <span className="font-mono font-bold text-emerald-900">
                    @{user.username}
                  </span>{" "}
                  · {user.email}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBackToPublic}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Live Draw
              </button>
              <button
                type="button"
                onClick={() => setShowChangePassword(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Password</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-700/30 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-900 hover:bg-rose-100"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          </div>

          {/* Role-Scoped Navigation Tabs (only renders tabs authorized for user.role) */}
          <nav
            aria-label="Admin sections"
            className="mt-3 flex flex-wrap gap-1.5"
          >
            {allowedTabs.includes("teams") && (
              <button
                type="button"
                onClick={() => setActiveTab("teams")}
                aria-current={activeTab === "teams" ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-extrabold transition ${
                  activeTab === "teams"
                    ? "bg-emerald-800 text-white shadow-xs"
                    : "border border-stone-300 bg-white text-slate-800 hover:bg-stone-100"
                }`}
              >
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                Team Admin
              </button>
            )}
            {allowedTabs.includes("scores") && (
              <button
                type="button"
                onClick={() => setActiveTab("scores")}
                aria-current={activeTab === "scores" ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-extrabold transition ${
                  activeTab === "scores"
                    ? "bg-emerald-800 text-white shadow-xs"
                    : "border border-stone-300 bg-white text-slate-800 hover:bg-stone-100"
                }`}
              >
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Referee
              </button>
            )}
            {allowedTabs.includes("super") && (
              <button
                type="button"
                onClick={() => setActiveTab("super")}
                aria-current={activeTab === "super" ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-extrabold transition ${
                  activeTab === "super"
                    ? "bg-emerald-800 text-white shadow-xs"
                    : "border border-stone-300 bg-white text-slate-800 hover:bg-stone-100"
                }`}
              >
                <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                Super Admin
              </button>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-3 py-5 sm:px-6">
        {activeTab === "teams" && allowedTabs.includes("teams") && (
          <TeamAdminPanel onDataChanged={onDataChanged} />
        )}

        {activeTab === "scores" &&
          allowedTabs.includes("scores") &&
          (snapshot ? (
            <ScoreAdminPanel
              currentUser={user}
              snapshot={snapshot}
              onDataChanged={() => {
                onDataChanged();
                void refreshUser();
              }}
            />
          ) : (
            <div className="rounded-2xl border border-stone-300 bg-white p-8 text-center text-sm font-semibold text-slate-600">
              Loading live tournament bracket…
            </div>
          ))}

        {activeTab === "super" && allowedTabs.includes("super") && (
          <SuperAdminPanel
            currentUser={user}
            snapshot={snapshot}
            onDataChanged={() => {
              onDataChanged();
              void refreshUser();
            }}
          />
        )}
      </main>

      {(showChangePassword || user.mustChangePassword) && (
        <ChangePasswordModal
          required={user.mustChangePassword}
          onChangePassword={changePassword}
          onClose={() => setShowChangePassword(false)}
        />
      )}
    </div>
  );
}
