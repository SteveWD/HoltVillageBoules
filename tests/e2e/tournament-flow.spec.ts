import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SUPER_EMAIL = "super-e2e@holtboules.test";
const SUPER_PASS = "SuperE2EPassword123!";

const TEAM_ADMIN_EMAIL = "team-e2e@holtboules.test";
const TEAM_ADMIN_TEMP_PASS = "TeamTempPass123!";
const TEAM_ADMIN_NEW_PASS = "TeamPersonalPass456!";

const SCORE_ADMIN_EMAIL = "score-e2e@holtboules.test";
const SCORE_ADMIN_TEMP_PASS = "ScoreTempPass123!";
const SCORE_ADMIN_NEW_PASS = "ScorePersonalPass456!";

async function signInAdmin(page: Page, email: string, password: string) {
  await page.goto("/admin");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

async function completeForcedPasswordChange(
  page: Page,
  currentPass: string,
  newPass: string,
) {
  const dialog = page.getByRole("dialog", { name: "Change Password" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Current Password").fill(currentPass);
  await dialog.getByLabel("New Password (min 10 chars)").fill(newPass);
  await dialog.getByLabel("Confirm New Password").fill(newPass);
  await dialog.getByRole("button", { name: "Update Password" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("Holt Village Boules — Full E2E Tournament Walkthrough", () => {
  test("executes multi-role admin workflow, live multi-tab WebSockets, concurrency conflict, audit log, and backup restore", async ({
    browser,
  }) => {
    // 1. Open Public Viewer tab #1 on desktop viewport (defaults to Bracket view)
    const publicContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const publicPage = await publicContext.newPage();
    await publicPage.goto("/");
    await expect(publicPage.getByTestId("connection-status")).toContainText(
      "Live",
      { timeout: 10_000 },
    );
    await expect(publicPage.getByTestId("bracket-canvas")).toBeVisible();

    // 2. Super Admin logs in, verifies all 3 role tabs, and creates Team Admin + Score Admin
    const superContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const superPage = await superContext.newPage();
    await signInAdmin(superPage, SUPER_EMAIL, SUPER_PASS);

    await expect(
      superPage.getByRole("button", { name: "Team Admin" }),
    ).toBeVisible();
    await expect(
      superPage.getByRole("button", { name: "Score Admin" }),
    ).toBeVisible();
    await expect(
      superPage.getByRole("button", { name: "Super Admin" }),
    ).toBeVisible();

    await superPage.getByRole("button", { name: "Super Admin" }).click();

    // Create Team Admin
    await superPage.getByLabel("New admin email").fill(TEAM_ADMIN_EMAIL);
    await superPage.getByLabel("New admin display name").fill("Alice Teams");
    await superPage.getByLabel("New admin role").selectOption("team_admin");
    await superPage
      .getByLabel("Temporary password")
      .fill(TEAM_ADMIN_TEMP_PASS);
    await superPage.getByRole("button", { name: "Add Admin" }).click();
    await expect(
      superPage.getByTestId(`admin-user-row-${TEAM_ADMIN_EMAIL}`),
    ).toBeVisible();

    // Create Score Admin
    await superPage.getByLabel("New admin email").fill(SCORE_ADMIN_EMAIL);
    await superPage.getByLabel("New admin display name").fill("Bob Scores");
    await superPage.getByLabel("New admin role").selectOption("score_admin");
    await superPage
      .getByLabel("Temporary password")
      .fill(SCORE_ADMIN_TEMP_PASS);
    await superPage.getByRole("button", { name: "Add Admin" }).click();
    await expect(
      superPage.getByTestId(`admin-user-row-${SCORE_ADMIN_EMAIL}`),
    ).toBeVisible();

    // 3. Team Admin logs in, sets personal password, sees ONLY Team Admin tab, enters 3 teams + 1 BYE
    const teamContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const teamPage = await teamContext.newPage();
    await signInAdmin(teamPage, TEAM_ADMIN_EMAIL, TEAM_ADMIN_TEMP_PASS);
    await completeForcedPasswordChange(
      teamPage,
      TEAM_ADMIN_TEMP_PASS,
      TEAM_ADMIN_NEW_PASS,
    );

    // Strict role-scoped navigation check
    await expect(
      teamPage.getByRole("button", { name: "Team Admin" }),
    ).toBeVisible();
    await expect(
      teamPage.getByRole("button", { name: "Score Admin" }),
    ).toHaveCount(0);
    await expect(
      teamPage.getByRole("button", { name: "Super Admin" }),
    ).toHaveCount(0);

    // Add Team 1 (Slot 1) with private contact note
    await teamPage.getByLabel("Team Name *").fill("Holt Flyers");
    await teamPage.getByLabel("Players (public)").fill("Alice & Sam");
    await teamPage
      .getByLabel("Contact Note (admin-only)")
      .fill("SECRET_CAPTAIN_07700900123");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-1")).toContainText(
      "Holt Flyers",
    );

    // Add Team 2 (Slot 2)
    await teamPage.getByLabel("Team Name *").fill("Village Rollers");
    await teamPage.getByLabel("Players (public)").fill("Ben & Jo");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-2")).toContainText(
      "Village Rollers",
    );

    // Add Team 3 (Slot 3)
    await teamPage.getByLabel("Team Name *").fill("Green Boules");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-3")).toContainText(
      "Green Boules",
    );

    // Mark Slot 4 as BYE -> Green Boules auto-advances to R2-M01!
    await teamPage
      .getByTestId("team-slot-4")
      .getByRole("button", { name: "Mark BYE" })
      .click();
    await expect(teamPage.getByTestId("team-slot-4")).toContainText("BYE #4");

    // 4. Verify Public Viewer tab #1 received ALL updates LIVE over WebSocket WITHOUT refreshing!
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "Holt Flyers",
      { timeout: 10_000 },
    );
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "Village Rollers",
    );
    await expect(publicPage.getByTestId("bracket-node-R2-M01")).toContainText(
      "Green Boules",
    );
    // Privacy invariant: admin-only contactNote MUST NOT appear in public DOM
    await expect(publicPage.locator("body")).not.toContainText(
      "SECRET_CAPTAIN_07700900123",
    );

    // 5. Score Admin logs in, sets personal password, sees ONLY Score Admin tab
    const scoreContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const scorePage1 = await scoreContext.newPage();
    await signInAdmin(scorePage1, SCORE_ADMIN_EMAIL, SCORE_ADMIN_TEMP_PASS);
    await completeForcedPasswordChange(
      scorePage1,
      SCORE_ADMIN_TEMP_PASS,
      SCORE_ADMIN_NEW_PASS,
    );

    await expect(
      scorePage1.getByRole("button", { name: "Score Admin" }),
    ).toBeVisible();
    await expect(
      scorePage1.getByRole("button", { name: "Team Admin" }),
    ).toHaveCount(0);
    await expect(
      scorePage1.getByRole("button", { name: "Super Admin" }),
    ).toHaveCount(0);

    // Open a SECOND Score Admin tab on the SAME match R1-M01 to test the 409 Conflict Dialog!
    const scorePage2 = await scoreContext.newPage();
    await scorePage2.goto("/admin");
    await expect(scorePage2.getByTestId("score-match-R1-M01")).toBeVisible();

    // Both tabs open R1-M01 at the exact same version
    await scorePage1
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Enter Score" })
      .click();
    await scorePage2
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Enter Score" })
      .click();

    // Tab 1 enters 13-7 -> verifies live winner preview -> saves!
    await scorePage1.locator("#score-input-a").fill("13");
    await scorePage1.locator("#score-input-b").fill("7");
    await expect(scorePage1.getByTestId("winner-preview")).toContainText(
      "Winner: Holt Flyers → advances to R2-M01",
    );
    await scorePage1
      .getByRole("button", { name: "Confirm & Save Score" })
      .click();
    await expect(scorePage1.getByRole("dialog")).toBeHidden();

    // Public Viewer tab #1 immediately sees 13-7 and Holt Flyers in R2-M01 without refreshing!
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "13",
      { timeout: 10_000 },
    );
    await expect(publicPage.getByTestId("bracket-node-R2-M01")).toContainText(
      "Holt Flyers",
    );

    // Tab 2 (still holding stale version!) submits 9-13 -> triggers 409 Conflict Resolution Dialog!
    await scorePage2.locator("#score-input-a").fill("9");
    await scorePage2.locator("#score-input-b").fill("13");
    await scorePage2
      .getByRole("button", { name: "Confirm & Save Score" })
      .click();

    const conflictDialog = scorePage2.getByTestId("score-conflict-dialog");
    await expect(conflictDialog).toBeVisible();
    await expect(conflictDialog).toContainText("Current Saved Score");
    await expect(conflictDialog).toContainText("13");
    await conflictDialog
      .getByRole("button", { name: "Discard My Entry" })
      .click();
    await expect(conflictDialog).toBeHidden();

    // 6. Score Admin scores R2-M01 (Holt Flyers vs Green Boules -> 13-10), then checks downstream block & safe undo
    await scorePage1
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Enter Score" })
      .click();
    await scorePage1.locator("#score-input-a").fill("13");
    await scorePage1.locator("#score-input-b").fill("10");
    await scorePage1
      .getByRole("button", { name: "Confirm & Save Score" })
      .click();
    await expect(scorePage1.getByRole("dialog")).toBeHidden();

    // Public Viewer tab #1 sees Holt Flyers advance to R3-M01 live!
    await expect(publicPage.getByTestId("bracket-node-R3-M01")).toContainText(
      "Holt Flyers",
      { timeout: 10_000 },
    );

    // Score Admin tries to undo R1-M01 while R2-M01 is scored -> blocked cleanly by DOWNSTREAM_MATCH_SCORED!
    await scorePage1.getByRole("button", { name: /^Completed/ }).click();
    await scorePage1
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Edit / Undo Score" })
      .click();
    const scoreDialog1 = scorePage1.getByRole("dialog");
    await scoreDialog1
      .getByRole("button", { name: "Undo Score", exact: true })
      .click();
    await scoreDialog1
      .getByRole("button", { name: "Confirm Clear Score" })
      .click();
    await expect(scoreDialog1.getByRole("alert")).toContainText(
      "Match R2-M01 has already been scored",
    );
    await scoreDialog1.getByLabel("Close score modal").click();

    // Undoing R2-M01 (whose downstream R3-M01 is unscored) succeeds cleanly!
    await scorePage1
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Edit / Undo Score" })
      .click();
    const scoreDialog2 = scorePage1.getByRole("dialog");
    await scoreDialog2
      .getByRole("button", { name: "Undo Score", exact: true })
      .click();
    await scoreDialog2
      .getByRole("button", { name: "Confirm Clear Score" })
      .click();
    await expect(scoreDialog2).toBeHidden();

    // 7. Super Admin verifies Audit Log and tests JSON Backup Export -> Mutate -> Double-Confirmed Restore
    await superPage
      .getByLabel("Filter audit log by action")
      .selectOption("SCORE_UNDO");
    await expect(superPage.locator("body")).toContainText("match:R2-M01");

    // Download JSON Backup
    const downloadPromise = superPage.waitForEvent("download");
    await superPage
      .getByRole("button", { name: "Download JSON Backup" })
      .click();
    const download = await downloadPromise;
    const backupPath = await download.path();
    expect(backupPath).not.toBeNull();
    const backupContents = JSON.parse(fs.readFileSync(backupPath!, "utf8")) as {
      revision: number;
      teams: unknown[];
      matches: unknown[];
    };
    expect(backupContents.matches).toHaveLength(63);

    // Mutate tournament name, then restore backup to confirm state rolls back cleanly
    await superPage
      .getByLabel("Tournament display name")
      .fill("Temporary Renamed Title");
    await superPage.getByRole("button", { name: "Save Name" }).click();
    await expect(publicPage.locator("h1")).toContainText(
      "Temporary Renamed Title",
      { timeout: 10_000 },
    );

    // Upload backup file -> double-confirmation modal -> restore
    await superPage
      .locator('input[type="file"]')
      .setInputFiles(backupPath!);
    const restoreModal = superPage.getByTestId("restore-backup-modal");
    await expect(restoreModal).toBeVisible();
    await restoreModal.locator('input[type="checkbox"]').check();
    await restoreModal
      .getByPlaceholder('Type "RESTORE" to confirm')
      .fill("RESTORE");
    await restoreModal
      .getByRole("button", { name: "Restore Backup Now" })
      .click();
    await expect(restoreModal).toBeHidden();

    // Public tab #1 automatically restores original title over WebSocket!
    await expect(publicPage.locator("h1")).toContainText(
      "Holt Village Boules Tournament 2026",
      { timeout: 10_000 },
    );

    await Promise.all([
      publicContext.close(),
      superContext.close(),
      teamContext.close(),
      scoreContext.close(),
    ]);
  });

  test("renders cleanly at mobile 375x812 with zero horizontal overflow, working team search, and touch-friendly scoring", async ({
    browser,
  }) => {
    const mobileContext = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const page = await mobileContext.newPage();

    await page.goto("/");
    await expect(page.getByTestId("connection-status")).toContainText("Live", {
      timeout: 10_000,
    });

    // Defaults to Round View on mobile (< 1024px)
    await expect(
      page.getByRole("tab", { name: "Rounds", selected: true }),
    ).toBeVisible();

    // Zero horizontal page overflow at 375px width
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);

    // Instant Team Search finds Holt Flyers and shows its matches
    await page
      .getByLabel("Find a team or player name")
      .fill("Holt Flyers");
    await expect(page.getByTestId("match-card-R1-M01")).toBeVisible();
    await expect(page.getByTestId("match-card-R2-M01")).toBeVisible();

    // Touch-friendly score entry modal at 375x812
    await signInAdmin(page, SCORE_ADMIN_EMAIL, SCORE_ADMIN_NEW_PASS);
    await expect(page.getByTestId("score-match-R2-M01")).toBeVisible();
    await page
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Enter Score" })
      .click();

    await expect(page.locator("#score-input-a")).toHaveAttribute(
      "inputmode",
      "numeric",
    );
    const modalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(modalOverflow).toBe(false);

    await mobileContext.close();
  });
});
