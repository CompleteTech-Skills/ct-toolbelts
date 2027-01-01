import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BELT_NAME = "starter";
const WITHDRAWN_VERSION = "1.2.0";
const UNRELATED_VERSION = "2.0.0";
const REASON = "A synthetic security issue was confirmed for 1.2.0.";

const SCENARIOS = [
  {
    name: "calendar day and year boundary",
    noticeAt: "2026-12-30T22:15:00.000Z",
    generatedAt: "2026-12-31T04:45:00.000Z",
    people: [
      {
        label: "UTC evening on 2026-12-31",
        checkedAt: "2026-12-31T23:30:00.000Z",
        beforeExpiryAt: "2027-01-01T23:29:59.999Z",
        afterExpiryAt: "2027-01-01T23:30:00.001Z",
      },
      {
        label: "+09:00 morning on 2027-01-01",
        checkedAt: "2027-01-01T08:30:00.000+09:00",
        beforeExpiryAt: "2027-01-02T08:29:59.999+09:00",
        afterExpiryAt: "2027-01-02T08:30:00.001+09:00",
      },
    ],
  },
  {
    name: "daylight saving change",
    noticeAt: "2026-10-30T19:00:00.000-04:00",
    generatedAt: "2026-10-31T23:15:00.000-04:00",
    people: [
      {
        label: "EDT pre-transition offset (-04:00)",
        checkedAt: "2026-11-01T01:30:00.000-04:00",
        beforeExpiryAt: "2026-11-02T00:29:59.999-05:00",
        afterExpiryAt: "2026-11-02T00:30:00.001-05:00",
      },
      {
        label: "UTC equivalent instant (+00:00)",
        checkedAt: "2026-11-01T05:30:00.000Z",
        beforeExpiryAt: "2026-11-02T05:29:59.999Z",
        afterExpiryAt: "2026-11-02T05:30:00.001Z",
      },
    ],
  },
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeClock(timestamp) {
  const fixedMs = Date.parse(timestamp);
  assert.ok(Number.isFinite(fixedMs), `Invalid clock timestamp: ${timestamp}`);
  return () => new Date(fixedMs);
}

function makeList(noticeAt, generatedAt) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: BELT_NAME,
        version: WITHDRAWN_VERSION,
        state: "withdrawn",
        reason: REASON,
        at: noticeAt,
      },
    ],
  });
}

function makeReviewInput(version, noticeCheck) {
  return {
    belt: {
      requestId: `request-${version}`,
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName: BELT_NAME,
    version,
    noticeCheck,
  };
}

async function withTempDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-notice-dates-tz-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeCacheEnvelope(filePath, saved) {
  const text = `${JSON.stringify({ format: 1, value: saved })}\n`;
  await writeFile(filePath, text, "utf8");
  return text;
}

async function openAsPerson({ filePath, files, clock, version }) {
  let supplierCalls = 0;
  const reopened = createNoticeCacheReopen({
    path: filePath,
    files,
    now: clock,
    maxAgeMs: DAY_MS,
    supplier: () => {
      supplierCalls += 1;
      throw new Error("offline fixture supplier unavailable");
    },
  });
  const result = await reopened.check({ belt: BELT_NAME, version });
  const screen = withdrawalReviewScreen(
    makeReviewInput(version, result.noticeCheck),
  );
  return {
    result,
    screen,
    html: renderNodes(screen.body),
    supplierCalls,
  };
}

for (const scenario of SCENARIOS) {
  test(`two people agree on freshness across ${scenario.name}`, async (t) => {
    const dir = await withTempDir(t);
    const files = nodeSettingsFiles();
    const list = makeList(scenario.noticeAt, scenario.generatedAt);
    const [personA, personB] = scenario.people;

    // Confirm supplied timestamps represent the exact same instants and that
    // notice, list generation, and last successful check dates are all distinct.
    assert.equal(Date.parse(personA.checkedAt), Date.parse(personB.checkedAt));
    assert.equal(
      Date.parse(personA.beforeExpiryAt),
      Date.parse(personB.beforeExpiryAt),
    );
    assert.equal(
      Date.parse(personA.afterExpiryAt),
      Date.parse(personB.afterExpiryAt),
    );
    assert.equal(
      Date.parse(personA.beforeExpiryAt) - Date.parse(personA.checkedAt),
      DAY_MS - 1,
    );
    assert.equal(
      Date.parse(personA.afterExpiryAt) - Date.parse(personA.checkedAt),
      DAY_MS + 1,
    );
    assert.notEqual(
      Date.parse(scenario.noticeAt),
      Date.parse(scenario.generatedAt),
    );
    assert.notEqual(
      Date.parse(scenario.noticeAt),
      Date.parse(personA.checkedAt),
    );
    assert.notEqual(
      Date.parse(scenario.generatedAt),
      Date.parse(personA.checkedAt),
    );

    const fileA = join(dir, "person-a-notices.json");
    const fileB = join(dir, "person-b-notices.json");
    const savedA = { list, checkedAt: personA.checkedAt };
    const savedB = { list, checkedAt: personB.checkedAt };
    const rawA = await writeCacheEnvelope(fileA, savedA);
    const rawB = await writeCacheEnvelope(fileB, savedB);

    const versions = [
      {
        label: "exact-version withdrawal",
        version: WITHDRAWN_VERSION,
        beforeStatus: "warn",
        afterStatus: "warn",
        needsPerson: true,
        stage: "notice-review",
      },
      {
        label: "unrelated version",
        version: UNRELATED_VERSION,
        beforeStatus: "clear",
        afterStatus: "unknown",
        needsPerson: false,
        stage: "belt",
      },
    ];

    const boundaries = [
      {
        label: "immediately before expiry",
        key: "beforeExpiryAt",
        stale: false,
      },
      { label: "immediately after expiry", key: "afterExpiryAt", stale: true },
    ];

    for (const versionCase of versions) {
      for (const boundary of boundaries) {
        await t.test(`${versionCase.label} - ${boundary.label}`, async () => {
          const clockA = makeClock(personA[boundary.key]);
          const clockB = makeClock(personB[boundary.key]);

          assert.equal(needsRefresh(savedA, clockA(), DAY_MS), boundary.stale);
          assert.equal(needsRefresh(savedB, clockB(), DAY_MS), boundary.stale);

          const directA = checkBeltNotice({
            belt: BELT_NAME,
            version: versionCase.version,
            saved: savedA,
            now: clockA(),
            maxAgeMs: DAY_MS,
          });
          const directB = checkBeltNotice({
            belt: BELT_NAME,
            version: versionCase.version,
            saved: savedB,
            now: clockB(),
            maxAgeMs: DAY_MS,
          });
          assert.equal(directA.stale, directB.stale);
          assert.equal(directA.status, directB.status);
          assert.equal(directA.needsPerson, directB.needsPerson);

          const outcomeA = await openAsPerson({
            filePath: fileA,
            files,
            clock: clockA,
            version: versionCase.version,
          });
          const outcomeB = await openAsPerson({
            filePath: fileB,
            files,
            clock: clockB,
            version: versionCase.version,
          });

          const expectedStatus = boundary.stale
            ? versionCase.afterStatus
            : versionCase.beforeStatus;

          for (const [person, outcome, filePath, rawBefore] of [
            [personA, outcomeA, fileA, rawA],
            [personB, outcomeB, fileB, rawB],
          ]) {
            assert.equal(outcome.result.noticeCheck.stale, boundary.stale);
            assert.equal(outcome.result.noticeCheck.status, expectedStatus);
            assert.equal(
              outcome.result.noticeCheck.needsPerson,
              versionCase.needsPerson,
            );
            assert.equal(outcome.result.refreshed, false);
            assert.equal(outcome.result.source, "cache");
            assert.equal(
              outcome.result.noticeCheck.lastChecked,
              person.checkedAt,
            );
            assert.equal(outcome.screen.stage, versionCase.stage);

            // Verify the displayed "Last checked:" date is the last
            // successful check date, never the notice or list generation date.
            assert.match(
              outcome.html,
              new RegExp(`Last checked: ${escapeRegExp(person.checkedAt)}`),
            );
            assert.doesNotMatch(
              outcome.html,
              new RegExp(`Last checked: ${escapeRegExp(scenario.generatedAt)}`),
            );
            assert.doesNotMatch(
              outcome.html,
              new RegExp(`Last checked: ${escapeRegExp(scenario.noticeAt)}`),
            );

            if (versionCase.needsPerson) {
              assert.match(
                outcome.html,
                new RegExp(`Notice issued: ${escapeRegExp(scenario.noticeAt)}`),
              );
              assert.match(outcome.html, new RegExp(escapeRegExp(REASON)));
              if (boundary.stale) {
                assert.match(outcome.html, /saved result is stale/i);
              } else {
                assert.doesNotMatch(outcome.html, /saved result is stale/i);
              }
            } else if (boundary.stale) {
              assert.match(
                outcome.html,
                /unknown because the saved list is out of date/i,
              );
              assert.doesNotMatch(
                outcome.html,
                /No withdrawn or on-hold notice/i,
              );
            } else {
              assert.match(outcome.html, /No withdrawn or on-hold notice/i);
            }

            if (boundary.stale) {
              assert.equal(outcome.supplierCalls, 1);
              assert.match(
                outcome.result.refreshError,
                /offline fixture supplier unavailable/,
              );
            } else {
              assert.equal(outcome.supplierCalls, 0);
              assert.equal(outcome.result.refreshError, null);
            }

            // Unsuccessful refresh must not overwrite the cached file.
            assert.equal(await readFile(filePath, "utf8"), rawBefore);
          }

          // Both people must agree on the freshness and review decision.
          assert.equal(
            outcomeA.result.noticeCheck.stale,
            outcomeB.result.noticeCheck.stale,
          );
          assert.equal(
            outcomeA.result.noticeCheck.status,
            outcomeB.result.noticeCheck.status,
          );
          assert.equal(
            outcomeA.result.noticeCheck.needsPerson,
            outcomeB.result.noticeCheck.needsPerson,
          );
          assert.equal(outcomeA.screen.stage, outcomeB.screen.stage);
          assert.equal(outcomeA.supplierCalls, outcomeB.supplierCalls);
        });
      }
    }
  });
}

test("same cached file opened with equivalent offset clocks gives identical freshness decisions", async (t) => {
  const dir = await withTempDir(t);
  const files = nodeSettingsFiles();
  const list = makeList("2026-12-30T22:15:00.000Z", "2026-12-31T04:45:00.000Z");
  const filePath = join(dir, "shared-notices.json");
  const saved = { list, checkedAt: "2026-12-31T23:30:00.000Z" };
  const raw = await writeCacheEnvelope(filePath, saved);

  const beforeA = await openAsPerson({
    filePath,
    files,
    clock: makeClock("2027-01-01T23:29:59.999Z"),
    version: WITHDRAWN_VERSION,
  });
  const beforeB = await openAsPerson({
    filePath,
    files,
    clock: makeClock("2027-01-02T08:29:59.999+09:00"),
    version: WITHDRAWN_VERSION,
  });
  assert.deepEqual(beforeA.result.noticeCheck, beforeB.result.noticeCheck);
  assert.equal(beforeA.result.noticeCheck.stale, false);
  assert.equal(beforeA.supplierCalls, 0);
  assert.equal(beforeB.supplierCalls, 0);

  const afterA = await openAsPerson({
    filePath,
    files,
    clock: makeClock("2027-01-01T23:30:00.001Z"),
    version: WITHDRAWN_VERSION,
  });
  const afterB = await openAsPerson({
    filePath,
    files,
    clock: makeClock("2027-01-02T08:30:00.001+09:00"),
    version: WITHDRAWN_VERSION,
  });
  assert.deepEqual(afterA.result.noticeCheck, afterB.result.noticeCheck);
  assert.equal(afterA.result.noticeCheck.stale, true);
  assert.equal(afterA.supplierCalls, 1);
  assert.equal(afterB.supplierCalls, 1);
  assert.equal(await readFile(filePath, "utf8"), raw);
});
