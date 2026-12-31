import { describe, expect, it } from "vitest";
import {
  DEFAULT_PBKDF2_ITERATIONS,
  PBKDF2_ALGORITHM_LABEL,
  constantTimeEqualBytes,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "../../src/worker/auth/crypto";
import {
  deriveUsernameFromEmail,
  generateSeedSql,
} from "../../scripts/seed-admin";

const TEST_PEPPER = "unit-test-pepper-secret-value";

describe("Web Crypto password hashing & session tokens", () => {
  it("hashes passwords with pbkdf2_sha256, 50,000 iterations, and unique salts", async () => {
    const hash1 = await hashPassword("VillageBoules2026!", TEST_PEPPER);
    const hash2 = await hashPassword("VillageBoules2026!", TEST_PEPPER);

    expect(hash1).not.toBe(hash2);

    const parts = hash1.split("$");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe(PBKDF2_ALGORITHM_LABEL);
    expect(Number(parts[1])).toBe(DEFAULT_PBKDF2_ITERATIONS);
    expect(parts[2].length).toBeGreaterThan(0);
    expect(parts[3].length).toBeGreaterThan(0);

    expect(await verifyPassword("VillageBoules2026!", hash1, TEST_PEPPER)).toBe(
      true,
    );
    expect(await verifyPassword("VillageBoules2026!", hash2, TEST_PEPPER)).toBe(
      true,
    );
  });

  it("rejects wrong passwords, wrong peppers, and malformed or tampered hashes", async () => {
    const stored = await hashPassword("CorrectHorseBattery!", TEST_PEPPER);

    expect(await verifyPassword("WrongPassword123!", stored, TEST_PEPPER)).toBe(
      false,
    );
    expect(
      await verifyPassword("CorrectHorseBattery!", stored, "different-pepper"),
    ).toBe(false);

    // Malformed strings
    expect(await verifyPassword("CorrectHorseBattery!", "", TEST_PEPPER)).toBe(
      false,
    );
    expect(
      await verifyPassword("CorrectHorseBattery!", "bcrypt$10$abc$def", TEST_PEPPER),
    ).toBe(false);
    expect(
      await verifyPassword(
        "CorrectHorseBattery!",
        "pbkdf2_sha256$999999$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        TEST_PEPPER,
      ),
    ).toBe(false);
    expect(
      await verifyPassword(
        "CorrectHorseBattery!",
        "pbkdf2_sha256$50000$not-valid-base64!@#$" + "A".repeat(44),
        TEST_PEPPER,
      ),
    ).toBe(false);

    // Tampered hash byte
    const parts = stored.split("$");
    const lastChar = parts[3].endsWith("A") ? "B" : "A";
    const tampered = `${parts[0]}$${parts[1]}$${parts[2]}$${parts[3].slice(0, -1)}${lastChar}`;
    expect(
      await verifyPassword("CorrectHorseBattery!", tampered, TEST_PEPPER),
    ).toBe(false);
  });

  it("supports stored iteration count tuning and rejects unsafe bounds or empty pepper", async () => {
    const customHash = await hashPassword("TunedPassword2026!", TEST_PEPPER, 25_000);
    expect(customHash.startsWith("pbkdf2_sha256$25000$")).toBe(true);
    expect(
      await verifyPassword("TunedPassword2026!", customHash, TEST_PEPPER),
    ).toBe(true);

    await expect(hashPassword("Password123!", "")).rejects.toThrow();
    await expect(hashPassword("Password123!", TEST_PEPPER, 100)).rejects.toThrow(
      RangeError,
    );
    await expect(
      hashPassword("Password123!", TEST_PEPPER, 200_000),
    ).rejects.toThrow(RangeError);
  });

  it("generates unique base64url session tokens and deterministic SHA-256 hex hashes", async () => {
    const token1 = generateSessionToken();
    const token2 = generateSessionToken();

    expect(token1).not.toBe(token2);
    expect(token1).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const hash1a = await hashSessionToken(token1);
    const hash1b = await hashSessionToken(token1);
    const hash2 = await hashSessionToken(token2);

    expect(hash1a).toBe(hash1b);
    expect(hash1a).not.toBe(hash2);
    expect(hash1a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("compares byte buffers in constant time across equal, unequal, and differing lengths", async () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 4]);
    const c = new Uint8Array([1, 2, 3, 5]);
    const d = new Uint8Array([1, 2, 3]);

    expect(await constantTimeEqualBytes(a, b)).toBe(true);
    expect(await constantTimeEqualBytes(a, c)).toBe(false);
    expect(await constantTimeEqualBytes(a, d)).toBe(false);
  });
});

describe("Bootstrap seed SQL generator (scripts/seed-admin.ts)", () => {
  it("derives valid lowercase usernames from emails across edge cases", () => {
    expect(deriveUsernameFromEmail("Super@HoltBoules.org")).toBe("super");
    expect(deriveUsernameFromEmail("alice+admin@holtboules.org")).toBe(
      "alice-admin",
    );
    expect(deriveUsernameFromEmail("ab@holtboules.org")).toBe("ab-admin");
    expect(
      deriveUsernameFromEmail(
        "very.long.local.part.exceeding.thirty.two.chars@holtboules.org",
      ).length,
    ).toBeLessThanOrEqual(32);
  });

  it("generates tournament, 63 parent-first match inserts, and escaped super_admin insert with username", async () => {
    const passwordHash = await hashPassword("BootstrapPass123!", TEST_PEPPER);
    const sql = generateSeedSql({
      tournamentId: "holt-2026",
      tournamentName: "Holt's Village Boules 2026",
      adminId: "00000000-0000-4000-8000-000000000001",
      adminEmail: "Super@HoltBoules.org",
      adminDisplayName: "Pat O'Brien",
      passwordHash,
      nowIso: "2026-07-01T08:00:00.000Z",
    });

    expect(sql).toContain("'Holt''s Village Boules 2026'");
    expect(sql).toContain("'Pat O''Brien'");
    expect(sql).toContain("'super@holtboules.org'");
    expect(sql).toContain("'super'");
    expect(sql).toContain(
      "INSERT OR IGNORE INTO users (id, email, username, display_name",
    );

    const customUsernameSql = generateSeedSql({
      tournamentId: "holt-2026",
      tournamentName: "Holt Village Boules 2026",
      adminId: "00000000-0000-4000-8000-000000000001",
      adminEmail: "Super@HoltBoules.org",
      adminUsername: "Holt_Boss.1",
      adminDisplayName: "Pat O'Brien",
      passwordHash,
      nowIso: "2026-07-01T08:00:00.000Z",
    });
    expect(customUsernameSql).toContain("'holt_boss.1'");

    expect(() =>
      generateSeedSql({
        tournamentId: "holt-2026",
        tournamentName: "Holt Village Boules 2026",
        adminId: "00000000-0000-4000-8000-000000000001",
        adminEmail: "Super@HoltBoules.org",
        adminUsername: "bad user!",
        adminDisplayName: "Pat O'Brien",
        passwordHash,
      }),
    ).toThrow(/Invalid adminUsername/);

    const matchInsertLines = sql
      .split("\n")
      .filter((line) => line.startsWith("INSERT OR IGNORE INTO matches"));
    expect(matchInsertLines).toHaveLength(63);

    // Parent-first order guarantees foreign key safety (R6-M01 inserted before R5, ..., before R1-M01)
    expect(matchInsertLines[0]).toContain("'R6-M01'");
    expect(matchInsertLines[1]).toContain("'R5-M01'");
    expect(matchInsertLines[62]).toContain("'R1-M32'");
  });
});
