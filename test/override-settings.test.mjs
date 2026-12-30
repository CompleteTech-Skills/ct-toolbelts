import assert from "node:assert/strict";
import test from "node:test";
import {
  createOverrides,
  overrideCovers,
  overrideKey,
} from "../packages/core/src/scan-overrides.ts";
import {
  listOverrides,
  removeOverride,
} from "../packages/core/src/override-settings.ts";

const skill = {
  repository: "Example-Org/skills",
  path: "skills/review",
  skillSha256: "a1".repeat(32),
};

const rootSkill = {
  repository: "Example-Org/root-skill",
  path: ".",
  skillSha256: "b2".repeat(32),
};

const malwareFinding = {
  scanner: "scanner-a",
  severity: "critical",
  type: "malware",
  rule: "rule-mal-1",
  file: "src/run.ts",
  line: 12,
  matched: "downloadAndExec()",
  message: "possible malware",
};

const noFileMalwareFinding = {
  scanner: "scanner-b",
  severity: "high",
  type: "trojan",
  rule: "rule-trojan-1",
  file: null,
  line: null,
  matched: null,
  message: "trojan behavior detected",
};

const promptFinding = {
  scanner: "scanner-a",
  severity: "medium",
  type: "Prompt Injection",
  rule: "rule-pi-1",
  file: "SKILL.md",
  line: 4,
  matched: "ignore previous instructions",
  message: "prompt injection pattern",
};

const fixedNow =
  (iso = "2026-12-30T10:00:00.000Z") =>
  () =>
    new Date(iso);

test("listOverrides returns a row for a finding override with file", () => {
  const created = createOverrides(skill, [malwareFinding], {
    by: "person",
    now: fixedNow("2026-12-30T10:00:00.000Z"),
  });
  const rows = listOverrides(created);

  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.key, overrideKey(created[0]));
  assert.equal(row.skill, "example-org/skills/skills/review");
  assert.equal(row.width, "one finding");
  assert.equal(row.type, "malware");
  assert.deepEqual(row.finding, {
    scanner: "scanner-a",
    rule: "rule-mal-1",
    file: "src/run.ts",
  });
  assert.equal(row.date, "2026-12-30T10:00:00.000Z");
  assert.match(row.covers, /scanner-a/);
  assert.match(row.covers, /rule-mal-1/);
  assert.match(row.covers, /src\/run\.ts/);
});

test("listOverrides returns a row for a type override", () => {
  const created = createOverrides(skill, [promptFinding], {
    by: "person",
    now: fixedNow("2026-12-29T08:30:00.000Z"),
  });
  const rows = listOverrides(created);

  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.key, overrideKey(created[0]));
  assert.equal(row.skill, "example-org/skills/skills/review");
  assert.equal(row.width, "one type");
  assert.equal(row.type, "prompt-injection");
  assert.equal(row.finding, null);
  assert.equal(row.date, "2026-12-29T08:30:00.000Z");
  assert.match(row.covers, /every finding/i);
  assert.match(row.covers, /prompt-injection/);
  assert.match(row.covers, /later versions/i);
});

test("listOverrides shows only repository when path is '.'", () => {
  const created = createOverrides(rootSkill, [promptFinding], {
    by: "person",
    now: fixedNow(),
  });
  const [row] = listOverrides(created);
  assert.equal(row.skill, "example-org/root-skill");
});

test("listOverrides notes when a finding override has no file", () => {
  const created = createOverrides(skill, [noFileMalwareFinding], {
    by: "person",
    now: fixedNow(),
  });
  const [row] = listOverrides(created);

  assert.equal(row.width, "one finding");
  assert.deepEqual(row.finding, {
    scanner: "scanner-b",
    rule: "rule-trojan-1",
    file: null,
  });
  assert.match(row.covers, /scanner-b/);
  assert.match(row.covers, /rule-trojan-1/);
  assert.match(row.covers, /no file was named/i);
});

test("listOverrides sorts newest first, then by key, without dropping or merging entries", () => {
  const [older] = createOverrides(skill, [malwareFinding], {
    by: "person",
    now: fixedNow("2026-01-01T00:00:00.000Z"),
  });
  const [sameTimeA] = createOverrides(skill, [noFileMalwareFinding], {
    by: "person",
    now: fixedNow("2026-06-01T00:00:00.000Z"),
  });
  const [sameTimeB] = createOverrides(skill, [promptFinding], {
    by: "person",
    now: fixedNow("2026-06-01T00:00:00.000Z"),
  });
  const [newest] = createOverrides(rootSkill, [malwareFinding], {
    by: "person",
    now: fixedNow("2026-12-01T00:00:00.000Z"),
  });
  const duplicateOlder = { ...older };

  const input = [older, sameTimeB, newest, duplicateOlder, sameTimeA];
  const rows = listOverrides(input);

  assert.equal(rows.length, 5);
  assert.equal(rows[0].date, "2026-12-01T00:00:00.000Z");

  const expectedTieOrder = [sameTimeA, sameTimeB]
    .map((entry) => overrideKey(entry))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual([rows[1].key, rows[2].key], expectedTieOrder);

  assert.equal(rows[3].key, overrideKey(older));
  assert.equal(rows[4].key, overrideKey(older));
});

test("listOverrides strips control characters and bidi marks from display text without changing key", () => {
  const dirty = {
    kind: "finding",
    identity: {
      repository: "example-org/skills",
      path: "skills/\u202ereview\x07",
      scanner: "scan\u0000ner\u200f-a",
      rule: "rule\x1b[31m\u2066-1",
      file: "src/\u202erun\u200e.ts",
      contentSource: "skill",
      contentSha256: "a1".repeat(32),
    },
    type: "malware\u202d\x00",
    createdAt: "2026-12-30T10:00:00.000Z",
  };

  const [row] = listOverrides([dirty]);
  assert.equal(row.key, overrideKey(dirty));
  assert.equal(row.skill, "example-org/skills/skills/review");
  assert.deepEqual(row.finding, {
    scanner: "scanner-a",
    rule: "rule[31m-1",
    file: "src/run.ts",
  });
  assert.equal(row.type, "malware");
  assert.equal(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u.test(
      row.skill +
        row.covers +
        row.type +
        row.finding.scanner +
        row.finding.rule +
        row.finding.file,
    ),
    false,
  );
  assert.equal(row.date, "2026-12-30T10:00:00.000Z");
});

test("removeOverride refuses agents and returns the same list", () => {
  const list = createOverrides(skill, [malwareFinding, promptFinding], {
    by: "person",
    now: fixedNow(),
  });
  const key = overrideKey(list[0]);

  const result = removeOverride(list, key, "agent");
  assert.equal(result.status, "refused");
  assert.equal(result.list, list);
  assert.equal(result.list.length, 2);
});

test("removeOverride returns not-found for an unknown key", () => {
  const list = createOverrides(skill, [malwareFinding], {
    by: "person",
    now: fixedNow(),
  });

  const result = removeOverride(list, '["finding","missing"]', "user");
  assert.equal(result.status, "not-found");
  assert.equal(result.list, list);
  assert.equal(result.list.length, 1);
});

test("removeOverride removes every entry with the key, leaves others, returns a new frozen list, and does not mutate input", () => {
  const [mal] = createOverrides(skill, [malwareFinding], {
    by: "person",
    now: fixedNow("2026-01-01T00:00:00.000Z"),
  });
  const [prompt] = createOverrides(skill, [promptFinding], {
    by: "person",
    now: fixedNow("2026-02-01T00:00:00.000Z"),
  });
  const malDuplicate = { ...mal, createdAt: "2026-03-01T00:00:00.000Z" };
  const input = [mal, prompt, malDuplicate];

  const result = removeOverride(input, overrideKey(mal), "user");
  assert.equal(result.status, "removed");
  assert.notEqual(result.list, input);
  assert.equal(Object.isFrozen(result.list), true);
  assert.deepEqual(result.list, [prompt]);
  assert.equal(input.length, 3);
});

test("after removal overrideCovers returns false for that finding and true for remaining ones", () => {
  const list = createOverrides(skill, [malwareFinding, promptFinding], {
    by: "person",
    now: fixedNow(),
  });
  assert.equal(overrideCovers(list, skill, malwareFinding), true);
  assert.equal(overrideCovers(list, skill, promptFinding), true);

  const afterMalwareRemoved = removeOverride(
    list,
    overrideKey(list[0]),
    "user",
  );
  assert.equal(afterMalwareRemoved.status, "removed");
  assert.equal(
    overrideCovers(afterMalwareRemoved.list, skill, malwareFinding),
    false,
  );
  assert.equal(
    overrideCovers(afterMalwareRemoved.list, skill, promptFinding),
    true,
  );

  const afterTypeRemoved = removeOverride(
    afterMalwareRemoved.list,
    overrideKey(list[1]),
    "user",
  );
  assert.equal(afterTypeRemoved.status, "removed");
  assert.equal(
    overrideCovers(afterTypeRemoved.list, skill, promptFinding),
    false,
  );
});
