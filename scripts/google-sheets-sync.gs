/**
 * Holt Village Boules Tournament — Live Google Sheets Mirror (Free Tier)
 *
 * Setup:
 * 1. Create a Google Sheet and open Extensions -> Apps Script.
 * 2. Paste this file into Code.gs and save.
 * 3. Run `setupTabs()` once to create the Status, Teams, Matches, and Continue_Offline tabs.
 * 4. In Project Settings -> Script Properties, set:
 *      - CLOUDFLARE_BASE_URL  (e.g., https://holt-village-boules.<subdomain>.workers.dev)
 *      - SHEETS_SYNC_SECRET   (matching Wrangler secret SHEETS_SYNC_SECRET)
 * 5. Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Copy the Web App URL into Wrangler secret `SHEETS_WEBHOOK_URL`.
 * 6. On tournament morning, run `installOneMinuteTrigger()` for the 1-minute safety-net pull.
 *    After the event ends, run `removeTriggers()`.
 *
 * Emergency Total-Outage Switchover:
 *   Set cell `Status!B5` to `TRUE` to freeze sync immediately and continue typing scores
 *   directly into the `Continue_Offline` tab.
 */

var PROP_BASE_URL = "CLOUDFLARE_BASE_URL";
var PROP_SECRET = "SHEETS_SYNC_SECRET";
var PROP_LAST_REV = "HVB_LAST_REVISION";
var PROP_LAST_SYNCED_AT = "HVB_LAST_SYNCED_AT";

var ROUND_NAMES = {
  1: "Round of 64",
  2: "Round of 32",
  3: "Round of 16",
  4: "Quarter-Finals",
  5: "Semi-Finals",
  6: "Final",
};

/**
 * Creates/initializes the 4 required tabs (`Status`, `Teams`, `Matches`, `Continue_Offline`).
 */
function setupTabs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var statusSheet = getOrCreateSheet_(ss, "Status");
  if (statusSheet.getRange("A1").getValue() === "") {
    statusSheet.getRange("A1:B6").setValues([
      ["Field", "Value"],
      ["Sync State", "INITIALIZED — Waiting for first sync"],
      ["Last Revision", 0],
      ["Last Synced At", ""],
      ["Pause Sync (Take Over Locally)", false],
      ["Last Checked At", ""],
    ]);
    statusSheet.getRange("B5").insertCheckboxes();
    statusSheet.setFrozenRows(1);
    statusSheet.autoResizeColumns(1, 2);
  }

  var teamsSheet = getOrCreateSheet_(ss, "Teams");
  if (teamsSheet.getRange("A1").getValue() === "") {
    teamsSheet
      .getRange("A1:D1")
      .setValues([["Slot", "Team Name", "Players", "BYE"]]);
    teamsSheet.setFrozenRows(1);
  }

  var matchesSheet = getOrCreateSheet_(ss, "Matches");
  if (
    matchesSheet.getRange("A1").getValue() === "" ||
    matchesSheet.getRange("D1").getValue() !== "Pitch"
  ) {
    matchesSheet.clearContents();
    matchesSheet
      .getRange("A1:L1")
      .setValues([
        [
          "Match #",
          "Round",
          "Match ID",
          "Pitch",
          "Team A",
          "Score A",
          "Score B",
          "Team B",
          "Winner",
          "Status",
          "Feeds Into",
          "Updated At",
        ],
      ]);
    matchesSheet.setFrozenRows(1);
  }

  var offlineSheet = getOrCreateSheet_(ss, "Continue_Offline");
  if (
    offlineSheet.getRange("A1").getValue() === "" ||
    offlineSheet.getRange("D1").getValue() !== "Pitch"
  ) {
    offlineSheet.clearContents();
    initializeContinueOfflineTab_(offlineSheet);
  }
}

/**
 * Installs the 1-minute safety-net pull trigger (`syncFromCloudflare`).
 * Free @gmail.com safe: ~600 lightweight ETag/304 checks/day (~10 min/day runtime).
 */
function installOneMinuteTrigger() {
  removeTriggers();
  ScriptApp.newTrigger("syncFromCloudflare").timeBased().everyMinutes(1).create();
}

/**
 * Removes all triggers for `syncFromCloudflare`. Run after the tournament ends.
 */
function removeTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "syncFromCloudflare") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}

/**
 * Instant Webhook Receiver (POST from Cloudflare Worker `ctx.waitUntil`).
 * Secret is validated from JSON body because Apps Script does not expose custom HTTP headers.
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOutput_({ ok: false, error: "Empty request body" });
    }

    var payload = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var expectedSecret = props.getProperty(PROP_SECRET) || "";

    if (!expectedSecret || !constantTimeEquals_(String(payload.secret || ""), expectedSecret)) {
      return jsonOutput_({ ok: false, error: "Unauthorized" });
    }

    if (isSyncPaused_()) {
      return jsonOutput_({ ok: true, paused: true });
    }

    if (!payload.snapshot || typeof payload.revision !== "number") {
      return jsonOutput_({ ok: false, error: "Invalid snapshot payload" });
    }

    var result = applySnapshotWithLock_(payload.snapshot, "WEBHOOK");
    return jsonOutput_(result);
  } catch (err) {
    return jsonOutput_({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * 1-Minute Safety-Net Pull using `If-None-Match: "rev-<lastRev>"`.
 * Never clears data on network/HTTP errors — retains last synced rows and updates `Status!B2`.
 */
function syncFromCloudflare() {
  if (isSyncPaused_()) {
    return;
  }

  var props = PropertiesService.getScriptProperties();
  var baseUrl = (props.getProperty(PROP_BASE_URL) || "").replace(/\/+$/, "");
  if (!baseUrl) {
    markOffline_("CLOUDFLARE_BASE_URL is not configured");
    return;
  }

  var lastRev = Number(props.getProperty(PROP_LAST_REV) || "0");
  var headers = {};
  if (lastRev > 0) {
    headers["If-None-Match"] = '"rev-' + lastRev + '"';
  }

  try {
    var response = UrlFetchApp.fetch(baseUrl + "/api/public/tournament", {
      method: "get",
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: true,
    });

    var code = response.getResponseCode();
    var nowTime = formatClockTime_(new Date());

    if (code === 304) {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var statusSheet = getOrCreateSheet_(ss, "Status");
      statusSheet
        .getRange("B2")
        .setValue("LIVE — Rev " + lastRev + " (Checked " + nowTime + ")");
      statusSheet.getRange("B6").setValue(new Date().toISOString());
      return;
    }

    if (code !== 200) {
      markOffline_("HTTP " + code);
      return;
    }

    var snapshot = JSON.parse(response.getContentText());
    applySnapshotWithLock_(snapshot, "PULL");
  } catch (err) {
    markOffline_(err && err.message ? err.message : String(err));
  }
}

function applySnapshotWithLock_(snapshot, sourceLabel) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, error: "Could not acquire script lock" };
  }

  try {
    if (isSyncPaused_()) {
      return { ok: true, paused: true };
    }

    var props = PropertiesService.getScriptProperties();
    var lastRev = Number(props.getProperty(PROP_LAST_REV) || "0");
    var incomingRev = Number(snapshot.revision || 0);

    // Strict monotonic revision guard: never regress on out-of-order webhook/pull
    if (incomingRev <= lastRev) {
      return { ok: true, skipped: true, revision: lastRev };
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    setupTabs();

    var teamsById = {};
    var teamsBySlot = {};
    var teams = snapshot.teams || [];
    for (var i = 0; i < teams.length; i++) {
      teamsById[teams[i].id] = teams[i];
      teamsBySlot[teams[i].slotNumber] = teams[i];
    }

    var pitchNameById = {};
    var pitches = snapshot.pitches || [];
    for (var p = 0; p < pitches.length; p++) {
      pitchNameById[pitches[p].id] = pitches[p].name;
    }

    // 1. Write Teams tab (64 Round 1 slots)
    var teamRows = [];
    for (var slot = 1; slot <= 64; slot++) {
      var t = teamsBySlot[slot];
      teamRows.push([
        slot,
        t ? sanitizeSheetCell_(t.name) : "",
        t && t.players ? sanitizeSheetCell_(t.players) : "",
        t ? (t.isBye ? "TRUE" : "FALSE") : "",
      ]);
    }
    var teamsSheet = getOrCreateSheet_(ss, "Teams");
    teamsSheet.getRange(2, 1, 64, 4).setValues(teamRows);

    // 2. Write Matches tab (63 knockout matches)
    var matches = (snapshot.matches || []).slice().sort(function (a, b) {
      return a.matchNumber - b.matchNumber;
    });
    var matchRows = [];
    for (var j = 0; j < matches.length; j++) {
      var m = matches[j];
      var pitchName =
        m.pitchId && pitchNameById[m.pitchId] ? pitchNameById[m.pitchId] : "";
      var teamA = m.teamAId && teamsById[m.teamAId] ? teamsById[m.teamAId].name : "";
      var teamB = m.teamBId && teamsById[m.teamBId] ? teamsById[m.teamBId].name : "";
      var winner =
        m.winnerTeamId && teamsById[m.winnerTeamId]
          ? teamsById[m.winnerTeamId].name
          : "";
      var feedsInto = m.nextMatchId
        ? m.nextMatchId + " (" + (m.nextMatchSlot || "") + ")"
        : "Champion";

      matchRows.push([
        m.matchNumber,
        ROUND_NAMES[m.round] || "Round " + m.round,
        m.id,
        sanitizeSheetCell_(pitchName),
        sanitizeSheetCell_(teamA),
        m.scoreA === null || m.scoreA === undefined ? "" : m.scoreA,
        m.scoreB === null || m.scoreB === undefined ? "" : m.scoreB,
        sanitizeSheetCell_(teamB),
        sanitizeSheetCell_(winner),
        m.status,
        feedsInto,
        m.updatedAt || "",
      ]);
    }

    var matchesSheet = getOrCreateSheet_(ss, "Matches");
    if (matchRows.length > 0) {
      matchesSheet.getRange(2, 1, matchRows.length, 12).setValues(matchRows);
    }

    // 3. Mirror raw scores into Continue_Offline (only while sync is NOT paused)
    var offlineSheet = getOrCreateSheet_(ss, "Continue_Offline");
    syncContinueOfflineValues_(offlineSheet, matchRows);

    // 4. Persist revision and update Status banner
    var now = new Date();
    var nowIso = now.toISOString();
    var nowClock = formatClockTime_(now);
    props.setProperty(PROP_LAST_REV, String(incomingRev));
    props.setProperty(PROP_LAST_SYNCED_AT, nowIso);

    var statusSheet = getOrCreateSheet_(ss, "Status");
    statusSheet
      .getRange("B2")
      .setValue("LIVE — Rev " + incomingRev + " (" + sourceLabel + " " + nowClock + ")");
    statusSheet.getRange("B3").setValue(incomingRev);
    statusSheet.getRange("B4").setValue(nowIso);
    statusSheet.getRange("B6").setValue(nowIso);

    return { ok: true, revision: incomingRev, source: sourceLabel };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Initializes the Continue_Offline tab with winner-advancement formulas so organisers
 * can flip Status!B5 = TRUE and keep scoring matches locally if Cloudflare stays offline.
 */
function initializeContinueOfflineTab_(sheet) {
  sheet
    .getRange("A1:K1")
    .setValues([
      [
        "Match #",
        "Round",
        "Match ID",
        "Pitch",
        "Team A",
        "Score A",
        "Score B",
        "Team B",
        "Winner (Formula)",
        "Feeds Into",
        "Notes",
      ],
    ]);
  sheet.setFrozenRows(1);

  // Pre-populate 63 rows with automatic winner & next-round propagation formulas
  var formulas = [];
  for (var row = 2; row <= 64; row++) {
    var matchNum = row - 1;
    var winnerFormula =
      '=IF(AND(ISBLANK(F' +
      row +
      '),ISBLANK(G' +
      row +
      ')),IF(AND(E' +
      row +
      '<>"",OR(H' +
      row +
      '="BYE",LEFT(H' +
      row +
      ',5)="BYE #")),E' +
      row +
      ',IF(AND(H' +
      row +
      '<>"",OR(E' +
      row +
      '="BYE",LEFT(E' +
      row +
      ',5)="BYE #")),H' +
      row +
      ',"")),IF(OR(ISBLANK(F' +
      row +
      '),ISBLANK(G' +
      row +
      ')),"",IF(F' +
      row +
      '>G' +
      row +
      ',E' +
      row +
      ',IF(G' +
      row +
      '>F' +
      row +
      ',H' +
      row +
      ',"TIE"))))';

    // Rounds 2..6 (match numbers 33..63) reference their two child match winners in column I
    var teamAFormula = "";
    var teamBFormula = "";
    if (matchNum >= 33) {
      var childOffset = matchNum - 33;
      var childRowA = 2 + childOffset * 2;
      var childRowB = 3 + childOffset * 2;
      teamAFormula = "=I" + childRowA;
      teamBFormula = "=I" + childRowB;
    }

    formulas.push([
      matchNum,
      "",
      "",
      "",
      teamAFormula,
      "",
      "",
      teamBFormula,
      winnerFormula,
      "",
      "",
    ]);
  }
  sheet.getRange(2, 1, 63, 11).setValues(formulas);
}

function syncContinueOfflineValues_(sheet, matchRows) {
  if (
    sheet.getRange("A1").getValue() === "" ||
    sheet.getRange("D1").getValue() !== "Pitch"
  ) {
    sheet.clearContents();
    initializeContinueOfflineTab_(sheet);
  }
  if (matchRows.length === 0) {
    return;
  }

  var metaCols = [];
  var scoreCols = [];
  var feedsCols = [];
  var r1TeamA = [];
  var r1TeamB = [];

  for (var i = 0; i < matchRows.length; i++) {
    var m = matchRows[i];
    metaCols.push([m[0], m[1], m[2], m[3]]);
    scoreCols.push([m[5], m[6]]);
    feedsCols.push([m[10]]);
    if (i < 32) {
      r1TeamA.push([m[4]]);
      r1TeamB.push([m[7]]);
    }
  }

  sheet.getRange(2, 1, metaCols.length, 4).setValues(metaCols);
  if (r1TeamA.length > 0) {
    sheet.getRange(2, 5, r1TeamA.length, 1).setValues(r1TeamA);
    sheet.getRange(2, 8, r1TeamB.length, 1).setValues(r1TeamB);
  }
  sheet.getRange(2, 6, scoreCols.length, 2).setValues(scoreCols);
  sheet.getRange(2, 10, feedsCols.length, 1).setValues(feedsCols);
}

function markOffline_(reason) {
  var props = PropertiesService.getScriptProperties();
  var lastRev = Number(props.getProperty(PROP_LAST_REV) || "0");
  var lastSyncedIso = props.getProperty(PROP_LAST_SYNCED_AT) || "";
  var lastClock = lastSyncedIso ? formatClockTime_(new Date(lastSyncedIso)) : "never";

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var statusSheet = getOrCreateSheet_(ss, "Status");
  statusSheet
    .getRange("B2")
    .setValue(
      "OFFLINE — Last synced " +
        lastClock +
        " (Rev " +
        lastRev +
        ") [" +
        reason +
        "]"
    );
  statusSheet.getRange("B6").setValue(new Date().toISOString());
}

function isSyncPaused_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var statusSheet = ss.getSheetByName("Status");
  if (!statusSheet) {
    return false;
  }
  return statusSheet.getRange("B5").getValue() === true;
}

function getOrCreateSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  return sheet;
}

function sanitizeSheetCell_(value) {
  var text = String(value || "");
  if (/^[\t\r=+\-@]/.test(text) || /^\s+[=+\-@]/.test(text)) {
    return "'" + text;
  }
  return text;
}

function formatClockTime_(date) {
  var tz = Session.getScriptTimeZone() || "UTC";
  return Utilities.formatDate(date, tz, "HH:mm");
}

function constantTimeEquals_(a, b) {
  var len = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < len; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
