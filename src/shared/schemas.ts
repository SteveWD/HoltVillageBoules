import { z } from "zod";
import {
  BRACKET_SIZE,
  MAX_SCORE,
  MIN_SCORE,
  TOTAL_MATCHES,
  TOTAL_ROUNDS,
  formatMatchId,
  isReservedByeName,
  parseMatchId,
} from "./bracket";
import { USER_ROLES } from "./permissions";

export const tournamentStatusSchema = z.enum([
  "registration",
  "in_progress",
  "completed",
]);

export const matchStatusSchema = z.enum([
  "pending",
  "ready",
  "completed",
  "bye",
]);

export const matchSlotSchema = z.enum(["A", "B"]);

export const roundNumberSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]);

export const userRoleSchema = z.enum(USER_ROLES);

export const auditEntityTypeSchema = z.enum([
  "team",
  "match",
  "user",
  "tournament",
]);

export const slotNumberSchema = z
  .number()
  .int("Slot number must be an integer")
  .min(1, "Slot number must be at least 1")
  .max(BRACKET_SIZE, `Slot number must be at most ${BRACKET_SIZE}`);

export const scoreValueSchema = z
  .number()
  .int("Score must be an integer")
  .min(MIN_SCORE, `Score must be at least ${MIN_SCORE}`)
  .max(MAX_SCORE, `Score must be at most ${MAX_SCORE}`);

export const versionSchema = z
  .number()
  .int("Version must be an integer")
  .min(1, "Version must be at least 1");

export const matchIdSchema = z
  .string()
  .refine((value) => parseMatchId(value) !== null, {
    message: "Invalid match ID (expected R1-M01..R6-M01)",
  });

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Please enter a valid email address"));

export const newPasswordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters")
  .max(128, "Password must be at most 128 characters");

export const loginPasswordSchema = z
  .string()
  .min(1, "Password is required")
  .max(128, "Password must be at most 128 characters");

export const teamNameSchema = z
  .string()
  .trim()
  .min(2, "Team name must be at least 2 characters")
  .max(60, "Team name must be at most 60 characters")
  .refine((value) => !isReservedByeName(value), {
    message: 'Team name cannot use reserved "BYE" or "BYE #N" naming',
  });

const optionalNullableTrimmedString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength, `Must be at most ${maxLength} characters`)
    .transform((value) => (value.length === 0 ? null : value))
    .nullable()
    .optional();

export const playersSchema = optionalNullableTrimmedString(120);
export const contactNoteSchema = optionalNullableTrimmedString(500);

// --- Auth Schemas ---

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: loginPasswordSchema,
});

export const changePasswordRequestSchema = z
  .object({
    currentPassword: loginPasswordSchema,
    newPassword: newPasswordSchema,
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: "New password must be different from current password",
    path: ["newPassword"],
  });

// --- Team Admin Schemas ---

export const createTeamRequestSchema = z.object({
  name: teamNameSchema,
  players: playersSchema,
  contactNote: contactNoteSchema,
  slotNumber: slotNumberSchema.optional(),
});

export const updateTeamRequestSchema = z
  .object({
    name: teamNameSchema.optional(),
    players: playersSchema,
    contactNote: contactNoteSchema,
    expectedVersion: versionSchema,
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.players !== undefined ||
      data.contactNote !== undefined,
    {
      message: "At least one field (name, players, or contactNote) must be provided",
    },
  );

export const swapSlotsRequestSchema = z
  .object({
    slotA: slotNumberSchema,
    slotB: slotNumberSchema,
  })
  .refine((data) => data.slotA !== data.slotB, {
    message: "slotA and slotB must be different",
    path: ["slotB"],
  });

export const toggleByeRequestSchema = z.object({
  slotNumber: slotNumberSchema,
  isBye: z.boolean(),
});

// --- Score Admin Schemas ---

export const setScoreRequestSchema = z
  .object({
    scoreA: scoreValueSchema,
    scoreB: scoreValueSchema,
    expectedVersion: versionSchema,
  })
  .refine((data) => data.scoreA !== data.scoreB, {
    message: "Knockout matches cannot end in a tie",
    path: ["scoreB"],
  });

export const undoScoreRequestSchema = z.object({
  expectedVersion: versionSchema,
});

// --- Super Admin Schemas ---

export const createUserRequestSchema = z.object({
  email: emailSchema,
  displayName: z
    .string()
    .trim()
    .min(2, "Display name must be at least 2 characters")
    .max(80, "Display name must be at most 80 characters"),
  role: userRoleSchema,
  temporaryPassword: newPasswordSchema,
  mustChangePassword: z.boolean().optional().default(true),
});

export const updateUserRequestSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, "Display name must be at least 2 characters")
      .max(80, "Display name must be at most 80 characters")
      .optional(),
    role: userRoleSchema.optional(),
    isActive: z.boolean().optional(),
    newPassword: newPasswordSchema.optional(),
    mustChangePassword: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.displayName !== undefined ||
      data.role !== undefined ||
      data.isActive !== undefined ||
      data.newPassword !== undefined ||
      data.mustChangePassword !== undefined,
    {
      message: "At least one user field must be provided",
    },
  );

export const auditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  beforeId: z.coerce.number().int().min(1).optional(),
  action: z.string().trim().min(1).max(64).optional(),
  entityType: auditEntityTypeSchema.optional(),
});

export const updateTournamentRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Tournament name must be at least 3 characters")
      .max(120, "Tournament name must be at most 120 characters")
      .optional(),
    registrationLocked: z.boolean().optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.registrationLocked !== undefined,
    {
      message: "At least one tournament field must be provided",
    },
  );

export const cascadeResetRequestSchema = z.object({
  confirmPhrase: z.string().trim().min(1, "Confirmation phrase is required"),
});

// --- Public Snapshot & Backup Schemas ---

export const publicTournamentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: tournamentStatusSchema,
  revision: z.number().int().min(1),
  registrationLocked: z.boolean(),
  updatedAt: z.string().min(1),
});

export const publicTeamSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  players: z.string().nullable(),
  slotNumber: slotNumberSchema,
  isBye: z.boolean(),
});

export const publicMatchSchema = z.object({
  id: matchIdSchema,
  round: roundNumberSchema,
  position: z.number().int().min(1).max(32),
  matchNumber: z.number().int().min(1).max(TOTAL_MATCHES),
  nextMatchId: matchIdSchema.nullable(),
  nextMatchSlot: matchSlotSchema.nullable(),
  teamAId: z.string().nullable(),
  teamBId: z.string().nullable(),
  scoreA: scoreValueSchema.nullable(),
  scoreB: scoreValueSchema.nullable(),
  winnerTeamId: z.string().nullable(),
  status: matchStatusSchema,
  version: versionSchema,
  scoredAt: z.string().nullable(),
  updatedAt: z.string().min(1),
});

export const publicSnapshotSchema = z.object({
  tournament: publicTournamentSchema,
  teams: z.array(publicTeamSchema).max(BRACKET_SIZE),
  matches: z.array(publicMatchSchema).length(TOTAL_MATCHES),
  revision: z.number().int().min(1),
  updatedAt: z.string().min(1),
});

const tournamentRecordSchema = publicTournamentSchema.extend({
  createdAt: z.string().min(1),
});

const adminTeamSchema = publicTeamSchema.extend({
  tournamentId: z.string().min(1),
  contactNote: z.string().nullable(),
  version: versionSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const adminMatchSchema = publicMatchSchema.extend({
  tournamentId: z.string().min(1),
  scoredByUserId: z.string().nullable(),
});

export const tournamentBackupSchema = z
  .object({
    version: z.literal(1),
    exportedAt: z.string().min(1),
    revision: z.number().int().min(1),
    tournament: tournamentRecordSchema,
    teams: z.array(adminTeamSchema).max(BRACKET_SIZE),
    matches: z.array(adminMatchSchema).length(TOTAL_MATCHES),
  })
  .superRefine((backup, ctx) => {
    if (backup.revision !== backup.tournament.revision) {
      ctx.addIssue({
        code: "custom",
        message: `Backup revision (${backup.revision}) must match tournament.revision (${backup.tournament.revision})`,
        path: ["revision"],
      });
    }

    const slots = new Set<number>();
    const teamIds = new Set<string>();
    const teamNames = new Set<string>();
    for (const team of backup.teams) {
      if (team.tournamentId !== backup.tournament.id) {
        ctx.addIssue({
          code: "custom",
          message: `Team ${team.id} tournamentId does not match backup tournament id`,
          path: ["teams"],
        });
      }
      if (teamIds.has(team.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate team id ${team.id} in backup`,
          path: ["teams"],
        });
      }
      if (slots.has(team.slotNumber)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate team slotNumber ${team.slotNumber} in backup`,
          path: ["teams"],
        });
      }
      const normalizedName = team.name.trim().toLowerCase();
      if (teamNames.has(normalizedName)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate team name "${team.name}" in backup`,
          path: ["teams"],
        });
      }
      slots.add(team.slotNumber);
      teamIds.add(team.id);
      teamNames.add(normalizedName);
    }

    const matchIds = new Set<string>();
    const matchNumbers = new Set<number>();
    const roundPositions = new Set<string>();
    for (const match of backup.matches) {
      if (match.tournamentId !== backup.tournament.id) {
        ctx.addIssue({
          code: "custom",
          message: `Match ${match.id} tournamentId does not match backup tournament id`,
          path: ["matches"],
        });
      }
      if (matchIds.has(match.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate match id ${match.id} in backup`,
          path: ["matches"],
        });
      }
      if (matchNumbers.has(match.matchNumber)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate matchNumber ${match.matchNumber} in backup`,
          path: ["matches"],
        });
      }
      const roundPosKey = `${match.round}:${match.position}`;
      if (roundPositions.has(roundPosKey)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate match (round=${match.round}, position=${match.position}) in backup`,
          path: ["matches"],
        });
      }
      let expectedId: string | null = null;
      try {
        expectedId = formatMatchId(match.round, match.position);
      } catch {
        expectedId = null;
      }
      if (expectedId !== match.id) {
        ctx.addIssue({
          code: "custom",
          message: `Match id "${match.id}" does not match (round=${match.round}, position=${match.position})`,
          path: ["matches"],
        });
      }
      matchIds.add(match.id);
      matchNumbers.add(match.matchNumber);
      roundPositions.add(roundPosKey);
      if (match.round === TOTAL_ROUNDS && match.nextMatchId !== null) {
        ctx.addIssue({
          code: "custom",
          message: "Final match must have nextMatchId = null",
          path: ["matches"],
        });
      }
      if (match.teamAId && !teamIds.has(match.teamAId)) {
        ctx.addIssue({
          code: "custom",
          message: `Match ${match.id} references unknown teamAId ${match.teamAId}`,
          path: ["matches"],
        });
      }
      if (match.teamBId && !teamIds.has(match.teamBId)) {
        ctx.addIssue({
          code: "custom",
          message: `Match ${match.id} references unknown teamBId ${match.teamBId}`,
          path: ["matches"],
        });
      }
      if (match.winnerTeamId && !teamIds.has(match.winnerTeamId)) {
        ctx.addIssue({
          code: "custom",
          message: `Match ${match.id} references unknown winnerTeamId ${match.winnerTeamId}`,
          path: ["matches"],
        });
      }
    }
  });

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
export type CreateTeamRequest = z.infer<typeof createTeamRequestSchema>;
export type UpdateTeamRequest = z.infer<typeof updateTeamRequestSchema>;
export type SwapSlotsRequest = z.infer<typeof swapSlotsRequestSchema>;
export type ToggleByeRequest = z.infer<typeof toggleByeRequestSchema>;
export type SetScoreRequest = z.infer<typeof setScoreRequestSchema>;
export type UndoScoreRequest = z.infer<typeof undoScoreRequestSchema>;
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;
export type UpdateTournamentRequest = z.infer<
  typeof updateTournamentRequestSchema
>;
export type CascadeResetRequest = z.infer<typeof cascadeResetRequestSchema>;
