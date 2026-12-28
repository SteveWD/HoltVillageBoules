import { describe, expect, it } from "vitest";
import { createInitialMatches } from "../../src/shared/bracket";
import {
  auditLogQuerySchema,
  changePasswordRequestSchema,
  createTeamRequestSchema,
  loginRequestSchema,
  matchIdSchema,
  setScoreRequestSchema,
  swapSlotsRequestSchema,
  tournamentBackupSchema,
  updateTeamRequestSchema,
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
});
