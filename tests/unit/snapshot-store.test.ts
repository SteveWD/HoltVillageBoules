import { describe, expect, it } from "vitest";
import { createInitialMatches } from "../../src/shared/bracket";
import type { PublicSnapshot } from "../../src/shared/types";
import {
  SNAPSHOT_STORAGE_KEY,
  diffUpdatedMatchIds,
  formatClockHHMM,
  loadCachedSnapshot,
  saveCachedSnapshot,
  shouldAcceptSnapshot,
  type StorageLike,
} from "../../src/client/lib/snapshot-store";

function makeSnapshot(
  revision: number,
  tournamentId = "holt-2026",
): PublicSnapshot {
  const now = "2026-07-01T10:00:00.000Z";
  return {
    tournament: {
      id: tournamentId,
      name: "Holt Village Boules Tournament 2026",
      status: "in_progress",
      revision,
      registrationLocked: false,
      updatedAt: now,
    },
    teams: [
      {
        id: "t1",
        name: "Holt Flyers",
        players: "Alice & Bob",
        slotNumber: 1,
        isBye: false,
      },
      {
        id: "t2",
        name: "Green Rollers",
        players: "Carol & Dave",
        slotNumber: 2,
        isBye: false,
      },
    ],
    matches: createInitialMatches(now),
    revision,
    updatedAt: now,
  };
}

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("Client snapshot store & monotonic revision guard", () => {
  it("enforces strict monotonic revisions while accepting a new tournament ID", () => {
    const rev5 = makeSnapshot(5);
    const rev6 = makeSnapshot(6);
    const rev4 = makeSnapshot(4);
    const newTournamentRev1 = makeSnapshot(1, "holt-2027");

    expect(shouldAcceptSnapshot(null, rev5)).toBe(true);
    expect(shouldAcceptSnapshot(rev5, rev6)).toBe(true);
    expect(shouldAcceptSnapshot(rev5, rev5)).toBe(false);
    expect(shouldAcceptSnapshot(rev5, rev4)).toBe(false);
    expect(shouldAcceptSnapshot(rev5, newTournamentRev1)).toBe(true);
  });

  it("diffs changed matches accurately for live update flash highlights (including pitch and lifecycle fields)", () => {
    const prev = makeSnapshot(1);
    const next = makeSnapshot(2);
    next.matches = next.matches.map((m) =>
      m.id === "R1-M01"
        ? { ...m, scoreA: 13, scoreB: 7, winnerTeamId: "t1", status: "completed" }
        : m.id === "R1-M02"
          ? { ...m, pitchId: "pitch-1" }
          : m.id === "R1-M03"
            ? { ...m, startedAt: "2026-07-01T10:05:00.000Z" }
            : m,
    );

    expect(SNAPSHOT_STORAGE_KEY).toBe("hvb_snapshot_v2");
    expect(diffUpdatedMatchIds(null, next)).toEqual([]);
    expect(diffUpdatedMatchIds(prev, next)).toEqual([
      "R1-M01",
      "R1-M02",
      "R1-M03",
    ]);
    expect(diffUpdatedMatchIds(next, next)).toEqual([]);
  });

  it("persists valid snapshots to localStorage and discards corrupted cache data", () => {
    const storage = makeMemoryStorage();
    const snap = makeSnapshot(12);

    saveCachedSnapshot(storage, snap, "2026-07-01T11:30:00.000Z");
    const loaded = loadCachedSnapshot(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.snapshot.revision).toBe(12);
    expect(loaded?.cachedAt).toBe("2026-07-01T11:30:00.000Z");

    // Corrupted JSON is safely discarded
    storage.setItem(SNAPSHOT_STORAGE_KEY, "{broken json");
    expect(loadCachedSnapshot(storage)).toBeNull();
    expect(storage.getItem(SNAPSHOT_STORAGE_KEY)).toBeNull();

    // Schema-invalid payload is safely discarded
    storage.setItem(
      SNAPSHOT_STORAGE_KEY,
      JSON.stringify({ snapshot: { revision: "not-a-number" } }),
    );
    expect(loadCachedSnapshot(storage)).toBeNull();
    expect(storage.getItem(SNAPSHOT_STORAGE_KEY)).toBeNull();
  });

  it("formats HH:MM timestamps safely", () => {
    expect(formatClockHHMM(null)).toBe("--:--");
    expect(formatClockHHMM("not-a-date")).toBe("--:--");
    expect(formatClockHHMM("2026-07-01T14:05:00.000Z")).toMatch(/^\d{2}:\d{2}$/);
  });
});
