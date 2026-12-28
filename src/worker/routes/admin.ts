import { Hono } from "hono";
import { PERMISSIONS } from "../../shared/permissions";
import {
  createUserRequestSchema,
  updateUserRequestSchema,
} from "../../shared/schemas";
import type { AdminUser, AuditAction } from "../../shared/types";
import { hashPassword } from "../auth/crypto";
import {
  getAuth,
  getPasswordPepper,
  requireAuth,
  requirePermission,
  type AppEnv,
} from "../auth/middleware";
import { buildAuditLogStatement } from "../db/audit";
import {
  buildCreateUserStatement,
  buildDeleteUserSessionsStatement,
  countActiveSuperAdmins,
  findUserByEmail,
  findUserById,
  listUsers,
  toAdminUser,
} from "../db/users";

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

adminRoutes.use("*", requireAuth);

adminRoutes.get(
  "/users",
  requirePermission(PERMISSIONS.MANAGE_USERS),
  async (c) => {
    const users = await listUsers(c.env.DB);
    return c.json({ users }, 200);
  },
);

adminRoutes.post(
  "/users",
  requirePermission(PERMISSIONS.MANAGE_USERS),
  async (c) => {
    const auth = getAuth(c);

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = createUserRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid user payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const pepper = getPasswordPepper(c);
    if (!pepper) {
      console.error(
        JSON.stringify({ message: "PASSWORD_PEPPER secret is not configured" }),
      );
      return c.json(
        {
          error: "Server authentication is not configured",
          code: "AUTH_NOT_CONFIGURED",
        },
        500,
      );
    }

    const { email, displayName, role, temporaryPassword, mustChangePassword } =
      parsed.data;

    const existing = await findUserByEmail(c.env.DB, email);
    if (existing) {
      return c.json(
        {
          error: "An account with that email already exists",
          code: "DUPLICATE_EMAIL",
        },
        409,
      );
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(temporaryPassword, pepper);
    const nowIso = new Date().toISOString();

    const createdUser: AdminUser = {
      id: userId,
      email,
      displayName,
      role,
      isActive: true,
      mustChangePassword,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await c.env.DB.batch([
        buildCreateUserStatement(c.env.DB, {
          id: userId,
          email,
          displayName,
          role,
          passwordHash,
          mustChangePassword,
          nowIso,
        }),
        buildAuditLogStatement(c.env.DB, {
          userId: auth.user.id,
          userEmail: auth.user.email,
          userRole: auth.user.role,
          action: "USER_CREATE",
          entityType: "user",
          entityId: userId,
          after: {
            id: createdUser.id,
            email: createdUser.email,
            displayName: createdUser.displayName,
            role: createdUser.role,
            isActive: createdUser.isActive,
            mustChangePassword: createdUser.mustChangePassword,
          },
          createdAt: nowIso,
        }),
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.toLowerCase().includes("unique")) {
        return c.json(
          {
            error: "An account with that email already exists",
            code: "DUPLICATE_EMAIL",
          },
          409,
        );
      }
      throw err;
    }

    return c.json({ user: createdUser }, 201);
  },
);

adminRoutes.patch(
  "/users/:id",
  requirePermission(PERMISSIONS.MANAGE_USERS),
  async (c) => {
    const auth = getAuth(c);
    const targetId = c.req.param("id");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = updateUserRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid user update payload",
          code: "VALIDATION_ERROR",
          details: { issues: parsed.error.issues },
        },
        400,
      );
    }

    const target = await findUserById(c.env.DB, targetId);
    if (!target) {
      return c.json({ error: "User not found", code: "USER_NOT_FOUND" }, 404);
    }

    const updates = parsed.data;

    if (target.id === auth.user.id && updates.isActive === false) {
      return c.json(
        {
          error: "You cannot disable your own account",
          code: "CANNOT_DISABLE_SELF",
        },
        409,
      );
    }

    const nextRole = updates.role ?? target.role;
    const nextIsActive =
      updates.isActive !== undefined
        ? updates.isActive
        : target.is_active === 1;

    const losesSuperAdmin =
      target.role === "super_admin" &&
      target.is_active === 1 &&
      (!nextIsActive || nextRole !== "super_admin");

    if (losesSuperAdmin) {
      const superAdminCount = await countActiveSuperAdmins(c.env.DB);
      if (superAdminCount <= 1) {
        return c.json(
          {
            error: "Cannot disable or demote the last active Super Admin",
            code: "LAST_SUPER_ADMIN",
          },
          409,
        );
      }
    }

    let nextPasswordHash = target.password_hash;
    let nextMustChangePassword =
      updates.mustChangePassword !== undefined
        ? updates.mustChangePassword
        : target.must_change_password === 1;

    if (updates.newPassword !== undefined) {
      const pepper = getPasswordPepper(c);
      if (!pepper) {
        console.error(
          JSON.stringify({
            message: "PASSWORD_PEPPER secret is not configured",
          }),
        );
        return c.json(
          {
            error: "Server authentication is not configured",
            code: "AUTH_NOT_CONFIGURED",
          },
          500,
        );
      }
      nextPasswordHash = await hashPassword(updates.newPassword, pepper);
      if (updates.mustChangePassword === undefined) {
        nextMustChangePassword = true;
      }
    }

    const nextDisplayName = updates.displayName ?? target.display_name;
    const nowIso = new Date().toISOString();

    let action: AuditAction = "USER_UPDATE";
    if (target.is_active === 1 && !nextIsActive) {
      action = "USER_DISABLE";
    } else if (target.is_active === 0 && nextIsActive) {
      action = "USER_ENABLE";
    } else if (updates.newPassword !== undefined) {
      action = "USER_PASSWORD_RESET";
    }

    const beforeSnapshot = toAdminUser(target);
    const updatedUser: AdminUser = {
      id: target.id,
      email: target.email,
      displayName: nextDisplayName,
      role: nextRole,
      isActive: nextIsActive,
      mustChangePassword: nextMustChangePassword,
      createdAt: target.created_at,
      updatedAt: nowIso,
    };

    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `UPDATE users
         SET display_name = ?,
             role = ?,
             is_active = ?,
             password_hash = ?,
             must_change_password = ?,
             updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextDisplayName,
        nextRole,
        nextIsActive ? 1 : 0,
        nextPasswordHash,
        nextMustChangePassword ? 1 : 0,
        nowIso,
        target.id,
      ),
    ];

    const shouldRevokeSessions =
      !nextIsActive ||
      updates.newPassword !== undefined ||
      nextRole !== target.role;

    if (shouldRevokeSessions) {
      statements.push(buildDeleteUserSessionsStatement(c.env.DB, target.id));
    }

    statements.push(
      buildAuditLogStatement(c.env.DB, {
        userId: auth.user.id,
        userEmail: auth.user.email,
        userRole: auth.user.role,
        action,
        entityType: "user",
        entityId: target.id,
        before: {
          displayName: beforeSnapshot.displayName,
          role: beforeSnapshot.role,
          isActive: beforeSnapshot.isActive,
          mustChangePassword: beforeSnapshot.mustChangePassword,
        },
        after: {
          displayName: updatedUser.displayName,
          role: updatedUser.role,
          isActive: updatedUser.isActive,
          mustChangePassword: updatedUser.mustChangePassword,
          passwordReset: updates.newPassword !== undefined,
        },
        createdAt: nowIso,
      }),
    );

    await c.env.DB.batch(statements);

    return c.json({ user: updatedUser }, 200);
  },
);
