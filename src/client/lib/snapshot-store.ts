import { publicSnapshotSchema } from "../../shared/schemas";
import type { PublicSnapshot } from "../../shared/types";

export const SNAPSHOT_STORAGE_KEY = "hvb_snapshot_v2";

export interface CachedSnapshotRecord {
  snapshot: PublicSnapshot;
  cachedAt: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Strict monotonic revision guard.
 * Accepts an incoming snapshot only if:
 *  - No snapshot is currently loaded, OR
 *  - The tournament ID changed (explicit Super Admin reset to a new tournament), OR
 *  - `incoming.revision > current.revision`.
 */
export function shouldAcceptSnapshot(
  current: PublicSnapshot | null,
  incoming: PublicSnapshot,
): boolean {
  if (!current) {
    return true;
  }
  if (incoming.tournament.id !== current.tournament.id) {
    return true;
  }
  return incoming.revision > current.revision;
}

/**
 * Returns IDs of matches whose visible public state changed between two snapshots.
 */
export function diffUpdatedMatchIds(
  previous: PublicSnapshot | null,
  next: PublicSnapshot,
): string[] {
  if (!previous) {
    return [];
  }
  const prevById = new Map(previous.matches.map((m) => [m.id, m]));
  const changed: string[] = [];

  for (const match of next.matches) {
    const prev = prevById.get(match.id);
    if (!prev) {
      changed.push(match.id);
      continue;
    }
    if (
      (prev.pitchId ?? null) !== (match.pitchId ?? null) ||
      prev.teamAId !== match.teamAId ||
      prev.teamBId !== match.teamBId ||
      prev.scoreA !== match.scoreA ||
      prev.scoreB !== match.scoreB ||
      prev.winnerTeamId !== match.winnerTeamId ||
      prev.status !== match.status ||
      (prev.startedAt ?? null) !== (match.startedAt ?? null) ||
      (prev.pausedAt ?? null) !== (match.pausedAt ?? null)
    ) {
      changed.push(match.id);
    }
  }

  return changed;
}

export function loadCachedSnapshot(
  storage: StorageLike | null,
): CachedSnapshotRecord | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsedJson = JSON.parse(raw) as {
      snapshot?: unknown;
      cachedAt?: unknown;
    };
    const validated = publicSnapshotSchema.safeParse(parsedJson.snapshot);
    if (!validated.success) {
      storage.removeItem(SNAPSHOT_STORAGE_KEY);
      return null;
    }
    const cachedAt =
      typeof parsedJson.cachedAt === "string" && parsedJson.cachedAt.length > 0
        ? parsedJson.cachedAt
        : validated.data.updatedAt;
    return {
      snapshot: validated.data,
      cachedAt,
    };
  } catch {
    try {
      storage.removeItem(SNAPSHOT_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    return null;
  }
}

export function saveCachedSnapshot(
  storage: StorageLike | null,
  snapshot: PublicSnapshot,
  cachedAt = new Date().toISOString(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      SNAPSHOT_STORAGE_KEY,
      JSON.stringify({ snapshot, cachedAt }),
    );
  } catch {
    // Ignore Safari private browsing / quota errors
  }
}

export function formatClockHHMM(isoString: string | null | undefined): string {
  if (!isoString) {
    return "--:--";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "--:--";
  }
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
