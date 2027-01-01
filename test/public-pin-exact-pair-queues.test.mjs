import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";

const REPO = "github.com/example/skills";
const COMMIT_1 = "1".repeat(40);
const COMMIT_2 = "2".repeat(40);
const COMMIT_3 = "3".repeat(40);
const FINGERPRINTS = [
  "sha256:" + "1".repeat(64),
  "sha256:" + "2".repeat(64),
  "sha256:" + "3".repeat(64),
];

function skill(name, commit, path = "skills/shared") {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${REPO}`,
    `    path: ${path}`,
    `    commit: "${commit}"`,
  ];
}

function tools(origin, pins) {
  return [
    "  - kind: tool",
    "    server: shared",
    `    package: npm:@example/shared@${origin}.0.0`,
    "    tools:",
    ...pins.flatMap(({ name, fingerprint }) => [
      `      - name: ${name}`,
      `        fingerprint: ${fingerprint}`,
    ]),
  ];
}

function belt(name, items, description = "A test belt.") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check exact pins",
    "category: testing-and-quality",
    "items:",
    ...items,
    "",
  ].join("\n");
}

function built(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function skillReference(previous, current) {
  const byPath = (pins) => Map.groupBy(pins, (pin) => pin.path);
  const beforeGroups = byPath(previous);
  const afterGroups = byPath(current);
  const result = { added: [], removed: [], commitChanged: [] };
  for (const path of [
    ...new Set([...beforeGroups.keys(), ...afterGroups.keys()]),
  ].sort()) {
    const before = [...(beforeGroups.get(path) ?? [])].sort(
      (a, b) =>
        a.commit.localeCompare(b.commit) || a.name.localeCompare(b.name),
    );
    const after = [...(afterGroups.get(path) ?? [])].sort(
      (a, b) =>
        a.commit.localeCompare(b.commit) || a.name.localeCompare(b.name),
    );
    const unmatchedBefore = [];
    const remaining = [...after];
    for (const pin of before) {
      const index = remaining.findIndex(
        (candidate) => candidate.commit === pin.commit,
      );
      if (index < 0) unmatchedBefore.push(pin);
      else remaining.splice(index, 1);
    }
    const paired = Math.min(unmatchedBefore.length, remaining.length);
    result.added.push(
      ...remaining.slice(paired).map((pin) => ({
        repo: REPO,
        path,
        name: pin.name,
        commit: pin.commit,
      })),
    );
    result.removed.push(
      ...unmatchedBefore.slice(paired).map((pin) => ({
        repo: REPO,
        path,
        name: pin.name,
        commit: pin.commit,
      })),
    );
    result.commitChanged.push(
      ...Array.from({ length: paired }, (_, index) => ({
        repo: REPO,
        path,
        previousCommit: unmatchedBefore[index].commit,
        currentCommit: remaining[index].commit,
        previousName: unmatchedBefore[index].name,
        currentName: remaining[index].name,
      })),
    );
  }
  return result;
}

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

test("skill pairing agrees with an independent sorted reference across permutations and unequal counts", () => {
  const before = [
    { name: "a", path: "skills/a", commit: COMMIT_1 },
    { name: "b", path: "skills/b", commit: COMMIT_1 },
    { name: "c", path: "skills/c", commit: COMMIT_2 },
  ];
  const after = [
    { name: "d", path: "skills/a", commit: COMMIT_1 },
    { name: "e", path: "skills/c", commit: COMMIT_3 },
  ];
  const expected = skillReference(before, after);
  for (const oldOrder of permutations(before)) {
    for (const newOrder of permutations(after)) {
      const result = inventoryPublicListPinChanges(
        built([
          {
            name: "pins.yaml",
            text: belt(
              "pins",
              oldOrder.flatMap((pin) => skill(pin.name, pin.commit, pin.path)),
            ),
          },
        ]).text,
        built([
          {
            name: "pins.yaml",
            text: belt(
              "pins",
              newOrder.flatMap((pin) => skill(pin.name, pin.commit, pin.path)),
            ),
          },
        ]),
      );
      assert.equal(result.status, "changed");
      assert.deepEqual(result.files[0].skills, expected);
    }
  }
});

test("tool comparisons preserve simultaneous origin and fingerprint edits", () => {
  const oldPins = [{ name: "alpha", fingerprint: FINGERPRINTS[0] }];
  const newPins = [{ name: "alpha", fingerprint: FINGERPRINTS[2] }];
  const result = inventoryPublicListPinChanges(
    built([{ name: "tools.yaml", text: belt("tools", tools(1, oldPins)) }])
      .text,
    built([{ name: "tools.yaml", text: belt("tools", tools(2, newPins)) }]),
  );
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files[0].tools, {
    added: [],
    removed: [],
    fingerprintChanged: [
      {
        server: "shared",
        name: "alpha",
        previousFingerprint: FINGERPRINTS[0],
        currentFingerprint: FINGERPRINTS[2],
      },
    ],
    originChanged: [
      {
        server: "shared",
        name: "alpha",
        previousOrigin: { package: "npm:@example/shared@1.0.0" },
        currentOrigin: { package: "npm:@example/shared@2.0.0" },
      },
    ],
  });
});

test("repeated pins in separate files stay scoped per file and wide tool lists remain valid", () => {
  const sharedSkill = skill("shared", COMMIT_1);
  const before = built([
    { name: "a.yaml", text: belt("a", sharedSkill) },
    { name: "b.yaml", text: belt("b", sharedSkill) },
  ]);
  const after = built([
    { name: "a.yaml", text: belt("a", skill("shared", COMMIT_2)) },
    { name: "b.yaml", text: belt("b", sharedSkill) },
  ]);
  const repeated = inventoryPublicListPinChanges(before.text, after);
  assert.equal(repeated.status, "changed");
  assert.deepEqual(
    repeated.files.map(({ file }) => file),
    ["belts/a.yaml"],
  );

  const wideBefore = Array.from({ length: 50 }, (_, index) => ({
    name: `tool-${String(index).padStart(2, "0")}`,
    fingerprint: `sha256:${String(index).padStart(64, "0")}`,
  }));
  const wideAfter = [...wideBefore].reverse();
  const wide = inventoryPublicListPinChanges(
    built([{ name: "wide.yaml", text: belt("wide", tools(1, wideBefore)) }])
      .text,
    built([{ name: "wide.yaml", text: belt("wide", tools(1, wideAfter)) }]),
  );
  assert.equal(wide.status, "changed");
  assert.deepEqual(wide.files, []);
  assert.deepEqual(wide.fileOnlyDrift, [
    { file: "belts/wide.yaml", reasons: ["sha256", "order"] },
  ]);
});

test("metadata-only drift does not become pin drift", () => {
  const previous = built([
    {
      name: "meta.yaml",
      text: belt("meta", skill("one", COMMIT_1), "Before."),
    },
  ]);
  const current = built([
    { name: "meta.yaml", text: belt("meta", skill("one", COMMIT_1), "After.") },
  ]);
  const result = inventoryPublicListPinChanges(previous.text, current);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.fileOnlyDrift, [
    { file: "belts/meta.yaml", reasons: ["sha256", "metadata"] },
  ]);
});

test("duplicate identities are rejected before pin comparison", () => {
  const cases = [
    {
      items: [...skill("one", COMMIT_1), ...skill("two", COMMIT_2)],
      message: "Skill repository and path are repeated.",
    },
    {
      items: [
        ...tools(1, [{ name: "alpha", fingerprint: FINGERPRINTS[0] }]),
        ...tools(2, [{ name: "beta", fingerprint: FINGERPRINTS[1] }]),
      ],
      message: "Server name is repeated.",
    },
    {
      items: tools(1, [
        { name: "alpha", fingerprint: FINGERPRINTS[0] },
        { name: "alpha", fingerprint: FINGERPRINTS[1] },
      ]),
      message: "Tool name is repeated on this server.",
    },
  ];
  for (const { items, message } of cases) {
    const result = buildBeltList([
      { name: "pins.yaml", text: belt("pins", items) },
    ]);
    assert.equal(result.ok, false);
    assert.match(
      JSON.stringify(result),
      new RegExp(message.replaceAll(".", "\\.")),
    );
  }
});

test("valid tool comparison does not serialize per-pin exact-match keys", () => {
  const previous = built([
    {
      name: "tools.yaml",
      text: belt(
        "tools",
        tools(1, [{ name: "alpha", fingerprint: FINGERPRINTS[0] }]),
      ),
    },
  ]);
  const current = built([
    {
      name: "tools.yaml",
      text: belt(
        "tools",
        tools(2, [{ name: "alpha", fingerprint: FINGERPRINTS[1] }]),
      ),
    },
  ]);
  const stringify = JSON.stringify;
  let exactKeys = 0;
  JSON.stringify = function (value, ...args) {
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      typeof value[0] === "string" &&
      value[0].startsWith("sha256:")
    )
      exactKeys++;
    return stringify.call(this, value, ...args);
  };
  try {
    const result = inventoryPublicListPinChanges(previous.text, current);
    assert.equal(result.status, "changed");
    assert.equal(result.files[0].tools.fingerprintChanged.length, 1);
    assert.equal(result.files[0].tools.originChanged.length, 1);
  } finally {
    JSON.stringify = stringify;
  }
  assert.equal(exactKeys, 0);
});
