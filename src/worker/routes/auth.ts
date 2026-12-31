import { Hono } from "hono";
import {
  changePasswordRequestSchema,
  loginRequestSchema,
} from "../../shared/schemas";
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "../auth/crypto";
import {
  SESSION_TTL_SECONDS,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  getAuth,
  getClientIp,
  getPasswordPepper,
  requireAuth,
  type AppEnv,
} from "../auth/middleware";
import { buildAuditLogStatement } from "../db/audit";
import {
  buildCreateSessionStatement,
  buildDeleteOtherUserSessionsStatement,
  checkLoginRateLimit,
  clearLoginRateLimit,
  deleteSessionById,
  findUserById,
  findUserByIdentifier,
  recordFailedLoginAttempt,
  toAuthUser,
} from "../db/users";

export const authRoutes = new Hono<AppEnv>();

authRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

authRoutes.post("/login", async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json(
      { error: "Invalid JSON request body", code: "INVALID_JSON" },
      400,
    );
  }

  const parsed = loginRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid login payload",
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

  const { identifier, password } = parsed.data;
  const nowMs = Date.now();
  const rateKey = `${getClientIp(c)}::${identifier}`;

  const rateLimit = await checkLoginRateLimit(c.env.DB, rateKey, nowMs);
  if (!rateLimit.allowed) {
    c.header("Retry-After", String(rateLimit.retryAfterSeconds));
    return c.json(
      {
        error: "Too many failed login attempts. Please try again later.",
        code: "RATE_LIMITED",
        details: { retryAfterSeconds: rateLimit.retryAfterSeconds },
      },
      429,
    );
  }

  const user = await findUserByIdentifier(c.env.DB, identifier);
  if (!user) {
    await recordFailedLoginAttempt(c.env.DB, rateKey, nowMs);
    return c.json(
      {
        error: "Invalid email/username or password",
        code: "INVALID_CREDENTIALS",
      },
      401,
    );
  }

  const passwordValid = await verifyPassword(
    password,
    user.password_hash,
    pepper,
  );
  if (!passwordValid) {
    await recordFailedLoginAttempt(c.env.DB, rateKey, nowMs);
    return c.json(
      {
        error: "Invalid email/username or password",
        code: "INVALID_CREDENTIALS",
      },
      401,
    );
  }

  if (user.is_active !== 1) {
    return c.json(
      {
        error: "This account has been disabled. Contact a Super Admin.",
        code: "ACCOUNT_DISABLED",
      },
      403,
    );
  }

  const rawToken = generateSessionToken();
  const tokenHash = await hashSessionToken(rawToken);
  const sessionId = crypto.randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(
    nowMs + SESSION_TTL_SECONDS * 1000,
  ).toISOString();

  await c.env.DB.batch([
    buildCreateSessionStatement(c.env.DB, {
      id: sessionId,
      userId: user.id,
      tokenHash,
      expiresAt,
      nowIso,
    }),
  ]);
  await clearLoginRateLimit(c.env.DB, rateKey);

  c.header(
    "Set-Cookie",
    buildSessionCookieHeader(rawToken, c.req.url, SESSION_TTL_SECONDS),
  );

  return c.json({ user: toAuthUser(user) }, 200);
});

authRoutes.post("/logout", requireAuth, async (c) => {
  const auth = getAuth(c);
  await deleteSessionById(c.env.DB, auth.sessionId);
  c.header("Set-Cookie", buildClearSessionCookieHeader(c.req.url));
  return c.json({ ok: true }, 200);
});

authRoutes.get("/me", requireAuth, (c) => {
  const auth = getAuth(c);
  return c.json(auth.user, 200);
});

authRoutes.post("/change-password", requireAuth, async (c) => {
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

  const parsed = changePasswordRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid password change payload",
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

  const user = await findUserById(c.env.DB, auth.user.id);
  if (!user || user.is_active !== 1) {
    return c.json({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
  }

  const currentValid = await verifyPassword(
    parsed.data.currentPassword,
    user.password_hash,
    pepper,
  );
  if (!currentValid) {
    return c.json(
      { error: "Current password is incorrect", code: "INVALID_CREDENTIALS" },
      401,
    );
  }

  const newHash = await hashPassword(parsed.data.newPassword, pepper);
  const nowIso = new Date().toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users
       SET password_hash = ?, must_change_password = 0, updated_at = ?
       WHERE id = ?`,
    ).bind(newHash, nowIso, user.id),
    buildDeleteOtherUserSessionsStatement(c.env.DB, user.id, auth.sessionId),
    buildAuditLogStatement(c.env.DB, {
      userId: auth.user.id,
      userEmail: auth.user.email,
      userRole: auth.user.role,
      action: "USER_PASSWORD_CHANGE",
      entityType: "user",
      entityId: user.id,
      before: { mustChangePassword: user.must_change_password === 1 },
      after: { mustChangePassword: false },
      createdAt: nowIso,
    }),
  ]);

  return c.json({ ok: true }, 200);
});
