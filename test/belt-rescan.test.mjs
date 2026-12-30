import assert from "node:assert/strict";
import test from "node:test";
import {
  findingKey,
  identifyFinding,
} from "../packages/core/src/finding-identity.ts";
import { rescanBelts, rescanText } from "../packages/core/src/belt-rescan.ts";

const hash = "a1".repeat(32);
const belt = (name = "sample", version = "1.2.3", items = [skill()]) => ({
  format_version: 1,
  name,
  version,
  items,
});
const skill = (name = "review", overrides = {}) => ({
  kind: "skill",
  name,
  repo: "example-org/skills",
  path: `skills/${name}`,
  commit: "0123456789abcdef",
  ...overrides,
});
const finding = (scanner = "scanner-a", severity = "high", overrides = {}) => ({
  scanner,
  severity,
  type: "pattern",
  rule: "dangerous-call",
  file: "SKILL.md",
  line: 4,
  matched: "synthetic match",
  message: "private scanner detail",
  ...overrides,
});
const report = (overrides = {}) => ({
  evidence: "failed",
  summary: "scan failed",
  findings: [finding()],
  failures: [],
  skillSha256: hash,
  ...overrides,
});
const options = (overrides = {}) => ({
  belts: [{ belt: belt(), knownFindingKeys: [] }],
  scanSkill: async () => report(),
  putOnHold: async () => {},
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...overrides,
});
const keyFor = (item = skill(), match = finding()) =>
  findingKey(
    identifyFinding(
      {
        repository: item.repo,
        path: item.path,
        skillSha256: hash,
      },
      match,
    ),
  );

test("a new high finding is sent once with pinned skill evidence", async () => {
  let holds = 0;
  let evidence;
  const item = skill();
  const result = await rescanBelts(
    options({
      scanSkill: async (received) => {
        assert.equal(received.commit, item.commit);
        return report();
      },
      putOnHold: async (_belt, received) => {
        holds += 1;
        evidence = received;
      },
    }),
  );
  assert.equal(holds, 1);
  assert.deepEqual(evidence, [
    {
      kind: "finding",
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      scanner: "scanner-a",
      severity: "high",
      key: keyFor(item),
      observedAt: "2026-12-30T12:00:00.000Z",
    },
  ]);
  assert.deepEqual(result.results[0], {
    belt: "sample",
    version: "1.2.3",
    status: "sent-to-hold",
    totalFindings: 1,
    newFindings: 1,
    failures: [],
  });
});

test("known findings do not cause a hold", async () => {
  let holds = 0;
  const result = await rescanBelts(
    options({
      belts: [{ belt: belt(), knownFindingKeys: [keyFor()] }],
      putOnHold: async () => {
        holds += 1;
      },
    }),
  );
  assert.equal(holds, 0);
  assert.equal(result.ok, true);
  assert.equal(result.results[0].status, "no-new-findings");
});

test("missing known keys fail closed for serious findings", async () => {
  const serious = finding("scanner-a", "critical");
  let holds = 0;
  const result = await rescanBelts(
    options({
      belts: [{ belt: belt(), knownFindingKeys: null }],
      scanSkill: async () => report({ findings: [serious, serious] }),
      putOnHold: async () => {
        holds += 1;
      },
    }),
  );
  assert.equal(holds, 0);
  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].totalFindings, 2);
  assert.equal(result.results[0].newFindings, null);
  assert.match(rescanText(result.results), /new count unknown/);
  assert.equal(result.ok, false);
});

test("unidentifiable serious findings use deduplicated fallback hold evidence", async () => {
  const privateMatch = `SYNTHETIC_TOKEN_12345${String.fromCharCode(0xd800)}`;
  const unidentifiable = finding("scanner-a", "critical", {
    matched: privateMatch,
  });
  const held = [];
  const result = await rescanBelts(
    options({
      scanSkill: async () =>
        report({ findings: [unidentifiable, unidentifiable] }),
      putOnHold: async (_belt, evidence) => held.push(...evidence),
    }),
  );
  assert.equal(held.length, 1);
  assert.match(held[0].key, /^\["fallback"/);
  assert.equal(held[0].key.includes("SYNTHETIC_TOKEN_12345"), false);
  assert.equal(held[0].severity, "critical");
  assert.equal(result.results[0].status, "sent-to-hold");
  assert.equal(result.results[0].newFindings, null);
  assert.match(rescanText(result.results), /new count unknown/);
  assert.equal(
    result.results[0].failures[0].reason,
    "Finding identity could not be built.",
  );
  assert.equal(result.ok, false);
});

test("crashed scanner is named and cannot cause a hold", async () => {
  let holds = 0;
  const result = await rescanBelts(
    options({
      scanSkill: async () => {
        throw new Error("private crash detail");
      },
      putOnHold: async () => {
        holds += 1;
      },
    }),
  );
  assert.equal(holds, 0);
  assert.equal(result.ok, false);
  assert.equal(result.results[0].failures[0].scanner, "scan");
  assert.match(rescanText(result.results), /scan/);
  assert.doesNotMatch(rescanText(result.results), /private crash detail/);
});

test("findings from a failed scanner remain hold evidence", async () => {
  let held = false;
  const result = await rescanBelts(
    options({
      scanSkill: async () =>
        report({
          findings: [finding("broken"), finding("working", "critical")],
          failures: [{ scanner: "broken", reason: "private failure detail" }],
        }),
      putOnHold: async (_belt, evidence) => {
        held = true;
        assert.deepEqual(
          evidence.map((entry) => entry.scanner),
          ["broken", "working"],
        );
      },
    }),
  );
  assert.equal(held, true);
  assert.equal(result.results[0].status, "sent-to-hold");
  assert.equal(result.results[0].totalFindings, 2);
  assert.equal(result.ok, false);
  assert.match(rescanText(result.results), /broken/);
  assert.doesNotMatch(rescanText(result.results), /private failure detail/);
});

test("folder integrity failures exclude every finding and make serious counts unknown", async () => {
  const held = [];
  const first = skill("changed-skill");
  const second = skill("clean-skill");
  const result = await rescanBelts(
    options({
      belts: [
        {
          belt: belt("sample", "1.2.3", [first, second]),
          knownFindingKeys: [],
        },
      ],
      scanSkill: async (item) =>
        item.name === first.name
          ? report({
              failures: [
                { scanner: "folder", reason: "private folder detail" },
              ],
            })
          : report(),
      putOnHold: async (_belt, evidence) => {
        held.push(...evidence);
      },
    }),
  );
  assert.deepEqual(
    held.map((entry) => entry.path),
    [second.path],
  );
  assert.equal(result.results[0].totalFindings, 2);
  assert.equal(result.results[0].newFindings, null);
  assert.equal(result.results[0].status, "sent-to-hold");
  assert.equal(result.ok, false);
});

test("a single folder-invalid skill reports serious findings as unknown", async () => {
  const item = skill("changed-skill");
  let holds = 0;
  const result = await rescanBelts(
    options({
      belts: [{ belt: belt("sample", "1.2.3", [item]), knownFindingKeys: [] }],
      scanSkill: async () =>
        report({
          findings: [finding("scanner-a", "critical")],
          failures: [{ scanner: "folder", reason: "private folder detail" }],
        }),
      putOnHold: async () => {
        holds += 1;
      },
    }),
  );
  assert.equal(holds, 0);
  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].totalFindings, 1);
  assert.equal(result.results[0].newFindings, null);
  assert.match(rescanText(result.results), /new count unknown/);
});

test("tool-only belts say that there were no skills to scan", async () => {
  let scans = 0;
  const result = await rescanBelts(
    options({
      belts: [
        {
          belt: belt("tools-only", "1.0.0", [
            {
              kind: "tool",
              server: "local",
              tools: [{ name: "inspect", fingerprint: "v1" }],
            },
          ]),
          knownFindingKeys: [],
        },
      ],
      scanSkill: async () => {
        scans += 1;
        return report({ findings: [] });
      },
    }),
  );
  assert.equal(scans, 0);
  assert.equal(result.ok, true);
  assert.equal(result.results[0].status, "no-skills");
  assert.match(
    rescanText(result.results),
    /tools-only 1\.0\.0: no skills to scan/,
  );
  assert.doesNotMatch(rescanText(result.results), /no known patterns found/);
});

test("low findings hold nothing", async () => {
  let holds = 0;
  const result = await rescanBelts(
    options({
      scanSkill: async () =>
        report({ findings: [finding("scanner-a", "low")] }),
      putOnHold: async () => {
        holds += 1;
      },
    }),
  );
  assert.equal(holds, 0);
  assert.equal(result.results[0].newFindings, 0);
  assert.equal(result.results[0].totalFindings, 1);
  assert.match(rescanText(result.results), /1 finding\(s\) found; 0 new/);
});

test("disabled scans and absent known keys are failures, never passes", async () => {
  for (const [scanReport, knownFindingKeys] of [
    [report({ evidence: "disabled", findings: [] }), []],
    [report({ findings: [] }), null],
  ]) {
    let holds = 0;
    const result = await rescanBelts(
      options({
        belts: [{ belt: belt(), knownFindingKeys }],
        scanSkill: async () => scanReport,
        putOnHold: async () => {
          holds += 1;
        },
      }),
    );
    assert.equal(holds, 0);
    assert.equal(result.ok, false);
    assert.equal(result.results[0].status, "failed");
  }
});

test("one failed belt does not stop the next belt", async () => {
  const scanned = [];
  const held = [];
  const firstSkill = skill("first-skill");
  const secondSkill = skill("second-skill");
  const result = await rescanBelts(
    options({
      belts: [
        { belt: belt("first", "1.0.0", [firstSkill]), knownFindingKeys: [] },
        { belt: belt("second", "1.0.0", [secondSkill]), knownFindingKeys: [] },
      ],
      scanSkill: async (item) => {
        scanned.push(item.name);
        if (item.name === firstSkill.name) throw new Error("failure");
        return report();
      },
      putOnHold: async (target) => {
        held.push(target.name);
      },
    }),
  );
  assert.deepEqual(scanned, ["first-skill", "second-skill"]);
  assert.deepEqual(held, ["second"]);
  assert.equal(result.results.length, 2);
  assert.equal(result.results[1].status, "sent-to-hold");
  assert.equal(result.ok, false);
});

test("duplicate finding keys are sent only once per belt", async () => {
  const first = skill("first-skill");
  const second = skill("second-skill");
  const matches = [];
  const result = await rescanBelts(
    options({
      belts: [
        {
          belt: belt("sample", "1.2.3", [first, second]),
          knownFindingKeys: [],
        },
      ],
      scanSkill: async (item) => {
        const repeated = finding("scanner-a", "high", { file: null });
        matches.push(item.name);
        return report({ findings: [repeated, repeated] });
      },
      putOnHold: async (_belt, evidence) => {
        assert.equal(evidence.length, 2);
        assert.deepEqual(
          evidence.map((entry) => entry.path),
          [first.path, second.path],
        );
      },
    }),
  );
  assert.deepEqual(matches, ["first-skill", "second-skill"]);
  assert.equal(result.results[0].newFindings, 2);
});

test("a failed hold is recorded and is not retried", async () => {
  let attempts = 0;
  const result = await rescanBelts(
    options({
      putOnHold: async () => {
        attempts += 1;
        throw new Error("private hold detail");
      },
    }),
  );
  assert.equal(attempts, 1);
  assert.equal(result.ok, false);
  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].newFindings, 1);
  assert.equal(result.results[0].failures[0].scanner, "hold");
  assert.match(
    rescanText(result.results),
    /1 finding\(s\) found; 1 new; hold failed/,
  );
});

test("text says no known patterns found and omits matched text", () => {
  const message = rescanText([
    {
      belt: "sample",
      version: "1.2.3",
      status: "no-new-findings",
      totalFindings: 0,
      newFindings: 0,
      failures: [],
    },
  ]);
  assert.match(message, /no known patterns found/);
  assert.doesNotMatch(message, /safe/i);
  assert.doesNotMatch(message, /synthetic match|private scanner detail/);
});

test("text reports medium findings without calling them absent", async () => {
  const result = await rescanBelts(
    options({
      scanSkill: async () =>
        report({ findings: [finding("scanner-a", "medium")] }),
    }),
  );
  assert.match(rescanText(result.results), /1 finding\(s\) found; 0 new/);
  assert.doesNotMatch(rescanText(result.results), /no known patterns found/);
});

test("text reports known high findings without calling them absent", async () => {
  const result = await rescanBelts(
    options({ belts: [{ belt: belt(), knownFindingKeys: [keyFor()] }] }),
  );
  assert.match(rescanText(result.results), /1 finding\(s\) found; 0 new/);
  assert.doesNotMatch(rescanText(result.results), /no known patterns found/);
});
