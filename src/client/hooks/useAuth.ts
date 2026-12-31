import { useCallback, useEffect, useRef, useState } from "react";
import type { AuthUser } from "../../shared/types";
import {
  ApiError,
  changePasswordRequest,
  fetchMe,
  loginRequest,
  logoutRequest,
} from "../lib/api";

export interface UseAuthResult {
  user: AuthUser | null;
  isLoading: boolean;
  refreshUser: () => Promise<void>;
  login: (identifier: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
}

export function useAuth(enabled: boolean): UseAuthResult {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const hasLoadedOnceRef = useRef(false);

  const refreshUser = useCallback(async () => {
    if (!hasLoadedOnceRef.current) {
      setIsLoading(true);
    }
    try {
      const me = await fetchMe();
      setUser(me);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
      } else if (!hasLoadedOnceRef.current) {
        setUser(null);
      }
    } finally {
      hasLoadedOnceRef.current = true;
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void refreshUser();
  }, [enabled, refreshUser]);

  const login = useCallback(async (identifier: string, password: string) => {
    const res = await loginRequest(identifier, password);
    setUser(res.user);
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      setUser(null);
    }
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      await changePasswordRequest(currentPassword, newPassword);
      setUser((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
    },
    [],
  );

  return {
    user,
    isLoading,
    refreshUser,
    login,
    logout,
    changePassword,
  };
}
