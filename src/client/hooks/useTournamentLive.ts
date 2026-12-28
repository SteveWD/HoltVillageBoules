import { useCallback, useEffect, useRef, useState } from "react";
import { publicSnapshotSchema } from "../../shared/schemas";
import type { LiveWsMessage, PublicSnapshot } from "../../shared/types";
import {
  diffUpdatedMatchIds,
  loadCachedSnapshot,
  saveCachedSnapshot,
  shouldAcceptSnapshot,
} from "../lib/snapshot-store";

export type LiveConnectionState =
  | "connecting"
  | "live"
  | "reconnecting"
  | "offline";

export interface UseTournamentLiveResult {
  snapshot: PublicSnapshot | null;
  connectionState: LiveConnectionState;
  lastUpdatedAt: string | null;
  dataSource: string | null;
  isLoading: boolean;
  isRefreshing: boolean;
  error: string | null;
  recentlyUpdatedMatchIds: ReadonlySet<string>;
  refreshNow: () => Promise<void>;
}

const POLL_INTERVAL_MS = 30_000; // Free-Tier guardrail: 30s fallback polling, paused when hidden
const WS_PING_INTERVAL_MS = 45_000; // Zero-cost auto-response ("ping" -> "pong") without waking DO
const WAKE_PONG_TIMEOUT_MS = 5_000;
const UPDATE_FLASH_MS = 4_500;
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

function getBrowserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

export function useTournamentLive(): UseTournamentLiveResult {
  const initialCacheRef = useRef<ReturnType<typeof loadCachedSnapshot> | null>(
    undefined as unknown as null,
  );
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = loadCachedSnapshot(getBrowserStorage());
  }

  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(
    () => initialCacheRef.current?.snapshot ?? null,
  );
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(
    () => initialCacheRef.current?.cachedAt ?? null,
  );
  const [connectionState, setConnectionState] = useState<LiveConnectionState>(
    () => (isOnline() ? "connecting" : "offline"),
  );
  const [dataSource, setDataSource] = useState<string | null>(() =>
    initialCacheRef.current ? "local-cache" : null,
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => initialCacheRef.current === null,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentlyUpdatedMatchIds, setRecentlyUpdatedMatchIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const snapshotRef = useRef<PublicSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const wakePongTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);

  const applyIncomingSnapshot = useCallback(
    (incoming: PublicSnapshot, source: string) => {
      const current = snapshotRef.current;
      const nowIso = new Date().toISOString();

      if (!shouldAcceptSnapshot(current, incoming)) {
        // Revision unchanged or stale — still record fresh connectivity timestamp if equal
        if (current && incoming.revision === current.revision) {
          setLastUpdatedAt(nowIso);
          setDataSource(source);
          setError(null);
          setIsLoading(false);
        }
        return;
      }

      const changedIds = diffUpdatedMatchIds(current, incoming);
      snapshotRef.current = incoming;
      setSnapshot(incoming);
      setLastUpdatedAt(nowIso);
      setDataSource(source);
      setError(null);
      setIsLoading(false);
      saveCachedSnapshot(getBrowserStorage(), incoming, nowIso);

      if (changedIds.length > 0) {
        setRecentlyUpdatedMatchIds(new Set(changedIds));
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
        }
        flashTimerRef.current = window.setTimeout(() => {
          if (!unmountedRef.current) {
            setRecentlyUpdatedMatchIds(new Set());
          }
        }, UPDATE_FLASH_MS);
      }
    },
    [],
  );

  const fetchHttpSnapshot = useCallback(
    async (options?: { bypassCache?: boolean; isManual?: boolean }) => {
      if (!isOnline()) {
        setConnectionState("offline");
        setIsLoading(false);
        return;
      }

      if (options?.isManual) {
        setIsRefreshing(true);
      }

      try {
        const headers: Record<string, string> = {};
        const current = snapshotRef.current;
        if (current && !options?.bypassCache) {
          headers["If-None-Match"] = `"rev-${current.revision}"`;
        }
        if (options?.bypassCache) {
          headers["Cache-Control"] = "no-cache";
        }

        const res = await fetch("/api/public/tournament", {
          method: "GET",
          headers,
        });

        if (unmountedRef.current) return;

        if (res.status === 304) {
          setLastUpdatedAt(new Date().toISOString());
          setError(null);
          setIsLoading(false);
          return;
        }

        if (res.status === 404) {
          setError("Tournament has not been initialized yet.");
          setIsLoading(false);
          return;
        }

        if (!res.ok) {
          throw new Error(`Unable to load bracket (HTTP ${res.status})`);
        }

        const json: unknown = await res.json();
        const parsed = publicSnapshotSchema.safeParse(json);
        if (!parsed.success) {
          throw new Error("Received unexpected tournament payload");
        }

        const source = res.headers.get("X-Data-Source") ?? "http";
        applyIncomingSnapshot(parsed.data, source);
      } catch (err) {
        if (unmountedRef.current) return;
        const message =
          err instanceof Error ? err.message : "Network connection unavailable";
        setError(message);
        setIsLoading(false);
        if (!isOnline()) {
          setConnectionState("offline");
        }
      } finally {
        if (!unmountedRef.current && options?.isManual) {
          setIsRefreshing(false);
        }
      }
    },
    [applyIncomingSnapshot],
  );

  const connectWebSocketRef = useRef<() => void>(() => {});

  const clearWsTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    if (wakePongTimerRef.current !== null) {
      window.clearTimeout(wakePongTimerRef.current);
      wakePongTimerRef.current = null;
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (unmountedRef.current) return;
    if (!isOnline()) {
      setConnectionState("offline");
      return;
    }
    if (isDocumentHidden()) {
      // Wait for visibilitychange before burning reconnect attempts on a sleeping phone
      return;
    }
    if (reconnectTimerRef.current !== null) {
      return;
    }

    const attempt = reconnectAttemptRef.current;
    const baseDelay =
      RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
    const jitter = Math.floor(Math.random() * 500);
    reconnectAttemptRef.current = attempt + 1;

    setConnectionState("reconnecting");
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      connectWebSocketRef.current();
    }, baseDelay + jitter);
  }, []);

  const connectWebSocket = useCallback(() => {
    if (unmountedRef.current || typeof WebSocket === "undefined") {
      return;
    }
    if (!isOnline()) {
      setConnectionState("offline");
      return;
    }

    const existing = wsRef.current;
    if (
      existing &&
      (existing.readyState === WebSocket.OPEN ||
        existing.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${window.location.host}/api/public/live`;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmountedRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        reconnectAttemptRef.current = 0;
        setConnectionState("live");
        setError(null);

        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
        }
        pingTimerRef.current = window.setInterval(() => {
          if (
            ws.readyState === WebSocket.OPEN &&
            !isDocumentHidden() &&
            isOnline()
          ) {
            try {
              ws.send("ping");
            } catch {
              // Socket close handler will trigger reconnect
            }
          }
        }, WS_PING_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        if (unmountedRef.current) return;
        if (wakePongTimerRef.current !== null) {
          window.clearTimeout(wakePongTimerRef.current);
          wakePongTimerRef.current = null;
        }
        const raw = typeof event.data === "string" ? event.data : "";
        if (!raw || raw === "pong") {
          return;
        }
        try {
          const frame = JSON.parse(raw) as LiveWsMessage;
          if (frame.type === "snapshot") {
            const parsed = publicSnapshotSchema.safeParse(frame.data);
            if (parsed.success) {
              applyIncomingSnapshot(parsed.data, "ws");
            }
          }
        } catch {
          // Ignore malformed non-JSON frames
        }
      };

      ws.onerror = () => {
        // onclose always follows onerror and handles state transition + reconnect
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        if (wakePongTimerRef.current !== null) {
          window.clearTimeout(wakePongTimerRef.current);
          wakePongTimerRef.current = null;
        }
        if (!unmountedRef.current) {
          scheduleReconnect();
        }
      };
    } catch {
      scheduleReconnect();
    }
  }, [applyIncomingSnapshot, scheduleReconnect]);

  connectWebSocketRef.current = connectWebSocket;

  const refreshNow = useCallback(async () => {
    await fetchHttpSnapshot({ bypassCache: true, isManual: true });
    if (
      isOnline() &&
      (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)
    ) {
      reconnectAttemptRef.current = 0;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      connectWebSocket();
    }
  }, [connectWebSocket, fetchHttpSnapshot]);

  useEffect(() => {
    unmountedRef.current = false;

    // Initial HTTP load + WebSocket subscription
    void fetchHttpSnapshot();
    connectWebSocket();

    // Free-Tier guardrail: 30s HTTP ETag polling ONLY when WS is disconnected AND tab is visible
    const pollTimer = window.setInterval(() => {
      if (unmountedRef.current) return;
      if (isDocumentHidden() || !isOnline()) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) return;
      void fetchHttpSnapshot();
    }, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (unmountedRef.current || isDocumentHidden()) {
        return;
      }
      if (!isOnline()) {
        setConnectionState("offline");
        return;
      }

      // Always run a lightweight ETag/If-None-Match check on wake-up (cheap 304 if unchanged)
      // so missed updates during mobile sleep are recovered immediately.
      void fetchHttpSnapshot();

      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        // Probe for half-open dead mobile sockets using zero-cost auto-response "ping" -> "pong".
        try {
          ws.send("ping");
          if (wakePongTimerRef.current !== null) {
            window.clearTimeout(wakePongTimerRef.current);
          }
          wakePongTimerRef.current = window.setTimeout(() => {
            wakePongTimerRef.current = null;
            if (!unmountedRef.current && wsRef.current === ws) {
              try {
                ws.close(4000, "Wake-up ping timeout");
              } catch {
                // Ignore close error
              }
            }
          }, WAKE_PONG_TIMEOUT_MS);
        } catch {
          try {
            ws.close();
          } catch {
            // Ignore close error
          }
        }
      } else {
        reconnectAttemptRef.current = 0;
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        connectWebSocket();
      }
    };

    const handleOnline = () => {
      if (unmountedRef.current) return;
      reconnectAttemptRef.current = 0;
      setConnectionState("reconnecting");
      void fetchHttpSnapshot();
      connectWebSocket();
    };

    const handleOffline = () => {
      if (unmountedRef.current) return;
      setConnectionState("offline");
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore close error
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      unmountedRef.current = true;
      window.clearInterval(pollTimer);
      clearWsTimers();
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, "Component unmounted");
        } catch {
          // Ignore
        }
        wsRef.current = null;
      }
    };
  }, [clearWsTimers, connectWebSocket, fetchHttpSnapshot]);

  return {
    snapshot,
    connectionState,
    lastUpdatedAt,
    dataSource,
    isLoading,
    isRefreshing,
    error,
    recentlyUpdatedMatchIds,
    refreshNow,
  };
}
