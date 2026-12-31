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
  "in_progress",
  "paused",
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
  "pitch",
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

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters")
  .max(32, "Username must be at most 32 characters")
  .regex(
    /^[a-z0-9._-]+$/,
    "Username may contain only letters, numbers, dots, underscores, and hyphens",
  );

export const pitchNameSchema = z
  .string()
  .trim()
  .min(2, "Pitch name must be at least 2 characters")
  .max(40, "Pitch name must be at most 40 characters");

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

export const loginRequestSchema = z
  .object({
    identifier: z.string().trim().min(1).max(254).optional(),
    email: z.string().trim().min(1).max(254).optional(),
    password: loginPasswordSchema,
  })
  .superRefine((data, ctx) => {
    if (data.identifier !== undefined) {
      const value = data.identifier.trim().toLowerCase();
      if (value.includes("@")) {
        if (!z.email().safeParse(value).success) {
          ctx.addIssue({
            code: "custom",
            message: "Please enter a valid email address",
            path: ["identifier"],
          });
        }
      } else if (!usernameSchema.safeParse(value).success) {
        ctx.addIssue({
          code: "custom",
          message:
            "Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens",
          path: ["identifier"],
        });
      }
      return;
    }

    if (data.email !== undefined) {
      if (!emailSchema.safeParse(data.email).success) {
        ctx.addIssue({
          code: "custom",
          message: "Please enter a valid email address",
          path: ["email"],
        });
      }
      return;
    }

    ctx.addIssue({
      code: "custom",
      message: "Email or username is required",
      path: ["identifier"],
    });
  })
  .transform((data) => {
    const normalized = (data.identifier ?? data.email ?? "")
      .trim()
      .toLowerCase();
    return {
      identifier: normalized,
      email: normalized,
      password: data.password,
    };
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

// --- Pitch Management Schemas ---

export const createPitchRequestSchema = z.object({
  name: pitchNameSchema,
});

export const renamePitchRequestSchema = z.object({
  name: pitchNameSchema,
  expectedVersion: versionSchema,
});

export const assignPitchRefereeRequestSchema = z.object({
  refereeUserId: z.string().trim().min(1).nullable(),
  expectedVersion: versionSchema,
});

export const assignMatchPitchRequestSchema = z.object({
  pitchId: z.string().trim().min(1).nullable(),
  expectedVersion: versionSchema,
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
      message:
        "At least one field (name, players, or contactNote) must be provided",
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

// --- Match Lifecycle & Score Admin Schemas ---

export const startMatchRequestSchema = z.object({
  expectedVersion: versionSchema,
});

export const pauseMatchRequestSchema = z.object({
  expectedVersion: versionSchema,
});

export const resumeMatchRequestSchema = z.object({
  expectedVersion: versionSchema,
});

/**
 * Mid-game live score update during `in_progress` or `paused` status.
 * Tied scores (e.g., 6-6) are explicitly allowed.
 */
export const liveScoreRequestSchema = z.object({
  scoreA: scoreValueSchema,
  scoreB: scoreValueSchema,
  expectedVersion: versionSchema,
});

/**
 * Ending a started match (`in_progress` or `paused` -> `completed`).
 * Tied scores are rejected; knockout matches must produce a winner.
 */
export const endMatchRequestSchema = z
  .object({
    scoreA: scoreValueSchema,
    scoreB: scoreValueSchema,
    expectedVersion: versionSchema,
  })
  .refine((data) => data.scoreA !== data.scoreB, {
    message: "Knockout matches cannot end in a tie",
    path: ["scoreB"],
  });

export const setScoreRequestSchema = endMatchRequestSchema;

export const undoScoreRequestSchema = z.object({
  expectedVersion: versionSchema,
});

// --- Super Admin Schemas ---

export const createUserRequestSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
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
    username: usernameSchema.optional(),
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
      data.username !== undefined ||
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

export const publicPitchSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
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
  pitchId: z.string().nullable().optional().default(null),
  teamAId: z.string().nullable(),
  teamBId: z.string().nullable(),
  scoreA: scoreValueSchema.nullable(),
  scoreB: scoreValueSchema.nullable(),
  winnerTeamId: z.string().nullable(),
  status: matchStatusSchema,
  version: versionSchema,
  startedAt: z.string().nullable().optional().default(null),
  pausedAt: z.string().nullable().optional().default(null),
  scoredAt: z.string().nullable(),
  updatedAt: z.string().min(1),
});

export const publicSnapshotSchema = z.object({
  tournament: publicTournamentSchema,
  pitches: z.array(publicPitchSchema).optional().default([]),
  teams: z.array(publicTeamSchema).max(BRACKET_SIZE),
  matches: z.array(publicMatchSchema).length(TOTAL_MATCHES),
  revision: z.number().int().min(1),
  updatedAt: z.string().min(1),
});

const tournamentRecordSchema = publicTournamentSchema.extend({
  createdAt: z.string().min(1),
});

const adminPitchSchema = publicPitchSchema.extend({
  tournamentId: z.string().min(1),
  refereeUserId: z.string().nullable(),
  version: versionSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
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
  startedByUserId: z.string().nullable().optional().default(null),
  scoredByUserId: z.string().nullable(),
});

export const tournamentBackupSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    exportedAt: z.string().min(1),
    revision: z.number().int().min(1),
    tournament: tournamentRecordSchema,
    pitches: z.array(adminPitchSchema).optional().default([]),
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

    const pitchIds = new Set<string>();
    const pitchNames = new Set<string>();
    const assignedReferees = new Set<string>();
    for (const pitch of backup.pitches) {
      if (pitch.tournamentId !== backup.tournament.id) {
        ctx.addIssue({
          code: "custom",
          message: `Pitch ${pitch.id} tournamentId does not match backup tournament id`,
          path: ["pitches"],
        });
      }
      if (pitchIds.has(pitch.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate pitch id ${pitch.id} in backup`,
          path: ["pitches"],
        });
      }
      const normalizedPitchName = pitch.name.trim().toLowerCase();
      if (pitchNames.has(normalizedPitchName)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate pitch name "${pitch.name}" in backup`,
          path: ["pitches"],
        });
      }
      if (pitch.refereeUserId) {
        if (assignedReferees.has(pitch.refereeUserId)) {
          ctx.addIssue({
            code: "custom",
            message: `Duplicate referee assignment "${pitch.refereeUserId}" across pitches in backup`,
            path: ["pitches"],
          });
        }
        assignedReferees.add(pitch.refereeUserId);
      }
      pitchIds.add(pitch.id);
      pitchNames.add(normalizedPitchName);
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
    const activePitchIds = new Set<string>();
    const activeRefereeIds = new Set<string>();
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
      if (match.pitchId && !pitchIds.has(match.pitchId)) {
        ctx.addIssue({
          code: "custom",
          message: `Match ${match.id} references unknown pitchId ${match.pitchId}`,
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
      if (match.status === "in_progress") {
        if (match.pitchId) {
          if (activePitchIds.has(match.pitchId)) {
            ctx.addIssue({
              code: "custom",
              message: `Multiple in_progress matches assigned to pitchId ${match.pitchId}`,
              path: ["matches"],
            });
          }
          activePitchIds.add(match.pitchId);
        }
        if (match.startedByUserId) {
          if (activeRefereeIds.has(match.startedByUserId)) {
            ctx.addIssue({
              code: "custom",
              message: `Multiple in_progress matches active for startedByUserId ${match.startedByUserId}`,
              path: ["matches"],
            });
          }
          activeRefereeIds.add(match.startedByUserId);
        }
      }
    }
  });

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
export type CreatePitchRequest = z.infer<typeof createPitchRequestSchema>;
export type RenamePitchRequest = z.infer<typeof renamePitchRequestSchema>;
export type AssignPitchRefereeRequest = z.infer<
  typeof assignPitchRefereeRequestSchema
>;
export type AssignMatchPitchRequest = z.infer<
  typeof assignMatchPitchRequestSchema
>;
export type CreateTeamRequest = z.infer<typeof createTeamRequestSchema>;
export type UpdateTeamRequest = z.infer<typeof updateTeamRequestSchema>;
export type SwapSlotsRequest = z.infer<typeof swapSlotsRequestSchema>;
export type ToggleByeRequest = z.infer<typeof toggleByeRequestSchema>;
export type StartMatchRequest = z.infer<typeof startMatchRequestSchema>;
export type PauseMatchRequest = z.infer<typeof pauseMatchRequestSchema>;
export type ResumeMatchRequest = z.infer<typeof resumeMatchRequestSchema>;
export type LiveScoreRequest = z.infer<typeof liveScoreRequestSchema>;
export type EndMatchRequest = z.infer<typeof endMatchRequestSchema>;
export type SetScoreRequest = z.infer<typeof setScoreRequestSchema>;
export type UndoScoreRequest = z.infer<typeof undoScoreRequestSchema>;
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;
export type UpdateTournamentRequest = z.infer<
  typeof updateTournamentRequestSchema
>;
export type CascadeResetRequest = z.infer<typeof cascadeResetRequestSchema>;
