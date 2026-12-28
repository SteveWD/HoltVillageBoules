import type { Context, MiddlewareHandler } from "hono";
import { hasPermission, type Permission } from "../../shared/permissions";
import type { AuthUser, UserRole } from "../../shared/types";
import type { WorkerEnv } from "../env";
import {
  findActiveSessionByTokenHash,
  touchSession,
} from "../db/users";
import { hashSessionToken } from "./crypto";

export const SESSION_COOKIE_NAME = "hvb_session";
export const SESSION_TTL_SECONDS = 86_400; // 24-hour sliding window
const SESSION_TOUCH_INTERVAL_MS = 60_000;

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
}

export type AppEnv = {
  Bindings: WorkerEnv;
  Variables: {
    auth?: AuthContext;
  };
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function shouldUseSecureCookie(requestUrl: string): boolean {
  try {
    const parsed = new URL(requestUrl);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function buildSessionCookieHeader(
  token: string,
  requestUrl: string,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (shouldUseSecureCookie(requestUrl)) {
    parts.splice(2, 0, "Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookieHeader(requestUrl: string): string {
  return buildSessionCookieHeader("", requestUrl, 0);
}

export function parseCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const key = pair.slice(0, eqIndex).trim();
    if (key === name) {
      const value = pair.slice(eqIndex + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function getClientIp(c: Context<AppEnv>): string {
  const cfIp = c.req.header("CF-Connecting-IP")?.trim();
  if (cfIp) {
    return cfIp;
  }
  const forwarded = c.req.header("X-Forwarded-For");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  return "unknown";
}

export function getPasswordPepper(c: Context<AppEnv>): string | null {
  const pepper = c.env.PASSWORD_PEPPER?.trim();
  return pepper && pepper.length > 0 ? pepper : null;
}

export function getAuth(c: Context<AppEnv>): AuthContext {
  const auth = c.get("auth");
  if (!auth) {
    throw new Error("Auth context accessed without requireAuth middleware");
  }
  return auth;
}

/**
 * CSRF & Origin verification for all mutating API requests (POST, PUT, PATCH, DELETE).
 * - If `Origin` is present, its origin must strictly match the Worker request origin.
 * - If `Origin` is absent and `Referer` is present, its origin must match.
 * - Also requires `Content-Type: application/json` (with optional charset) or
 *   custom header `X-Requested-With: fetch`.
 */
export const csrfProtection: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!MUTATING_METHODS.has(c.req.method.toUpperCase())) {
    await next();
    return;
  }

  const requestOrigin = new URL(c.req.url).origin;
  const originHeader = c.req.header("Origin");

  if (originHeader !== undefined) {
    try {
      if (new URL(originHeader).origin !== requestOrigin) {
        return c.json(
          { error: "Cross-origin request blocked", code: "CSRF_ORIGIN_MISMATCH" },
          403,
        );
      }
    } catch {
      return c.json(
        { error: "Invalid Origin header", code: "CSRF_ORIGIN_MISMATCH" },
        403,
      );
    }
  } else {
    const refererHeader = c.req.header("Referer");
    if (refererHeader !== undefined) {
      try {
        if (new URL(refererHeader).origin !== requestOrigin) {
          return c.json(
            {
              error: "Cross-origin referer blocked",
              code: "CSRF_ORIGIN_MISMATCH",
            },
            403,
          );
        }
      } catch {
        return c.json(
          { error: "Invalid Referer header", code: "CSRF_ORIGIN_MISMATCH" },
          403,
        );
      }
    }
  }

  const contentType = c.req.header("Content-Type")?.toLowerCase() ?? "";
  const requestedWith = c.req.header("X-Requested-With")?.toLowerCase() ?? "";

  const isJson = contentType.startsWith("application/json");
  const isFetchHeader = requestedWith === "fetch";

  if (!isJson && !isFetchHeader) {
    return c.json(
      {
        error:
          "Mutating requests require Content-Type: application/json or X-Requested-With: fetch",
        code: "CSRF_HEADER_REQUIRED",
      },
      403,
    );
  }

  await next();
};

/**
 * Authenticates requests via the `hvb_session` HttpOnly cookie, checks active
 * user status in D1, and maintains a 24-hour sliding expiration window.
 */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = parseCookieValue(c.req.header("Cookie"), SESSION_COOKIE_NAME);
  if (!token) {
    return c.json({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
  }

  const tokenHash = await hashSessionToken(token);
  const nowMs = Date.now();
  const active = await findActiveSessionByTokenHash(c.env.DB, tokenHash, nowMs);

  if (!active) {
    c.header("Set-Cookie", buildClearSessionCookieHeader(c.req.url));
    return c.json({ error: "Invalid or expired session", code: "UNAUTHORIZED" }, 401);
  }

  c.set("auth", {
    user: active.user,
    sessionId: active.sessionId,
  });

  const lastSeenMs = Date.parse(active.lastSeenAt);
  if (
    !Number.isFinite(lastSeenMs) ||
    nowMs - lastSeenMs >= SESSION_TOUCH_INTERVAL_MS
  ) {
    const newExpiresAt = new Date(
      nowMs + SESSION_TTL_SECONDS * 1000,
    ).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    await touchSession(c.env.DB, active.sessionId, newExpiresAt, nowIso);
    c.header(
      "Set-Cookie",
      buildSessionCookieHeader(token, c.req.url, SESSION_TTL_SECONDS),
    );
  }

  await next();
};

export function requireRole(
  ...allowedRoles: readonly UserRole[]
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth) {
      return c.json(
        { error: "Authentication required", code: "UNAUTHORIZED" },
        401,
      );
    }
    if (!allowedRoles.includes(auth.user.role)) {
      return c.json(
        { error: "Insufficient permissions for this action", code: "FORBIDDEN" },
        403,
      );
    }
    await next();
  };
}

export function requirePermission(
  permission: Permission,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth) {
      return c.json(
        { error: "Authentication required", code: "UNAUTHORIZED" },
        401,
      );
    }
    if (!hasPermission(auth.user.role, permission)) {
      return c.json(
        { error: "Insufficient permissions for this action", code: "FORBIDDEN" },
        403,
      );
    }
    await next();
  };
}
