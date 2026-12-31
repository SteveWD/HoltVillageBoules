import { describe, expect, it } from "vitest";
import {
  BRACKET_SIZE,
  TOTAL_MATCHES,
  TOTAL_ROUNDS,
  applyMatchUpdates,
  createInitialMatches,
  findLowestAvailableSlot,
  formatByeTeamName,
  formatMatchId,
  generateBracketSkeleton,
  getActiveRound,
  getChildMatchIds,
  getDownstreamMatchIds,
  getParentMatchLocation,
  getProjectedRouteToFinal,
  getSlotLockStatus,
  getTeamMatchHistory,
  getTeamNextMatch,
  matchesInRound,
  parseMatchId,
  planByeToggle,
  planCascadeReset,
  planLiveScoreUpdate,
  planMatchEnd,
  planMatchPause,
  planMatchPitchAssign,
  planMatchResume,
  planMatchStart,
  planScoreUndo,
  planScoreUpdate,
  planSlotSwap,
  planTeamAdd,
  planTeamRemove,
  planTeamUpdate,
  round1MatchToSlots,
  slotToRound1Match,
  validateLiveScoreInput,
  validateScoreInput,
  type BracketPitch,
  type BracketState,
  type BracketTeamSlot,
} from "../../src/shared/bracket";
import type { PublicMatch, RoundNumber } from "../../src/shared/types";

const DEFAULT_PITCH: BracketPitch = {
  id: "pitch-1",
  name: "Pitch 1",
  refereeUserId: "ref-1",
  version: 1,
};

function makeEmptyState(overrides?: Partial<BracketState>): BracketState {
  return {
    tournamentStatus: "registration",
    registrationLocked: false,
    pitches: [DEFAULT_PITCH],
    teams: [],
    matches: createInitialMatches("2026-07-01T09:00:00.000Z"),
    ...overrides,
  };
}

function addTeamOrThrow(
  state: BracketState,
  teamId: string,
  name: string,
  slotNumber?: number,
): BracketState {
  const res = planTeamAdd(state, {
    teamId,
    name,
    slotNumber,
    nowIso: "2026-07-01T09:05:00.000Z",
  });
  if (!res.ok) {
    throw new Error(`Expected planTeamAdd to succeed: ${res.error.message}`);
  }
  return {
    ...state,
    teams: [...state.teams, res.value.team],
    matches: applyMatchUpdates(state.matches, res.value.updatedMatches),
  };
}

function setByeOrThrow(
  state: BracketState,
  slotNumber: number,
  isBye: boolean,
): BracketState {
  const res = planByeToggle(state, {
    slotNumber,
    isBye,
    byeTeamId: `bye-${slotNumber}`,
    nowIso: "2026-07-01T09:06:00.000Z",
  });
  if (!res.ok) {
    throw new Error(`Expected planByeToggle to succeed: ${res.error.message}`);
  }
  let teams: BracketTeamSlot[] = [...state.teams];
  if (res.value.addedByeTeam) {
    teams = [...teams, res.value.addedByeTeam];
  }
  if (res.value.removedByeTeam) {
    teams = teams.filter((t) => t.id !== res.value.removedByeTeam!.id);
  }
  return {
    ...state,
    teams,
    matches: applyMatchUpdates(state.matches, res.value.updatedMatches),
  };
}

function scoreMatchOrThrow(
  state: BracketState,
  matchId: string,
  scoreA: number,
  scoreB: number,
): BracketState {
  let nextState = state;
  let match = nextState.matches.find((m) => m.id === matchId);
  if (!match) {
    throw new Error(`Match ${matchId} not found`);
  }

  if (match.status === "ready") {
    if (!match.pitchId) {
      const assignRes = planMatchPitchAssign(nextState, {
        matchId,
        pitchId: DEFAULT_PITCH.id,
        expectedVersion: match.version,
        nowIso: "2026-07-01T09:50:00.000Z",
      });
      if (!assignRes.ok) {
        throw new Error(
          `Expected planMatchPitchAssign(${matchId}) to succeed: ${assignRes.error.message}`,
        );
      }
      nextState = {
        ...nextState,
        matches: applyMatchUpdates(
          nextState.matches,
          assignRes.value.updatedMatches,
        ),
      };
      match = nextState.matches.find((m) => m.id === matchId)!;
    }

    const startRes = planMatchStart(nextState, {
      matchId,
      expectedVersion: match.version,
      actorUserId: DEFAULT_PITCH.refereeUserId ?? undefined,
      actorRole: "score_admin",
      nowIso: "2026-07-01T09:55:00.000Z",
    });
    if (!startRes.ok) {
      throw new Error(
        `Expected planMatchStart(${matchId}) to succeed: ${startRes.error.message}`,
      );
    }
    nextState = {
      ...nextState,
      tournamentStatus: startRes.value.tournamentStatus,
      matches: applyMatchUpdates(
        nextState.matches,
        startRes.value.updatedMatches,
      ),
    };
    match = nextState.matches.find((m) => m.id === matchId)!;
  }

  if (match.status === "in_progress" || match.status === "paused") {
    const endRes = planMatchEnd(nextState, {
      matchId,
      scoreA,
      scoreB,
      expectedVersion: match.version,
      actorUserId: DEFAULT_PITCH.refereeUserId ?? undefined,
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:00:00.000Z",
    });
    if (!endRes.ok) {
      throw new Error(
        `Expected planMatchEnd(${matchId}) to succeed: ${endRes.error.message}`,
      );
    }
    return {
      ...nextState,
      tournamentStatus: endRes.value.tournamentStatus,
      matches: applyMatchUpdates(
        nextState.matches,
        endRes.value.updatedMatches,
      ),
    };
  }

  const res = planScoreUpdate(nextState, {
    matchId,
    scoreA,
    scoreB,
    expectedVersion: match.version,
    nowIso: "2026-07-01T10:00:00.000Z",
  });
  if (!res.ok) {
    throw new Error(
      `Expected planScoreUpdate(${matchId}) to succeed: ${res.error.message}`,
    );
  }
  return {
    ...nextState,
    tournamentStatus: res.value.tournamentStatus,
    matches: applyMatchUpdates(nextState.matches, res.value.updatedMatches),
  };
}

function getMatch(state: BracketState, id: string): PublicMatch {
  const match = state.matches.find((m) => m.id === id);
  if (!match) {
    throw new Error(`Match ${id} not found`);
  }
  return match;
}

describe("64-team bracket topology & deterministic generator", () => {
  it("generates exactly 63 matches with correct per-round counts and sequential match numbers", () => {
    const skeleton = generateBracketSkeleton();
    expect(skeleton).toHaveLength(TOTAL_MATCHES);

    const expectedCounts: Record<RoundNumber, number> = {
      1: 32,
      2: 16,
      3: 8,
      4: 4,
      5: 2,
      6: 1,
    };

    for (let r = 1; r <= TOTAL_ROUNDS; r++) {
      const round = r as RoundNumber;
      const inRound = skeleton.filter((m) => m.round === round);
      expect(inRound).toHaveLength(expectedCounts[round]);
      expect(matchesInRound(round)).toBe(expectedCounts[round]);
    }

    skeleton.forEach((m, index) => {
      expect(m.matchNumber).toBe(index + 1);
    });

    expect(skeleton[0].id).toBe("R1-M01");
    expect(skeleton[31].id).toBe("R1-M32");
    expect(skeleton[32].id).toBe("R2-M01");
    expect(skeleton[62].id).toBe("R6-M01");
  });

  it("links every non-final match cleanly to a valid parent match with balanced A/B slots", () => {
    const skeleton = generateBracketSkeleton();
    const byId = new Map(skeleton.map((m) => [m.id, m]));
    const incomingSlots = new Map<string, string[]>();

    for (const m of skeleton) {
      if (m.round === 6) {
        expect(m.nextMatchId).toBeNull();
        expect(m.nextMatchSlot).toBeNull();
        continue;
      }

      expect(m.nextMatchId).not.toBeNull();
      expect(m.nextMatchSlot).toBe(m.position % 2 === 1 ? "A" : "B");

      const parent = byId.get(m.nextMatchId!);
      expect(parent).toBeDefined();
      expect(parent!.round).toBe(m.round + 1);
      expect(parent!.position).toBe(Math.ceil(m.position / 2));

      const slots = incomingSlots.get(parent!.id) ?? [];
      slots.push(m.nextMatchSlot!);
      incomingSlots.set(parent!.id, slots);
    }

    for (const m of skeleton) {
      if (m.round === 1) {
        expect(incomingSlots.has(m.id)).toBe(false);
        expect(getChildMatchIds(m.round, m.position)).toBeNull();
      } else {
        expect(incomingSlots.get(m.id)).toEqual(["A", "B"]);
        const children = getChildMatchIds(m.round, m.position);
        expect(children).toHaveLength(2);
        expect(byId.get(children![0])?.nextMatchId).toBe(m.id);
        expect(byId.get(children![1])?.nextMatchId).toBe(m.id);
      }
    }
  });

  it("maps all 64 slots to Round 1 matches and paired slots accurately", () => {
    for (let slot = 1; slot <= BRACKET_SIZE; slot++) {
      const loc = slotToRound1Match(slot);
      expect(loc.position).toBe(Math.ceil(slot / 2));
      expect(loc.slot).toBe(slot % 2 === 1 ? "A" : "B");
      expect(loc.matchId).toBe(formatMatchId(1, loc.position));
      expect(loc.pairedSlotNumber).toBe(slot % 2 === 1 ? slot + 1 : slot - 1);

      const [slotA, slotB] = round1MatchToSlots(loc.position);
      expect(loc.slot === "A" ? slotA : slotB).toBe(slot);
    }

    expect(() => slotToRound1Match(0)).toThrow(RangeError);
    expect(() => slotToRound1Match(65)).toThrow(RangeError);
    expect(() => slotToRound1Match(1.5)).toThrow(RangeError);
    expect(() => round1MatchToSlots(0)).toThrow(RangeError);
    expect(() => round1MatchToSlots(33)).toThrow(RangeError);
  });

  it("parses and validates match IDs strictly", () => {
    expect(parseMatchId("R1-M01")).toEqual({ round: 1, position: 1 });
    expect(parseMatchId("R1-M32")).toEqual({ round: 1, position: 32 });
    expect(parseMatchId("R4-M04")).toEqual({ round: 4, position: 4 });
    expect(parseMatchId("R6-M01")).toEqual({ round: 6, position: 1 });

    expect(parseMatchId("R0-M01")).toBeNull();
    expect(parseMatchId("R7-M01")).toBeNull();
    expect(parseMatchId("R1-M00")).toBeNull();
    expect(parseMatchId("R1-M33")).toBeNull();
    expect(parseMatchId("R2-M17")).toBeNull();
    expect(parseMatchId("R6-M02")).toBeNull();
    expect(parseMatchId("R1-M1")).toBeNull();
    expect(parseMatchId("invalid")).toBeNull();

    expect(() => formatMatchId(6, 2)).toThrow(RangeError);
    expect(getParentMatchLocation(6, 1)).toBeNull();
  });

  it("computes downstream ancestor chain up to the Final", () => {
    expect(getDownstreamMatchIds("R1-M01")).toEqual([
      "R2-M01",
      "R3-M01",
      "R4-M01",
      "R5-M01",
      "R6-M01",
    ]);
    expect(getDownstreamMatchIds("R1-M32")).toEqual([
      "R2-M16",
      "R3-M08",
      "R4-M04",
      "R5-M02",
      "R6-M01",
    ]);
    expect(getDownstreamMatchIds("R5-M02")).toEqual(["R6-M01"]);
    expect(getDownstreamMatchIds("R6-M01")).toEqual([]);
    expect(getDownstreamMatchIds("NOT-A-MATCH")).toEqual([]);
  });
});

describe("Team Admin rules, slot assignment, BYE auto-advance, and locking", () => {
  it("assigns teams to explicit or lowest available slot and marks R1 match ready when paired", () => {
    let state = makeEmptyState();

    const add1 = planTeamAdd(state, { teamId: "t1", name: "Holt Flyers" });
    expect(add1.ok).toBe(true);
    if (!add1.ok) return;
    expect(add1.value.slotNumber).toBe(1);
    expect(add1.value.updatedMatches).toHaveLength(1);
    expect(add1.value.updatedMatches[0].id).toBe("R1-M01");
    expect(add1.value.updatedMatches[0].status).toBe("pending");
    expect(add1.value.updatedMatches[0].teamAId).toBe("t1");
    expect(add1.value.updatedMatches[0].version).toBe(2);

    state = {
      ...state,
      teams: [add1.value.team],
      matches: applyMatchUpdates(state.matches, add1.value.updatedMatches),
    };

    // Case-insensitive duplicate name rejected
    const dup = planTeamAdd(state, { teamId: "t-dup", name: "  holt flyers " });
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.code).toBe("DUPLICATE_TEAM_NAME");
      expect(dup.error.httpStatus).toBe(409);
    }

    // Explicit occupied slot rejected
    const occ = planTeamAdd(state, {
      teamId: "t2",
      name: "Village Rollers",
      slotNumber: 1,
    });
    expect(occ.ok).toBe(false);
    if (!occ.ok) {
      expect(occ.error.code).toBe("SLOT_OCCUPIED");
      expect(occ.error.httpStatus).toBe(409);
    }

    // Adding to slot 2 transitions R1-M01 to ready
    const add2 = planTeamAdd(state, {
      teamId: "t2",
      name: "Village Rollers",
    });
    expect(add2.ok).toBe(true);
    if (!add2.ok) return;
    expect(add2.value.slotNumber).toBe(2);
    expect(add2.value.updatedMatches).toHaveLength(1);
    expect(add2.value.updatedMatches[0].status).toBe("ready");
    expect(add2.value.updatedMatches[0].teamBId).toBe("t2");
    expect(add2.value.updatedMatches[0].version).toBe(3);
  });

  it("rejects adding a 65th team when all 64 slots are occupied", () => {
    let state = makeEmptyState();
    for (let s = 1; s <= BRACKET_SIZE; s++) {
      state = addTeamOrThrow(state, `t-${s}`, `Team ${s}`, s);
    }
    expect(findLowestAvailableSlot(state.teams)).toBeNull();

    const overflow = planTeamAdd(state, { teamId: "t-65", name: "Extra Team" });
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.error.code).toBe("NO_AVAILABLE_SLOTS");
      expect(overflow.error.httpStatus).toBe(409);
    }
  });

  it("handles BYE auto-advance regardless of whether team or BYE is placed first", () => {
    // Case A: Real team added first, then BYE placed in paired slot
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);

    const byeRes = planByeToggle(state, {
      slotNumber: 2,
      isBye: true,
      byeTeamId: "bye-2",
    });
    expect(byeRes.ok).toBe(true);
    if (!byeRes.ok) return;
    expect(byeRes.value.addedByeTeam?.name).toBe(formatByeTeamName(2));
    expect(byeRes.value.updatedMatches.map((m) => m.id)).toEqual([
      "R1-M01",
      "R2-M01",
    ]);

    state = {
      ...state,
      teams: [...state.teams, byeRes.value.addedByeTeam!],
      matches: applyMatchUpdates(state.matches, byeRes.value.updatedMatches),
    };

    const r1m01 = getMatch(state, "R1-M01");
    expect(r1m01.status).toBe("bye");
    expect(r1m01.winnerTeamId).toBe("t1");
    const r2m01 = getMatch(state, "R2-M01");
    expect(r2m01.teamAId).toBe("t1");
    expect(r2m01.status).toBe("pending");

    // Case B: BYE placed first in slot 4, then real team placed in slot 3
    // Both R1-M01 and R1-M02 feed R2-M01, so R2-M01 should become READY!
    state = setByeOrThrow(state, 4, true);
    expect(getMatch(state, "R1-M02").status).toBe("pending");
    expect(getMatch(state, "R2-M01").teamBId).toBeNull();

    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    expect(getMatch(state, "R1-M02").status).toBe("bye");
    expect(getMatch(state, "R1-M02").winnerTeamId).toBe("t3");

    const updatedR2 = getMatch(state, "R2-M01");
    expect(updatedR2.teamAId).toBe("t1");
    expect(updatedR2.teamBId).toBe("t3");
    expect(updatedR2.status).toBe("ready");
  });

  it("blocks double-BYE in the same Round 1 match (direct toggle and via swap)", () => {
    let state = makeEmptyState();
    state = setByeOrThrow(state, 1, true);

    const doubleBye = planByeToggle(state, { slotNumber: 2, isBye: true });
    expect(doubleBye.ok).toBe(false);
    if (!doubleBye.ok) {
      expect(doubleBye.error.code).toBe("DOUBLE_BYE_NOT_ALLOWED");
      expect(doubleBye.error.httpStatus).toBe(400);
    }

    // Place another BYE in slot 3 and a real team in slot 2, then try swapping slot 2 <-> slot 3
    state = addTeamOrThrow(state, "t2", "Team 2", 2);
    state = setByeOrThrow(state, 3, true);

    const swapIntoDoubleBye = planSlotSwap(state, { slotA: 2, slotB: 3 });
    expect(swapIntoDoubleBye.ok).toBe(false);
    if (!swapIntoDoubleBye.ok) {
      expect(swapIntoDoubleBye.error.code).toBe("DOUBLE_BYE_NOT_ALLOWED");
      expect(swapIntoDoubleBye.error.httpStatus).toBe(400);
    }
  });

  it("reverts BYE auto-advance cleanly when BYE is cleared or real team removed before R2 is scored", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = setByeOrThrow(state, 2, true);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = setByeOrThrow(state, 4, true);
    expect(getMatch(state, "R2-M01").status).toBe("ready");

    // Clear BYE at slot 2
    state = setByeOrThrow(state, 2, false);
    expect(getMatch(state, "R1-M01").status).toBe("pending");
    expect(getMatch(state, "R1-M01").winnerTeamId).toBeNull();
    expect(getMatch(state, "R2-M01").teamAId).toBeNull();
    expect(getMatch(state, "R2-M01").teamBId).toBe("t3");
    expect(getMatch(state, "R2-M01").status).toBe("pending");

    // Remove Team 3 (which was paired with BYE at slot 4)
    const removeRes = planTeamRemove(state, { teamId: "t3" });
    expect(removeRes.ok).toBe(true);
    if (!removeRes.ok) return;
    state = {
      ...state,
      teams: state.teams.filter((t) => t.id !== "t3"),
      matches: applyMatchUpdates(state.matches, removeRes.value.updatedMatches),
    };
    expect(getMatch(state, "R1-M02").status).toBe("pending");
    expect(getMatch(state, "R1-M02").winnerTeamId).toBeNull();
    expect(getMatch(state, "R2-M01").teamBId).toBeNull();
  });

  it("blocks removing, clearing BYE, or swapping once the R1 match OR BYE-advanced R2 match is scored", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = setByeOrThrow(state, 2, true);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = addTeamOrThrow(state, "t4", "Team 4", 4);
    state = addTeamOrThrow(state, "t5", "Team 5", 5);

    // Score R1-M02 (t3 vs t4) -> t3 advances to R2-M01 slot B, making R2-M01 ready
    state = scoreMatchOrThrow(state, "R1-M02", 13, 6);

    // Slot 3 is now locked because R1-M02 is completed
    expect(getSlotLockStatus(state, 3).locked).toBe(true);
    expect(getSlotLockStatus(state, 3).code).toBe("MATCH_ALREADY_SCORED");
    const remT3 = planTeamRemove(state, { teamId: "t3" });
    expect(remT3.ok).toBe(false);
    if (!remT3.ok) expect(remT3.error.code).toBe("MATCH_ALREADY_SCORED");

    // Slot 1 is STILL unlocked before R2-M01 is scored
    expect(getSlotLockStatus(state, 1).locked).toBe(false);

    // Score R2-M01 (t1 vs t3)
    state = scoreMatchOrThrow(state, "R2-M01", 13, 9);

    // Now slots 1 and 2 are locked because R2-M01 is completed!
    expect(getSlotLockStatus(state, 1).locked).toBe(true);
    expect(getSlotLockStatus(state, 1).code).toBe("DOWNSTREAM_MATCH_SCORED");
    expect(getSlotLockStatus(state, 1).blockingMatchId).toBe("R2-M01");

    const remT1 = planTeamRemove(state, { teamId: "t1" });
    expect(remT1.ok).toBe(false);
    if (!remT1.ok) expect(remT1.error.code).toBe("DOWNSTREAM_MATCH_SCORED");

    const clearBye = planByeToggle(state, { slotNumber: 2, isBye: false });
    expect(clearBye.ok).toBe(false);
    if (!clearBye.ok) expect(clearBye.error.code).toBe("DOWNSTREAM_MATCH_SCORED");

    const swapLocked = planSlotSwap(state, { slotA: 1, slotB: 5 });
    expect(swapLocked.ok).toBe(false);
    if (!swapLocked.ok)
      expect(swapLocked.error.code).toBe("DOWNSTREAM_MATCH_SCORED");

    // Editing a team's display name is STILL allowed mid-tournament (typo fix)
    const editT1 = planTeamUpdate(state, {
      teamId: "t1",
      name: "Team One Fixed",
      expectedVersion: 1,
    });
    expect(editT1.ok).toBe(true);
    if (editT1.ok) {
      expect(editT1.value.team.name).toBe("Team One Fixed");
    }
  });

  it("swaps slots cleanly across two R1 matches sharing the same R2 parent (single R2 version bump)", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = setByeOrThrow(state, 2, true);
    state = setByeOrThrow(state, 4, true);

    const r2Before = getMatch(state, "R2-M01");
    expect(r2Before.teamAId).toBe("t1");
    expect(r2Before.teamBId).toBeNull();

    // Swap slot 1 (Team 1) with slot 3 (empty) — both feed R2-M01
    const swap = planSlotSwap(state, { slotA: 1, slotB: 3 });
    expect(swap.ok).toBe(true);
    if (!swap.ok) return;

    const updatedR2 = swap.value.updatedMatches.find((m) => m.id === "R2-M01");
    expect(updatedR2).toBeDefined();
    expect(updatedR2!.teamAId).toBeNull();
    expect(updatedR2!.teamBId).toBe("t1");
    expect(updatedR2!.status).toBe("pending");
    expect(updatedR2!.version).toBe(r2Before.version + 1);

    // Swapping team with its paired BYE in the same R1 match leaves R2 unchanged
    const stateAfterSwap: BracketState = {
      ...state,
      teams: state.teams.map(
        (t) => swap.value.swappedTeams.find((s) => s.id === t.id) ?? t,
      ),
      matches: applyMatchUpdates(state.matches, swap.value.updatedMatches),
    };

    const sameMatchSwap = planSlotSwap(stateAfterSwap, { slotA: 3, slotB: 4 });
    expect(sameMatchSwap.ok).toBe(true);
    if (!sameMatchSwap.ok) return;
    expect(sameMatchSwap.value.updatedMatches.map((m) => m.id)).toEqual([
      "R1-M02",
    ]);
    expect(sameMatchSwap.value.updatedMatches[0].status).toBe("bye");
    expect(sameMatchSwap.value.updatedMatches[0].winnerTeamId).toBe("t1");
  });

  it("enforces registrationLocked for slot mutations while still allowing team name typo fixes", () => {
    let state = makeEmptyState({ registrationLocked: true });
    state = addTeamOrThrow(
      { ...state, registrationLocked: false },
      "t1",
      "Team 1",
      1,
    );
    state = { ...state, registrationLocked: true };

    expect(getSlotLockStatus(state, 1).code).toBe("REGISTRATION_LOCKED");
    expect(
      getSlotLockStatus(state, 1, { ignoreRegistrationLock: true }).locked,
    ).toBe(false);

    const add = planTeamAdd(state, { teamId: "t2", name: "Team 2" });
    expect(add.ok).toBe(false);
    if (!add.ok) expect(add.error.code).toBe("REGISTRATION_LOCKED");

    const rem = planTeamRemove(state, { teamId: "t1" });
    expect(rem.ok).toBe(false);
    if (!rem.ok) expect(rem.error.code).toBe("REGISTRATION_LOCKED");

    const bye = planByeToggle(state, { slotNumber: 2, isBye: true });
    expect(bye.ok).toBe(false);
    if (!bye.ok) expect(bye.error.code).toBe("REGISTRATION_LOCKED");

    const swap = planSlotSwap(state, { slotA: 1, slotB: 2 });
    expect(swap.ok).toBe(false);
    if (!swap.ok) expect(swap.error.code).toBe("REGISTRATION_LOCKED");

    // Typo edit still succeeds
    const edit = planTeamUpdate(state, { teamId: "t1", name: "Team 1 Renamed" });
    expect(edit.ok).toBe(true);
  });

  it("rejects reserved BYE / BYE #N names on real teams and guards BYE toggle against name collisions", () => {
    let state = makeEmptyState();
    for (const reserved of ["BYE", "bye", "BYE #1", "bye #42", "BYE 5"]) {
      const add = planTeamAdd(state, { teamId: "t-bad", name: reserved });
      expect(add.ok).toBe(false);
      if (!add.ok) {
        expect(add.error.code).toBe("RESERVED_TEAM_NAME");
        expect(add.error.httpStatus).toBe(400);
      }
    }

    state = addTeamOrThrow(state, "t1", "Holt Flyers", 1);
    const rename = planTeamUpdate(state, { teamId: "t1", name: "BYE #2" });
    expect(rename.ok).toBe(false);
    if (!rename.ok) {
      expect(rename.error.code).toBe("RESERVED_TEAM_NAME");
      expect(rename.error.httpStatus).toBe(400);
    }

    // Defense-in-depth: if legacy state somehow had a team named "BYE #2", BYE toggle rejects collision
    const legacyState: BracketState = {
      ...state,
      teams: [
        ...state.teams,
        { id: "legacy", name: "bye #2", slotNumber: 5, isBye: false, version: 1 },
      ],
    };
    const collision = planByeToggle(legacyState, { slotNumber: 2, isBye: true });
    expect(collision.ok).toBe(false);
    if (!collision.ok) {
      expect(collision.error.code).toBe("DUPLICATE_TEAM_NAME");
      expect(collision.error.httpStatus).toBe(409);
    }
  });
});

describe("Score validation, advancement, safe edit, undo, and optimistic locking", () => {
  it("validates score bounds and rejects ties, negatives, decimals, and >99", () => {
    expect(validateScoreInput(13, 7).ok).toBe(true);
    expect(validateScoreInput(0, 1).ok).toBe(true);
    expect(validateScoreInput(99, 0).ok).toBe(true);

    const tie = validateScoreInput(10, 10);
    expect(tie.ok).toBe(false);
    if (!tie.ok) expect(tie.error.code).toBe("TIED_SCORE");

    for (const [a, b] of [
      [-1, 5],
      [5, -1],
      [100, 5],
      [13.5, 7],
      [Number.NaN, 7],
    ]) {
      const res = validateScoreInput(a, b);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("INVALID_SCORE");
    }
  });

  it("rejects scoring pending matches, BYE matches, unknown matches, and stale expectedVersion", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = setByeOrThrow(state, 2, true);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);

    // Unknown match
    const unknown = planScoreUpdate(state, {
      matchId: "R9-M01",
      scoreA: 13,
      scoreB: 5,
      expectedVersion: 1,
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.code).toBe("INVALID_MATCH");
      expect(unknown.error.httpStatus).toBe(404);
    }

    // BYE match
    const byeMatch = getMatch(state, "R1-M01");
    const scoreBye = planScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 13,
      scoreB: 0,
      expectedVersion: byeMatch.version,
    });
    expect(scoreBye.ok).toBe(false);
    if (!scoreBye.ok) expect(scoreBye.error.code).toBe("MATCH_IS_BYE");

    // Pending match (missing opponent)
    const pendingMatch = getMatch(state, "R1-M02");
    const scorePending = planScoreUpdate(state, {
      matchId: "R1-M02",
      scoreA: 13,
      scoreB: 5,
      expectedVersion: pendingMatch.version,
    });
    expect(scorePending.ok).toBe(false);
    if (!scorePending.ok) expect(scorePending.error.code).toBe("MATCH_NOT_READY");

    // Stale expectedVersion returns 409 with latestMatch (and unstarted ready match rejects bypass via planScoreUpdate)
    state = addTeamOrThrow(state, "t4", "Team 4", 4);
    const readyMatch = getMatch(state, "R1-M02");
    const bypassStart = planScoreUpdate(state, {
      matchId: "R1-M02",
      scoreA: 13,
      scoreB: 5,
      expectedVersion: readyMatch.version,
    });
    expect(bypassStart.ok).toBe(false);
    if (!bypassStart.ok) {
      expect(bypassStart.error.code).toBe("MATCH_NOT_STARTED");
      expect(bypassStart.error.httpStatus).toBe(400);
    }

    // Complete R1-M02 via lifecycle, then test stale expectedVersion on amend -> 409 with latestMatch
    state = scoreMatchOrThrow(state, "R1-M02", 13, 5);
    const completedMatch = getMatch(state, "R1-M02");
    const conflict = planScoreUpdate(state, {
      matchId: "R1-M02",
      scoreA: 13,
      scoreB: 6,
      expectedVersion: completedMatch.version - 1,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error.code).toBe("VERSION_CONFLICT");
      expect(conflict.error.httpStatus).toBe(409);
      expect(conflict.error.details?.latestMatch).toEqual(completedMatch);
    }
  });

  it("allows same-winner edit even after downstream is scored without touching downstream match", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = addTeamOrThrow(state, "t2", "Team 2", 2);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = addTeamOrThrow(state, "t4", "Team 4", 4);

    state = scoreMatchOrThrow(state, "R1-M01", 13, 7);
    state = scoreMatchOrThrow(state, "R1-M02", 13, 5);
    state = scoreMatchOrThrow(state, "R2-M01", 13, 11);

    const r1Before = getMatch(state, "R1-M01");
    const r2Before = getMatch(state, "R2-M01");

    // Typo fix: 13-7 -> 13-8 (same winner t1)
    const typoFix = planScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 13,
      scoreB: 8,
      expectedVersion: r1Before.version,
    });
    expect(typoFix.ok).toBe(true);
    if (!typoFix.ok) return;

    expect(typoFix.value.isEdit).toBe(true);
    expect(typoFix.value.winnerChanged).toBe(false);
    expect(typoFix.value.parentMatch).toBeNull();
    expect(typoFix.value.updatedMatches).toHaveLength(1);
    expect(typoFix.value.match.scoreB).toBe(8);
    expect(r2Before.version).toBe(getMatch(state, "R2-M01").version);
  });

  it("allows winner-change edit when downstream is unscored, and blocks when downstream is scored", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = addTeamOrThrow(state, "t2", "Team 2", 2);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = addTeamOrThrow(state, "t4", "Team 4", 4);

    state = scoreMatchOrThrow(state, "R1-M01", 13, 7);
    state = scoreMatchOrThrow(state, "R1-M02", 13, 5);
    expect(getMatch(state, "R2-M01").status).toBe("ready");
    expect(getMatch(state, "R2-M01").teamAId).toBe("t1");

    // Downstream R2-M01 is ready (NOT completed) -> flipping R1-M01 winner to t2 is allowed!
    const flip = planScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 7,
      scoreB: 13,
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(flip.ok).toBe(true);
    if (!flip.ok) return;
    expect(flip.value.winnerChanged).toBe(true);
    expect(flip.value.winnerTeamId).toBe("t2");
    expect(flip.value.parentMatch?.teamAId).toBe("t2");
    expect(flip.value.parentMatch?.status).toBe("ready");

    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, flip.value.updatedMatches),
    };

    // Now score R2-M01 (t2 vs t3)
    state = scoreMatchOrThrow(state, "R2-M01", 13, 10);

    // Attempting to flip R1-M01 winner back to t1 is now BLOCKED
    const blockedFlip = planScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 13,
      scoreB: 7,
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(blockedFlip.ok).toBe(false);
    if (!blockedFlip.ok) {
      expect(blockedFlip.error.code).toBe("DOWNSTREAM_MATCH_SCORED");
      expect(blockedFlip.error.httpStatus).toBe(409);
      expect(blockedFlip.error.details?.blockingMatchId).toBe("R2-M01");
    }

    // Attempting to UNDO R1-M01 is also BLOCKED while R2-M01 is scored
    const blockedUndo = planScoreUndo(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(blockedUndo.ok).toBe(false);
    if (!blockedUndo.ok) {
      expect(blockedUndo.error.code).toBe("DOWNSTREAM_MATCH_SCORED");
      expect(blockedUndo.error.httpStatus).toBe(409);
      expect(blockedUndo.error.details?.blockingMatchId).toBe("R2-M01");
    }

    // Undoing R2-M01 first unblocks undoing R1-M01
    const undoR2 = planScoreUndo(state, {
      matchId: "R2-M01",
      expectedVersion: getMatch(state, "R2-M01").version,
    });
    expect(undoR2.ok).toBe(true);
    if (!undoR2.ok) return;
    expect(undoR2.value.match.status).toBe("ready");
    expect(undoR2.value.match.scoreA).toBeNull();
    expect(undoR2.value.parentMatch?.teamAId).toBeNull();
    expect(undoR2.value.parentMatch?.status).toBe("pending");

    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, undoR2.value.updatedMatches),
    };

    const undoR1 = planScoreUndo(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(undoR1.ok).toBe(true);
    if (!undoR1.ok) return;
    expect(undoR1.value.match.status).toBe("ready");
    expect(undoR1.value.match.winnerTeamId).toBeNull();
    expect(undoR1.value.parentMatch?.teamAId).toBeNull();
    expect(undoR1.value.parentMatch?.teamBId).toBe("t3");
    expect(undoR1.value.parentMatch?.status).toBe("pending");
  });
});

describe("Full 64-team & <64-team (with BYEs) tournament progression + Cascade Reset", () => {
  it("plays a complete 64-team tournament from Round 1 through the Final", () => {
    let state = makeEmptyState();
    for (let s = 1; s <= BRACKET_SIZE; s++) {
      state = addTeamOrThrow(state, `team-${s}`, `Team ${s}`, s);
    }

    expect(state.matches.filter((m) => m.round === 1 && m.status === "ready")).toHaveLength(32);
    expect(getActiveRound(state.matches)).toBe(1);

    // Play every round 1..6; higher-seeded (teamA) wins every match 13-7
    for (let r = 1; r <= TOTAL_ROUNDS; r++) {
      const round = r as RoundNumber;
      expect(getActiveRound(state.matches)).toBe(round);

      const roundMatches = state.matches.filter((m) => m.round === round);
      expect(roundMatches.every((m) => m.status === "ready")).toBe(true);

      for (const match of roundMatches) {
        state = scoreMatchOrThrow(state, match.id, 13, 7);
      }

      if (round < TOTAL_ROUNDS) {
        expect(state.tournamentStatus).toBe("in_progress");
      } else {
        expect(state.tournamentStatus).toBe("completed");
      }
    }

    const finalMatch = getMatch(state, "R6-M01");
    expect(finalMatch.status).toBe("completed");
    expect(finalMatch.winnerTeamId).toBe("team-1");
    expect(getActiveRound(state.matches)).toBe(6);

    // Champion played 6 matches (one per round)
    const champHistory = getTeamMatchHistory(state.matches, "team-1");
    expect(champHistory.map((m) => m.id)).toEqual([
      "R1-M01",
      "R2-M01",
      "R3-M01",
      "R4-M01",
      "R5-M01",
      "R6-M01",
    ]);

    // Runner-up (team-33, winner of bottom half) played 6 matches
    const runnerUpHistory = getTeamMatchHistory(state.matches, "team-33");
    expect(runnerUpHistory).toHaveLength(6);
    expect(finalMatch.teamBId).toBe("team-33");

    // Undoing the Final reverts tournamentStatus from completed -> in_progress
    const undoFinal = planScoreUndo(state, {
      matchId: "R6-M01",
      expectedVersion: finalMatch.version,
    });
    expect(undoFinal.ok).toBe(true);
    if (!undoFinal.ok) return;
    expect(undoFinal.value.tournamentStatus).toBe("in_progress");
    expect(undoFinal.value.match.status).toBe("ready");
    expect(undoFinal.value.parentMatch).toBeNull();
  });

  it("executes Super Admin cascade reset across all downstream rounds while preserving sibling branches", () => {
    let state = makeEmptyState();
    for (let s = 1; s <= BRACKET_SIZE; s++) {
      state = addTeamOrThrow(state, `team-${s}`, `Team ${s}`, s);
    }
    for (let r = 1; r <= TOTAL_ROUNDS; r++) {
      for (const m of state.matches.filter((match) => match.round === r)) {
        state = scoreMatchOrThrow(state, m.id, 13, 5);
      }
    }
    expect(state.tournamentStatus).toBe("completed");

    // Wrong confirm phrase rejected
    const badPhrase = planCascadeReset(state, {
      matchId: "R1-M01",
      confirmPhrase: "RESET R2-M01",
    });
    expect(badPhrase.ok).toBe(false);
    if (!badPhrase.ok) {
      expect(badPhrase.error.code).toBe("INVALID_CONFIRM_PHRASE");
      expect(badPhrase.error.httpStatus).toBe(400);
    }

    // Cascade reset R1-M01 -> resets R1-M01, R2-M01, R3-M01, R4-M01, R5-M01, R6-M01
    const reset = planCascadeReset(state, {
      matchId: "R1-M01",
      confirmPhrase: "RESET R1-M01",
    });
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;

    expect(reset.value.resetMatchIds).toEqual([
      "R1-M01",
      "R2-M01",
      "R3-M01",
      "R4-M01",
      "R5-M01",
      "R6-M01",
    ]);
    expect(reset.value.clearedScoreMatchIds).toEqual([
      "R1-M01",
      "R2-M01",
      "R3-M01",
      "R4-M01",
      "R5-M01",
      "R6-M01",
    ]);
    expect(reset.value.tournamentStatus).toBe("in_progress");

    const nextState: BracketState = {
      ...state,
      tournamentStatus: reset.value.tournamentStatus,
      matches: applyMatchUpdates(state.matches, reset.value.updatedMatches),
    };

    // R1-M01 keeps both Round 1 teams and is ready to be re-scored
    const r1m01 = getMatch(nextState, "R1-M01");
    expect(r1m01.status).toBe("ready");
    expect(r1m01.teamAId).toBe("team-1");
    expect(r1m01.teamBId).toBe("team-2");
    expect(r1m01.scoreA).toBeNull();

    // Every ancestor clears ONLY its A slot (from R1-M01's branch) and PRESERVES its B slot (sibling winner)!
    expect(getMatch(nextState, "R2-M01").teamAId).toBeNull();
    expect(getMatch(nextState, "R2-M01").teamBId).toBe("team-3");
    expect(getMatch(nextState, "R2-M01").status).toBe("pending");

    expect(getMatch(nextState, "R3-M01").teamAId).toBeNull();
    expect(getMatch(nextState, "R3-M01").teamBId).toBe("team-5");

    expect(getMatch(nextState, "R4-M01").teamAId).toBeNull();
    expect(getMatch(nextState, "R4-M01").teamBId).toBe("team-9");

    expect(getMatch(nextState, "R5-M01").teamAId).toBeNull();
    expect(getMatch(nextState, "R5-M01").teamBId).toBe("team-17");

    expect(getMatch(nextState, "R6-M01").teamAId).toBeNull();
    expect(getMatch(nextState, "R6-M01").teamBId).toBe("team-33");

    // Unrelated matches (e.g. R1-M02, R5-M02) remain completely untouched
    expect(getMatch(nextState, "R1-M02").status).toBe("completed");
    expect(getMatch(nextState, "R5-M02").status).toBe("completed");
  });

  it("does not touch unaffected downstream rounds during a partial cascade reset", () => {
    let state = makeEmptyState();
    for (let s = 1; s <= 4; s++) {
      state = addTeamOrThrow(state, `t${s}`, `Team ${s}`, s);
    }
    state = scoreMatchOrThrow(state, "R1-M01", 13, 4);
    state = scoreMatchOrThrow(state, "R1-M02", 13, 8);
    state = scoreMatchOrThrow(state, "R2-M01", 13, 10);

    const r4VersionBefore = getMatch(state, "R4-M01").version;
    const reset = planCascadeReset(state, {
      matchId: "R1-M01",
      confirmPhrase: "RESET R1-M01",
    });
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;

    // R1-M01 (score cleared), R2-M01 (slot A + score cleared), R3-M01 (slot A cleared)
    // R4-M01..R6-M01 were already empty/pending so they are NOT touched!
    expect(reset.value.resetMatchIds).toEqual(["R1-M01", "R2-M01", "R3-M01"]);
    expect(reset.value.clearedScoreMatchIds).toEqual(["R1-M01", "R2-M01"]);
    expect(getMatch(state, "R4-M01").version).toBe(r4VersionBefore);
  });

  it("rejects cascade reset on a Round 1 BYE match", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = setByeOrThrow(state, 2, true);

    const reset = planCascadeReset(state, {
      matchId: "R1-M01",
      confirmPhrase: "RESET R1-M01",
    });
    expect(reset.ok).toBe(false);
    if (!reset.ok) {
      expect(reset.error.code).toBe("MATCH_IS_BYE");
    }
  });

  it("runs a 48-team + 16-BYE tournament cleanly to completion", () => {
    let state = makeEmptyState();

    // Slots 1..32: 16 real teams in odd slots, 16 BYEs in even slots (16 auto-advances to R2)
    // Slots 33..64: 32 real teams (16 played R1 matches)
    for (let pos = 1; pos <= 16; pos++) {
      const [oddSlot, evenSlot] = round1MatchToSlots(pos);
      state = addTeamOrThrow(state, `t-${oddSlot}`, `Team ${oddSlot}`, oddSlot);
      state = setByeOrThrow(state, evenSlot, true);
    }
    for (let slot = 33; slot <= 64; slot++) {
      state = addTeamOrThrow(state, `t-${slot}`, `Team ${slot}`, slot);
    }

    expect(state.matches.filter((m) => m.round === 1 && m.status === "bye")).toHaveLength(16);
    expect(state.matches.filter((m) => m.round === 1 && m.status === "ready")).toHaveLength(16);
    // Top half of R2 (R2-M01..R2-M08) are ALREADY ready from the 16 BYEs!
    expect(state.matches.filter((m) => m.round === 2 && m.status === "ready")).toHaveLength(8);

    // Score all ready matches round by round
    for (let r = 1; r <= TOTAL_ROUNDS; r++) {
      const readyInRound = state.matches.filter(
        (m) => m.round === r && m.status === "ready",
      );
      for (const m of readyInRound) {
        state = scoreMatchOrThrow(state, m.id, 13, 9);
      }
    }

    expect(state.tournamentStatus).toBe("completed");
    expect(getMatch(state, "R6-M01").winnerTeamId).toBe("t-1");
  });
});

describe("Match Lifecycle, Pitches, 1-to-1 Referee Guards & Player Helpers (Phase A)", () => {
  const pitch1: BracketPitch = {
    id: "pitch-1",
    name: "Pitch 1",
    refereeUserId: "ref-1",
    version: 1,
  };
  const pitch2: BracketPitch = {
    id: "pitch-2",
    name: "Pitch 2",
    refereeUserId: "ref-2",
    version: 1,
  };

  function makeTwoMatchState(): BracketState {
    let state = makeEmptyState({ pitches: [pitch1, pitch2] });
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = addTeamOrThrow(state, "t2", "Team 2", 2);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = addTeamOrThrow(state, "t4", "Team 4", 4);
    return state;
  }

  it("allows live tied scores via validateLiveScoreInput while rejecting out-of-range values", () => {
    expect(validateLiveScoreInput(0, 0).ok).toBe(true);
    expect(validateLiveScoreInput(6, 6).ok).toBe(true);
    expect(validateLiveScoreInput(99, 99).ok).toBe(true);
    expect(validateLiveScoreInput(-1, 0).ok).toBe(false);
    expect(validateLiveScoreInput(100, 0).ok).toBe(false);
  });

  it("assigns pitches before start and locks pitch reassignment once started, paused, or completed", () => {
    let state = makeTwoMatchState();

    // Unknown pitch rejected
    const badPitch = planMatchPitchAssign(state, {
      matchId: "R1-M01",
      pitchId: "missing-pitch",
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(badPitch.ok).toBe(false);
    if (!badPitch.ok) expect(badPitch.error.code).toBe("PITCH_REQUIRED");

    // Assign pitch-1 to R1-M01 while ready
    const assign = planMatchPitchAssign(state, {
      matchId: "R1-M01",
      pitchId: pitch1.id,
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(assign.ok).toBe(true);
    if (!assign.ok) return;
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, assign.value.updatedMatches),
    };
    expect(getMatch(state, "R1-M01").pitchId).toBe(pitch1.id);

    // Start R1-M01 -> pitch reassignment is now locked!
    const start = planMatchStart(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:00:00.000Z",
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    state = {
      ...state,
      tournamentStatus: start.value.tournamentStatus,
      matches: applyMatchUpdates(state.matches, start.value.updatedMatches),
    };

    const lockedReassign = planMatchPitchAssign(state, {
      matchId: "R1-M01",
      pitchId: pitch2.id,
      expectedVersion: getMatch(state, "R1-M01").version,
    });
    expect(lockedReassign.ok).toBe(false);
    if (!lockedReassign.ok) {
      expect(lockedReassign.error.code).toBe("MATCH_ALREADY_STARTED");
      expect(lockedReassign.error.httpStatus).toBe(409);
    }

    // Slot lock also blocks swapping/removing teams while match is in_progress
    expect(getSlotLockStatus(state, 1).locked).toBe(true);
    expect(getSlotLockStatus(state, 1).code).toBe("MATCH_ALREADY_STARTED");
  });

  it("enforces pitch required, 1-to-1 referee pitch ownership, PITCH_BUSY, REFEREE_BUSY, pause/resume, live tied scoring, and end match", () => {
    let state = makeTwoMatchState();

    // Cannot start without a pitch assigned
    const noPitch = planMatchStart(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(noPitch.ok).toBe(false);
    if (!noPitch.ok) expect(noPitch.error.code).toBe("PITCH_REQUIRED");

    // Assign BOTH R1-M01 and R1-M02 to pitch-1
    for (const id of ["R1-M01", "R1-M02"]) {
      const a = planMatchPitchAssign(state, {
        matchId: id,
        pitchId: pitch1.id,
        expectedVersion: getMatch(state, id).version,
      });
      expect(a.ok).toBe(true);
      if (a.ok) {
        state = {
          ...state,
          matches: applyMatchUpdates(state.matches, a.value.updatedMatches),
        };
      }
    }

    // Wrong referee (ref-2) gets 403 NOT_ASSIGNED_TO_PITCH on pitch-1
    const wrongRef = planMatchStart(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-2",
      actorRole: "score_admin",
    });
    expect(wrongRef.ok).toBe(false);
    if (!wrongRef.ok) {
      expect(wrongRef.error.code).toBe("NOT_ASSIGNED_TO_PITCH");
      expect(wrongRef.error.httpStatus).toBe(403);
    }

    // Cannot end an unstarted ready match
    const endUnstarted = planMatchEnd(state, {
      matchId: "R1-M01",
      scoreA: 13,
      scoreB: 7,
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(endUnstarted.ok).toBe(false);
    if (!endUnstarted.ok) expect(endUnstarted.error.code).toBe("MATCH_NOT_STARTED");

    // Assigned referee (ref-1) starts R1-M01 -> initializes 0-0 and status in_progress
    const start1 = planMatchStart(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:00:00.000Z",
    });
    expect(start1.ok).toBe(true);
    if (!start1.ok) return;
    expect(start1.value.match.status).toBe("in_progress");
    expect(start1.value.match.scoreA).toBe(0);
    expect(start1.value.match.scoreB).toBe(0);
    expect(start1.value.tournamentStatus).toBe("in_progress");
    state = {
      ...state,
      tournamentStatus: start1.value.tournamentStatus,
      matches: applyMatchUpdates(state.matches, start1.value.updatedMatches),
    };
    expect(getActiveRound(state.matches)).toBe(1);

    // Starting R1-M02 on the SAME pitch while R1-M01 is in_progress -> 409 PITCH_BUSY
    const pitchBusy = planMatchStart(state, {
      matchId: "R1-M02",
      expectedVersion: getMatch(state, "R1-M02").version,
      actorUserId: "super-1",
      actorRole: "super_admin",
    });
    expect(pitchBusy.ok).toBe(false);
    if (!pitchBusy.ok) {
      expect(pitchBusy.error.code).toBe("PITCH_BUSY");
      expect(pitchBusy.error.details?.activeMatchId).toBe("R1-M01");
    }

    // Starting a match on pitch-2 as ref-1 (Super Admin override or same actor) while ref-1 already has R1-M01 in_progress -> 409 REFEREE_BUSY
    const reassignM2 = planMatchPitchAssign(state, {
      matchId: "R1-M02",
      pitchId: pitch2.id,
      expectedVersion: getMatch(state, "R1-M02").version,
    });
    expect(reassignM2.ok).toBe(true);
    if (reassignM2.ok) {
      const stateWithM2OnP2 = {
        ...state,
        matches: applyMatchUpdates(state.matches, reassignM2.value.updatedMatches),
      };
      const refBusy = planMatchStart(stateWithM2OnP2, {
        matchId: "R1-M02",
        expectedVersion: getMatch(stateWithM2OnP2, "R1-M02").version,
        actorUserId: "ref-1",
        actorRole: "super_admin",
      });
      expect(refBusy.ok).toBe(false);
      if (!refBusy.ok) {
        expect(refBusy.error.code).toBe("REFEREE_BUSY");
        expect(refBusy.error.details?.activeMatchId).toBe("R1-M01");
      }
    }

    // Live score update allows tied score 6-6 without advancing winner
    const liveTie = planLiveScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 6,
      scoreB: 6,
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(liveTie.ok).toBe(true);
    if (!liveTie.ok) return;
    expect(liveTie.value.match.scoreA).toBe(6);
    expect(liveTie.value.match.scoreB).toBe(6);
    expect(liveTie.value.match.winnerTeamId).toBeNull();
    expect(liveTie.value.match.status).toBe("in_progress");
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, liveTie.value.updatedMatches),
    };

    // Pause R1-M01 -> allows starting R1-M02 on pitch-1!
    const pause1 = planMatchPause(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:15:00.000Z",
    });
    expect(pause1.ok).toBe(true);
    if (!pause1.ok) return;
    expect(pause1.value.match.status).toBe("paused");
    expect(pause1.value.match.pausedAt).toBe("2026-07-01T10:15:00.000Z");
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, pause1.value.updatedMatches),
    };

    // Now ref-1 CAN start R1-M02 on pitch-1 because R1-M01 is paused!
    const start2 = planMatchStart(state, {
      matchId: "R1-M02",
      expectedVersion: getMatch(state, "R1-M02").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:16:00.000Z",
    });
    expect(start2.ok).toBe(true);
    if (!start2.ok) return;
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, start2.value.updatedMatches),
    };

    // Attempting to resume R1-M01 while R1-M02 is in_progress -> 409 PITCH_BUSY
    const resumeBlocked = planMatchResume(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(resumeBlocked.ok).toBe(false);
    if (!resumeBlocked.ok) expect(resumeBlocked.error.code).toBe("PITCH_BUSY");

    // End R1-M02 with non-tied score (13-9) -> frees pitch-1 and ref-1!
    const tieEnd = planMatchEnd(state, {
      matchId: "R1-M02",
      scoreA: 10,
      scoreB: 10,
      expectedVersion: getMatch(state, "R1-M02").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(tieEnd.ok).toBe(false);
    if (!tieEnd.ok) expect(tieEnd.error.code).toBe("TIED_SCORE");

    const end2 = planMatchEnd(state, {
      matchId: "R1-M02",
      scoreA: 13,
      scoreB: 9,
      expectedVersion: getMatch(state, "R1-M02").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:30:00.000Z",
    });
    expect(end2.ok).toBe(true);
    if (!end2.ok) return;
    expect(end2.value.parentMatch?.teamBId).toBe("t3");
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, end2.value.updatedMatches),
    };

    // Now resume R1-M01 and end it (13-7) -> R2-M01 becomes ready!
    const resume1 = planMatchResume(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:31:00.000Z",
    });
    expect(resume1.ok).toBe(true);
    if (!resume1.ok) return;
    expect(resume1.value.match.status).toBe("in_progress");
    expect(resume1.value.match.pausedAt).toBeNull();
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, resume1.value.updatedMatches),
    };

    const end1 = planMatchEnd(state, {
      matchId: "R1-M01",
      scoreA: 13,
      scoreB: 7,
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
      nowIso: "2026-07-01T10:40:00.000Z",
    });
    expect(end1.ok).toBe(true);
    if (!end1.ok) return;
    expect(end1.value.parentMatch?.status).toBe("ready");
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, end1.value.updatedMatches),
    };

    // Start R2-M01 (in_progress) -> blocks winner-flip AND undo on R1-M01!
    const assignR2 = planMatchPitchAssign(state, {
      matchId: "R2-M01",
      pitchId: pitch1.id,
      expectedVersion: getMatch(state, "R2-M01").version,
    });
    expect(assignR2.ok).toBe(true);
    if (assignR2.ok) {
      state = {
        ...state,
        matches: applyMatchUpdates(state.matches, assignR2.value.updatedMatches),
      };
    }
    const startR2 = planMatchStart(state, {
      matchId: "R2-M01",
      expectedVersion: getMatch(state, "R2-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(startR2.ok).toBe(true);
    if (startR2.ok) {
      state = {
        ...state,
        matches: applyMatchUpdates(state.matches, startR2.value.updatedMatches),
      };
    }

    const blockedFlip = planScoreUpdate(state, {
      matchId: "R1-M01",
      scoreA: 7,
      scoreB: 13,
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(blockedFlip.ok).toBe(false);
    if (!blockedFlip.ok) {
      expect(blockedFlip.error.code).toBe("DOWNSTREAM_MATCH_SCORED");
    }

    const blockedUndo = planScoreUndo(state, {
      matchId: "R1-M01",
      expectedVersion: getMatch(state, "R1-M01").version,
      actorUserId: "ref-1",
      actorRole: "score_admin",
    });
    expect(blockedUndo.ok).toBe(false);
    if (!blockedUndo.ok) {
      expect(blockedUndo.error.code).toBe("DOWNSTREAM_MATCH_SCORED");
    }

    // Cascade reset from R1-M01 clears active R2-M01 and preserves pitchId on both matches!
    const cascade = planCascadeReset(state, {
      matchId: "R1-M01",
      confirmPhrase: "RESET R1-M01",
    });
    expect(cascade.ok).toBe(true);
    if (!cascade.ok) return;
    expect(cascade.value.resetMatchIds).toEqual(["R1-M01", "R2-M01"]);
    const resetR1 = cascade.value.updatedMatches.find((m) => m.id === "R1-M01")!;
    const resetR2 = cascade.value.updatedMatches.find((m) => m.id === "R2-M01")!;
    expect(resetR1.pitchId).toBe(pitch1.id);
    expect(resetR1.startedByUserId).toBeNull();
    expect(resetR1.startedAt).toBeNull();
    expect(resetR2.pitchId).toBe(pitch1.id);
    expect(resetR2.status).toBe("pending");
    expect(resetR2.startedByUserId).toBeNull();
    expect(resetR2.startedAt).toBeNull();
  });

  it("fails closed when score_admin acts without pitches loaded and clears startedByUserId on undo", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = addTeamOrThrow(state, "t2", "Team 2", 2);

    const r1 = state.matches.find((m) => m.id === "R1-M01")!;
    const assign = planMatchPitchAssign(state, {
      matchId: "R1-M01",
      pitchId: DEFAULT_PITCH.id,
      expectedVersion: r1.version,
    });
    expect(assign.ok).toBe(true);
    if (!assign.ok) return;
    state = {
      ...state,
      matches: applyMatchUpdates(state.matches, assign.value.updatedMatches),
    };

    // Fail-closed: score_admin without state.pitches gets 403 NOT_ASSIGNED_TO_PITCH
    const stateWithoutPitches = { ...state, pitches: undefined };
    const r1Assigned = stateWithoutPitches.matches.find(
      (m) => m.id === "R1-M01",
    )!;
    const blocked = planMatchStart(stateWithoutPitches, {
      matchId: "R1-M01",
      expectedVersion: r1Assigned.version,
      actorUserId: DEFAULT_PITCH.refereeUserId ?? undefined,
      actorRole: "score_admin",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("NOT_ASSIGNED_TO_PITCH");
      expect(blocked.error.httpStatus).toBe(403);
    }

    // Undo clears startedByUserId alongside startedAt and pausedAt
    state = scoreMatchOrThrow(state, "R1-M01", 13, 6);
    const completed = state.matches.find((m) => m.id === "R1-M01")!;
    expect(completed.startedByUserId).toBe(DEFAULT_PITCH.refereeUserId);

    const undo = planScoreUndo(state, {
      matchId: "R1-M01",
      expectedVersion: completed.version,
      actorUserId: DEFAULT_PITCH.refereeUserId ?? undefined,
      actorRole: "score_admin",
    });
    expect(undo.ok).toBe(true);
    if (!undo.ok) return;
    expect(undo.value.match.startedByUserId).toBeNull();
    expect(undo.value.match.startedAt).toBeNull();
    expect(undo.value.match.pausedAt).toBeNull();
    expect(undo.value.match.pitchId).toBe(DEFAULT_PITCH.id);
  });

  it("computes Player UI helpers getTeamNextMatch (ST-005) and getProjectedRouteToFinal (ST-003)", () => {
    let state = makeEmptyState();
    state = addTeamOrThrow(state, "t1", "Team 1", 1);
    state = addTeamOrThrow(state, "t2", "Team 2", 2);
    state = addTeamOrThrow(state, "t3", "Team 3", 3);
    state = setByeOrThrow(state, 4, true);

    // Team 1 is in R1-M01 (ready) -> next match is R1-M01, projected route has R2..R6
    expect(getTeamNextMatch(state.matches, "t1")?.id).toBe("R1-M01");
    expect(getProjectedRouteToFinal(state.matches, "t1")).toEqual({
      playedMatchIds: ["R1-M01"],
      projectedMatchIds: ["R2-M01", "R3-M01", "R4-M01", "R5-M01", "R6-M01"],
      isEliminated: false,
      isChampion: false,
    });

    // Team 3 got a R1 BYE -> next match skips BYE and returns R2-M01!
    expect(getTeamNextMatch(state.matches, "t3")?.id).toBe("R2-M01");
    expect(getProjectedRouteToFinal(state.matches, "t3")).toEqual({
      playedMatchIds: ["R1-M02", "R2-M01"],
      projectedMatchIds: ["R3-M01", "R4-M01", "R5-M01", "R6-M01"],
      isEliminated: false,
      isChampion: false,
    });

    // Score R1-M01 (t1 beats t2) -> t2 is eliminated (nextMatch=null, projectedMatchIds=[]), t1 advances to R2-M01
    state = scoreMatchOrThrow(state, "R1-M01", 13, 4);
    expect(getTeamNextMatch(state.matches, "t2")).toBeNull();
    expect(getProjectedRouteToFinal(state.matches, "t2")).toEqual({
      playedMatchIds: ["R1-M01"],
      projectedMatchIds: [],
      isEliminated: true,
      isChampion: false,
    });
    expect(getTeamNextMatch(state.matches, "t1")?.id).toBe("R2-M01");
    expect(getProjectedRouteToFinal(state.matches, "t1")).toEqual({
      playedMatchIds: ["R1-M01", "R2-M01"],
      projectedMatchIds: ["R3-M01", "R4-M01", "R5-M01", "R6-M01"],
      isEliminated: false,
      isChampion: false,
    });
  });
});
