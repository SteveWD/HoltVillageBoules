import type { UserRole } from "./types";

export const USER_ROLES = [
  "super_admin",
  "team_admin",
  "score_admin",
] as const satisfies readonly UserRole[];

export const PERMISSIONS = {
  VIEW_PUBLIC: "view_public",
  MANAGE_TEAMS: "manage_teams",
  MANAGE_SCORES: "manage_scores",
  CASCADE_RESET: "cascade_reset",
  MANAGE_USERS: "manage_users",
  VIEW_AUDIT_LOGS: "view_audit_logs",
  MANAGE_TOURNAMENT: "manage_tournament",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

export const ROLE_PERMISSIONS: Readonly<
  Record<UserRole, ReadonlySet<Permission>>
> = {
  super_admin: new Set<Permission>(ALL_PERMISSIONS),
  team_admin: new Set<Permission>([
    PERMISSIONS.VIEW_PUBLIC,
    PERMISSIONS.MANAGE_TEAMS,
  ]),
  score_admin: new Set<Permission>([
    PERMISSIONS.VIEW_PUBLIC,
    PERMISSIONS.MANAGE_SCORES,
  ]),
};

export function isValidRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLES as readonly string[]).includes(value)
  );
}

export function hasPermission(
  role: UserRole | null | undefined,
  permission: Permission,
): boolean {
  if (permission === PERMISSIONS.VIEW_PUBLIC) {
    return true;
  }
  if (!role) {
    return false;
  }
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function hasAnyPermission(
  role: UserRole | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return permissions.some((permission) => hasPermission(role, permission));
}

export function hasAllPermissions(
  role: UserRole | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return permissions.every((permission) => hasPermission(role, permission));
}

export function getPermissionsForRole(role: UserRole): readonly Permission[] {
  return Array.from(ROLE_PERMISSIONS[role]);
}

export function canManageTeams(role: UserRole | null | undefined): boolean {
  return hasPermission(role, PERMISSIONS.MANAGE_TEAMS);
}

export function canManageScores(role: UserRole | null | undefined): boolean {
  return hasPermission(role, PERMISSIONS.MANAGE_SCORES);
}

export function isSuperAdmin(role: UserRole | null | undefined): boolean {
  return role === "super_admin";
}
