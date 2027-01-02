import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNoEntryDiagnosis,
  evaluateAdminAccess,
  parseAdminEmailAllowlist,
} from "../src/modules/admin/admin-core";

test("parseAdminEmailAllowlist trims, lowercases, and ignores empty entries", () => {
  const set = parseAdminEmailAllowlist(" Owner@Example.com , , admin@foo.io ");
  assert.equal(set.has("owner@example.com"), true);
  assert.equal(set.has("admin@foo.io"), true);
  assert.equal(set.size, 2);
});

test("evaluateAdminAccess enforces allowlist, DB role, and single-owner bootstrap safely", () => {
  // Explicit allowlist
  assert.deepEqual(
    evaluateAdminAccess({
      email: "Owner@Example.com",
      dbRole: "user",
      adminEmailsEnv: "owner@example.com, ops@example.com",
      totalUsersCount: 5,
      existingAdminsCount: 1,
    }),
    { isAdmin: true, reason: "allowlist" }
  );

  // DB admin role
  assert.deepEqual(
    evaluateAdminAccess({
      email: "someone@example.com",
      dbRole: "admin",
      adminEmailsEnv: "",
      totalUsersCount: 3,
      existingAdminsCount: 1,
    }),
    { isAdmin: true, reason: "role" }
  );

  // Single-owner bootstrap when no allowlist & no existing admins
  assert.deepEqual(
    evaluateAdminAccess({
      email: "solo@example.com",
      dbRole: "user",
      adminEmailsEnv: undefined,
      totalUsersCount: 1,
      existingAdminsCount: 0,
    }),
    { isAdmin: true, reason: "single-owner-bootstrap" }
  );

  // Non-admin denied when multiple users exist
  assert.deepEqual(
    evaluateAdminAccess({
      email: "guest@example.com",
      dbRole: "user",
      adminEmailsEnv: undefined,
      totalUsersCount: 2,
      existingAdminsCount: 0,
    }),
    { isAdmin: false, reason: "denied" }
  );

  // Non-admin denied when allowlist exists and does not match
  assert.deepEqual(
    evaluateAdminAccess({
      email: "guest@example.com",
      dbRole: "user",
      adminEmailsEnv: "owner@example.com",
      totalUsersCount: 1,
      existingAdminsCount: 0,
    }),
    { isAdmin: false, reason: "denied" }
  );
});

test("buildNoEntryDiagnosis identifies paused/drawdown, max positions, event guard, and healthy runs", () => {
  const pausedDiag = buildNoEntryDiagnosis({
    hours: 12,
    paused: true,
    autoPickEnabled: true,
    autoPickIntervalMins: 10,
    autoPickLastRunAt: null,
    openCount: 0,
    pendingCount: 0,
    maxOpenPositions: 5,
    activeGuardEventTitle: null,
    drawdownTriggered: true,
    drawdownReason: "24h loss -50.00 USDT (-5.00%) reached 5.00% limit",
    hasBinanceKey: true,
    hasAiKey: true,
    recentTracesTotal: 0,
    recentExecutedCount: 0,
    recentSkippedCount: 0,
    recentHoldCount: 0,
    recentFailedJobsCount: 0,
  });
  assert.match(pausedDiag.verdict, /Trading is PAUSED/);
  assert.ok(pausedDiag.blockers.some((b) => b.code === "PAUSED"));
  assert.ok(pausedDiag.blockers.some((b) => b.code === "NO_TRACES"));

  const maxPosDiag = buildNoEntryDiagnosis({
    hours: 12,
    paused: false,
    autoPickEnabled: true,
    autoPickIntervalMins: 10,
    autoPickLastRunAt: new Date().toISOString(),
    openCount: 3,
    pendingCount: 2,
    maxOpenPositions: 5,
    activeGuardEventTitle: "FOMC Rate Decision",
    drawdownTriggered: false,
    drawdownReason: null,
    hasBinanceKey: true,
    hasAiKey: true,
    recentTracesTotal: 4,
    recentExecutedCount: 0,
    recentSkippedCount: 2,
    recentHoldCount: 2,
    recentFailedJobsCount: 1,
  });
  assert.ok(maxPosDiag.blockers.some((b) => b.code === "MAX_POSITIONS"));
  assert.ok(maxPosDiag.blockers.some((b) => b.code === "EVENT_GUARD"));
  assert.ok(maxPosDiag.blockers.some((b) => b.code === "FAILED_JOBS"));

  const healthyDiag = buildNoEntryDiagnosis({
    hours: 12,
    paused: false,
    autoPickEnabled: true,
    autoPickIntervalMins: 10,
    autoPickLastRunAt: new Date().toISOString(),
    openCount: 1,
    pendingCount: 0,
    maxOpenPositions: 5,
    activeGuardEventTitle: null,
    drawdownTriggered: false,
    drawdownReason: null,
    hasBinanceKey: true,
    hasAiKey: true,
    recentTracesTotal: 10,
    recentExecutedCount: 2,
    recentSkippedCount: 1,
    recentHoldCount: 7,
    recentFailedJobsCount: 0,
  });
  assert.match(healthyDiag.verdict, /Healthy/);
  assert.equal(healthyDiag.blockers.length, 0);
});
