import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { compareBeltPortability } from "../packages/core/src/belt-portability-diagnostics.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMITS = {
  alpha: "0123456789abcdef0123456789abcdef01234567",
  bravo: "123456789abcdef0123456789abcdef012345678",
  charlie: "23456789abcdef0123456789abcdef0123456789",
};

const FINGERPRINTS = {
  alpha: `sha256:${"a".repeat(64)}`,
  bravo: `sha256:${"b".repeat(64)}`,
  charlie: `sha256:${"c".repeat(64)}`,
};

function makeBelt({
  name,
  version = "1.0.0",
  commit,
  server,
  origin = {},
  toolName,
  fingerprint,
}) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      license: "CC-BY-4.0",
      items: [
        {
          kind: "skill",
          name: `${name}-skill`,
          repo: "github.com/example-org/sample-skills",
          path: `skills/${name}`,
          commit,
        },
        {
          kind: "tool",
          server,
          ...origin,
          tools: [{ name: toolName, fingerprint }],
        },
      ],
    },
    null,
    2,
  );
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

function formatProblem(problem) {
  return `line ${problem.line} (${problem.field}): ${problem.message}${problem.fix ? ` ${problem.fix}` : ""}`;
}

function problemSignature(problem) {
  return JSON.stringify([
    problem.line,
    problem.field,
    problem.message,
    problem.fix,
  ]);
}

function expectedProblemsFromParity(files) {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.name, b.name));
  return sorted.flatMap(({ name, text }) => {
    const parity = compareBeltPortability(text);
    if (parity.ok) return [];
    const expectedSet = [
      ...parity.sharedProblems,
      ...parity.portableOnlyProblems,
    ];
    const portable = readBelt(text, "portable");
    assert.equal(portable.ok, false);
    assert.deepEqual(
      [...expectedSet].map(problemSignature).sort(),
      [...portable.problems].map(problemSignature).sort(),
    );
    return portable.problems.map((problem) => ({
      file: `belts/${name}`,
      message: formatProblem(problem),
    }));
  });
}

function assertNoPartialList(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "list"), false);
  assert.equal(Object.hasOwn(result, "text"), false);
}

function assertPermutedFailureParity(files, expected) {
  let first;
  for (const order of permutations(files)) {
    const result = buildBeltList(order);
    assertNoPartialList(result);
    assert.deepEqual(result.problems, expected);
    if (first === undefined) first = result;
    else assert.deepEqual(result, first);
  }
  return first;
}

function fixtureSet() {
  const alphaPortable = {
    name: "alpha-portable.yaml",
    text: makeBelt({
      name: "alpha-portable",
      commit: COMMITS.alpha,
      server: "alpha-tools",
      origin: { package: "npm:@example-org/alpha-tools@1.0.0" },
      toolName: "check_alpha",
      fingerprint: FINGERPRINTS.alpha,
    }),
  };
  const alphaLocalRegression = {
    name: "alpha-portable.yaml",
    text: makeBelt({
      name: "alpha-portable",
      commit: COMMITS.alpha,
      server: "alpha-tools",
      toolName: "check_alpha",
      fingerprint: FINGERPRINTS.alpha,
    }),
  };
  const bravoAddressless = {
    name: "bravo-addressless.yaml",
    text: makeBelt({
      name: "bravo-addressless",
      commit: COMMITS.bravo,
      server: "bravo-tools",
      toolName: "check_bravo",
      fingerprint: FINGERPRINTS.bravo,
    }),
  };
  const bravoFixed = {
    name: "bravo-addressless.yaml",
    text: makeBelt({
      name: "bravo-addressless",
      commit: COMMITS.bravo,
      server: "bravo-tools",
      origin: { package: "npm:@example-org/bravo-tools@2.1.0" },
      toolName: "check_bravo",
      fingerprint: FINGERPRINTS.bravo,
    }),
  };
  const charlieBoth = {
    name: "charlie-both.yaml",
    text: makeBelt({
      name: "charlie-both",
      version: "not-a-semver",
      commit: COMMITS.charlie,
      server: "charlie-tools",
      toolName: "check_charlie",
      fingerprint: FINGERPRINTS.charlie,
    }),
  };
  const charliePortabilityOnly = {
    name: "charlie-both.yaml",
    text: makeBelt({
      name: "charlie-both",
      version: "1.0.0",
      commit: COMMITS.charlie,
      server: "charlie-tools",
      toolName: "check_charlie",
      fingerprint: FINGERPRINTS.charlie,
    }),
  };
  const charlieValidationOnly = {
    name: "charlie-both.yaml",
    text: makeBelt({
      name: "charlie-both",
      version: "not-a-semver",
      commit: COMMITS.charlie,
      server: "charlie-tools",
      origin: { url: "https://tools.example.org/charlie-mcp" },
      toolName: "check_charlie",
      fingerprint: FINGERPRINTS.charlie,
    }),
  };
  const charlieFixed = {
    name: "charlie-both.yaml",
    text: makeBelt({
      name: "charlie-both",
      version: "1.0.0",
      commit: COMMITS.charlie,
      server: "charlie-tools",
      origin: { url: "https://tools.example.org/charlie-mcp" },
      toolName: "check_charlie",
      fingerprint: FINGERPRINTS.charlie,
    }),
  };

  return {
    alphaPortable,
    alphaLocalRegression,
    bravoAddressless,
    bravoFixed,
    charlieBoth,
    charliePortabilityOnly,
    charlieValidationOnly,
    charlieFixed,
  };
}

function assertExactItemPins(serializedText) {
  const parsed = JSON.parse(serializedText);
  assert.equal(parsed.list_version, 1);
  assert.deepEqual(
    parsed.belts.map((entry) => entry.file),
    [
      "belts/alpha-portable.yaml",
      "belts/bravo-addressless.yaml",
      "belts/charlie-both.yaml",
    ],
  );
  assert.deepEqual(
    parsed.belts.map((entry) => entry.belt.items),
    [
      [
        {
          kind: "skill",
          name: "alpha-portable-skill",
          repo: "github.com/example-org/sample-skills",
          path: "skills/alpha-portable",
          commit: COMMITS.alpha,
        },
        {
          kind: "tool",
          server: "alpha-tools",
          package: "npm:@example-org/alpha-tools@1.0.0",
          tools: [{ name: "check_alpha", fingerprint: FINGERPRINTS.alpha }],
        },
      ],
      [
        {
          kind: "skill",
          name: "bravo-addressless-skill",
          repo: "github.com/example-org/sample-skills",
          path: "skills/bravo-addressless",
          commit: COMMITS.bravo,
        },
        {
          kind: "tool",
          server: "bravo-tools",
          package: "npm:@example-org/bravo-tools@2.1.0",
          tools: [{ name: "check_bravo", fingerprint: FINGERPRINTS.bravo }],
        },
      ],
      [
        {
          kind: "skill",
          name: "charlie-both-skill",
          repo: "github.com/example-org/sample-skills",
          path: "skills/charlie-both",
          commit: COMMITS.charlie,
        },
        {
          kind: "tool",
          server: "charlie-tools",
          url: "https://tools.example.org/charlie-mcp",
          tools: [{ name: "check_charlie", fingerprint: FINGERPRINTS.charlie }],
        },
      ],
    ],
  );
}

test("public list matches compareBeltPortability through repairs, permutations, pins, and local-only regression", () => {
  const {
    alphaPortable,
    alphaLocalRegression,
    bravoAddressless,
    bravoFixed,
    charlieBoth,
    charliePortabilityOnly,
    charlieFixed,
  } = fixtureSet();

  // Check individual file classifications against compareBeltPortability.
  const alphaParity = compareBeltPortability(alphaPortable.text);
  assert.equal(alphaParity.ok, true);

  assert.equal(readBelt(bravoAddressless.text, "local").ok, true);
  const bravoParity = compareBeltPortability(bravoAddressless.text);
  assert.equal(bravoParity.ok, false);
  assert.deepEqual(bravoParity.sharedProblems, []);
  assert.deepEqual(bravoParity.localOnlyProblems, []);
  assert.equal(bravoParity.portableOnlyProblems.length, 1);
  assert.equal(bravoParity.portableOnlyProblems[0].field, "items[1]");

  assert.equal(readBelt(charlieBoth.text, "local").ok, false);
  const charlieBothParity = compareBeltPortability(charlieBoth.text);
  assert.equal(charlieBothParity.ok, false);
  assert.equal(charlieBothParity.sharedProblems.length, 1);
  assert.equal(charlieBothParity.sharedProblems[0].field, "version");
  assert.deepEqual(charlieBothParity.localOnlyProblems, []);
  assert.equal(charlieBothParity.portableOnlyProblems.length, 1);
  assert.equal(charlieBothParity.portableOnlyProblems[0].field, "items[1]");

  // Stage 0: initial mixed batch fails with exact file and portable parity.
  const initialBatch = [alphaPortable, bravoAddressless, charlieBoth];
  const initialExpected = expectedProblemsFromParity(initialBatch);
  assert.deepEqual(
    initialExpected.map((p) => p.file),
    [
      "belts/bravo-addressless.yaml",
      "belts/charlie-both.yaml",
      "belts/charlie-both.yaml",
    ],
  );
  assertPermutedFailureParity(initialBatch, initialExpected);

  // Stage 1: repair bravo's addressless server; only charlie's two errors remain.
  assert.equal(compareBeltPortability(bravoFixed.text).ok, true);
  const afterBravoFix = [alphaPortable, bravoFixed, charlieBoth];
  const afterBravoExpected = expectedProblemsFromParity(afterBravoFix);
  assert.deepEqual(
    afterBravoExpected.map((p) => p.file),
    ["belts/charlie-both.yaml", "belts/charlie-both.yaml"],
  );
  assertPermutedFailureParity(afterBravoFix, afterBravoExpected);

  // Stage 2: repair charlie's ordinary version error; only portability error remains.
  assert.equal(readBelt(charliePortabilityOnly.text, "local").ok, true);
  const charliePortParity = compareBeltPortability(charliePortabilityOnly.text);
  assert.equal(charliePortParity.ok, false);
  assert.deepEqual(charliePortParity.sharedProblems, []);
  assert.deepEqual(charliePortParity.localOnlyProblems, []);
  assert.equal(charliePortParity.portableOnlyProblems.length, 1);

  const afterCharlieVersionFix = [
    alphaPortable,
    bravoFixed,
    charliePortabilityOnly,
  ];
  const afterCharlieVersionExpected = expectedProblemsFromParity(
    afterCharlieVersionFix,
  );
  assert.deepEqual(
    afterCharlieVersionExpected.map((p) => p.file),
    ["belts/charlie-both.yaml"],
  );
  assertPermutedFailureParity(
    afterCharlieVersionFix,
    afterCharlieVersionExpected,
  );

  // Stage 3: all files qualify; compare serialized output across permutations and verify pins.
  assert.equal(compareBeltPortability(charlieFixed.text).ok, true);
  const qualifiedBatch = [alphaPortable, bravoFixed, charlieFixed];
  let baseline;
  for (const order of permutations(qualifiedBatch)) {
    const built = buildBeltList(order);
    assert.equal(built.ok, true);
    if (baseline === undefined) baseline = built;
    else assert.equal(built.text, baseline.text);
  }
  assert.ok(baseline !== undefined);
  assertExactItemPins(baseline.text);

  // Stage 4: local-only regression on a previously valid portable belt fails across permutations.
  assert.equal(readBelt(alphaLocalRegression.text, "local").ok, true);
  const regressionParity = compareBeltPortability(alphaLocalRegression.text);
  assert.equal(regressionParity.ok, false);
  assert.deepEqual(regressionParity.sharedProblems, []);
  assert.deepEqual(regressionParity.localOnlyProblems, []);
  assert.equal(regressionParity.portableOnlyProblems.length, 1);
  assert.equal(regressionParity.portableOnlyProblems[0].field, "items[1]");

  const regressedBatch = [alphaLocalRegression, bravoFixed, charlieFixed];
  const regressedExpected = expectedProblemsFromParity(regressedBatch);
  assert.deepEqual(
    regressedExpected.map((p) => p.file),
    ["belts/alpha-portable.yaml"],
  );
  assertPermutedFailureParity(regressedBatch, regressedExpected);
});

test("public list preserves ordinary validation failure when portability problem is fixed first", () => {
  const { alphaPortable, bravoFixed, charlieValidationOnly, charlieFixed } =
    fixtureSet();

  const parity = compareBeltPortability(charlieValidationOnly.text);
  assert.equal(parity.ok, false);
  assert.equal(parity.sharedProblems.length, 1);
  assert.equal(parity.sharedProblems[0].field, "version");
  assert.deepEqual(parity.localOnlyProblems, []);
  assert.deepEqual(parity.portableOnlyProblems, []);

  const failingBatch = [alphaPortable, bravoFixed, charlieValidationOnly];
  const expected = expectedProblemsFromParity(failingBatch);
  assert.deepEqual(
    expected.map((p) => p.file),
    ["belts/charlie-both.yaml"],
  );
  assertPermutedFailureParity(failingBatch, expected);

  const repairedBatch = [alphaPortable, bravoFixed, charlieFixed];
  let baseline;
  for (const order of permutations(repairedBatch)) {
    const built = buildBeltList(order);
    assert.equal(built.ok, true);
    if (baseline === undefined) baseline = built;
    else assert.equal(built.text, baseline.text);
  }
  assert.ok(baseline !== undefined);
  assertExactItemPins(baseline.text);
});
