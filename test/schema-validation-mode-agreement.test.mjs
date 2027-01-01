import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function createValidators(options) {
  const ajv = new Ajv2020({ strict: true, ...options });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

const firstError = createValidators({ allErrors: false });
const allErrors = createValidators({ allErrors: true });

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const REPAIRED_FINGERPRINT = `sha256:${"b".repeat(64)}`;

function makeSkill(name, overrides = {}) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: VALID_COMMIT,
    ...overrides,
  };
}

function makeTool(name, fingerprint = VALID_FINGERPRINT) {
  return { name, fingerprint };
}

function makePackageServer(name, overrides = {}) {
  return {
    kind: "tool",
    server: name,
    package: `npm:@example-org/${name}@1.2.3`,
    tools: [makeTool(`${name}_run`)],
    ...overrides,
  };
}

function makeUrlServer(name, overrides = {}) {
  return {
    kind: "tool",
    server: name,
    url: `https://mcp.example.org/${name}`,
    tools: [makeTool(`${name}_call`)],
    ...overrides,
  };
}

function makeLocalOnlyServer(name, overrides = {}) {
  return {
    kind: "tool",
    server: name,
    tools: [makeTool(`${name}_local`)],
    ...overrides,
  };
}

function makeBelt(items, overrides = {}) {
  return {
    format_version: 1,
    name: "validation-mode-agreement",
    version: "1.0.0",
    items,
    ...overrides,
  };
}

function hasError(errors, predicate) {
  return Array.isArray(errors) && errors.some(predicate);
}

function hasPatternError(errors, instancePath, pattern) {
  return hasError(
    errors,
    (error) =>
      error.keyword === "pattern" &&
      error.instancePath === instancePath &&
      error.params.pattern === pattern,
  );
}

function checkAgreement(mode, value, expectedValid, context) {
  const firstValid = firstError[mode](value);
  const firstList = firstError[mode].errors ?? [];
  const allValid = allErrors[mode](value);
  const allList = allErrors[mode].errors ?? [];

  assert.equal(firstValid, expectedValid, `${context} (${mode}, first-error)`);
  assert.equal(allValid, expectedValid, `${context} (${mode}, all-errors)`);
  assert.equal(
    firstValid,
    allValid,
    `${context} (${mode}): first-error and all-errors disagreed`,
  );

  if (expectedValid) {
    assert.equal(firstList.length, 0, `${context} (${mode}, first-error)`);
    assert.equal(allList.length, 0, `${context} (${mode}, all-errors)`);
  } else {
    assert.ok(
      firstList.length >= 1,
      `${context} (${mode}, first-error non-empty)`,
    );
    assert.ok(
      allList.length >= 1,
      `${context} (${mode}, all-errors non-empty)`,
    );
  }

  return allList;
}

function indexById(items, id) {
  const index = items.findIndex(
    (item) => item.name === id || item.server === id,
  );
  assert.notEqual(index, -1, `missing entry ${id}`);
  return index;
}

function makeMultiFaultBelt() {
  return makeBelt(
    [
      makeSkill("broken-skill", {
        repo: "github.com/example-org/..",
        path: "skills/../escape",
      }),
      makePackageServer("broken-pkg", {
        package: "npm:@example-org/broken-pkg@latest",
      }),
      makeUrlServer("broken-url", {
        url: "https://user:secret@mcp.example.org/broken",
      }),
      makePackageServer("broken-tool", {
        tools: [makeTool("valid_tool"), makeTool("bad_fp", "sha256:short")],
      }),
      makePackageServer("valid-pkg"),
      makeSkill("valid-skill"),
    ],
    { version: "1.0" },
  );
}

const multiFaults = [
  {
    label: "belt exact version",
    repair(belt) {
      belt.version = "1.0.0";
    },
    isRepresented(errors) {
      return hasPatternError(
        errors,
        "/version",
        schema.properties.version.pattern,
      );
    },
  },
  {
    label: "skill repo",
    repair(belt) {
      const idx = indexById(belt.items, "broken-skill");
      belt.items[idx].repo = "github.com/example-org/repaired";
    },
    isRepresented(errors, belt) {
      const idx = indexById(belt.items, "broken-skill");
      return hasPatternError(
        errors,
        `/items/${idx}/repo`,
        schema.$defs.skill.properties.repo.pattern,
      );
    },
  },
  {
    label: "skill path",
    repair(belt) {
      const idx = indexById(belt.items, "broken-skill");
      belt.items[idx].path = "skills/repaired";
    },
    isRepresented(errors, belt) {
      const idx = indexById(belt.items, "broken-skill");
      return hasPatternError(
        errors,
        `/items/${idx}/path`,
        schema.$defs.skill.properties.path.pattern,
      );
    },
  },
  {
    label: "package exact version",
    repair(belt) {
      const idx = indexById(belt.items, "broken-pkg");
      belt.items[idx].package = "npm:@example-org/broken-pkg@1.2.3";
    },
    isRepresented(errors, belt) {
      const idx = indexById(belt.items, "broken-pkg");
      return hasPatternError(
        errors,
        `/items/${idx}/package`,
        schema.$defs.toolServer.properties.package.pattern,
      );
    },
  },
  {
    label: "server url",
    repair(belt) {
      const idx = indexById(belt.items, "broken-url");
      belt.items[idx].url = "https://mcp.example.org/repaired";
    },
    isRepresented(errors, belt) {
      const idx = indexById(belt.items, "broken-url");
      return hasPatternError(
        errors,
        `/items/${idx}/url`,
        schema.$defs.toolServer.properties.url.pattern,
      );
    },
  },
  {
    label: "nested tool fingerprint",
    repair(belt) {
      const idx = indexById(belt.items, "broken-tool");
      belt.items[idx].tools[1].fingerprint = REPAIRED_FINGERPRINT;
    },
    isRepresented(errors, belt) {
      const idx = indexById(belt.items, "broken-tool");
      return hasPatternError(
        errors,
        `/items/${idx}/tools/1/fingerprint`,
        schema.$defs.tool.properties.fingerprint.pattern,
      );
    },
  },
];

test("first-error and all-errors agree while repairing independent faults one at a time", async (t) => {
  for (const mode of ["local", "portable"]) {
    await t.test(`${mode}: cumulative repair reaches valid belt`, () => {
      const belt = makeMultiFaultBelt();

      const initialErrors = checkAgreement(mode, belt, false, "all faults");
      for (const fault of multiFaults) {
        assert.ok(
          fault.isRepresented(initialErrors, belt),
          `${mode}: expected initial diagnostic for ${fault.label}`,
        );
      }

      for (let i = 0; i < multiFaults.length; i += 1) {
        const repaired = multiFaults[i];
        repaired.repair(belt);
        const remaining = multiFaults.slice(i + 1);
        const expectedValid = remaining.length === 0;
        const errors = checkAgreement(
          mode,
          belt,
          expectedValid,
          `after repairing ${repaired.label}`,
        );

        assert.equal(
          repaired.isRepresented(errors, belt),
          false,
          `${mode}: repaired ${repaired.label} should not remain in diagnostics`,
        );
        for (const other of remaining) {
          assert.ok(
            other.isRepresented(errors, belt),
            `${mode}: expected remaining diagnostic for ${other.label} after repairing ${repaired.label}`,
          );
        }
      }
    });

    await t.test(
      `${mode}: repairing any single fault leaves all others represented`,
      async (t) => {
        for (const repaired of multiFaults) {
          await t.test(repaired.label, () => {
            const belt = makeMultiFaultBelt();
            repaired.repair(belt);
            const errors = checkAgreement(
              mode,
              belt,
              false,
              `only ${repaired.label} repaired`,
            );

            assert.equal(
              repaired.isRepresented(errors, belt),
              false,
              `${mode}: repaired ${repaired.label} should not remain in diagnostics`,
            );
            for (const other of multiFaults) {
              if (other === repaired) continue;
              assert.ok(
                other.isRepresented(errors, belt),
                `${mode}: expected remaining diagnostic for ${other.label}`,
              );
            }
          });
        }
      },
    );
  }
});

test("first-error and all-errors agree when moving a local-only server across positions", async (t) => {
  const positions = ["early", "middle", "late"];

  for (const position of positions) {
    await t.test(`local-only server at ${position}`, () => {
      const target = makeLocalOnlyServer("local-helper");
      const companions = [
        makeSkill("skill-a"),
        makePackageServer("pkg-a"),
        makeUrlServer("url-a"),
      ];
      const items =
        position === "early"
          ? [target, ...companions]
          : position === "middle"
            ? [companions[0], target, companions[1], companions[2]]
            : [...companions, target];
      const idx = indexById(items, "local-helper");
      const belt = makeBelt(items);

      checkAgreement("local", belt, true, `local-only at ${position}`);
      const portableErrors = checkAgreement(
        "portable",
        belt,
        false,
        `local-only at ${position}`,
      );
      assert.ok(
        hasError(
          portableErrors,
          (error) =>
            error.keyword === "anyOf" && error.instancePath === `/items/${idx}`,
        ),
        `expected portable origin error at /items/${idx}`,
      );
    });
  }
});

test("first-error and all-errors agree as the remaining mistake moves from early to late position", async (t) => {
  const faultCases = [
    {
      label: "bad repository",
      id: "fault-repo",
      makeTarget: () => makeSkill("fault-repo", { repo: "../private-repo" }),
      isRepresented: (errors, idx) =>
        hasPatternError(
          errors,
          `/items/${idx}/repo`,
          schema.$defs.skill.properties.repo.pattern,
        ),
    },
    {
      label: "floating package version",
      id: "fault-pkg",
      makeTarget: () =>
        makePackageServer("fault-pkg", {
          package: "npm:@example-org/fault-pkg@1.x",
        }),
      isRepresented: (errors, idx) =>
        hasPatternError(
          errors,
          `/items/${idx}/package`,
          schema.$defs.toolServer.properties.package.pattern,
        ),
    },
    {
      label: "OCI build metadata in package version",
      id: "fault-oci",
      makeTarget: () =>
        makePackageServer("fault-oci", {
          package: "oci:ghcr.io/example-org/tools@1.2.3+build.1",
        }),
      isRepresented: (errors, idx) =>
        hasPatternError(
          errors,
          `/items/${idx}/package`,
          schema.$defs.toolServer.properties.package.pattern,
        ),
    },
    {
      label: "nested tool name",
      id: "fault-tool-name",
      makeTarget: () =>
        makeUrlServer("fault-tool-name", {
          tools: [makeTool("valid_one"), makeTool("bad tool name")],
        }),
      isRepresented: (errors, idx) =>
        hasPatternError(
          errors,
          `/items/${idx}/tools/1/name`,
          schema.$defs.tool.properties.name.pattern,
        ),
    },
    {
      label: "nested tool fingerprint",
      id: "fault-tool-fp",
      makeTarget: () =>
        makeLocalOnlyServer("fault-tool-fp", {
          tools: [makeTool("local_tool", "not-a-sha256")],
        }),
      isRepresented: (errors, idx) =>
        hasPatternError(
          errors,
          `/items/${idx}/tools/0/fingerprint`,
          schema.$defs.tool.properties.fingerprint.pattern,
        ),
    },
    {
      label: "conflicting server origin",
      id: "fault-conflict",
      makeTarget: () =>
        makePackageServer("fault-conflict", {
          url: "https://mcp.example.org/fault-conflict",
        }),
      isRepresented: (errors, idx) =>
        hasError(
          errors,
          (error) =>
            error.keyword === "not" && error.instancePath === `/items/${idx}`,
        ),
    },
  ];

  for (const faultCase of faultCases) {
    await t.test(faultCase.label, async (t) => {
      for (const position of ["early", "late"]) {
        await t.test(position, () => {
          const target = faultCase.makeTarget();
          const validEntries = [
            makeSkill("valid-skill-1"),
            makePackageServer("valid-pkg-1"),
            makeUrlServer("valid-url-1"),
          ];
          const items =
            position === "early"
              ? [target, ...validEntries]
              : [...validEntries, target];
          const idx = indexById(items, faultCase.id);
          const belt = makeBelt(items);

          for (const mode of ["local", "portable"]) {
            const errors = checkAgreement(
              mode,
              belt,
              false,
              `${faultCase.label} at ${position}`,
            );
            assert.ok(
              faultCase.isRepresented(errors, idx),
              `${mode}: expected ${faultCase.label} diagnostic at index ${idx}`,
            );
            if (faultCase.id === "fault-tool-fp") {
              const hasPortableOriginError = hasError(
                errors,
                (error) =>
                  error.keyword === "anyOf" &&
                  error.instancePath === `/items/${idx}`,
              );
              assert.equal(
                hasPortableOriginError,
                mode === "portable",
                `${mode}: portable origin diagnostic mismatch for local server with bad tool`,
              );
            }
          }
        });
      }
    });
  }
});

test("first-error and all-errors agree on valid portable and mixed belts", () => {
  const portableBelt = makeBelt([
    makeSkill("site-review", {
      found_on: ["skills.sh", "skillsmp"],
    }),
    makePackageServer("site-tools", {
      tools: [makeTool("create_page"), makeTool("check_page")],
    }),
    makeUrlServer("team-preview"),
  ]);

  checkAgreement("local", portableBelt, true, "valid portable belt");
  checkAgreement("portable", portableBelt, true, "valid portable belt");

  const mixedWithLocal = makeBelt([
    ...portableBelt.items,
    makeLocalOnlyServer("local-bridge"),
  ]);

  checkAgreement("local", mixedWithLocal, true, "mixed belt with local server");
  const portableErrors = checkAgreement(
    "portable",
    mixedWithLocal,
    false,
    "mixed belt with local server",
  );
  assert.ok(
    hasError(
      portableErrors,
      (error) => error.keyword === "anyOf" && error.instancePath === "/items/3",
    ),
    "expected portable origin error at /items/3",
  );
});
