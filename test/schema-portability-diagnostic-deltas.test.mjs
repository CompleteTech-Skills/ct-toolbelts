import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { compareBeltPortability } from "../packages/core/src/belt-portability-diagnostics.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function createValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

const validators = createValidators();

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const PACKAGE_ORIGIN = "npm:@example-org/alpha-tools@1.2.3";
const URL_ORIGIN = "https://mcp.example.org/beta-tools";

function makeSkill(name, overrides = {}) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: VALID_COMMIT,
    ...overrides,
  };
}

function makeToolServer(server, origin = {}) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools: [{ name: `${server}_check`, fingerprint: VALID_FINGERPRINT }],
  };
}

function makeInitialDocument() {
  return {
    format_version: 1,
    name: "portability-diagnostic-deltas",
    version: "1.0.0",
    items: [
      makeSkill("pinned-skill", { commit: "not-a-commit" }),
      makeToolServer("alpha-local"),
      makeToolServer("addressed-control", {
        package: "npm:@example-org/control-tools@1.0.0",
      }),
      makeToolServer("beta-local"),
    ],
  };
}

function pointerToField(instancePath) {
  const segments = instancePath.split("/").slice(1);
  let field = "";
  for (const segment of segments) {
    if (/^(?:0|[1-9][0-9]*)$/.test(segment)) {
      field += `[${segment}]`;
    } else {
      field += field ? `.${segment}` : segment;
    }
  }
  return field;
}

function projectAjvDiagnostics(mode, document, errors) {
  const fields = new Set();
  for (const error of errors ?? []) {
    if (
      error.keyword === "pattern" &&
      error.instancePath === "/items/0/commit"
    ) {
      fields.add(pointerToField(error.instancePath));
    } else if (
      mode === "portable" &&
      error.keyword === "anyOf" &&
      /^\/items\/(?:0|[1-9][0-9]*)$/.test(error.instancePath)
    ) {
      const index = Number(error.instancePath.split("/")[2]);
      if (document.items[index]?.kind === "tool") {
        fields.add(pointerToField(error.instancePath));
      }
    }
  }
  return [...fields].sort();
}

function partitionDiagnostics(localFields, portableFields) {
  const localSet = new Set(localFields);
  const portableSet = new Set(portableFields);
  return {
    shared: localFields.filter((field) => portableSet.has(field)).sort(),
    localOnly: localFields.filter((field) => !portableSet.has(field)).sort(),
    portableOnly: portableFields.filter((field) => !localSet.has(field)).sort(),
  };
}

function sortedFields(problems) {
  return [...new Set(problems.map((problem) => problem.field))].sort();
}

function crossCheck(document, expected, label) {
  const text = JSON.stringify(document, null, 2);
  const compared = compareBeltPortability(text);

  const localValid = validators.local(document);
  const localErrors = [...(validators.local.errors ?? [])];
  const portableValid = validators.portable(document);
  const portableErrors = [...(validators.portable.errors ?? [])];

  const expectedLocalValid =
    expected.shared.length === 0 && expected.localOnly.length === 0;
  const expectedPortableValid =
    expected.shared.length === 0 && expected.portableOnly.length === 0;
  const expectedOk = expectedLocalValid && expectedPortableValid;

  assert.equal(localValid, expectedLocalValid, `${label}: Ajv local validity`);
  assert.equal(
    portableValid,
    expectedPortableValid,
    `${label}: Ajv portable validity`,
  );
  assert.equal(compared.ok, expectedOk, `${label}: compareBeltPortability ok`);

  const comparedPartition = {
    shared: sortedFields(compared.sharedProblems),
    localOnly: sortedFields(compared.localOnlyProblems),
    portableOnly: sortedFields(compared.portableOnlyProblems),
  };
  assert.deepEqual(
    comparedPartition,
    expected,
    `${label}: compareBeltPortability diagnostic partition`,
  );

  const ajvPartition = partitionDiagnostics(
    projectAjvDiagnostics("local", document, localErrors),
    projectAjvDiagnostics("portable", document, portableErrors),
  );
  assert.deepEqual(
    ajvPartition,
    expected,
    `${label}: Ajv diagnostic partition`,
  );
  assert.deepEqual(
    comparedPartition,
    ajvPartition,
    `${label}: compareBeltPortability and Ajv diagnostics should match`,
  );

  if (expectedOk) {
    assert.deepEqual(compared.belt, document, `${label}: returned belt`);
  } else {
    assert.equal(
      Object.hasOwn(compared, "belt"),
      false,
      `${label}: refused result must not include a partial belt`,
    );
  }

  return { compared, localErrors, portableErrors };
}

function applyEdit(document, step) {
  if (step === "fix-pin") {
    document.items[0].commit = VALID_COMMIT;
  } else if (step === "alpha-package") {
    document.items[1].package = PACKAGE_ORIGIN;
  } else if (step === "beta-url") {
    document.items[3].url = URL_ORIGIN;
  } else {
    throw new Error(`Unknown edit step: ${step}`);
  }
}

test("cross-checks compareBeltPortability and strict Ajv 2020 across sequential and reversed repairs", async (t) => {
  const forwardSteps = [
    {
      edit: "fix-pin",
      expected: {
        shared: [],
        localOnly: [],
        portableOnly: ["items[1]", "items[3]"],
      },
    },
    {
      edit: "alpha-package",
      expected: {
        shared: [],
        localOnly: [],
        portableOnly: ["items[3]"],
      },
    },
    {
      edit: "beta-url",
      expected: {
        shared: [],
        localOnly: [],
        portableOnly: [],
      },
    },
  ];

  const reverseSteps = [
    {
      edit: "beta-url",
      expected: {
        shared: ["items[0].commit"],
        localOnly: [],
        portableOnly: ["items[1]"],
      },
    },
    {
      edit: "alpha-package",
      expected: {
        shared: ["items[0].commit"],
        localOnly: [],
        portableOnly: [],
      },
    },
    {
      edit: "fix-pin",
      expected: {
        shared: [],
        localOnly: [],
        portableOnly: [],
      },
    },
  ];

  const initialExpected = {
    shared: ["items[0].commit"],
    localOnly: [],
    portableOnly: ["items[1]", "items[3]"],
  };

  let forwardFinal;
  let reverseFinal;

  await t.test("shared pin then alpha package then beta url", () => {
    const document = makeInitialDocument();
    const initial = crossCheck(document, initialExpected, "forward initial");

    // Verify Ajv emits oneOf/anyOf branch noise for the malformed skill item
    // while compareBeltPortability reports a single shared diagnostic for that field.
    assert.ok(
      initial.localErrors.some(
        (error) =>
          error.keyword === "oneOf" && error.instancePath === "/items/0",
      ),
      "expected Ajv oneOf branch noise on /items/0",
    );
    assert.ok(
      initial.portableErrors.some(
        (error) =>
          error.keyword === "anyOf" && error.instancePath === "/items/0",
      ),
      "expected Ajv portable anyOf branch noise on malformed skill /items/0",
    );
    assert.ok(
      initial.localErrors.length > initial.compared.sharedProblems.length,
      "expected raw Ajv error count to exceed deduplicated field diagnostics",
    );

    for (const { edit, expected } of forwardSteps) {
      applyEdit(document, edit);
      forwardFinal = crossCheck(document, expected, `forward after ${edit}`);
    }
  });

  await t.test("beta url then alpha package then shared pin", () => {
    const document = makeInitialDocument();
    crossCheck(document, initialExpected, "reverse initial");

    for (const { edit, expected } of reverseSteps) {
      applyEdit(document, edit);
      reverseFinal = crossCheck(document, expected, `reverse after ${edit}`);
    }
  });

  assert.ok(forwardFinal, "forward run should record final disposition");
  assert.ok(reverseFinal, "reverse run should record final disposition");
  assert.deepEqual(
    reverseFinal.compared,
    forwardFinal.compared,
    "reversed repair order must reach the same final disposition",
  );
  assert.deepEqual(reverseFinal.localErrors, []);
  assert.deepEqual(reverseFinal.portableErrors, []);
});

test("keeps both addressless diagnostics independent when editing origins with a shared pin error", () => {
  const document = makeInitialDocument();
  const textBefore = JSON.stringify(document, null, 2);

  const initial = crossCheck(
    document,
    {
      shared: ["items[0].commit"],
      localOnly: [],
      portableOnly: ["items[1]", "items[3]"],
    },
    "initial mixed document",
  );
  assert.equal(initial.compared.sharedProblems.length, 1);
  assert.equal(initial.compared.portableOnlyProblems.length, 2);
  assert.ok(
    initial.compared.portableOnlyProblems.every(
      (problem) =>
        problem.message === "Portable tool servers require an origin.",
    ),
  );
  assert.equal(
    initial.portableErrors.filter(
      (error) =>
        error.keyword === "anyOf" &&
        /^\/items\/(?:0|[1-9][0-9]*)$/.test(error.instancePath) &&
        document.items[Number(error.instancePath.split("/")[2])]?.kind ===
          "tool",
    ).length,
    2,
    "expected one Ajv portable anyOf diagnostic per addressless server",
  );

  // Confirm compareBeltPortability did not mutate the input string or fail to
  // track the exact addressed control server untouched.
  assert.equal(JSON.stringify(document, null, 2), textBefore);
  assert.equal(
    document.items[2].package,
    "npm:@example-org/control-tools@1.0.0",
  );

  // Repairing only the first server leaves the shared pin error and second server.
  applyEdit(document, "alpha-package");
  crossCheck(
    document,
    {
      shared: ["items[0].commit"],
      localOnly: [],
      portableOnly: ["items[3]"],
    },
    "after alpha package only",
  );

  // Repairing the pin next leaves only the second server as portable-only.
  applyEdit(document, "fix-pin");
  crossCheck(
    document,
    {
      shared: [],
      localOnly: [],
      portableOnly: ["items[3]"],
    },
    "after pin with beta still addressless",
  );
});
