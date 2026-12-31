import { describe, expect, it } from "vitest";
import { createInitialMatches } from "../../src/shared/bracket";
import {
  assignMatchPitchRequestSchema,
  assignPitchRefereeRequestSchema,
  auditLogQuerySchema,
  changePasswordRequestSchema,
  createPitchRequestSchema,
  createTeamRequestSchema,
  createUserRequestSchema,
  endMatchRequestSchema,
  liveScoreRequestSchema,
  loginRequestSchema,
  matchIdSchema,
  renamePitchRequestSchema,
  setScoreRequestSchema,
  startMatchRequestSchema,
  swapSlotsRequestSchema,
  tournamentBackupSchema,
  updateTeamRequestSchema,
  usernameSchema,
} from "../../src/shared/schemas";

describe("Shared Zod validation schemas", () => {
  it("normalizes and validates login emails and password changes", () => {
    const login = loginRequestSchema.safeParse({
      email: "  Admin@HoltBoules.org ",
      password: "secret",
    });
    expect(login.success).toBe(true);
    if (login.success) {
      expect(login.data.email).toBe("admin@holtboules.org");
    }

    const badEmail = loginRequestSchema.safeParse({
      email: "not-an-email",
      password: "secret",
    });
    expect(badEmail.success).toBe(false);

    const samePassword = changePasswordRequestSchema.safeParse({
      currentPassword: "password12345",
      newPassword: "password12345",
    });
    expect(samePassword.success).toBe(false);

    const shortPassword = changePasswordRequestSchema.safeParse({
      currentPassword: "oldpassword1",
      newPassword: "short",
    });
    expect(shortPassword.success).toBe(false);
  });

  it("validates match IDs, score payloads, and rejects ties or out-of-range scores", () => {
    expect(matchIdSchema.safeParse("R1-M01").success).toBe(true);
    expect(matchIdSchema.safeParse("R6-M01").success).toBe(true);
    expect(matchIdSchema.safeParse("R6-M02").success).toBe(false);
    expect(matchIdSchema.safeParse("R1-M33").success).toBe(false);

    expect(
      setScoreRequestSchema.safeParse({
        scoreA: 13,
        scoreB: 7,
        expectedVersion: 1,
      }).success,
    ).toBe(true);

    expect(
      setScoreRequestSchema.safeParse({
        scoreA: 13,
        scoreB: 13,
        expectedVersion: 1,
      }).success,
    ).toBe(false);

    expect(
      setScoreRequestSchema.safeParse({
        scoreA: -1,
        scoreB: 13,
        expectedVersion: 1,
      }).success,
    ).toBe(false);

    expect(
      setScoreRequestSchema.safeParse({
        scoreA: 100,
        scoreB: 13,
        expectedVersion: 1,
      }).success,
    ).toBe(false);
  });

  it("validates team creation, update, and slot swap payloads", () => {
    const create = createTeamRequestSchema.safeParse({
      name: "  Holt Rollers  ",
      players: "   ",
      contactNote: "Captain mobile: 07700 900123",
      slotNumber: 12,
    });
    expect(create.success).toBe(true);
    if (create.success) {
      expect(create.data.name).toBe("Holt Rollers");
      expect(create.data.players).toBeNull();
    }

    const emptyUpdate = updateTeamRequestSchema.safeParse({
      expectedVersion: 1,
    });
    expect(emptyUpdate.success).toBe(false);

    const sameSwap = swapSlotsRequestSchema.safeParse({
      slotA: 5,
      slotB: 5,
    });
    expect(sameSwap.success).toBe(false);
  });

  it("coerces audit log query parameters safely", () => {
    const parsed = auditLogQuerySchema.parse({
      limit: "25",
      beforeId: "100",
      entityType: "match",
    });
    expect(parsed).toEqual({
      limit: 25,
      beforeId: 100,
      entityType: "match",
    });
  });

  it("validates tournament backup integrity and rejects dangling team references", () => {
    const now = "2026-07-01T10:00:00.000Z";
    const matches = createInitialMatches(now).map((m) => ({
      ...m,
      tournamentId: "holt-2026",
      scoredByUserId: null,
    }));

    const validBackup = {
      version: 1 as const,
      exportedAt: now,
      revision: 1,
      tournament: {
        id: "holt-2026",
        name: "Holt Village Boules 2026",
        status: "registration" as const,
        revision: 1,
        registrationLocked: false,
        createdAt: now,
        updatedAt: now,
      },
      teams: [
        {
          id: "t1",
          tournamentId: "holt-2026",
          name: "Team One",
          players: "Alice & Bob",
          contactNote: null,
          slotNumber: 1,
          isBye: false,
          version: 1,
          createdAt: now,
          updatedAt: now,
        },
      ],
      matches: matches.map((m) =>
        m.id === "R1-M01" ? { ...m, teamAId: "t1" } : m,
      ),
    };

    expect(tournamentBackupSchema.safeParse(validBackup).success).toBe(true);

    const danglingBackup = {
      ...validBackup,
      matches: matches.map((m) =>
        m.id === "R1-M01" ? { ...m, teamAId: "non-existent-team" } : m,
      ),
    };
    expect(tournamentBackupSchema.safeParse(danglingBackup).success).toBe(false);

    // Reject reserved BYE team names on real team creation
    expect(
      createTeamRequestSchema.safeParse({ name: "BYE #3" }).success,
    ).toBe(false);
    expect(createTeamRequestSchema.safeParse({ name: "bye" }).success).toBe(
      false,
    );

    // Reject backup.revision !== backup.tournament.revision
    expect(
      tournamentBackupSchema.safeParse({ ...validBackup, revision: 2 }).success,
    ).toBe(false);

    // Reject duplicate team.id
    expect(
      tournamentBackupSchema.safeParse({
        ...validBackup,
        teams: [
          validBackup.teams[0],
          { ...validBackup.teams[0], name: "Team Two", slotNumber: 2 },
        ],
      }).success,
    ).toBe(false);

    // Reject duplicate case-insensitive team.name
    expect(
      tournamentBackupSchema.safeParse({
        ...validBackup,
        teams: [
          validBackup.teams[0],
          {
            ...validBackup.teams[0],
            id: "t2",
            name: "  team one ",
            slotNumber: 2,
          },
        ],
      }).success,
    ).toBe(false);

    // Reject duplicate matchNumber
    expect(
      tournamentBackupSchema.safeParse({
        ...validBackup,
        matches: matches.map((m) =>
          m.id === "R1-M02" ? { ...m, matchNumber: 1 } : m,
        ),
      }).success,
    ).toBe(false);

    // Reject match.id not matching (round, position)
    expect(
      tournamentBackupSchema.safeParse({
        ...validBackup,
        matches: matches.map((m) =>
          m.id === "R1-M01" ? { ...m, position: 2 } : m,
        ),
      }).success,
    ).toBe(false);
  });

  it("validates usernames, identifier logins (email or username), pitch schemas, live/end scores, and v2 backups", () => {
    expect(usernameSchema.parse("  Ref_Bob.01 ")).toBe("ref_bob.01");
    expect(usernameSchema.safeParse("ab").success).toBe(false);
    expect(usernameSchema.safeParse("bad user!").success).toBe(false);

    // createUserRequestSchema requires valid username
    expect(
      createUserRequestSchema.safeParse({
        email: "ref@holtboules.org",
        displayName: "Ref Bob",
        role: "score_admin",
        temporaryPassword: "Password123!",
      }).success,
    ).toBe(false);
    const parsedCreateUser = createUserRequestSchema.safeParse({
      email: "ref@holtboules.org",
      username: "  Ref_Bob ",
      displayName: "Ref Bob",
      role: "score_admin",
      temporaryPassword: "Password123!",
    });
    expect(parsedCreateUser.success).toBe(true);
    if (parsedCreateUser.success) {
      expect(parsedCreateUser.data.username).toBe("ref_bob");
    }

    // Login by username via `identifier`
    const userLogin = loginRequestSchema.safeParse({
      identifier: "  Ref_Bob ",
      password: "secret",
    });
    expect(userLogin.success).toBe(true);
    if (userLogin.success) {
      expect(userLogin.data.identifier).toBe("ref_bob");
    }

    // Login by email via `identifier`
    const emailIdentifier = loginRequestSchema.safeParse({
      identifier: "Admin@HoltBoules.org",
      password: "secret",
    });
    expect(emailIdentifier.success).toBe(true);
    if (emailIdentifier.success) {
      expect(emailIdentifier.data.identifier).toBe("admin@holtboules.org");
    }

    // Reject malformed identifier
    expect(
      loginRequestSchema.safeParse({ identifier: "x", password: "secret" })
        .success,
    ).toBe(false);
    expect(
      loginRequestSchema.safeParse({
        identifier: "bad@email",
        password: "secret",
      }).success,
    ).toBe(false);

    // Pitch schemas
    expect(createPitchRequestSchema.safeParse({ name: "  Pitch 1  " }).success).toBe(
      true,
    );
    expect(createPitchRequestSchema.safeParse({ name: "A" }).success).toBe(false);
    expect(
      renamePitchRequestSchema.safeParse({ name: "Main Pitch", expectedVersion: 1 })
        .success,
    ).toBe(true);
    expect(
      assignPitchRefereeRequestSchema.safeParse({
        refereeUserId: null,
        expectedVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      assignMatchPitchRequestSchema.safeParse({
        pitchId: "pitch-1",
        expectedVersion: 2,
      }).success,
    ).toBe(true);

    // Match lifecycle schemas: live-score allows ties, end-match rejects ties
    expect(
      startMatchRequestSchema.safeParse({ expectedVersion: 1 }).success,
    ).toBe(true);
    expect(
      liveScoreRequestSchema.safeParse({
        scoreA: 6,
        scoreB: 6,
        expectedVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      endMatchRequestSchema.safeParse({
        scoreA: 6,
        scoreB: 6,
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      endMatchRequestSchema.safeParse({
        scoreA: 13,
        scoreB: 6,
        expectedVersion: 2,
      }).success,
    ).toBe(true);

    // Backup v2 with pitches validation
    const now = "2026-07-01T10:00:00.000Z";
    const matches = createInitialMatches(now).map((m) => ({
      ...m,
      tournamentId: "holt-2026",
      startedByUserId: null,
      scoredByUserId: null,
    }));
    const validV2 = {
      version: 2 as const,
      exportedAt: now,
      revision: 3,
      tournament: {
        id: "holt-2026",
        name: "Holt Village Boules 2026",
        status: "in_progress" as const,
        revision: 3,
        registrationLocked: false,
        createdAt: now,
        updatedAt: now,
      },
      pitches: [
        {
          id: "p1",
          tournamentId: "holt-2026",
          name: "Pitch 1",
          refereeUserId: "ref-1",
          version: 1,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "p2",
          tournamentId: "holt-2026",
          name: "Pitch 2",
          refereeUserId: "ref-2",
          version: 1,
          createdAt: now,
          updatedAt: now,
        },
      ],
      teams: [],
      matches: matches.map((m) =>
        m.id === "R1-M01" ? { ...m, pitchId: "p1" } : m,
      ),
    };
    expect(tournamentBackupSchema.safeParse(validV2).success).toBe(true);

    // Reject duplicate referee assignment across two pitches in backup v2
    expect(
      tournamentBackupSchema.safeParse({
        ...validV2,
        pitches: [
          validV2.pitches[0],
          { ...validV2.pitches[1], refereeUserId: "ref-1" },
        ],
      }).success,
    ).toBe(false);

    // Reject dangling match.pitchId
    expect(
      tournamentBackupSchema.safeParse({
        ...validV2,
        matches: matches.map((m) =>
          m.id === "R1-M01" ? { ...m, pitchId: "unknown-pitch" } : m,
        ),
      }).success,
    ).toBe(false);

    // Reject duplicate in_progress matches on the same pitchId
    expect(
      tournamentBackupSchema.safeParse({
        ...validV2,
        matches: matches.map((m) =>
          m.id === "R1-M01" || m.id === "R1-M02"
            ? {
                ...m,
                pitchId: "p1",
                status: "in_progress" as const,
                startedByUserId: m.id === "R1-M01" ? "ref-1" : "ref-2",
              }
            : m,
        ),
      }).success,
    ).toBe(false);

    // Reject duplicate in_progress matches for the same startedByUserId
    expect(
      tournamentBackupSchema.safeParse({
        ...validV2,
        matches: matches.map((m) =>
          m.id === "R1-M01"
            ? {
                ...m,
                pitchId: "p1",
                status: "in_progress" as const,
                startedByUserId: "ref-1",
              }
            : m.id === "R1-M02"
              ? {
                  ...m,
                  pitchId: "p2",
                  status: "in_progress" as const,
                  startedByUserId: "ref-1",
                }
              : m,
        ),
      }).success,
    ).toBe(false);
  });
});
