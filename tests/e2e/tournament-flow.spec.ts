import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SUPER_EMAIL = "super-e2e@holtboules.test";
const SUPER_PASS = "SuperE2EPassword123!";

const TEAM_ADMIN_EMAIL = "team-e2e@holtboules.test";
const TEAM_ADMIN_USERNAME = "alice.teams";
const TEAM_ADMIN_TEMP_PASS = "TeamTempPass123!";
const TEAM_ADMIN_NEW_PASS = "TeamPersonalPass456!";

const REF1_EMAIL = "ref1-e2e@holtboules.test";
const REF1_USERNAME = "ref.bob";
const REF1_TEMP_PASS = "RefOneTempPass123!";
const REF1_NEW_PASS = "RefOnePersonal456!";

const REF2_EMAIL = "ref2-e2e@holtboules.test";
const REF2_USERNAME = "ref.carol";
const REF2_TEMP_PASS = "RefTwoTempPass123!";

async function signInAdmin(page: Page, identifier: string, password: string) {
  await page.goto("/admin");
  await page.getByLabel("Email or Username").fill(identifier);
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

test.describe("Holt Village Boules — Full E2E Storymap Walkthrough (ST/RE/SA)", () => {
  test("verifies SA-001..006, RE-001..006, ST-001..005, live WebSockets, 409 conflicts, audit log, and backup v2 restore", async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // 1. ST-001: Public Viewer loads website on desktop without login (defaults to Bracket view)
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

    // 2. SA-001: Super Admin logs in with email & password, sees all 3 tabs (Team Admin, Referee, Super Admin)
    const superContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const superPage = await superContext.newPage();
    await signInAdmin(superPage, SUPER_EMAIL, SUPER_PASS);

    await expect(
      superPage.getByRole("button", { name: "Team Admin" }),
    ).toBeVisible();
    await expect(
      superPage.getByRole("button", { name: "Referee" }),
    ).toBeVisible();
    await expect(
      superPage.getByRole("button", { name: "Super Admin" }),
    ).toBeVisible();

    await superPage.getByRole("button", { name: "Super Admin" }).click();

    // SA-002: Create Team Admin + two Referees with unique usernames
    await superPage.getByLabel("New admin username").fill(TEAM_ADMIN_USERNAME);
    await superPage.getByLabel("New admin email").fill(TEAM_ADMIN_EMAIL);
    await superPage.getByLabel("New admin display name").fill("Alice Teams");
    await superPage.getByLabel("New admin role").selectOption("team_admin");
    await superPage
      .getByLabel("Temporary password")
      .fill(TEAM_ADMIN_TEMP_PASS);
    await superPage.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      superPage.getByTestId(`admin-user-row-${TEAM_ADMIN_EMAIL}`),
    ).toContainText(`@${TEAM_ADMIN_USERNAME}`);

    await superPage.getByLabel("New admin username").fill(REF1_USERNAME);
    await superPage.getByLabel("New admin email").fill(REF1_EMAIL);
    await superPage.getByLabel("New admin display name").fill("Bob Referee");
    await superPage.getByLabel("New admin role").selectOption("score_admin");
    await superPage.getByLabel("Temporary password").fill(REF1_TEMP_PASS);
    await superPage.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      superPage.getByTestId(`admin-user-row-${REF1_EMAIL}`),
    ).toContainText(`@${REF1_USERNAME}`);

    await superPage.getByLabel("New admin username").fill(REF2_USERNAME);
    await superPage.getByLabel("New admin email").fill(REF2_EMAIL);
    await superPage.getByLabel("New admin display name").fill("Carol Referee");
    await superPage.getByLabel("New admin role").selectOption("score_admin");
    await superPage.getByLabel("Temporary password").fill(REF2_TEMP_PASS);
    await superPage.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      superPage.getByTestId(`admin-user-row-${REF2_EMAIL}`),
    ).toContainText(`@${REF2_USERNAME}`);

    // SA-003: Super Admin creates Pitch 1 & Pitch 2, and renames Pitch 2 -> Meadow Pitch
    const pitchesSection = superPage.getByTestId("pitches-section");
    await pitchesSection.getByLabel("New pitch name").fill("Pitch 1");
    await pitchesSection.getByRole("button", { name: "Add Pitch" }).click();
    await expect(pitchesSection).toContainText("Pitch 1");

    await pitchesSection.getByLabel("New pitch name").fill("Pitch 2");
    await pitchesSection.getByRole("button", { name: "Add Pitch" }).click();
    await expect(pitchesSection).toContainText("Pitch 2");

    const pitch2Row = pitchesSection.locator("tr", { hasText: "Pitch 2" });
    await pitch2Row.getByRole("button", { name: "Rename" }).click();
    await pitchesSection.getByLabel("Rename Pitch 2").fill("Meadow Pitch");
    await pitchesSection.getByLabel("Save pitch name").click();
    await expect(pitchesSection).toContainText("Meadow Pitch");

    // SA-005: Strict 1-to-1 Referee assignment — assigning Bob to Pitch 1 hides Bob from Meadow Pitch's dropdown!
    const pitch1Select = pitchesSection.getByLabel("Referee for Pitch 1");
    const bobOptionValue = await pitch1Select
      .locator("option", { hasText: "Bob Referee" })
      .getAttribute("value");
    expect(bobOptionValue).toBeTruthy();
    await pitch1Select.selectOption(bobOptionValue!);

    const meadowSelect = pitchesSection.getByLabel("Referee for Meadow Pitch");
    await expect(
      meadowSelect.locator("option", { hasText: "Bob Referee" }),
    ).toHaveCount(0);
    const carolOptionValue = await meadowSelect
      .locator("option", { hasText: "Carol Referee" })
      .getAttribute("value");
    expect(carolOptionValue).toBeTruthy();
    await meadowSelect.selectOption(carolOptionValue!);

    // 3. SA-006: Team Admin logs in by username, sets personal password, sees ONLY Team Admin tab, enters 5 teams + 1 BYE
    const teamContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const teamPage = await teamContext.newPage();
    await signInAdmin(teamPage, TEAM_ADMIN_USERNAME, TEAM_ADMIN_TEMP_PASS);
    await completeForcedPasswordChange(
      teamPage,
      TEAM_ADMIN_TEMP_PASS,
      TEAM_ADMIN_NEW_PASS,
    );

    await expect(
      teamPage.getByRole("button", { name: "Team Admin" }),
    ).toBeVisible();
    await expect(teamPage.getByRole("button", { name: "Referee" })).toHaveCount(
      0,
    );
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

    // Add Team 3 (Slot 3) + BYE #4 -> Green Boules auto-advances to R2-M01!
    await teamPage.getByLabel("Team Name *").fill("Green Boules");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-3")).toContainText(
      "Green Boules",
    );
    await teamPage
      .getByTestId("team-slot-4")
      .getByRole("button", { name: "Mark BYE" })
      .click();
    await expect(teamPage.getByTestId("team-slot-4")).toContainText("BYE #4");

    // Add Teams 4 & 5 into slots 5 & 6 so R1-M03 is ALSO ready (for 1-active-match-per-pitch guard!)
    await teamPage.getByLabel("Team Name *").fill("Oak Strikers");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-5")).toContainText(
      "Oak Strikers",
    );

    await teamPage.getByLabel("Team Name *").fill("River Boules");
    await teamPage.getByRole("button", { name: "Add Team" }).click();
    await expect(teamPage.getByTestId("team-slot-6")).toContainText(
      "River Boules",
    );

    // 4. SA-004: Super Admin assigns Pitch 1 to R1-M01, R1-M03, and R2-M01
    const matchPitchSection = superPage.getByTestId(
      "match-pitch-assignments-section",
    );
    await matchPitchSection
      .getByLabel("Pitch for R1-M01")
      .selectOption({ label: "Pitch 1" });
    await matchPitchSection
      .getByLabel("Pitch for R1-M03")
      .selectOption({ label: "Pitch 1" });

    // Switch to R2 tab to assign Pitch 1 to R2-M01
    await matchPitchSection.getByRole("button", { name: "R32" }).click();
    await matchPitchSection
      .getByLabel("Pitch for R2-M01")
      .selectOption({ label: "Pitch 1" });
    // Return to R1 tab so we can verify R1-M01 locks once Referee starts it
    await matchPitchSection.getByRole("button", { name: "R64" }).click();

    // Verify Public Viewer received teams + Pitch 1 live over WebSockets without refreshing!
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "Holt Flyers",
      { timeout: 10_000 },
    );
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "Pitch 1",
    );
    await expect(publicPage.getByTestId("bracket-node-R2-M01")).toContainText(
      "Green Boules",
    );
    // Privacy invariant: private contact note and referee usernames never appear in public DOM
    await expect(publicPage.locator("body")).not.toContainText(
      "SECRET_CAPTAIN_07700900123",
    );
    await expect(publicPage.locator("body")).not.toContainText(REF1_USERNAME);

    // 5. RE-001..003: Referee Bob logs in by USERNAME, sees @ref.bob, "Referee" role, "Your Assigned Pitch: Pitch 1", and "My Matches"
    const refContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const refPage1 = await refContext.newPage();
    await signInAdmin(refPage1, REF1_USERNAME, REF1_TEMP_PASS);
    await completeForcedPasswordChange(
      refPage1,
      REF1_TEMP_PASS,
      REF1_NEW_PASS,
    );

    await expect(refPage1.locator("header")).toContainText(`@${REF1_USERNAME}`);
    await expect(
      refPage1.getByRole("button", { name: "Referee" }),
    ).toBeVisible();
    await expect(
      refPage1.getByRole("button", { name: "Team Admin" }),
    ).toHaveCount(0);
    await expect(
      refPage1.getByRole("button", { name: "Super Admin" }),
    ).toHaveCount(0);
    await expect(refPage1.getByTestId("referee-pitch-banner")).toContainText(
      "Pitch 1",
    );
    await expect(refPage1.getByTestId("score-match-R1-M01")).toBeVisible();
    await expect(refPage1.getByTestId("score-match-R1-M03")).toBeVisible();

    // 6. RE-004 & SA-004: Referee starts R1-M01 -> Pitch locks on Super Admin; R1-M03 cannot start while R1-M01 is LIVE
    await refPage1
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Start Match" })
      .click();

    const liveDialog = refPage1.getByRole("dialog");
    await expect(liveDialog).toBeVisible();
    await expect(liveDialog).toContainText("LIVE");

    // Verify Public tab immediately sees R1-M01 as ● LIVE!
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "LIVE",
      { timeout: 10_000 },
    );

    // Verify SA-004: Pitch reassignment on R1-M01 is now LOCKED in Super Admin portal!
    await expect(
      superPage.getByTestId("match-pitch-locked-R1-M01"),
    ).toContainText("Pitch 1 (Locked)", { timeout: 10_000 });

    // RE-005: Enter tied live score 6-6 and save live score -> Public tab sees 6-6 LIVE without advancing winner!
    await liveDialog.locator("#score-input-a").fill("6");
    await liveDialog.locator("#score-input-b").fill("6");
    await expect(
      liveDialog.getByRole("button", { name: "End Match & Advance Winner" }),
    ).toBeDisabled();
    await liveDialog.getByRole("button", { name: "Save Live Score" }).click();

    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "6",
      { timeout: 10_000 },
    );
    await expect(
      publicPage.getByTestId("bracket-node-R2-M01"),
    ).not.toContainText("Holt Flyers");

    // Close modal briefly to verify Sticky Active Match Banner and R1-M03 Start Match disabled while R1-M01 is LIVE
    await liveDialog.getByLabel("Close score modal").click();
    await expect(refPage1.getByTestId("active-match-banner")).toContainText(
      "R1-M01",
    );
    await expect(
      refPage1
        .getByTestId("score-match-R1-M03")
        .getByRole("button", { name: "Start Match" }),
    ).toBeDisabled();

    // RE-004: Open Live Controls -> Pause Match -> Public tab shows PAUSED -> Resume Match
    await refPage1
      .getByTestId("active-match-banner")
      .getByRole("button", { name: "Open Live Controls" })
      .click();
    await expect(liveDialog).toBeVisible();
    await liveDialog.getByRole("button", { name: "Pause Match" }).click();
    await expect(liveDialog).toContainText("PAUSED");
    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "PAUSED",
      { timeout: 10_000 },
    );

    await liveDialog.getByRole("button", { name: "Resume Match" }).click();
    await expect(liveDialog).toContainText("LIVE");

    // RE-006: End R1-M01 with 13-7 -> winner advances live to R2-M01!
    await liveDialog.locator("#score-input-a").fill("13");
    await liveDialog.locator("#score-input-b").fill("7");
    await expect(liveDialog.getByTestId("winner-preview")).toContainText(
      "Winner: Holt Flyers → advances to R2-M01",
    );
    await liveDialog
      .getByRole("button", { name: "End Match & Advance Winner" })
      .click();
    await liveDialog
      .getByRole("button", { name: "Confirm End Match" })
      .click();
    await expect(liveDialog).toBeHidden();

    await expect(publicPage.getByTestId("bracket-node-R1-M01")).toContainText(
      "13",
      { timeout: 10_000 },
    );
    await expect(publicPage.getByTestId("bracket-node-R2-M01")).toContainText(
      "Holt Flyers",
    );

    // 7. RE-006 Amend Final Score + 409 Conflict Dialog across two Referee tabs
    const refPage2 = await refContext.newPage();
    await refPage2.goto("/admin");

    await refPage1.getByRole("button", { name: /^Completed/ }).click();
    await refPage2.getByRole("button", { name: /^Completed/ }).click();

    await refPage1
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Amend Final Score / Undo" })
      .click();
    await refPage2
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Amend Final Score / Undo" })
      .click();

    // Tab 1 amends final score from 13-7 -> 13-8
    await refPage1.locator("#score-input-b").fill("8");
    await refPage1
      .getByRole("button", { name: "Save Amended Final Score" })
      .click();
    await expect(refPage1.getByRole("dialog")).toBeHidden();

    // Tab 2 submits stale version -> triggers 409 Conflict Dialog!
    await refPage2.locator("#score-input-b").fill("5");
    await refPage2
      .getByRole("button", { name: "Save Amended Final Score" })
      .click();

    const conflictDialog = refPage2.getByTestId("score-conflict-dialog");
    await expect(conflictDialog).toBeVisible();
    await expect(conflictDialog).toContainText("Current Saved State");
    await expect(conflictDialog).toContainText("8");
    await conflictDialog
      .getByRole("button", { name: "Discard My Entry" })
      .click();
    await expect(conflictDialog).toBeHidden();

    // 8. Referee starts & ends R2-M01 (13-10 -> Holt Flyers to R3-M01), checks downstream undo block, then undoes R2-M01
    await refPage1.getByRole("button", { name: /^Active & Ready/ }).click();
    await refPage1
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Start Match" })
      .click();

    const r2Dialog = refPage1.getByRole("dialog");
    await expect(r2Dialog).toBeVisible();
    await r2Dialog.locator("#score-input-a").fill("13");
    await r2Dialog.locator("#score-input-b").fill("10");
    await r2Dialog
      .getByRole("button", { name: "End Match & Advance Winner" })
      .click();
    await r2Dialog.getByRole("button", { name: "Confirm End Match" }).click();
    await expect(r2Dialog).toBeHidden();

    await expect(publicPage.getByTestId("bracket-node-R3-M01")).toContainText(
      "Holt Flyers",
      { timeout: 10_000 },
    );

    // Trying to undo R1-M01 while R2-M01 is completed is blocked cleanly
    await refPage1.getByRole("button", { name: /^Completed/ }).click();
    await refPage1
      .getByTestId("score-match-R1-M01")
      .getByRole("button", { name: "Amend Final Score / Undo" })
      .click();
    const undoBlockedDialog = refPage1.getByRole("dialog");
    await undoBlockedDialog
      .getByRole("button", { name: "Undo Score", exact: true })
      .click();
    await undoBlockedDialog
      .getByRole("button", { name: "Confirm Clear Score" })
      .click();
    await expect(undoBlockedDialog.getByRole("alert")).toContainText(
      "Match R2-M01 has already started or been scored",
    );
    await undoBlockedDialog.getByLabel("Close score modal").click();

    // Undoing R2-M01 succeeds cleanly -> R2-M01 returns to Ready!
    await refPage1
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Amend Final Score / Undo" })
      .click();
    const undoR2Dialog = refPage1.getByRole("dialog");
    await undoR2Dialog
      .getByRole("button", { name: "Undo Score", exact: true })
      .click();
    await undoR2Dialog
      .getByRole("button", { name: "Confirm Clear Score" })
      .click();
    await expect(undoR2Dialog).toBeHidden();

    // 9. ST-002..005 on Public Desktop Bracket View: empty-state search, Next Match + Pitch, and full projected route to Final!
    const bracketSearch = publicPage.getByLabel(
      "Highlight team path in bracket",
    );
    await bracketSearch.fill("NoSuchTeamXYZ");
    await expect(
      publicPage.getByTestId("bracket-search-dropdown"),
    ).toContainText('No team matches "NoSuchTeamXYZ"');

    await bracketSearch.fill("Holt Flyers");
    await publicPage
      .getByTestId("bracket-search-dropdown")
      .getByRole("button", { name: /Holt Flyers/ })
      .click();

    // ST-004 & ST-005: Highlighted Next Match card shows R2-M01 and Pitch 1
    const bracketNextCard = publicPage.getByTestId("bracket-next-match-card");
    await expect(bracketNextCard).toContainText("Holt Flyers");
    await expect(bracketNextCard).toContainText("R2-M01");
    await expect(bracketNextCard).toContainText("Pitch 1");

    // ST-003: Played matches (R1-M01, R2-M01) + projected matches all the way to Final (R3-M01..R6-M01) are highlighted!
    await expect(
      publicPage.getByTestId("bracket-node-R1-M01"),
    ).toHaveAttribute("data-route-state", "played");
    await expect(
      publicPage.getByTestId("bracket-node-R2-M01"),
    ).toHaveAttribute("data-route-state", "played");
    for (const projectedId of ["R3-M01", "R4-M01", "R5-M01", "R6-M01"]) {
      await expect(
        publicPage.getByTestId(`bracket-node-${projectedId}`),
      ).toHaveAttribute("data-route-state", "projected");
    }

    // 10. Super Admin verifies Audit Log and tests Backup v2 Export -> Mutate -> Double-Confirmed Restore
    await superPage
      .getByLabel("Filter audit log by action")
      .selectOption("SCORE_UNDO");
    await expect(superPage.locator("body")).toContainText("match:R2-M01");

    const downloadPromise = superPage.waitForEvent("download");
    await superPage
      .getByRole("button", { name: "Download JSON Backup" })
      .click();
    const download = await downloadPromise;
    const backupPath = await download.path();
    expect(backupPath).not.toBeNull();
    const backupContents = JSON.parse(fs.readFileSync(backupPath!, "utf8")) as {
      version: number;
      revision: number;
      pitches: unknown[];
      teams: unknown[];
      matches: unknown[];
    };
    expect(backupContents.version).toBe(2);
    expect(backupContents.pitches).toHaveLength(2);
    expect(backupContents.matches).toHaveLength(63);

    // Mutate tournament name, then restore Backup v2 to confirm state rolls back cleanly
    await superPage
      .getByLabel("Tournament display name")
      .fill("Temporary Renamed Title");
    await superPage.getByRole("button", { name: "Save Name" }).click();
    await expect(publicPage.locator("h1")).toContainText(
      "Temporary Renamed Title",
      { timeout: 10_000 },
    );

    await superPage.locator('input[type="file"]').setInputFiles(backupPath!);
    const restoreModal = superPage.getByTestId("restore-backup-modal");
    await expect(restoreModal).toBeVisible();
    await expect(restoreModal).toContainText("2 pitches");
    await restoreModal.locator('input[type="checkbox"]').check();
    await restoreModal
      .getByPlaceholder('Type "RESTORE" to confirm')
      .fill("RESTORE");
    await restoreModal
      .getByRole("button", { name: "Restore Backup Now" })
      .click();
    await expect(restoreModal).toBeHidden();

    await expect(publicPage.locator("h1")).toContainText(
      "Holt Village Boules Tournament 2026",
      { timeout: 10_000 },
    );

    await Promise.all([
      publicContext.close(),
      superContext.close(),
      teamContext.close(),
      refContext.close(),
    ]);
  });

  test("renders cleanly at mobile 375x812 with zero overflow, ST-002..005 Next Match + Pitch search, and touch-friendly Referee controls", async ({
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

    // ST-002: Explicit empty-state message when searching unknown team
    const searchInput = page.getByLabel("Find a team or player name");
    await searchInput.fill("UnknownBoules999");
    await expect(page.locator("main")).toContainText(
      'No team or player matches "UnknownBoules999"',
    );

    // ST-002, ST-004, ST-005: Instant Team Search shows Next Match card with R2-M01 and Pitch 1
    await searchInput.fill("Holt Flyers");
    await expect(page.locator('[data-testid^="next-match-card-"]')).toContainText(
      "R2-M01",
    );
    await expect(page.locator('[data-testid^="next-match-card-"]')).toContainText(
      "Pitch 1",
    );
    await expect(page.getByTestId("match-card-R1-M01")).toContainText("Pitch 1");
    await expect(page.getByTestId("match-card-R2-M01")).toContainText("Pitch 1");

    // RE-001..005 on mobile 375x812: Referee signs in by username, starts R2-M01, sees touch-friendly numeric controls with zero overflow
    await signInAdmin(page, REF1_USERNAME, REF1_NEW_PASS);
    await expect(page.getByTestId("referee-pitch-banner")).toContainText(
      "Pitch 1",
    );
    await expect(page.getByTestId("score-match-R2-M01")).toBeVisible();
    await page
      .getByTestId("score-match-R2-M01")
      .getByRole("button", { name: "Start Match" })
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
