import { useState } from "react";
import { AlertCircle, ArrowLeft, KeyRound, Lock, Shield, X } from "lucide-react";
import { ApiError } from "../lib/api";

export interface LoginModalProps {
  onLogin: (identifier: string, password: string) => Promise<unknown>;
  onBackToPublic: () => void;
}

export function LoginModal({ onLogin, onBackToPublic }: LoginModalProps) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onLogin(identifier.trim(), password);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to sign in. Please check your connection and retry.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-stone-50 px-4 py-10 text-slate-900">
      <div className="mx-auto max-w-md">
        <button
          type="button"
          onClick={onBackToPublic}
          className="mb-6 inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-stone-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to Live Draw
        </button>

        <div className="rounded-2xl border border-stone-300 bg-white p-6 shadow-sm sm:p-7">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-800 text-white">
              <Shield className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight text-slate-950">
                Admin & Referee Sign In
              </h1>
              <p className="text-xs font-medium text-slate-600">
                Holt Village Boules Tournament portal
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-rose-700/30 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-900"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-identifier"
                className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700"
              >
                Email or Username
              </label>
              <input
                id="admin-identifier"
                type="text"
                autoComplete="username"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="admin@holtboules.org or ref.bob"
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base font-medium text-slate-950 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
              />
            </div>

            <div>
              <label
                htmlFor="admin-password"
                className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700"
              >
                Password
              </label>
              <input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base font-medium text-slate-950 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-800 px-4 py-3 text-sm font-extrabold text-white shadow-xs transition hover:bg-emerald-900 disabled:opacity-60"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? "Signing in…" : "Sign In"}</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export interface ChangePasswordModalProps {
  required?: boolean;
  onChangePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
  onClose: () => void;
}

export function ChangePasswordModal({
  required = false,
  onChangePassword,
  onClose,
}: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 10) {
      setError("New password must be at least 10 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    if (newPassword === currentPassword) {
      setError("New password must differ from your current password.");
      return;
    }

    setSubmitting(true);
    try {
      await onChangePassword(currentPassword, newPassword);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to update password. Please retry.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-stone-300 bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-emerald-800" aria-hidden="true" />
            <h2
              id="change-password-title"
              className="text-lg font-extrabold text-slate-950"
            >
              Change Password
            </h2>
          </div>
          {!required && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-stone-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {required && (
          <p className="mb-4 rounded-xl border border-amber-700/30 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
            Your account has a temporary password. Please set a new personal
            password (at least 10 characters) before continuing.
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-700/30 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="cp-current"
              className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700"
            >
              Current Password
            </label>
            <input
              id="cp-current"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="cp-new"
              className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700"
            >
              New Password (min 10 chars)
            </label>
            <input
              id="cp-new"
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="cp-confirm"
              className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-700"
            >
              Confirm New Password
            </label>
            <input
              id="cp-confirm"
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-medium focus:border-emerald-700 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            {!required && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-bold text-slate-800 hover:bg-stone-100"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-emerald-800 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-900 disabled:opacity-60"
            >
              {submitting ? "Updating…" : "Update Password"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
