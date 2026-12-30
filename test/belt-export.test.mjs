import assert from "node:assert/strict";
import test from "node:test";

const { exportBelt } = await import("../packages/core/src/belt-export.ts");
const { findKeyPatterns, urlKeyProblems } =
  await import("../packages/core/src/key-patterns.ts");

const cleanBelt = () => ({
  format_version: 1,
  name: "task-runner",
  version: "1.2.3",
  description: "A useful belt",
  license: "MIT",
  tasks: ["run tasks"],
  category: "development",
  items: [
    {
      kind: "skill",
      name: "task-runner",
      repo: "github.com/example/skills",
      path: "tasks/runner",
      commit: "a".repeat(40),
      found_on: ["skills.sh"],
    },
    {
      kind: "tool",
      server: "task-tools",
      package: "npm:task-tools@1.2.3",
      tools: [
        {
          name: "run_task",
          fingerprint: `sha256:${"b".repeat(64)}`,
        },
      ],
    },
  ],
});

const options = (overrides = {}) => ({
  repoVisibility: () => "public",
  acceptedWarnings: [],
  read: () => ({ ok: true }),
  ...overrides,
});

const fakeKey = () => `ghp_${"A".repeat(20)}`;

test("detects supported key patterns and returns labels, not matches", () => {
  const labels = findKeyPatterns(`value ${fakeKey()} and task-runner`);
  assert.ok(labels.includes("GitHub token"));
  assert.ok(!labels.some((label) => label.includes("ghp_")));
  assert.deepEqual(findKeyPatterns("task-runner"), []);
});

test("URL checks find credentials, sensitive parameters, long mixed values and encoded keys", () => {
  assert.ok(
    urlKeyProblems("https://user:pass@example.test/path").includes(
      "URL userinfo",
    ),
  );
  assert.ok(
    urlKeyProblems("https://example.test/?api_key=value").some((p) =>
      p.includes("parameter"),
    ),
  );
  assert.ok(
    urlKeyProblems(`https://example.test/${"a1".repeat(12)}`).some((p) =>
      p.includes("long mixed"),
    ),
  );
  assert.ok(
    urlKeyProblems(
      `https://example.test/?x=${encodeURIComponent(fakeKey())}`,
    ).some((p) => p.includes("GitHub token")),
  );
});

test("exports only documented fields and round-trips clean belts", () => {
  const belt = cleanBelt();
  belt.private_setting = fakeKey();
  belt.items[0].approval = fakeKey();
  belt.items[1].tools[0].private_note = fakeKey();
  const result = exportBelt(belt, options());
  assert.equal(result.status, "ready");
  assert.equal(result.portable, true);
  assert.equal(result.text, `${JSON.stringify(cleanBelt(), null, 2)}\n`);
  assert.equal(JSON.parse(result.text).name, "task-runner");
  assert.equal(belt.private_setting, fakeKey());
});

test("blocks keys in every allowed string field at each level without returning the value", () => {
  const cases = [
    (b, key) => (b.name = key),
    (b, key) => (b.description = key),
    (b, key) => (b.license = key),
    (b, key) => (b.tasks[0] = key),
    (b, key) => (b.category = key),
    (b, key) => (b.items[0].name = key),
    (b, key) => (b.items[0].repo = `github.com/${key}/skills`),
    (b, key) => (b.items[0].path = key),
    (b, key) => (b.items[0].commit = key),
    (b, key) => (b.items[0].found_on[0] = key),
    (b, key) => (b.items[1].server = key),
    (b, key) => (b.items[1].package = `npm:${key}@1.2.3`),
    (b, key) => (b.items[1].tools[0].name = key),
    (b, key) => (b.items[1].tools[0].fingerprint = key),
  ];
  for (const mutate of cases) {
    const key = fakeKey();
    const belt = cleanBelt();
    mutate(belt, key);
    const result = exportBelt(belt, options());
    assert.equal(
      result.status,
      "blocked",
      `allowed-field case ${cases.indexOf(mutate)}`,
    );
    assert.ok(JSON.stringify(result).includes("field"));
    assert.ok(!JSON.stringify(result).includes(key));
  }
});

test("blocks URL secrets and checks unknown fields without copying them", () => {
  const belt = cleanBelt();
  belt.items[1].url = `https://example.test/?token=${fakeKey()}`;
  belt.items[1].package = undefined;
  const result = exportBelt(belt, options());
  assert.equal(result.status, "blocked");
  assert.ok(!JSON.stringify(result).includes(fakeKey()));

  const unknown = cleanBelt();
  unknown.items[0].unexpected = fakeKey();
  const clean = exportBelt(unknown, options());
  assert.equal(clean.status, "ready");
  assert.ok(!clean.text.includes(fakeKey()));
});

test("warns for private and unknown repos, and asks again for new warning ids", () => {
  const belt = cleanBelt();
  belt.items.push({
    ...belt.items[0],
    name: "private-skill",
    repo: "github.com/acme/private",
  });
  const visibility = (repo) =>
    repo.endsWith("private") ? "private" : "unknown";
  const first = exportBelt(belt, options({ repoVisibility: visibility }));
  assert.equal(first.status, "needs-confirmation");
  assert.match(first.warnings[0].id, /^private:/);
  assert.deepEqual(
    first.warnings.map((warning) => warning.id),
    [
      "private:github.com/acme/private/tasks/runner",
      "unknown:github.com/example/skills/tasks/runner",
    ],
  );
  const accepted = exportBelt(
    belt,
    options({
      repoVisibility: visibility,
      acceptedWarnings: first.warnings.map((w) => w.id),
    }),
  );
  assert.equal(accepted.status, "ready");
  belt.items.push({
    ...belt.items[0],
    name: "another",
    repo: "github.com/acme/another",
  });
  assert.equal(
    exportBelt(
      belt,
      options({
        repoVisibility: visibility,
        acceptedWarnings: first.warnings.map((w) => w.id),
      }),
    ).status,
    "needs-confirmation",
  );
});

test("addressless servers make exports non-portable and read failures block", () => {
  const belt = cleanBelt();
  delete belt.items[1].package;
  const result = exportBelt(
    belt,
    options({ acceptedWarnings: ["server:task-tools"] }),
  );
  assert.equal(result.status, "ready");
  assert.equal(result.portable, false);
  assert.equal(
    exportBelt(cleanBelt(), options({ read: () => ({ ok: false }) })).status,
    "blocked",
  );
});
