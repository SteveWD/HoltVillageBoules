import type {
  BracketError,
  BracketErrorCode,
  BracketResult,
  MatchSkeleton,
  MatchSlot,
  MatchStatus,
  PublicMatch,
  RoundNumber,
  TournamentStatus,
  UserRole,
} from "./types";

export const BRACKET_SIZE = 64;
export const TOTAL_ROUNDS = 6;
export const TOTAL_MATCHES = 63;
export const MIN_SCORE = 0;
export const MAX_SCORE = 99;

export const ROUND_NAMES: Readonly<Record<RoundNumber, string>> = {
  1: "Round of 64",
  2: "Round of 32",
  3: "Round of 16",
  4: "Quarter-Finals",
  5: "Semi-Finals",
  6: "Final",
};

export const ROUND_SHORT_NAMES: Readonly<Record<RoundNumber, string>> = {
  1: "R64",
  2: "R32",
  3: "R16",
  4: "QF",
  5: "SF",
  6: "Final",
};

export interface BracketTeamSlot {
  id: string;
  name: string;
  slotNumber: number;
  isBye: boolean;
  version?: number;
}

export interface BracketPitch {
  id: string;
  name: string;
  refereeUserId: string | null;
  version?: number;
}

export type BracketMatch = PublicMatch & {
  startedByUserId?: string | null;
};

export interface BracketState {
  tournamentStatus: TournamentStatus;
  registrationLocked?: boolean;
  pitches?: readonly BracketPitch[];
  teams: readonly BracketTeamSlot[];
  matches: readonly BracketMatch[];
}

export interface ProjectedRouteToFinal {
  playedMatchIds: string[];
  projectedMatchIds: string[];
  isEliminated: boolean;
  isChampion: boolean;
}

export interface SlotLockStatus {
  locked: boolean;
  code?: BracketErrorCode;
  reason?: string;
  blockingMatchId?: string;
}

export interface Round1MatchLocation {
  matchId: string;
  position: number;
  slot: MatchSlot;
  pairedSlotNumber: number;
}

export interface ParentMatchLocation {
  nextMatchId: string;
  nextMatchSlot: MatchSlot;
  nextRound: RoundNumber;
  nextPosition: number;
}

export interface ScoreUpdateInput {
  matchId: string;
  scoreA: number;
  scoreB: number;
  expectedVersion: number;
  actorUserId?: string;
  actorRole?: UserRole;
  nowIso?: string;
}

export interface ScoreUpdatePlan {
  match: PublicMatch;
  parentMatch: PublicMatch | null;
  updatedMatches: PublicMatch[];
  tournamentStatus: TournamentStatus;
  isEdit: boolean;
  winnerChanged: boolean;
  winnerTeamId: string;
}

export interface MatchPitchAssignInput {
  matchId: string;
  pitchId: string | null;
  expectedVersion: number;
  nowIso?: string;
}

export interface MatchPitchAssignPlan {
  match: PublicMatch;
  updatedMatches: PublicMatch[];
}

export interface MatchLifecycleActorInput {
  matchId: string;
  expectedVersion: number;
  actorUserId?: string;
  actorRole?: UserRole;
  nowIso?: string;
}

export interface MatchStartPlan {
  match: BracketMatch;
  tournamentStatus: TournamentStatus;
  updatedMatches: BracketMatch[];
}

export interface MatchPausePlan {
  match: BracketMatch;
  updatedMatches: BracketMatch[];
}

export interface MatchResumePlan {
  match: BracketMatch;
  updatedMatches: BracketMatch[];
}

export interface LiveScoreUpdateInput extends MatchLifecycleActorInput {
  scoreA: number;
  scoreB: number;
}

export interface LiveScoreUpdatePlan {
  match: BracketMatch;
  updatedMatches: BracketMatch[];
}

export interface MatchEndInput extends MatchLifecycleActorInput {
  scoreA: number;
  scoreB: number;
}

export interface MatchEndPlan {
  match: BracketMatch;
  parentMatch: BracketMatch | null;
  updatedMatches: BracketMatch[];
  tournamentStatus: TournamentStatus;
  winnerTeamId: string;
}

export interface ScoreUndoInput {
  matchId: string;
  expectedVersion: number;
  actorUserId?: string;
  actorRole?: UserRole;
  nowIso?: string;
}

export interface ScoreUndoPlan {
  match: BracketMatch;
  parentMatch: BracketMatch | null;
  updatedMatches: BracketMatch[];
  tournamentStatus: TournamentStatus;
}

export interface CascadeResetInput {
  matchId: string;
  confirmPhrase: string;
  nowIso?: string;
}

export interface CascadeResetPlan {
  updatedMatches: BracketMatch[];
  resetMatchIds: string[];
  clearedScoreMatchIds: string[];
  tournamentStatus: TournamentStatus;
}

export interface TeamAddInput {
  teamId: string;
  name: string;
  slotNumber?: number;
  allowWhenLocked?: boolean;
  nowIso?: string;
}

export interface TeamAddPlan {
  slotNumber: number;
  team: BracketTeamSlot;
  updatedMatches: PublicMatch[];
}

export interface TeamUpdateInput {
  teamId: string;
  name?: string;
  expectedVersion?: number;
}

export interface TeamUpdatePlan {
  team: BracketTeamSlot;
}

export interface TeamRemoveInput {
  teamId: string;
  allowWhenLocked?: boolean;
  nowIso?: string;
}

export interface TeamRemovePlan {
  removedTeam: BracketTeamSlot;
  updatedMatches: PublicMatch[];
}

export interface ByeToggleInput {
  slotNumber: number;
  isBye: boolean;
  byeTeamId?: string;
  allowWhenLocked?: boolean;
  nowIso?: string;
}

export interface ByeTogglePlan {
  slotNumber: number;
  isBye: boolean;
  addedByeTeam: BracketTeamSlot | null;
  removedByeTeam: BracketTeamSlot | null;
  updatedMatches: PublicMatch[];
}

export interface SlotSwapInput {
  slotA: number;
  slotB: number;
  allowWhenLocked?: boolean;
  nowIso?: string;
}

export interface SlotSwapPlan {
  slotA: number;
  slotB: number;
  swappedTeams: BracketTeamSlot[];
  updatedMatches: PublicMatch[];
}

function ok<T>(value: T): BracketResult<T> {
  return { ok: true, value };
}

function fail<T>(
  code: BracketErrorCode,
  message: string,
  httpStatus: 400 | 403 | 404 | 409,
  details?: Record<string, unknown>,
): BracketResult<T> {
  const error: BracketError = details
    ? { code, message, httpStatus, details }
    : { code, message, httpStatus };
  return { ok: false, error };
}

export function isMatchActiveOrCompleted(status: MatchStatus): boolean {
  return (
    status === "in_progress" || status === "paused" || status === "completed"
  );
}

export function isValidRound(round: number): round is RoundNumber {
  return Number.isInteger(round) && round >= 1 && round <= TOTAL_ROUNDS;
}

export function isValidSlot(slotNumber: number): boolean {
  return (
    Number.isInteger(slotNumber) &&
    slotNumber >= 1 &&
    slotNumber <= BRACKET_SIZE
  );
}

export function matchesInRound(round: RoundNumber): number {
  return 2 ** (TOTAL_ROUNDS - round);
}

export function formatMatchId(round: RoundNumber, position: number): string {
  const maxPos = matchesInRound(round);
  if (!Number.isInteger(position) || position < 1 || position > maxPos) {
    throw new RangeError(
      `Invalid position ${position} for round ${round} (expected 1..${maxPos})`,
    );
  }
  return `R${round}-M${String(position).padStart(2, "0")}`;
}

export function parseMatchId(
  matchId: string,
): { round: RoundNumber; position: number } | null {
  const match = /^R([1-6])-M(\d{2})$/.exec(matchId);
  if (!match) {
    return null;
  }
  const round = Number(match[1]) as RoundNumber;
  const position = Number(match[2]);
  if (position < 1 || position > matchesInRound(round)) {
    return null;
  }
  return { round, position };
}

export function getParentMatchLocation(
  round: RoundNumber,
  position: number,
): ParentMatchLocation | null {
  const maxPos = matchesInRound(round);
  if (!Number.isInteger(position) || position < 1 || position > maxPos) {
    throw new RangeError(
      `Invalid position ${position} for round ${round} (expected 1..${maxPos})`,
    );
  }
  if (round === TOTAL_ROUNDS) {
    return null;
  }
  const nextRound = (round + 1) as RoundNumber;
  const nextPosition = Math.ceil(position / 2);
  const nextMatchSlot: MatchSlot = position % 2 === 1 ? "A" : "B";
  return {
    nextMatchId: formatMatchId(nextRound, nextPosition),
    nextMatchSlot,
    nextRound,
    nextPosition,
  };
}

export function getChildMatchIds(
  round: RoundNumber,
  position: number,
): [string, string] | null {
  const maxPos = matchesInRound(round);
  if (!Number.isInteger(position) || position < 1 || position > maxPos) {
    throw new RangeError(
      `Invalid position ${position} for round ${round} (expected 1..${maxPos})`,
    );
  }
  if (round === 1) {
    return null;
  }
  const prevRound = (round - 1) as RoundNumber;
  return [
    formatMatchId(prevRound, position * 2 - 1),
    formatMatchId(prevRound, position * 2),
  ];
}

export function slotToRound1Match(slotNumber: number): Round1MatchLocation {
  if (!isValidSlot(slotNumber)) {
    throw new RangeError(
      `Invalid slot number ${slotNumber} (expected integer 1..${BRACKET_SIZE})`,
    );
  }
  const position = Math.ceil(slotNumber / 2);
  const slot: MatchSlot = slotNumber % 2 === 1 ? "A" : "B";
  const pairedSlotNumber =
    slotNumber % 2 === 1 ? slotNumber + 1 : slotNumber - 1;
  return {
    matchId: formatMatchId(1, position),
    position,
    slot,
    pairedSlotNumber,
  };
}

export function round1MatchToSlots(position: number): [number, number] {
  const maxPos = matchesInRound(1);
  if (!Number.isInteger(position) || position < 1 || position > maxPos) {
    throw new RangeError(
      `Invalid Round 1 match position ${position} (expected 1..${maxPos})`,
    );
  }
  return [position * 2 - 1, position * 2];
}

export function generateBracketSkeleton(): MatchSkeleton[] {
  const matches: MatchSkeleton[] = [];
  let matchNumber = 1;

  for (let r = 1; r <= TOTAL_ROUNDS; r++) {
    const round = r as RoundNumber;
    const count = matchesInRound(round);
    for (let position = 1; position <= count; position++) {
      const parent = getParentMatchLocation(round, position);
      matches.push({
        id: formatMatchId(round, position),
        round,
        position,
        matchNumber,
        nextMatchId: parent?.nextMatchId ?? null,
        nextMatchSlot: parent?.nextMatchSlot ?? null,
      });
      matchNumber += 1;
    }
  }

  return matches;
}

export function createInitialMatches(
  nowIso = "1970-01-01T00:00:00.000Z",
): PublicMatch[] {
  return generateBracketSkeleton().map((skeleton) => ({
    ...skeleton,
    pitchId: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    winnerTeamId: null,
    status: "pending",
    version: 1,
    startedAt: null,
    pausedAt: null,
    scoredAt: null,
    updatedAt: nowIso,
  }));
}

export function getDownstreamMatchIds(matchId: string): string[] {
  const parsed = parseMatchId(matchId);
  if (!parsed) {
    return [];
  }
  const ids: string[] = [];
  let currentRound: RoundNumber = parsed.round;
  let currentPosition = parsed.position;

  while (currentRound < TOTAL_ROUNDS) {
    const parent = getParentMatchLocation(currentRound, currentPosition);
    if (!parent) {
      break;
    }
    ids.push(parent.nextMatchId);
    currentRound = parent.nextRound;
    currentPosition = parent.nextPosition;
  }

  return ids;
}

export function getActiveRound(matches: readonly PublicMatch[]): RoundNumber {
  for (let r = 1; r <= TOTAL_ROUNDS; r++) {
    const round = r as RoundNumber;
    const hasActionable = matches.some(
      (m) =>
        m.round === round &&
        (m.status === "in_progress" ||
          m.status === "paused" ||
          m.status === "ready"),
    );
    if (hasActionable) {
      return round;
    }
  }

  const finalMatch = matches.find((m) => m.round === TOTAL_ROUNDS);
  if (finalMatch?.status === "completed") {
    return TOTAL_ROUNDS;
  }

  for (let r = 1; r <= TOTAL_ROUNDS; r++) {
    const round = r as RoundNumber;
    const hasUnfinished = matches.some(
      (m) =>
        m.round === round && m.status !== "completed" && m.status !== "bye",
    );
    if (hasUnfinished) {
      return round;
    }
  }

  return 1;
}

export function getTeamMatchHistory(
  matches: readonly PublicMatch[],
  teamId: string,
): PublicMatch[] {
  return matches
    .filter((m) => m.teamAId === teamId || m.teamBId === teamId)
    .sort((a, b) => a.round - b.round || a.matchNumber - b.matchNumber);
}

/**
 * Returns the team's next unconcluded match (`in_progress`, `paused`, `ready`, or `pending`),
 * or `null` if the team has been eliminated or has already won the Final.
 */
export function getTeamNextMatch(
  matches: readonly PublicMatch[],
  teamId: string,
): PublicMatch | null {
  const history = getTeamMatchHistory(matches, teamId);
  if (history.length === 0) {
    return null;
  }
  const latest = history[history.length - 1];
  if (
    latest.status === "in_progress" ||
    latest.status === "paused" ||
    latest.status === "ready" ||
    latest.status === "pending"
  ) {
    return latest;
  }
  return null;
}

/**
 * Computes a team's played/current matches and projected future route to the Final (`R6-M01`).
 * Once eliminated or crowned Champion, `projectedMatchIds` is empty.
 */
export function getProjectedRouteToFinal(
  matches: readonly PublicMatch[],
  teamId: string,
): ProjectedRouteToFinal {
  const history = getTeamMatchHistory(matches, teamId);
  if (history.length === 0) {
    return {
      playedMatchIds: [],
      projectedMatchIds: [],
      isEliminated: false,
      isChampion: false,
    };
  }

  const playedMatchIds = history.map((m) => m.id);
  const latest = history[history.length - 1];
  const isEliminated =
    latest.status === "completed" && latest.winnerTeamId !== teamId;
  const isChampion =
    latest.round === TOTAL_ROUNDS &&
    latest.status === "completed" &&
    latest.winnerTeamId === teamId;

  if (isEliminated || isChampion) {
    return {
      playedMatchIds,
      projectedMatchIds: [],
      isEliminated,
      isChampion,
    };
  }

  return {
    playedMatchIds,
    projectedMatchIds: getDownstreamMatchIds(latest.id),
    isEliminated: false,
    isChampion: false,
  };
}

export function findLowestAvailableSlot(
  teams: readonly Pick<BracketTeamSlot, "slotNumber">[],
): number | null {
  const occupied = new Set<number>(teams.map((t) => t.slotNumber));
  for (let slot = 1; slot <= BRACKET_SIZE; slot++) {
    if (!occupied.has(slot)) {
      return slot;
    }
  }
  return null;
}

export function formatByeTeamName(slotNumber: number): string {
  return `BYE #${slotNumber}`;
}

export function isReservedByeName(name: string): boolean {
  return /^bye(?:\s*#?\s*\d+)?$/i.test(name.trim());
}

export function applyMatchUpdates<T extends PublicMatch>(
  matches: readonly T[],
  updates: readonly T[],
): T[] {
  if (updates.length === 0) {
    return [...matches];
  }
  const byId = new Map<string, T>(updates.map((m) => [m.id, m]));
  return matches.map((m) => byId.get(m.id) ?? m);
}

export function validateLiveScoreInput(
  scoreA: number,
  scoreB: number,
): BracketResult<{ scoreA: number; scoreB: number }> {
  if (
    !Number.isInteger(scoreA) ||
    !Number.isInteger(scoreB) ||
    scoreA < MIN_SCORE ||
    scoreA > MAX_SCORE ||
    scoreB < MIN_SCORE ||
    scoreB > MAX_SCORE
  ) {
    return fail(
      "INVALID_SCORE",
      `Scores must be integers between ${MIN_SCORE} and ${MAX_SCORE}.`,
      400,
    );
  }
  return ok({ scoreA, scoreB });
}

export function validateScoreInput(
  scoreA: number,
  scoreB: number,
): BracketResult<{ scoreA: number; scoreB: number }> {
  const bounds = validateLiveScoreInput(scoreA, scoreB);
  if (!bounds.ok) {
    return bounds;
  }
  if (scoreA === scoreB) {
    return fail(
      "TIED_SCORE",
      "Knockout matches cannot end in a tie; scores must differ.",
      400,
    );
  }
  return ok({ scoreA, scoreB });
}

function getMatchLockForSlot(
  state: BracketState,
  slotNumber: number,
): SlotLockStatus {
  if (!isValidSlot(slotNumber)) {
    return {
      locked: true,
      code: "INVALID_SLOT",
      reason: `Slot number must be an integer between 1 and ${BRACKET_SIZE}.`,
    };
  }
  const { matchId } = slotToRound1Match(slotNumber);
  const matchById = new Map<string, PublicMatch>(
    state.matches.map((m) => [m.id, m]),
  );
  const r1Match = matchById.get(matchId);
  if (!r1Match) {
    return {
      locked: true,
      code: "INVALID_MATCH",
      reason: `Round 1 match ${matchId} does not exist.`,
    };
  }
  if (r1Match.status === "completed") {
    return {
      locked: true,
      code: "MATCH_ALREADY_SCORED",
      reason: `Slot ${slotNumber} is locked because match ${r1Match.id} has already been scored.`,
      blockingMatchId: r1Match.id,
    };
  }
  if (r1Match.status === "in_progress" || r1Match.status === "paused") {
    return {
      locked: true,
      code: "MATCH_ALREADY_STARTED",
      reason: `Slot ${slotNumber} is locked because match ${r1Match.id} has already started.`,
      blockingMatchId: r1Match.id,
    };
  }
  if (r1Match.status === "bye" && r1Match.nextMatchId) {
    const r2Match = matchById.get(r1Match.nextMatchId);
    if (r2Match && isMatchActiveOrCompleted(r2Match.status)) {
      return {
        locked: true,
        code: "DOWNSTREAM_MATCH_SCORED",
        reason: `Slot ${slotNumber} is locked because Round 2 match ${r2Match.id} has already started or been scored.`,
        blockingMatchId: r2Match.id,
      };
    }
  }
  return { locked: false };
}

export function getSlotLockStatus(
  state: BracketState,
  slotNumber: number,
  options?: { ignoreRegistrationLock?: boolean },
): SlotLockStatus {
  const matchLock = getMatchLockForSlot(state, slotNumber);
  if (matchLock.locked) {
    return matchLock;
  }
  if (!options?.ignoreRegistrationLock && state.registrationLocked) {
    return {
      locked: true,
      code: "REGISTRATION_LOCKED",
      reason: "Registration is locked; bracket slots cannot be modified.",
    };
  }
  return { locked: false };
}

function hasMatchStateChanged(a: BracketMatch, b: BracketMatch): boolean {
  return (
    (a.pitchId ?? null) !== (b.pitchId ?? null) ||
    a.teamAId !== b.teamAId ||
    a.teamBId !== b.teamBId ||
    a.scoreA !== b.scoreA ||
    a.scoreB !== b.scoreB ||
    a.winnerTeamId !== b.winnerTeamId ||
    a.status !== b.status ||
    (a.startedByUserId ?? null) !== (b.startedByUserId ?? null) ||
    (a.startedAt ?? null) !== (b.startedAt ?? null) ||
    (a.pausedAt ?? null) !== (b.pausedAt ?? null)
  );
}

function recomputeRound1Matches(
  originalMatches: readonly PublicMatch[],
  nextTeams: readonly BracketTeamSlot[],
  affectedR1MatchIds: readonly string[],
  nowIso?: string,
): PublicMatch[] {
  const originalById = new Map<string, PublicMatch>(
    originalMatches.map((m) => [m.id, m]),
  );
  const workingById = new Map<string, PublicMatch>(
    originalMatches.map((m) => [m.id, { ...m }]),
  );
  const teamBySlot = new Map<number, BracketTeamSlot>(
    nextTeams.map((t) => [t.slotNumber, t]),
  );

  const uniqueR1Ids = Array.from(new Set(affectedR1MatchIds));
  const touchedIds = new Set<string>();

  for (const r1Id of uniqueR1Ids) {
    const r1 = workingById.get(r1Id);
    if (!r1 || r1.round !== 1) {
      continue;
    }

    const [slotA, slotB] = round1MatchToSlots(r1.position);
    const teamA = teamBySlot.get(slotA) ?? null;
    const teamB = teamBySlot.get(slotB) ?? null;

    let newStatus: MatchStatus = "pending";
    let newWinnerId: string | null = null;

    if (teamA && teamB) {
      if (teamA.isBye && teamB.isBye) {
        throw new Error(
          `Invariant violation: double BYE in ${r1.id} (slots ${slotA} & ${slotB})`,
        );
      } else if (teamA.isBye) {
        newStatus = "bye";
        newWinnerId = teamB.id;
      } else if (teamB.isBye) {
        newStatus = "bye";
        newWinnerId = teamA.id;
      } else {
        newStatus = "ready";
        newWinnerId = null;
      }
    }

    const updatedR1: PublicMatch = {
      ...r1,
      teamAId: teamA?.id ?? null,
      teamBId: teamB?.id ?? null,
      scoreA: null,
      scoreB: null,
      winnerTeamId: newWinnerId,
      status: newStatus,
      scoredAt: null,
    };
    workingById.set(r1.id, updatedR1);
    touchedIds.add(r1.id);

    if (r1.nextMatchId && r1.nextMatchSlot) {
      const r2 = workingById.get(r1.nextMatchId);
      if (r2) {
        const advancedTeamId = newStatus === "bye" ? newWinnerId : null;
        const r2TeamAId =
          r1.nextMatchSlot === "A" ? advancedTeamId : r2.teamAId;
        const r2TeamBId =
          r1.nextMatchSlot === "B" ? advancedTeamId : r2.teamBId;
        const r2Status: MatchStatus =
          r2TeamAId && r2TeamBId ? "ready" : "pending";

        workingById.set(r2.id, {
          ...r2,
          teamAId: r2TeamAId,
          teamBId: r2TeamBId,
          status: r2Status,
        });
        touchedIds.add(r2.id);
      }
    }
  }

  const updatedMatches: PublicMatch[] = [];
  for (const id of touchedIds) {
    const original = originalById.get(id);
    const working = workingById.get(id);
    if (!original || !working) {
      continue;
    }
    if (hasMatchStateChanged(original, working)) {
      updatedMatches.push({
        ...working,
        version: original.version + 1,
        updatedAt: nowIso ?? original.updatedAt,
      });
    }
  }

  return updatedMatches.sort((a, b) => a.matchNumber - b.matchNumber);
}

function hasDuplicateName(
  teams: readonly BracketTeamSlot[],
  candidateName: string,
  excludeTeamId?: string,
): boolean {
  const normalized = candidateName.trim().toLowerCase();
  return teams.some(
    (t) =>
      t.id !== excludeTeamId && t.name.trim().toLowerCase() === normalized,
  );
}

export function planTeamAdd(
  state: BracketState,
  input: TeamAddInput,
): BracketResult<TeamAddPlan> {
  if (state.registrationLocked && !input.allowWhenLocked) {
    return fail(
      "REGISTRATION_LOCKED",
      "Registration is locked; new teams cannot be added.",
      409,
    );
  }

  const trimmedName = input.name.trim();
  if (isReservedByeName(trimmedName)) {
    return fail(
      "RESERVED_TEAM_NAME",
      `Team name "${trimmedName}" is reserved for BYE slots.`,
      400,
    );
  }
  if (hasDuplicateName(state.teams, trimmedName)) {
    return fail(
      "DUPLICATE_TEAM_NAME",
      `A team named "${trimmedName}" already exists.`,
      409,
    );
  }

  let slotNumber: number;
  if (input.slotNumber !== undefined) {
    if (!isValidSlot(input.slotNumber)) {
      return fail(
        "INVALID_SLOT",
        `Slot number must be an integer between 1 and ${BRACKET_SIZE}.`,
        400,
      );
    }
    if (state.teams.some((t) => t.slotNumber === input.slotNumber)) {
      return fail(
        "SLOT_OCCUPIED",
        `Slot ${input.slotNumber} is already occupied.`,
        409,
      );
    }
    slotNumber = input.slotNumber;
  } else {
    const openSlot = findLowestAvailableSlot(state.teams);
    if (openSlot === null) {
      return fail(
        "NO_AVAILABLE_SLOTS",
        "All 64 bracket slots are already occupied.",
        409,
      );
    }
    slotNumber = openSlot;
  }

  const matchLock = getMatchLockForSlot(state, slotNumber);
  if (matchLock.locked) {
    return fail(
      matchLock.code ?? "SLOT_LOCKED",
      matchLock.reason ?? `Slot ${slotNumber} is locked.`,
      409,
      matchLock.blockingMatchId
        ? { blockingMatchId: matchLock.blockingMatchId }
        : undefined,
    );
  }

  const newTeam: BracketTeamSlot = {
    id: input.teamId,
    name: trimmedName,
    slotNumber,
    isBye: false,
    version: 1,
  };
  const nextTeams = [...state.teams, newTeam];
  const { matchId } = slotToRound1Match(slotNumber);
  const updatedMatches = recomputeRound1Matches(
    state.matches,
    nextTeams,
    [matchId],
    input.nowIso,
  );

  return ok({
    slotNumber,
    team: newTeam,
    updatedMatches,
  });
}

export function planTeamUpdate(
  state: BracketState,
  input: TeamUpdateInput,
): BracketResult<TeamUpdatePlan> {
  const existing = state.teams.find((t) => t.id === input.teamId);
  if (!existing) {
    return fail("SLOT_EMPTY", `Team "${input.teamId}" was not found.`, 404);
  }
  if (existing.isBye) {
    return fail(
      "MATCH_IS_BYE",
      "Cannot edit details of a BYE placeholder slot.",
      400,
    );
  }
  if (
    input.expectedVersion !== undefined &&
    existing.version !== undefined &&
    existing.version !== input.expectedVersion
  ) {
    return fail(
      "VERSION_CONFLICT",
      "Team was modified by another admin. Refresh and try again.",
      409,
      {
        currentVersion: existing.version,
        expectedVersion: input.expectedVersion,
      },
    );
  }

  const nextName =
    input.name !== undefined ? input.name.trim() : existing.name;
  if (input.name !== undefined && isReservedByeName(nextName)) {
    return fail(
      "RESERVED_TEAM_NAME",
      `Team name "${nextName}" is reserved for BYE slots.`,
      400,
    );
  }
  if (
    input.name !== undefined &&
    hasDuplicateName(state.teams, nextName, existing.id)
  ) {
    return fail(
      "DUPLICATE_TEAM_NAME",
      `A team named "${nextName}" already exists.`,
      409,
    );
  }

  return ok({
    team: {
      ...existing,
      name: nextName,
      version:
        existing.version !== undefined ? existing.version + 1 : undefined,
    },
  });
}

export function planTeamRemove(
  state: BracketState,
  input: TeamRemoveInput,
): BracketResult<TeamRemovePlan> {
  if (state.registrationLocked && !input.allowWhenLocked) {
    return fail(
      "REGISTRATION_LOCKED",
      "Registration is locked; teams cannot be removed.",
      409,
    );
  }

  const existing = state.teams.find((t) => t.id === input.teamId);
  if (!existing) {
    return fail("SLOT_EMPTY", `Team "${input.teamId}" was not found.`, 404);
  }

  const matchLock = getMatchLockForSlot(state, existing.slotNumber);
  if (matchLock.locked) {
    return fail(
      matchLock.code ?? "SLOT_LOCKED",
      matchLock.reason ?? `Slot ${existing.slotNumber} is locked.`,
      409,
      matchLock.blockingMatchId
        ? { blockingMatchId: matchLock.blockingMatchId }
        : undefined,
    );
  }

  const nextTeams = state.teams.filter((t) => t.id !== existing.id);
  const { matchId } = slotToRound1Match(existing.slotNumber);
  const updatedMatches = recomputeRound1Matches(
    state.matches,
    nextTeams,
    [matchId],
    input.nowIso,
  );

  return ok({
    removedTeam: existing,
    updatedMatches,
  });
}

export function planByeToggle(
  state: BracketState,
  input: ByeToggleInput,
): BracketResult<ByeTogglePlan> {
  if (state.registrationLocked && !input.allowWhenLocked) {
    return fail(
      "REGISTRATION_LOCKED",
      "Registration is locked; BYE slots cannot be changed.",
      409,
    );
  }

  if (!isValidSlot(input.slotNumber)) {
    return fail(
      "INVALID_SLOT",
      `Slot number must be an integer between 1 and ${BRACKET_SIZE}.`,
      400,
    );
  }

  const matchLock = getMatchLockForSlot(state, input.slotNumber);
  if (matchLock.locked) {
    return fail(
      matchLock.code ?? "SLOT_LOCKED",
      matchLock.reason ?? `Slot ${input.slotNumber} is locked.`,
      409,
      matchLock.blockingMatchId
        ? { blockingMatchId: matchLock.blockingMatchId }
        : undefined,
    );
  }

  const existingAtSlot =
    state.teams.find((t) => t.slotNumber === input.slotNumber) ?? null;
  const { matchId, pairedSlotNumber } = slotToRound1Match(input.slotNumber);

  if (input.isBye) {
    if (existingAtSlot) {
      return fail(
        "SLOT_OCCUPIED",
        existingAtSlot.isBye
          ? `Slot ${input.slotNumber} is already marked as BYE.`
          : `Slot ${input.slotNumber} is occupied by "${existingAtSlot.name}". Remove the team first.`,
        409,
      );
    }

    const pairedTeam =
      state.teams.find((t) => t.slotNumber === pairedSlotNumber) ?? null;
    if (pairedTeam?.isBye) {
      return fail(
        "DOUBLE_BYE_NOT_ALLOWED",
        `Cannot mark slot ${input.slotNumber} as BYE because paired slot ${pairedSlotNumber} is already a BYE.`,
        400,
      );
    }

    const byeName = formatByeTeamName(input.slotNumber);
    if (hasDuplicateName(state.teams, byeName)) {
      return fail(
        "DUPLICATE_TEAM_NAME",
        `A team named "${byeName}" already exists.`,
        409,
      );
    }

    const byeTeam: BracketTeamSlot = {
      id: input.byeTeamId ?? `bye-slot-${input.slotNumber}`,
      name: byeName,
      slotNumber: input.slotNumber,
      isBye: true,
      version: 1,
    };

    const nextTeams = [...state.teams, byeTeam];
    const updatedMatches = recomputeRound1Matches(
      state.matches,
      nextTeams,
      [matchId],
      input.nowIso,
    );

    return ok({
      slotNumber: input.slotNumber,
      isBye: true,
      addedByeTeam: byeTeam,
      removedByeTeam: null,
      updatedMatches,
    });
  }

  if (!existingAtSlot || !existingAtSlot.isBye) {
    return fail(
      "SLOT_EMPTY",
      `Slot ${input.slotNumber} is not currently marked as BYE.`,
      400,
    );
  }

  const nextTeams = state.teams.filter((t) => t.id !== existingAtSlot.id);
  const updatedMatches = recomputeRound1Matches(
    state.matches,
    nextTeams,
    [matchId],
    input.nowIso,
  );

  return ok({
    slotNumber: input.slotNumber,
    isBye: false,
    addedByeTeam: null,
    removedByeTeam: existingAtSlot,
    updatedMatches,
  });
}

export function planSlotSwap(
  state: BracketState,
  input: SlotSwapInput,
): BracketResult<SlotSwapPlan> {
  if (state.registrationLocked && !input.allowWhenLocked) {
    return fail(
      "REGISTRATION_LOCKED",
      "Registration is locked; bracket slots cannot be swapped.",
      409,
    );
  }

  if (
    !isValidSlot(input.slotA) ||
    !isValidSlot(input.slotB) ||
    input.slotA === input.slotB
  ) {
    return fail(
      "INVALID_SLOT",
      `slotA and slotB must be two distinct integers between 1 and ${BRACKET_SIZE}.`,
      400,
    );
  }

  const teamA = state.teams.find((t) => t.slotNumber === input.slotA) ?? null;
  const teamB = state.teams.find((t) => t.slotNumber === input.slotB) ?? null;

  if (!teamA && !teamB) {
    return fail(
      "SLOT_EMPTY",
      `Both slot ${input.slotA} and slot ${input.slotB} are empty.`,
      400,
    );
  }

  const lockA = getMatchLockForSlot(state, input.slotA);
  if (lockA.locked) {
    return fail(
      lockA.code ?? "SLOT_LOCKED",
      lockA.reason ?? `Slot ${input.slotA} is locked.`,
      409,
      lockA.blockingMatchId
        ? { blockingMatchId: lockA.blockingMatchId }
        : undefined,
    );
  }

  const lockB = getMatchLockForSlot(state, input.slotB);
  if (lockB.locked) {
    return fail(
      lockB.code ?? "SLOT_LOCKED",
      lockB.reason ?? `Slot ${input.slotB} is locked.`,
      409,
      lockB.blockingMatchId
        ? { blockingMatchId: lockB.blockingMatchId }
        : undefined,
    );
  }

  const swappedTeams: BracketTeamSlot[] = [];
  const nextTeams = state.teams.map((t) => {
    if (teamA && t.id === teamA.id) {
      const updated: BracketTeamSlot = {
        ...t,
        slotNumber: input.slotB,
        name: t.isBye ? formatByeTeamName(input.slotB) : t.name,
        version: t.version !== undefined ? t.version + 1 : undefined,
      };
      swappedTeams.push(updated);
      return updated;
    }
    if (teamB && t.id === teamB.id) {
      const updated: BracketTeamSlot = {
        ...t,
        slotNumber: input.slotA,
        name: t.isBye ? formatByeTeamName(input.slotA) : t.name,
        version: t.version !== undefined ? t.version + 1 : undefined,
      };
      swappedTeams.push(updated);
      return updated;
    }
    return t;
  });

  const locA = slotToRound1Match(input.slotA);
  const locB = slotToRound1Match(input.slotB);
  const affectedR1Positions = Array.from(new Set([locA.position, locB.position]));
  const nextTeamBySlot = new Map<number, BracketTeamSlot>(
    nextTeams.map((t) => [t.slotNumber, t]),
  );

  for (const pos of affectedR1Positions) {
    const [s1, s2] = round1MatchToSlots(pos);
    const left = nextTeamBySlot.get(s1);
    const right = nextTeamBySlot.get(s2);
    if (left?.isBye && right?.isBye) {
      return fail(
        "DOUBLE_BYE_NOT_ALLOWED",
        `Swapping slots ${input.slotA} and ${input.slotB} would place two BYEs in match ${formatMatchId(1, pos)}.`,
        400,
      );
    }
  }

  const updatedMatches = recomputeRound1Matches(
    state.matches,
    nextTeams,
    [locA.matchId, locB.matchId],
    input.nowIso,
  );

  return ok({
    slotA: input.slotA,
    slotB: input.slotB,
    swappedTeams,
    updatedMatches,
  });
}

function checkActorPitchPermission(
  state: BracketState,
  match: BracketMatch,
  actorUserId?: string,
  actorRole?: UserRole,
): BracketError | null {
  if (actorRole !== "score_admin") {
    return null;
  }
  if (!match.pitchId) {
    return {
      code: "NOT_ASSIGNED_TO_PITCH",
      message: `Match ${match.id} is not assigned to your pitch.`,
      httpStatus: 403,
    };
  }
  if (!state.pitches || !actorUserId) {
    return {
      code: "NOT_ASSIGNED_TO_PITCH",
      message: `You can only manage matches assigned to your pitch.`,
      httpStatus: 403,
    };
  }
  const pitch = state.pitches.find((p) => p.id === match.pitchId);
  if (!pitch || pitch.refereeUserId !== actorUserId) {
    return {
      code: "NOT_ASSIGNED_TO_PITCH",
      message: `You can only manage matches assigned to your pitch.`,
      httpStatus: 403,
    };
  }
  return null;
}

export function planMatchPitchAssign(
  state: BracketState,
  input: MatchPitchAssignInput,
): BracketResult<MatchPitchAssignPlan> {
  const match = state.matches.find((m) => m.id === input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and does not need a pitch.`,
      400,
    );
  }

  if (isMatchActiveOrCompleted(match.status)) {
    return fail(
      "MATCH_ALREADY_STARTED",
      `Match ${match.id} pitch cannot be changed once the match has started.`,
      409,
    );
  }

  if (input.pitchId !== null && state.pitches) {
    const exists = state.pitches.some((p) => p.id === input.pitchId);
    if (!exists) {
      return fail(
        "PITCH_REQUIRED",
        `Pitch "${input.pitchId}" does not exist.`,
        404,
      );
    }
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const updatedMatch: PublicMatch = {
    ...match,
    pitchId: input.pitchId,
    version: match.version + 1,
    updatedAt: input.nowIso ?? match.updatedAt,
  };

  return ok({
    match: updatedMatch,
    updatedMatches: [updatedMatch],
  });
}

export function planMatchStart(
  state: BracketState,
  input: MatchLifecycleActorInput,
): BracketResult<MatchStartPlan> {
  const match = state.matches.find((m) => m.id === input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and cannot be started.`,
      400,
    );
  }

  if (isMatchActiveOrCompleted(match.status)) {
    return fail(
      "MATCH_ALREADY_STARTED",
      `Match ${match.id} has already been started (${match.status}).`,
      409,
    );
  }

  if (match.status !== "ready" || !match.teamAId || !match.teamBId) {
    return fail(
      "MATCH_NOT_READY",
      `Match ${match.id} does not have both teams assigned yet.`,
      400,
    );
  }

  const teamById = new Map<string, BracketTeamSlot>(
    state.teams.map((t) => [t.id, t]),
  );
  if (
    teamById.get(match.teamAId)?.isBye ||
    teamById.get(match.teamBId)?.isBye
  ) {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} involves a BYE slot and cannot be started.`,
      400,
    );
  }

  if (!match.pitchId) {
    return fail(
      "PITCH_REQUIRED",
      `Assign a pitch to match ${match.id} before starting it.`,
      400,
    );
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const activeOnPitch = state.matches.find(
    (m) =>
      m.id !== match.id &&
      m.status === "in_progress" &&
      m.pitchId === match.pitchId,
  );
  if (activeOnPitch) {
    return fail(
      "PITCH_BUSY",
      `Another match (${activeOnPitch.id}) is already in progress on this pitch. Pause or end it first.`,
      409,
      { activeMatchId: activeOnPitch.id },
    );
  }

  if (input.actorUserId) {
    const activeForReferee = state.matches.find(
      (m) =>
        m.id !== match.id &&
        m.status === "in_progress" &&
        m.startedByUserId === input.actorUserId,
    );
    if (activeForReferee) {
      return fail(
        "REFEREE_BUSY",
        `You already have an active match (${activeForReferee.id}) in progress. Pause or end it first.`,
        409,
        { activeMatchId: activeForReferee.id },
      );
    }
  }

  const timestamp = input.nowIso ?? match.updatedAt;
  const updatedMatch: BracketMatch = {
    ...match,
    scoreA: match.scoreA ?? 0,
    scoreB: match.scoreB ?? 0,
    status: "in_progress",
    startedByUserId: input.actorUserId ?? match.startedByUserId ?? null,
    startedAt: timestamp,
    pausedAt: null,
    version: match.version + 1,
    updatedAt: timestamp,
  };

  const tournamentStatus: TournamentStatus =
    state.tournamentStatus === "registration"
      ? "in_progress"
      : state.tournamentStatus;

  return ok({
    match: updatedMatch,
    tournamentStatus,
    updatedMatches: [updatedMatch],
  });
}

export function planMatchPause(
  state: BracketState,
  input: MatchLifecycleActorInput,
): BracketResult<MatchPausePlan> {
  const match = state.matches.find((m) => m.id === input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.status !== "in_progress") {
    return fail(
      "MATCH_NOT_IN_PROGRESS",
      `Only an in-progress match can be paused (current status: ${match.status}).`,
      400,
    );
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const timestamp = input.nowIso ?? match.updatedAt;
  const updatedMatch: BracketMatch = {
    ...match,
    status: "paused",
    pausedAt: timestamp,
    version: match.version + 1,
    updatedAt: timestamp,
  };

  return ok({
    match: updatedMatch,
    updatedMatches: [updatedMatch],
  });
}

export function planMatchResume(
  state: BracketState,
  input: MatchLifecycleActorInput,
): BracketResult<MatchResumePlan> {
  const match = state.matches.find((m) => m.id === input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.status !== "paused") {
    return fail(
      "MATCH_NOT_PAUSED",
      `Only a paused match can be resumed (current status: ${match.status}).`,
      400,
    );
  }

  if (!match.pitchId) {
    return fail(
      "PITCH_REQUIRED",
      `Match ${match.id} has no assigned pitch and cannot be resumed.`,
      400,
    );
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const activeOnPitch = state.matches.find(
    (m) =>
      m.id !== match.id &&
      m.status === "in_progress" &&
      m.pitchId === match.pitchId,
  );
  if (activeOnPitch) {
    return fail(
      "PITCH_BUSY",
      `Another match (${activeOnPitch.id}) is already in progress on this pitch. Pause or end it first.`,
      409,
      { activeMatchId: activeOnPitch.id },
    );
  }

  if (input.actorUserId) {
    const activeForReferee = state.matches.find(
      (m) =>
        m.id !== match.id &&
        m.status === "in_progress" &&
        m.startedByUserId === input.actorUserId,
    );
    if (activeForReferee) {
      return fail(
        "REFEREE_BUSY",
        `You already have an active match (${activeForReferee.id}) in progress. Pause or end it first.`,
        409,
        { activeMatchId: activeForReferee.id },
      );
    }
  }

  const timestamp = input.nowIso ?? match.updatedAt;
  const updatedMatch: BracketMatch = {
    ...match,
    status: "in_progress",
    startedByUserId: input.actorUserId ?? match.startedByUserId ?? null,
    pausedAt: null,
    version: match.version + 1,
    updatedAt: timestamp,
  };

  return ok({
    match: updatedMatch,
    updatedMatches: [updatedMatch],
  });
}

export function planLiveScoreUpdate(
  state: BracketState,
  input: LiveScoreUpdateInput,
): BracketResult<LiveScoreUpdatePlan> {
  const scoreValidation = validateLiveScoreInput(input.scoreA, input.scoreB);
  if (!scoreValidation.ok) {
    return scoreValidation;
  }

  const match = state.matches.find((m) => m.id === input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and cannot be scored.`,
      400,
    );
  }

  if (match.status === "pending" || match.status === "ready") {
    return fail(
      "MATCH_NOT_STARTED",
      `Start match ${match.id} before updating live scores.`,
      400,
    );
  }

  if (match.status === "completed") {
    return fail(
      "MATCH_ALREADY_SCORED",
      `Match ${match.id} has already ended. Amend its final score instead.`,
      409,
    );
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const updatedMatch: BracketMatch = {
    ...match,
    scoreA: input.scoreA,
    scoreB: input.scoreB,
    version: match.version + 1,
    updatedAt: input.nowIso ?? match.updatedAt,
  };

  return ok({
    match: updatedMatch,
    updatedMatches: [updatedMatch],
  });
}

export function planMatchEnd(
  state: BracketState,
  input: MatchEndInput,
): BracketResult<MatchEndPlan> {
  const scoreValidation = validateScoreInput(input.scoreA, input.scoreB);
  if (!scoreValidation.ok) {
    return scoreValidation;
  }

  const matchById = new Map<string, BracketMatch>(
    state.matches.map((m) => [m.id, m]),
  );
  const match = matchById.get(input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and cannot be ended.`,
      400,
    );
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.status === "pending" || match.status === "ready") {
    return fail(
      "MATCH_NOT_STARTED",
      `Match ${match.id} must be started before it can be ended.`,
      400,
    );
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  if (match.status === "completed") {
    return fail(
      "MATCH_ALREADY_SCORED",
      `Match ${match.id} has already ended. Amend its final score instead.`,
      409,
    );
  }

  if (!match.teamAId || !match.teamBId) {
    return fail(
      "MATCH_NOT_READY",
      `Match ${match.id} does not have both teams assigned yet.`,
      400,
    );
  }

  const teamById = new Map<string, BracketTeamSlot>(
    state.teams.map((t) => [t.id, t]),
  );
  if (
    teamById.get(match.teamAId)?.isBye ||
    teamById.get(match.teamBId)?.isBye
  ) {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} involves a BYE slot and cannot be ended.`,
      400,
    );
  }

  const winnerId = input.scoreA > input.scoreB ? match.teamAId : match.teamBId;
  const existingParent = match.nextMatchId
    ? (matchById.get(match.nextMatchId) ?? null)
    : null;

  const timestamp = input.nowIso ?? match.updatedAt;
  const updatedMatch: BracketMatch = {
    ...match,
    scoreA: input.scoreA,
    scoreB: input.scoreB,
    winnerTeamId: winnerId,
    status: "completed",
    pausedAt: null,
    version: match.version + 1,
    scoredAt: timestamp,
    updatedAt: timestamp,
  };

  let updatedParent: BracketMatch | null = null;
  if (existingParent && match.nextMatchSlot) {
    const nextTeamAId =
      match.nextMatchSlot === "A" ? winnerId : existingParent.teamAId;
    const nextTeamBId =
      match.nextMatchSlot === "B" ? winnerId : existingParent.teamBId;
    const nextStatus: MatchStatus =
      nextTeamAId && nextTeamBId ? "ready" : "pending";

    updatedParent = {
      ...existingParent,
      teamAId: nextTeamAId,
      teamBId: nextTeamBId,
      status: nextStatus,
      version: existingParent.version + 1,
      updatedAt: input.nowIso ?? existingParent.updatedAt,
    };
  }

  let tournamentStatus: TournamentStatus = state.tournamentStatus;
  if (match.round === TOTAL_ROUNDS) {
    tournamentStatus = "completed";
  } else if (state.tournamentStatus === "registration") {
    tournamentStatus = "in_progress";
  }

  const updatedMatches = updatedParent
    ? [updatedMatch, updatedParent]
    : [updatedMatch];

  return ok({
    match: updatedMatch,
    parentMatch: updatedParent,
    updatedMatches,
    tournamentStatus,
    winnerTeamId: winnerId,
  });
}

/**
 * Amends the final score of an already `completed` match.
 * Cannot be used to bypass `planMatchStart` / `planMatchEnd`.
 */
export function planScoreUpdate(
  state: BracketState,
  input: ScoreUpdateInput,
): BracketResult<ScoreUpdatePlan> {
  const scoreValidation = validateScoreInput(input.scoreA, input.scoreB);
  if (!scoreValidation.ok) {
    return scoreValidation;
  }

  const matchById = new Map<string, BracketMatch>(
    state.matches.map((m) => [m.id, m]),
  );
  const match = matchById.get(input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and cannot be scored.`,
      400,
    );
  }

  if (!match.teamAId || !match.teamBId) {
    return fail(
      "MATCH_NOT_READY",
      `Match ${match.id} does not have both teams assigned yet.`,
      400,
    );
  }

  const teamById = new Map<string, BracketTeamSlot>(
    state.teams.map((t) => [t.id, t]),
  );
  if (
    teamById.get(match.teamAId)?.isBye ||
    teamById.get(match.teamBId)?.isBye
  ) {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} involves a BYE slot and cannot be scored.`,
      400,
    );
  }

  if (match.status === "pending" || match.status === "ready") {
    return fail(
      "MATCH_NOT_STARTED",
      `Match ${match.id} has not been started yet. Start and end the match first.`,
      400,
    );
  }

  if (match.status === "in_progress" || match.status === "paused") {
    return fail(
      "MATCH_NOT_SCORED",
      `Match ${match.id} is still active (${match.status}). Use End Match to finalize scores.`,
      400,
    );
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const newWinnerId =
    input.scoreA > input.scoreB ? match.teamAId : match.teamBId;
  const isEdit = true;
  const winnerChanged = match.winnerTeamId !== newWinnerId;

  const existingParent = match.nextMatchId
    ? (matchById.get(match.nextMatchId) ?? null)
    : null;

  if (
    winnerChanged &&
    existingParent &&
    isMatchActiveOrCompleted(existingParent.status)
  ) {
    return fail(
      "DOWNSTREAM_MATCH_SCORED",
      `Match ${existingParent.id} has already started or been scored. Undo ${existingParent.id} first or contact a Super Admin.`,
      409,
      { blockingMatchId: existingParent.id },
    );
  }

  const timestamp = input.nowIso ?? match.updatedAt;
  const updatedMatch: PublicMatch = {
    ...match,
    scoreA: input.scoreA,
    scoreB: input.scoreB,
    winnerTeamId: newWinnerId,
    status: "completed",
    version: match.version + 1,
    scoredAt: input.nowIso ?? match.scoredAt ?? timestamp,
    updatedAt: timestamp,
  };

  let updatedParent: PublicMatch | null = null;
  if (existingParent && match.nextMatchSlot && winnerChanged) {
    const nextTeamAId =
      match.nextMatchSlot === "A" ? newWinnerId : existingParent.teamAId;
    const nextTeamBId =
      match.nextMatchSlot === "B" ? newWinnerId : existingParent.teamBId;
    const nextStatus: MatchStatus =
      nextTeamAId && nextTeamBId ? "ready" : "pending";

    updatedParent = {
      ...existingParent,
      teamAId: nextTeamAId,
      teamBId: nextTeamBId,
      status: nextStatus,
      version: existingParent.version + 1,
      updatedAt: input.nowIso ?? existingParent.updatedAt,
    };
  }

  let tournamentStatus: TournamentStatus = state.tournamentStatus;
  if (match.round === TOTAL_ROUNDS) {
    tournamentStatus = "completed";
  } else if (state.tournamentStatus === "registration") {
    tournamentStatus = "in_progress";
  }

  const updatedMatches = updatedParent
    ? [updatedMatch, updatedParent]
    : [updatedMatch];

  return ok({
    match: updatedMatch,
    parentMatch: updatedParent,
    updatedMatches,
    tournamentStatus,
    isEdit,
    winnerChanged,
    winnerTeamId: newWinnerId,
  });
}

export function planScoreUndo(
  state: BracketState,
  input: ScoreUndoInput,
): BracketResult<ScoreUndoPlan> {
  const matchById = new Map<string, BracketMatch>(
    state.matches.map((m) => [m.id, m]),
  );
  const match = matchById.get(input.matchId);
  if (!match) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  if (match.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${match.id} is a BYE auto-advance and has no score to undo.`,
      400,
    );
  }

  if (match.status !== "completed") {
    return fail(
      "MATCH_NOT_SCORED",
      `Match ${match.id} has not been scored yet.`,
      400,
    );
  }

  const pitchErr = checkActorPitchPermission(
    state,
    match,
    input.actorUserId,
    input.actorRole,
  );
  if (pitchErr) {
    return { ok: false, error: pitchErr };
  }

  if (match.version !== input.expectedVersion) {
    return fail(
      "VERSION_CONFLICT",
      `Match ${match.id} was updated by another admin (expected version ${input.expectedVersion}, current version ${match.version}).`,
      409,
      {
        expectedVersion: input.expectedVersion,
        currentVersion: match.version,
        latestMatch: match,
      },
    );
  }

  const existingParent = match.nextMatchId
    ? (matchById.get(match.nextMatchId) ?? null)
    : null;

  if (existingParent && isMatchActiveOrCompleted(existingParent.status)) {
    return fail(
      "DOWNSTREAM_MATCH_SCORED",
      `Match ${existingParent.id} has already started or been scored. Undo ${existingParent.id} first or contact a Super Admin.`,
      409,
      { blockingMatchId: existingParent.id },
    );
  }

  const updatedMatch: BracketMatch = {
    ...match,
    scoreA: null,
    scoreB: null,
    winnerTeamId: null,
    status: match.teamAId && match.teamBId ? "ready" : "pending",
    version: match.version + 1,
    startedByUserId: null,
    startedAt: null,
    pausedAt: null,
    scoredAt: null,
    updatedAt: input.nowIso ?? match.updatedAt,
  };

  let updatedParent: BracketMatch | null = null;
  if (existingParent && match.nextMatchSlot) {
    const nextTeamAId =
      match.nextMatchSlot === "A" ? null : existingParent.teamAId;
    const nextTeamBId =
      match.nextMatchSlot === "B" ? null : existingParent.teamBId;

    updatedParent = {
      ...existingParent,
      teamAId: nextTeamAId,
      teamBId: nextTeamBId,
      status: "pending",
      version: existingParent.version + 1,
      updatedAt: input.nowIso ?? existingParent.updatedAt,
    };
  }

  const tournamentStatus: TournamentStatus =
    match.round === TOTAL_ROUNDS && state.tournamentStatus === "completed"
      ? "in_progress"
      : state.tournamentStatus;

  const updatedMatches = updatedParent
    ? [updatedMatch, updatedParent]
    : [updatedMatch];

  return ok({
    match: updatedMatch,
    parentMatch: updatedParent,
    updatedMatches,
    tournamentStatus,
  });
}

export function planCascadeReset(
  state: BracketState,
  input: CascadeResetInput,
): BracketResult<CascadeResetPlan> {
  const matchById = new Map<string, BracketMatch>(
    state.matches.map((m) => [m.id, m]),
  );
  const targetMatch = matchById.get(input.matchId);
  if (!targetMatch) {
    return fail("INVALID_MATCH", `Match "${input.matchId}" does not exist.`, 404);
  }

  const expectedPhrase = `RESET ${targetMatch.id}`;
  if (input.confirmPhrase !== expectedPhrase) {
    return fail(
      "INVALID_CONFIRM_PHRASE",
      `Confirmation phrase must match "${expectedPhrase}".`,
      400,
    );
  }

  if (targetMatch.status === "bye") {
    return fail(
      "MATCH_IS_BYE",
      `Match ${targetMatch.id} is a BYE auto-advance. Reset its Round 2 match (${targetMatch.nextMatchId}) or clear the BYE slot instead.`,
      400,
    );
  }

  const updatedMatches: BracketMatch[] = [];
  const clearedScoreMatchIds: string[] = [];

  const targetHadScore =
    isMatchActiveOrCompleted(targetMatch.status) ||
    targetMatch.scoreA !== null ||
    targetMatch.scoreB !== null ||
    targetMatch.winnerTeamId !== null;

  const resetTarget: BracketMatch = {
    ...targetMatch,
    scoreA: null,
    scoreB: null,
    winnerTeamId: null,
    status: targetMatch.teamAId && targetMatch.teamBId ? "ready" : "pending",
    startedByUserId: null,
    startedAt: null,
    pausedAt: null,
    scoredAt: null,
  };

  if (hasMatchStateChanged(targetMatch, resetTarget)) {
    updatedMatches.push({
      ...resetTarget,
      version: targetMatch.version + 1,
      updatedAt: input.nowIso ?? targetMatch.updatedAt,
    });
    if (targetHadScore) {
      clearedScoreMatchIds.push(targetMatch.id);
    }
  }

  let prevMatch = targetMatch;
  while (prevMatch.nextMatchId && prevMatch.nextMatchSlot) {
    const ancestor = matchById.get(prevMatch.nextMatchId);
    if (!ancestor) {
      break;
    }

    const ancestorHadScore =
      isMatchActiveOrCompleted(ancestor.status) ||
      ancestor.scoreA !== null ||
      ancestor.scoreB !== null ||
      ancestor.winnerTeamId !== null;

    const nextTeamAId =
      prevMatch.nextMatchSlot === "A" ? null : ancestor.teamAId;
    const nextTeamBId =
      prevMatch.nextMatchSlot === "B" ? null : ancestor.teamBId;

    const resetAncestor: BracketMatch = {
      ...ancestor,
      teamAId: nextTeamAId,
      teamBId: nextTeamBId,
      scoreA: null,
      scoreB: null,
      winnerTeamId: null,
      status: "pending",
      startedByUserId: null,
      startedAt: null,
      pausedAt: null,
      scoredAt: null,
    };

    if (hasMatchStateChanged(ancestor, resetAncestor)) {
      updatedMatches.push({
        ...resetAncestor,
        version: ancestor.version + 1,
        updatedAt: input.nowIso ?? ancestor.updatedAt,
      });
      if (ancestorHadScore) {
        clearedScoreMatchIds.push(ancestor.id);
      }
    }

    prevMatch = ancestor;
  }

  const finalWasAffected = updatedMatches.some(
    (m) => m.round === TOTAL_ROUNDS,
  );
  const tournamentStatus: TournamentStatus =
    finalWasAffected && state.tournamentStatus === "completed"
      ? "in_progress"
      : state.tournamentStatus;

  return ok({
    updatedMatches,
    resetMatchIds: updatedMatches.map((m) => m.id),
    clearedScoreMatchIds,
    tournamentStatus,
  });
}
