import { describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  canManageScores,
  canManageTeams,
  getPermissionsForRole,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isSuperAdmin,
  isValidRole,
} from "../../src/shared/permissions";

describe("Role-Based Access Control (permissions matrix)", () => {
  it("allows public viewing for unauthenticated and all roles, denies mutations for unauthenticated", () => {
    expect(hasPermission(null, PERMISSIONS.VIEW_PUBLIC)).toBe(true);
    expect(hasPermission(undefined, PERMISSIONS.VIEW_PUBLIC)).toBe(true);

    expect(hasPermission(null, PERMISSIONS.MANAGE_TEAMS)).toBe(false);
    expect(hasPermission(null, PERMISSIONS.MANAGE_SCORES)).toBe(false);
    expect(hasPermission(null, PERMISSIONS.MANAGE_USERS)).toBe(false);
    expect(canManageTeams(null)).toBe(false);
    expect(canManageScores(null)).toBe(false);
    expect(isSuperAdmin(null)).toBe(false);
  });

  it("strictly isolates team_admin to team management only", () => {
    expect(hasPermission("team_admin", PERMISSIONS.VIEW_PUBLIC)).toBe(true);
    expect(hasPermission("team_admin", PERMISSIONS.MANAGE_TEAMS)).toBe(true);
    expect(canManageTeams("team_admin")).toBe(true);

    expect(hasPermission("team_admin", PERMISSIONS.MANAGE_SCORES)).toBe(false);
    expect(canManageScores("team_admin")).toBe(false);
    expect(hasPermission("team_admin", PERMISSIONS.CASCADE_RESET)).toBe(false);
    expect(hasPermission("team_admin", PERMISSIONS.MANAGE_USERS)).toBe(false);
    expect(hasPermission("team_admin", PERMISSIONS.VIEW_AUDIT_LOGS)).toBe(false);
    expect(hasPermission("team_admin", PERMISSIONS.MANAGE_TOURNAMENT)).toBe(
      false,
    );
    expect(isSuperAdmin("team_admin")).toBe(false);
  });

  it("strictly isolates score_admin to score management only", () => {
    expect(hasPermission("score_admin", PERMISSIONS.VIEW_PUBLIC)).toBe(true);
    expect(hasPermission("score_admin", PERMISSIONS.MANAGE_SCORES)).toBe(true);
    expect(canManageScores("score_admin")).toBe(true);

    expect(hasPermission("score_admin", PERMISSIONS.MANAGE_TEAMS)).toBe(false);
    expect(canManageTeams("score_admin")).toBe(false);
    expect(hasPermission("score_admin", PERMISSIONS.CASCADE_RESET)).toBe(false);
    expect(hasPermission("score_admin", PERMISSIONS.MANAGE_USERS)).toBe(false);
    expect(hasPermission("score_admin", PERMISSIONS.VIEW_AUDIT_LOGS)).toBe(
      false,
    );
    expect(hasPermission("score_admin", PERMISSIONS.MANAGE_TOURNAMENT)).toBe(
      false,
    );
    expect(isSuperAdmin("score_admin")).toBe(false);
  });

  it("grants super_admin every capability", () => {
    const all = Object.values(PERMISSIONS);
    expect(hasAllPermissions("super_admin", all)).toBe(true);
    expect(getPermissionsForRole("super_admin")).toHaveLength(all.length);
    expect(canManageTeams("super_admin")).toBe(true);
    expect(canManageScores("super_admin")).toBe(true);
    expect(isSuperAdmin("super_admin")).toBe(true);
  });

  it("supports hasAnyPermission and isValidRole helpers", () => {
    expect(
      hasAnyPermission("team_admin", [
        PERMISSIONS.MANAGE_TEAMS,
        PERMISSIONS.MANAGE_SCORES,
      ]),
    ).toBe(true);
    expect(
      hasAnyPermission("team_admin", [
        PERMISSIONS.MANAGE_USERS,
        PERMISSIONS.CASCADE_RESET,
      ]),
    ).toBe(false);

    expect(isValidRole("super_admin")).toBe(true);
    expect(isValidRole("team_admin")).toBe(true);
    expect(isValidRole("score_admin")).toBe(true);
    expect(isValidRole("guest")).toBe(false);
    expect(isValidRole(123)).toBe(false);
  });
});
