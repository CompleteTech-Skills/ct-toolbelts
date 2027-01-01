import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { comparePublicListLicenseDrift } from "../packages/core/src/public-list-license-drift.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, "\n");
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

/**
 * In-memory portable list builder kept separate from repository admission
 * rules (`buildBeltList` / `checkPublicBelt`). Allows arbitrary or omitted
 * `license` declarations so declaration drift can be exercised synthetically.
 */
function buildPortableList(files) {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.name, b.name));
  const belts = sorted.map(({ name, text }) => {
    const normalized = normalizeLineEndings(text);
    const parsed = readBelt(normalized, "portable");
    assert.equal(parsed.ok, true, `expected valid portable belt: ${name}`);
    const sha256 = createHash("sha256")
      .update(normalized, "utf8")
      .digest("hex");
    return {
      file: `belts/${name}`,
      sha256,
      belt: parsed.belt,
    };
  });
  const list = { list_version: 1, belts };
  const text = `${JSON.stringify(list, null, 2)}\n`;
  return { list, text };
}

function skillBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} belt.`,
  license,
  commit = COMMIT_A,
  comment,
} = {}) {
  const lines = [];
  if (comment !== undefined) lines.push(`# ${comment}`);
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
  );
  if (license !== undefined) {
    lines.push(`license: ${JSON.stringify(license)}`);
  }
  lines.push(
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "",
  );
  return lines.join("\n");
}

function toolBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} tool belt.`,
  license,
  server = `${name}-server`,
  pkg = `npm:@example-org/${name}-tools@1.2.3`,
  tools = [{ name: "inspect_item", fingerprint: FP_A }],
  comment,
} = {}) {
  const lines = [];
  if (comment !== undefined) lines.push(`# ${comment}`);
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
  );
  if (license !== undefined) {
    lines.push(`license: ${JSON.stringify(license)}`);
  }
  lines.push(
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    `    package: ${pkg}`,
    "    tools:",
  );
  for (const tool of tools) {
    lines.push(
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function rotate(items, offset) {
  const n = items.length;
  const shift = ((offset % n) + n) % n;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

function permuteSample(items) {
  return [
    [...items],
    [...items].reverse(),
    rotate(items, 2),
    [
      ...items.filter((_, i) => i % 2 === 0),
      ...items.filter((_, i) => i % 2 === 1),
    ],
    [
      ...items.filter((_, i) => i % 2 === 1),
      ...items.filter((_, i) => i % 2 === 0),
    ],
  ];
}

test("portable in-memory list builder is separate from repository admission rules", () => {
  const files = [
    {
      name: "custom-license.yaml",
      text: skillBeltYaml({
        name: "custom-license",
        license: "Synthetic License A",
      }),
    },
    {
      name: "omitted-license.yaml",
      text: skillBeltYaml({
        name: "omitted-license",
        license: undefined,
      }),
    },
  ];

  const portable = buildPortableList(files);
  assert.equal(portable.list.list_version, 1);
  assert.equal(portable.list.belts.length, 2);
  assert.equal(portable.list.belts[0].file, "belts/custom-license.yaml");
  assert.equal(portable.list.belts[0].belt.license, "Synthetic License A");
  assert.equal(portable.list.belts[1].file, "belts/omitted-license.yaml");
  assert.equal(portable.list.belts[1].belt.license, undefined);

  const admitted = buildBeltList(files);
  assert.equal(admitted.ok, false);
  assert.deepEqual(
    admitted.problems.map((p) => p.file),
    ["belts/custom-license.yaml", "belts/omitted-license.yaml"],
  );
  for (const problem of admitted.problems) {
    assert.match(problem.message, /\(license\):/);
  }
});

test("cross-checks version reuse review and license drift across successive snapshots", () => {
  const snapshot1Files = [
    {
      name: "alpha.yaml",
      text: skillBeltYaml({ name: "alpha", license: "Synthetic License A" }),
    },
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: "Synthetic License B" }),
    },
    {
      name: "charlie.yaml",
      text: toolBeltYaml({
        name: "charlie",
        license: "Synthetic License C",
        tools: [{ name: "inspect_item", fingerprint: FP_A }],
      }),
    },
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.0.0",
        license: "Synthetic License D",
      }),
    },
    {
      name: "echo.yaml",
      text: skillBeltYaml({ name: "echo", license: "Synthetic License E" }),
    },
    {
      name: "foxtrot.yaml",
      text: skillBeltYaml({ name: "foxtrot", license: "Synthetic License F" }),
    },
  ];

  const snapshot2Files = [
    {
      name: "alpha.yaml",
      text: skillBeltYaml({
        name: "alpha",
        license: "Synthetic License A",
        comment: "comment-only edit",
      }),
    },
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: undefined }),
    },
    {
      name: "charlie.yaml",
      text: toolBeltYaml({
        name: "charlie",
        license: "Synthetic License C Revised",
        tools: [{ name: "inspect_item", fingerprint: FP_B }],
      }),
    },
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.1.0",
        license: "Synthetic License D",
      }),
    },
    {
      name: "echo.yaml",
      text: skillBeltYaml({ name: "echo", license: "Synthetic License E" }),
    },
    {
      name: "foxtrot.yaml",
      text: skillBeltYaml({
        name: "foxtrot",
        license: "Synthetic License F Revised",
      }),
    },
  ];

  const snapshot3Files = snapshot2Files.map((file) =>
    file.name === "bravo.yaml"
      ? {
          name: "bravo.yaml",
          text: skillBeltYaml({
            name: "bravo",
            license: "Synthetic License B",
          }),
        }
      : file,
  );

  const s1 = buildPortableList(snapshot1Files);
  const s2 = buildPortableList(snapshot2Files);
  const s3 = buildPortableList(snapshot3Files);
  deepFreeze(s1.list);
  deepFreeze(s2.list);
  deepFreeze(s3.list);

  // Snapshot 1 -> Snapshot 2
  const reuse12 = reviewPublicListVersionReuse(s1.list, s2.list);
  const drift12 = comparePublicListLicenseDrift(s1.list, s2.list);
  assert.equal(isListCurrent(s1.text, s2.text), false);

  assert.deepEqual(
    reuse12.reusedVersions.map((item) => ({
      file: item.file,
      previousFile: item.previousFile,
      name: item.name,
      version: item.version,
      changedGroups: item.changedGroups,
    })),
    [
      {
        file: "belts/bravo.yaml",
        previousFile: "belts/bravo.yaml",
        name: "bravo",
        version: "1.0.0",
        changedGroups: ["license"],
      },
      {
        file: "belts/charlie.yaml",
        previousFile: "belts/charlie.yaml",
        name: "charlie",
        version: "1.0.0",
        changedGroups: ["license", "tool_definitions"],
      },
      {
        file: "belts/foxtrot.yaml",
        previousFile: "belts/foxtrot.yaml",
        name: "foxtrot",
        version: "1.0.0",
        changedGroups: ["license"],
      },
    ],
  );
  assert.deepEqual(
    reuse12.sourceOnlyChanges.map((item) => ({
      file: item.file,
      previousFile: item.previousFile,
      name: item.name,
      version: item.version,
    })),
    [
      {
        file: "belts/alpha.yaml",
        previousFile: "belts/alpha.yaml",
        name: "alpha",
        version: "1.0.0",
      },
    ],
  );
  for (const entry of [
    ...reuse12.reusedVersions,
    ...reuse12.sourceOnlyChanges,
  ]) {
    assert.notEqual(entry.previousSha256, entry.nextSha256);
  }

  assert.deepEqual(drift12, [
    {
      beltName: "bravo",
      change: "changed",
      previous: { version: "1.0.0", license: "Synthetic License B" },
      current: { version: "1.0.0" },
    },
    {
      beltName: "charlie",
      change: "changed",
      previous: { version: "1.0.0", license: "Synthetic License C" },
      current: { version: "1.0.0", license: "Synthetic License C Revised" },
    },
    {
      beltName: "foxtrot",
      change: "changed",
      previous: { version: "1.0.0", license: "Synthetic License F" },
      current: { version: "1.0.0", license: "Synthetic License F Revised" },
    },
  ]);
  assert.equal(Object.hasOwn(drift12[0].current, "license"), false);

  // Cross-check agreement: every reused version with "license" matches a drift "changed" entry.
  const reusedLicenseNames = reuse12.reusedVersions
    .filter((entry) => entry.changedGroups.includes("license"))
    .map((entry) => entry.name);
  const driftChangedNames = drift12
    .filter((entry) => entry.change === "changed")
    .map((entry) => entry.beltName);
  assert.deepEqual(reusedLicenseNames, driftChangedNames);

  // Snapshot 2 -> Snapshot 3 (restored declaration for bravo)
  const reuse23 = reviewPublicListVersionReuse(s2.list, s3.list);
  const drift23 = comparePublicListLicenseDrift(s2.list, s3.list);
  assert.equal(isListCurrent(s2.text, s3.text), false);

  assert.deepEqual(
    reuse23.reusedVersions.map((item) => ({
      file: item.file,
      previousFile: item.previousFile,
      name: item.name,
      version: item.version,
      changedGroups: item.changedGroups,
    })),
    [
      {
        file: "belts/bravo.yaml",
        previousFile: "belts/bravo.yaml",
        name: "bravo",
        version: "1.0.0",
        changedGroups: ["license"],
      },
    ],
  );
  assert.deepEqual(reuse23.sourceOnlyChanges, []);
  assert.deepEqual(drift23, [
    {
      beltName: "bravo",
      change: "changed",
      previous: { version: "1.0.0" },
      current: { version: "1.0.0", license: "Synthetic License B" },
    },
  ]);
  assert.equal(Object.hasOwn(drift23[0].previous, "license"), false);
});

test("distinguishes comment-only edit from CRLF conversion", () => {
  const baseText = skillBeltYaml({
    name: "alpha",
    license: "Synthetic License A",
  });
  const base = buildPortableList([{ name: "alpha.yaml", text: baseText }]);
  const commented = buildPortableList([
    {
      name: "alpha.yaml",
      text: skillBeltYaml({
        name: "alpha",
        license: "Synthetic License A",
        comment: "editorial note only",
      }),
    },
  ]);
  const crlf = buildPortableList([
    { name: "alpha.yaml", text: baseText.replaceAll("\n", "\r\n") },
  ]);

  const commentReuse = reviewPublicListVersionReuse(base.list, commented.list);
  assert.deepEqual(commentReuse.reusedVersions, []);
  assert.equal(commentReuse.sourceOnlyChanges.length, 1);
  assert.equal(commentReuse.sourceOnlyChanges[0].file, "belts/alpha.yaml");
  assert.equal(
    commentReuse.sourceOnlyChanges[0].previousFile,
    "belts/alpha.yaml",
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(base.list, commented.list),
    [],
  );
  assert.equal(isListCurrent(base.text, commented.text), false);

  const crlfReuse = reviewPublicListVersionReuse(base.list, crlf.list);
  assert.deepEqual(crlfReuse, { reusedVersions: [], sourceOnlyChanges: [] });
  assert.deepEqual(comparePublicListLicenseDrift(base.list, crlf.list), []);
  assert.equal(isListCurrent(base.text, crlf.text), true);
  assert.equal(
    isListCurrent(base.text.replaceAll("\n", "\r\n"), crlf.text),
    true,
  );
});

test("omitted then restored declaration round-trips cleanly and detects commented restore", () => {
  const original = buildPortableList([
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: "Synthetic License B" }),
    },
  ]);
  const omitted = buildPortableList([
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: undefined }),
    },
  ]);
  const restoredExact = buildPortableList([
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: "Synthetic License B" }),
    },
  ]);
  const restoredWithComment = buildPortableList([
    {
      name: "bravo.yaml",
      text: skillBeltYaml({
        name: "bravo",
        license: "Synthetic License B",
        comment: "restored declaration",
      }),
    },
  ]);

  // Original -> restored (exact)
  assert.deepEqual(
    reviewPublicListVersionReuse(original.list, restoredExact.list),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(original.list, restoredExact.list),
    [],
  );
  assert.equal(isListCurrent(original.text, restoredExact.text), true);

  // Original -> restored (with comment)
  const commentedRestoreReuse = reviewPublicListVersionReuse(
    original.list,
    restoredWithComment.list,
  );
  assert.deepEqual(commentedRestoreReuse.reusedVersions, []);
  assert.equal(commentedRestoreReuse.sourceOnlyChanges.length, 1);
  assert.equal(
    commentedRestoreReuse.sourceOnlyChanges[0].file,
    "belts/bravo.yaml",
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(original.list, restoredWithComment.list),
    [],
  );
  assert.equal(isListCurrent(original.text, restoredWithComment.text), false);

  // Omitted -> restored (exact)
  const restoreReuse = reviewPublicListVersionReuse(
    omitted.list,
    restoredExact.list,
  );
  assert.equal(restoreReuse.reusedVersions.length, 1);
  assert.deepEqual(restoreReuse.reusedVersions[0].changedGroups, ["license"]);
  assert.deepEqual(
    comparePublicListLicenseDrift(omitted.list, restoredExact.list),
    [
      {
        beltName: "bravo",
        change: "changed",
        previous: { version: "1.0.0" },
        current: { version: "1.0.0", license: "Synthetic License B" },
      },
    ],
  );
  assert.equal(isListCurrent(omitted.text, restoredExact.text), false);
});

test("simultaneous tool and declaration changes report exact combined groups", async (t) => {
  const before = buildPortableList([
    {
      name: "charlie.yaml",
      text: toolBeltYaml({
        name: "charlie",
        license: "Synthetic License C",
        pkg: "npm:@example-org/charlie-tools@1.2.3",
        tools: [{ name: "inspect_item", fingerprint: FP_A }],
      }),
    },
  ]);

  await t.test("fingerprint and license change together", () => {
    const after = buildPortableList([
      {
        name: "charlie.yaml",
        text: toolBeltYaml({
          name: "charlie",
          license: "Synthetic License C Revised",
          pkg: "npm:@example-org/charlie-tools@1.2.3",
          tools: [{ name: "inspect_item", fingerprint: FP_B }],
        }),
      },
    ]);
    const reuse = reviewPublicListVersionReuse(before.list, after.list);
    assert.deepEqual(reuse.sourceOnlyChanges, []);
    assert.equal(reuse.reusedVersions.length, 1);
    assert.equal(reuse.reusedVersions[0].file, "belts/charlie.yaml");
    assert.deepEqual(reuse.reusedVersions[0].changedGroups, [
      "license",
      "tool_definitions",
    ]);
    assert.deepEqual(comparePublicListLicenseDrift(before.list, after.list), [
      {
        beltName: "charlie",
        change: "changed",
        previous: { version: "1.0.0", license: "Synthetic License C" },
        current: { version: "1.0.0", license: "Synthetic License C Revised" },
      },
    ]);
    assert.equal(isListCurrent(before.text, after.text), false);
  });

  await t.test("package, fingerprint, and license change together", () => {
    const after = buildPortableList([
      {
        name: "charlie.yaml",
        text: toolBeltYaml({
          name: "charlie",
          license: "Synthetic License C Revised",
          pkg: "npm:@example-org/charlie-tools@1.2.4",
          tools: [{ name: "inspect_item", fingerprint: FP_B }],
        }),
      },
    ]);
    const reuse = reviewPublicListVersionReuse(before.list, after.list);
    assert.equal(reuse.reusedVersions.length, 1);
    assert.deepEqual(reuse.reusedVersions[0].changedGroups, [
      "license",
      "member_pins",
      "tool_definitions",
    ]);
    assert.deepEqual(comparePublicListLicenseDrift(before.list, after.list), [
      {
        beltName: "charlie",
        change: "changed",
        previous: { version: "1.0.0", license: "Synthetic License C" },
        current: { version: "1.0.0", license: "Synthetic License C Revised" },
      },
    ]);
    assert.equal(isListCurrent(before.text, after.text), false);
  });
});

test("version change distinguishes untouched vs changed declaration text", () => {
  const before = buildPortableList([
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.0.0",
        license: "Synthetic License D",
      }),
    },
  ]);
  const bumpedSameLicense = buildPortableList([
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.1.0",
        license: "Synthetic License D",
      }),
    },
  ]);
  const bumpedNewLicense = buildPortableList([
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.1.0",
        license: "Synthetic License D Revised",
      }),
    },
  ]);

  assert.deepEqual(
    reviewPublicListVersionReuse(before.list, bumpedSameLicense.list),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(before.list, bumpedSameLicense.list),
    [],
  );
  assert.equal(isListCurrent(before.text, bumpedSameLicense.text), false);

  assert.deepEqual(
    reviewPublicListVersionReuse(before.list, bumpedNewLicense.list),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(before.list, bumpedNewLicense.list),
    [
      {
        beltName: "delta",
        change: "changed",
        previous: { version: "1.0.0", license: "Synthetic License D" },
        current: { version: "1.1.0", license: "Synthetic License D Revised" },
      },
    ],
  );
  assert.equal(isListCurrent(before.text, bumpedNewLicense.text), false);
});

test("shuffled input orders produce identical list text, reviews, drift, and freshness", () => {
  const baseFiles = [
    {
      name: "alpha.yaml",
      text: skillBeltYaml({ name: "alpha", license: "Synthetic License A" }),
    },
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: "Synthetic License B" }),
    },
    {
      name: "charlie.yaml",
      text: toolBeltYaml({
        name: "charlie",
        license: "Synthetic License C",
        tools: [{ name: "inspect_item", fingerprint: FP_A }],
      }),
    },
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.0.0",
        license: "Synthetic License D",
      }),
    },
  ];
  const nextFiles = [
    {
      name: "alpha.yaml",
      text: skillBeltYaml({
        name: "alpha",
        license: "Synthetic License A",
        comment: "comment-only",
      }),
    },
    {
      name: "bravo.yaml",
      text: skillBeltYaml({ name: "bravo", license: undefined }),
    },
    {
      name: "charlie.yaml",
      text: toolBeltYaml({
        name: "charlie",
        license: "Synthetic License C Revised",
        tools: [{ name: "inspect_item", fingerprint: FP_B }],
      }),
    },
    {
      name: "delta.yaml",
      text: skillBeltYaml({
        name: "delta",
        version: "1.1.0",
        license: "Synthetic License D",
      }),
    },
  ];

  const expectedBase = buildPortableList(baseFiles);
  const expectedNext = buildPortableList(nextFiles);
  const expectedReuse = reviewPublicListVersionReuse(
    expectedBase.list,
    expectedNext.list,
  );
  const expectedDrift = comparePublicListLicenseDrift(
    expectedBase.list,
    expectedNext.list,
  );
  const expectedCurrent = isListCurrent(expectedBase.text, expectedNext.text);

  const baseOrders = permuteSample(baseFiles);
  const nextOrders = permuteSample(nextFiles);

  for (let i = 0; i < baseOrders.length; i++) {
    const base = buildPortableList(
      baseOrders[i].map((entry, idx) =>
        idx % 2 === 0
          ? { ...entry, text: entry.text.replaceAll("\n", "\r\n") }
          : entry,
      ),
    );
    const next = buildPortableList(nextOrders[i]);

    assert.equal(base.text, expectedBase.text);
    assert.equal(next.text, expectedNext.text);
    assert.deepEqual(base.list, expectedBase.list);
    assert.deepEqual(next.list, expectedNext.list);
    assert.deepEqual(
      reviewPublicListVersionReuse(base.list, next.list),
      expectedReuse,
    );
    assert.deepEqual(
      comparePublicListLicenseDrift(base.list, next.list),
      expectedDrift,
    );
    assert.equal(isListCurrent(base.text, next.text), expectedCurrent);
  }
});
