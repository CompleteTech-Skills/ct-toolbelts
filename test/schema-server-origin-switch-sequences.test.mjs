import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const FINGERPRINTS = {
  left: `sha256:${"a".repeat(64)}`,
  target: `sha256:${"b".repeat(64)}`,
  right: `sha256:${"c".repeat(64)}`,
  independent: `sha256:${"d".repeat(64)}`,
};

const TARGET_PACKAGE = "npm:@example-org/switch-target@1.2.3";
const TARGET_OCI_PACKAGE = "oci:ghcr.io/example-org/switch-target@1.2.3";
const TARGET_URL = "https://mcp.example.org/switch-target";

function makeTool(name, fingerprint) {
  return { name, fingerprint };
}

function makeAdjacentLeft() {
  return {
    kind: "tool",
    server: "adjacent-left",
    package: "npm:@example-org/adjacent-left@1.0.0",
    tools: [makeTool("left_check", FINGERPRINTS.left)],
  };
}

function makeAdjacentRight() {
  return {
    kind: "tool",
    server: "adjacent-right",
    url: "https://mcp.example.org/adjacent-right",
    tools: [makeTool("right_check", FINGERPRINTS.right)],
  };
}

function makeTarget() {
  return {
    kind: "tool",
    server: "switch-target",
    tools: [makeTool("target_check", FINGERPRINTS.target)],
  };
}

function makeIndependentLocal() {
  return {
    kind: "tool",
    server: "independent-local",
    tools: [makeTool("independent_check", FINGERPRINTS.independent)],
  };
}

function makeBelt(items, name = "server-origin-switch-sequences") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items,
  };
}

function copyErrors(errors) {
  return (errors ?? []).map((error) => structuredClone(error));
}

function errorPathsFor(errors, keyword) {
  return [
    ...new Set(
      errors
        .filter((error) => error.keyword === keyword)
        .map((error) => error.instancePath),
    ),
  ].sort();
}

function assertPortableOriginError(errors, index, stepLabel) {
  const path = `/items/${index}`;
  assert.ok(
    errors.some(
      (error) => error.keyword === "anyOf" && error.instancePath === path,
    ),
    `${stepLabel}: expected portable anyOf error at ${path}; got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.some(
      (error) =>
        error.keyword === "required" &&
        error.instancePath === path &&
        error.params.missingProperty === "package",
    ),
    `${stepLabel}: expected missing package error at ${path}; got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.some(
      (error) =>
        error.keyword === "required" &&
        error.instancePath === path &&
        error.params.missingProperty === "url",
    ),
    `${stepLabel}: expected missing url error at ${path}; got ${JSON.stringify(errors)}`,
  );
}

function assertConflictError(errors, index, stepLabel, mode) {
  const path = `/items/${index}`;
  assert.ok(
    errors.some(
      (error) => error.keyword === "oneOf" && error.instancePath === path,
    ),
    `${stepLabel} (${mode}): expected oneOf error at ${path}; got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.some(
      (error) => error.keyword === "not" && error.instancePath === path,
    ),
    `${stepLabel} (${mode}): expected not error at ${path}; got ${JSON.stringify(errors)}`,
  );
}

function runAndCompare(belt, expected, adjacentSnapshots) {
  const before = structuredClone(belt);
  const localOk = validateLocal(belt);
  const localErrors = copyErrors(validateLocal.errors);
  const portableOk = validatePortable(belt);
  const portableErrors = copyErrors(validatePortable.errors);
  const serialized = JSON.stringify(belt);
  const readerLocal = readBelt(serialized, "local");
  const readerPortable = readBelt(serialized, "portable");

  assert.deepEqual(belt, before, `${expected.label}: validators mutated belt`);
  assert.deepEqual(
    belt.items[0],
    adjacentSnapshots.left,
    `${expected.label}: left adjacent server changed`,
  );
  assert.deepEqual(
    belt.items[2],
    adjacentSnapshots.right,
    `${expected.label}: right adjacent server changed`,
  );

  assert.equal(
    localOk,
    expected.local,
    `${expected.label}: Ajv local mismatch; errors=${JSON.stringify(localErrors)}`,
  );
  assert.equal(
    portableOk,
    expected.portable,
    `${expected.label}: Ajv portable mismatch; errors=${JSON.stringify(portableErrors)}`,
  );
  assert.equal(
    readerLocal.ok,
    expected.local,
    `${expected.label}: reader local mismatch; problems=${JSON.stringify(readerLocal.ok ? [] : readerLocal.problems)}`,
  );
  assert.equal(
    readerPortable.ok,
    expected.portable,
    `${expected.label}: reader portable mismatch; problems=${JSON.stringify(readerPortable.ok ? [] : readerPortable.problems)}`,
  );

  if (expected.local) {
    assert.deepEqual(localErrors, []);
    assert.equal(readerLocal.ok, true);
  } else {
    assert.deepEqual(
      errorPathsFor(localErrors, "oneOf"),
      expected.conflictIndexes.map((i) => `/items/${i}`).sort(),
      `${expected.label}: unexpected local oneOf paths`,
    );
    for (const index of expected.conflictIndexes) {
      assertConflictError(localErrors, index, expected.label, "local");
      assert.ok(
        readerLocal.problems.some(
          (problem) =>
            problem.field === `items[${index}]` &&
            problem.message === "Conflicting origins.",
        ),
        `${expected.label}: expected reader local conflict at items[${index}]; got ${JSON.stringify(readerLocal.problems)}`,
      );
    }
  }

  if (expected.portable) {
    assert.deepEqual(portableErrors, []);
    assert.equal(readerPortable.ok, true);
  } else {
    assert.deepEqual(
      errorPathsFor(portableErrors, "anyOf"),
      expected.localOnlyIndexes.map((i) => `/items/${i}`).sort(),
      `${expected.label}: unexpected portable anyOf paths`,
    );
    assert.deepEqual(
      errorPathsFor(portableErrors, "oneOf"),
      expected.conflictIndexes.map((i) => `/items/${i}`).sort(),
      `${expected.label}: unexpected portable oneOf paths`,
    );
    for (const index of expected.localOnlyIndexes) {
      assertPortableOriginError(portableErrors, index, expected.label);
      assert.ok(
        readerPortable.problems.some(
          (problem) =>
            problem.field === `items[${index}]` &&
            problem.message === "Portable tool servers require an origin.",
        ),
        `${expected.label}: expected reader portable origin error at items[${index}]; got ${JSON.stringify(readerPortable.problems)}`,
      );
    }
    for (const index of expected.conflictIndexes) {
      assertConflictError(portableErrors, index, expected.label, "portable");
      assert.ok(
        readerPortable.problems.some(
          (problem) =>
            problem.field === `items[${index}]` &&
            problem.message === "Conflicting origins.",
        ),
        `${expected.label}: expected reader portable conflict at items[${index}]; got ${JSON.stringify(readerPortable.problems)}`,
      );
    }
  }

  // Adjacent servers must never receive schema or reader diagnostics.
  for (const adjacentIndex of [0, 2]) {
    const adjacentPath = `/items/${adjacentIndex}`;
    assert.equal(
      localErrors.some((error) => error.instancePath === adjacentPath),
      false,
      `${expected.label}: unexpected local error on adjacent ${adjacentPath}`,
    );
    assert.equal(
      portableErrors.some((error) => error.instancePath === adjacentPath),
      false,
      `${expected.label}: unexpected portable error on adjacent ${adjacentPath}`,
    );
    if (!readerLocal.ok) {
      assert.equal(
        readerLocal.problems.some((problem) =>
          problem.field.startsWith(`items[${adjacentIndex}]`),
        ),
        false,
        `${expected.label}: unexpected reader local problem on adjacent items[${adjacentIndex}]`,
      );
    }
    if (!readerPortable.ok) {
      assert.equal(
        readerPortable.problems.some((problem) =>
          problem.field.startsWith(`items[${adjacentIndex}]`),
        ),
        false,
        `${expected.label}: unexpected reader portable problem on adjacent items[${adjacentIndex}]`,
      );
    }
  }
}

test("server switches local-only -> exact package -> both -> HTTPS -> local-only with reused strict validators", async (t) => {
  const left = makeAdjacentLeft();
  const target = makeTarget();
  const right = makeAdjacentRight();
  const adjacentSnapshots = {
    left: structuredClone(left),
    right: structuredClone(right),
  };
  const belt = makeBelt([left, target, right]);

  const sequence = [
    {
      label: "1. initial local-only",
      edit: () => {
        delete target.package;
        delete target.url;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [1],
      conflictIndexes: [],
    },
    {
      label: "2. exact npm package",
      edit: () => {
        target.package = TARGET_PACKAGE;
      },
      local: true,
      portable: true,
      localOnlyIndexes: [],
      conflictIndexes: [],
    },
    {
      label: "3. intermediate both npm package and HTTPS url",
      edit: () => {
        target.url = TARGET_URL;
      },
      local: false,
      portable: false,
      localOnlyIndexes: [],
      conflictIndexes: [1],
    },
    {
      label: "4. HTTPS after removing old npm package",
      edit: () => {
        delete target.package;
      },
      local: true,
      portable: true,
      localOnlyIndexes: [],
      conflictIndexes: [],
    },
    {
      label: "5. intermediate both HTTPS url and exact OCI package",
      edit: () => {
        target.package = TARGET_OCI_PACKAGE;
      },
      local: false,
      portable: false,
      localOnlyIndexes: [],
      conflictIndexes: [1],
    },
    {
      label: "6. exact OCI package after removing old HTTPS url",
      edit: () => {
        delete target.url;
      },
      local: true,
      portable: true,
      localOnlyIndexes: [],
      conflictIndexes: [],
    },
    {
      label: "7. back to local-only after removing OCI package",
      edit: () => {
        delete target.package;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [1],
      conflictIndexes: [],
    },
  ];

  for (const step of sequence) {
    await t.test(step.label, () => {
      step.edit();
      runAndCompare(belt, step, adjacentSnapshots);
    });
  }
});

test("second independent local-only row prevents repairing one origin from making the belt portable", async (t) => {
  const left = makeAdjacentLeft();
  const target = makeTarget();
  const right = makeAdjacentRight();
  const independent = makeIndependentLocal();
  const adjacentSnapshots = {
    left: structuredClone(left),
    right: structuredClone(right),
  };
  const belt = makeBelt(
    [left, target, right, independent],
    "server-origin-switch-with-second-local",
  );

  const sequence = [
    {
      label: "1. both target and independent rows local-only",
      edit: () => {
        delete target.package;
        delete target.url;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [1, 3],
      conflictIndexes: [],
    },
    {
      label: "2. target repaired to exact npm package",
      edit: () => {
        target.package = TARGET_PACKAGE;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [3],
      conflictIndexes: [],
    },
    {
      label: "3. target intermediate with both package and HTTPS url",
      edit: () => {
        target.url = TARGET_URL;
      },
      local: false,
      portable: false,
      localOnlyIndexes: [3],
      conflictIndexes: [1],
    },
    {
      label: "4. target corrected to HTTPS by removing old package",
      edit: () => {
        delete target.package;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [3],
      conflictIndexes: [],
    },
    {
      label: "5. target returned to local-only",
      edit: () => {
        delete target.url;
      },
      local: true,
      portable: false,
      localOnlyIndexes: [1, 3],
      conflictIndexes: [],
    },
  ];

  for (const step of sequence) {
    await t.test(step.label, () => {
      step.edit();
      runAndCompare(belt, step, adjacentSnapshots);
    });
  }
});
