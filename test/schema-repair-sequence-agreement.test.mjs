import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function createValidators(options = {}) {
  const ajv = new Ajv2020({ strict: true, ...options });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

const strictDefault = createValidators();
const strictAllErrors = createValidators({ allErrors: true });

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

const SHARED_LEAF_KEYWORDS = new Set([
  "pattern",
  "minLength",
  "maxLength",
  "format",
  "const",
  "type",
  "minItems",
  "maxItems",
  "uniqueItems",
]);

function fieldToPointer(field) {
  if (field === "$") return "";
  return (
    "/" +
    field
      .replaceAll("[", ".")
      .replaceAll("]", "")
      .split(".")
      .filter((segment) => segment.length > 0)
      .join("/")
  );
}

function sharedSchemaErrorPaths(errors, data) {
  return new Set(
    (errors ?? [])
      .filter((error) => {
        if (!SHARED_LEAF_KEYWORDS.has(error.keyword)) return false;
        const kindMatch = /^\/items\/(\d+)\/kind$/.exec(error.instancePath);
        if (error.keyword === "const" && kindMatch) {
          const itemKind = data?.items?.[Number(kindMatch[1])]?.kind;
          if (itemKind === "skill" || itemKind === "tool") return false;
        }
        return true;
      })
      .map((error) => error.instancePath),
  );
}

function portableOriginErrorPaths(errors, data) {
  return new Set(
    (errors ?? [])
      .filter((error) => {
        if (error.keyword !== "anyOf") return false;
        const itemMatch = /^\/items\/(\d+)$/.exec(error.instancePath);
        if (!itemMatch) return false;
        return data?.items?.[Number(itemMatch[1])]?.kind === "tool";
      })
      .map((error) => error.instancePath),
  );
}

function readerSharedErrorPaths(result) {
  if (result.ok) return new Set();
  return new Set(
    result.problems
      .filter(
        (problem) =>
          problem.message !== "Portable tool servers require an origin.",
      )
      .map((problem) => fieldToPointer(problem.field)),
  );
}

function readerPortableOriginPaths(result) {
  if (result.ok) return new Set();
  return new Set(
    result.problems
      .filter(
        (problem) =>
          problem.message === "Portable tool servers require an origin.",
      )
      .map((problem) => fieldToPointer(problem.field)),
  );
}

function sortedArray(set) {
  return [...set].sort();
}

function lineOf(text, needle) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes(needle)) matches.push(i + 1);
  }
  assert.equal(
    matches.length,
    1,
    `expected unique line match for ${JSON.stringify(needle)}, found ${matches.length}`,
  );
  return matches[0];
}

function indexById(items, id) {
  const index = items.findIndex(
    (item) => item.name === id || item.server === id,
  );
  assert.notEqual(index, -1, `missing item ${id}`);
  return index;
}

function renderBelt(state) {
  const lines = [
    "format_version: 1",
    `name: ${state.name}`,
    `version: "${state.version}"`,
    'description: "Mixed belt for schema repair sequence agreement tests."',
    "items:",
  ];
  for (const item of state.items) {
    if (item.kind === "skill") {
      lines.push(
        "  - kind: skill",
        `    name: ${item.name}`,
        `    repo: ${item.repo}`,
        `    path: ${item.path}`,
        `    commit: ${item.commit}`,
      );
    } else {
      lines.push("  - kind: tool", `    server: ${item.server}`);
      if (item.package !== undefined) {
        lines.push(`    package: ${item.package}`);
      }
      if (item.url !== undefined) {
        lines.push(`    url: ${item.url}`);
      }
      lines.push("    tools:");
      for (const tool of item.tools) {
        lines.push(
          `      - name: ${JSON.stringify(tool.name)}`,
          `        fingerprint: ${tool.fingerprint}`,
        );
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}

function makeInitialState() {
  return {
    name: "repair-sequence-belt",
    version: "1.2",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example-org/sample-skills",
        path: "skills/../alpha",
        commit: VALID_COMMIT,
      },
      {
        kind: "tool",
        server: "beta-tools",
        package: "npm:@example-org/beta-tools@1.0.0",
        tools: [
          {
            name: "bad tool",
            fingerprint: VALID_FINGERPRINT,
          },
        ],
      },
      {
        kind: "tool",
        server: "gamma-tools",
        package: "npm:@example-org/gamma-tools@latest",
        tools: [
          {
            name: "run_check",
            fingerprint: VALID_FINGERPRINT,
          },
        ],
      },
      {
        kind: "tool",
        server: "local-bridge",
        tools: [
          {
            name: "bridge_call",
            fingerprint: VALID_FINGERPRINT,
          },
        ],
      },
    ],
  };
}

function faultLineNeedle(state, pointer) {
  if (pointer === "/version") return `version: "${state.version}"`;
  const skillPathMatch = /^\/items\/(\d+)\/path$/.exec(pointer);
  if (skillPathMatch) {
    return `path: ${state.items[Number(skillPathMatch[1])].path}`;
  }
  const packageMatch = /^\/items\/(\d+)\/package$/.exec(pointer);
  if (packageMatch) {
    return `package: ${state.items[Number(packageMatch[1])].package}`;
  }
  const toolNameMatch = /^\/items\/(\d+)\/tools\/(\d+)\/name$/.exec(pointer);
  if (toolNameMatch) {
    const tool =
      state.items[Number(toolNameMatch[1])].tools[Number(toolNameMatch[2])];
    return `name: ${JSON.stringify(tool.name)}`;
  }
  assert.fail(`unexpected diagnostic pointer ${pointer}`);
}

function inspectStep(state, label) {
  const text = renderBelt(state);
  const data = parseYaml(text);
  const localReader = readBelt(text, "local");
  const portableReader = readBelt(text, "portable");

  const localAllValid = strictAllErrors.local(data);
  const localAllErrors = strictAllErrors.local.errors ?? [];
  const portableAllValid = strictAllErrors.portable(data);
  const portableAllErrors = strictAllErrors.portable.errors ?? [];

  assert.equal(
    strictDefault.local(data),
    localAllValid,
    `${label}: local strict default/allErrors disagree`,
  );
  assert.equal(
    strictDefault.portable(data),
    portableAllValid,
    `${label}: portable strict default/allErrors disagree`,
  );
  assert.equal(
    localAllValid,
    localReader.ok,
    `${label}: local Ajv and readBelt validity disagree`,
  );
  assert.equal(
    portableAllValid,
    portableReader.ok,
    `${label}: portable Ajv and readBelt validity disagree`,
  );

  const localSchemaPaths = sharedSchemaErrorPaths(localAllErrors, data);
  const localReaderPaths = readerSharedErrorPaths(localReader);
  assert.deepEqual(
    sortedArray(localSchemaPaths),
    sortedArray(localReaderPaths),
    `${label}: local shared schema error paths disagree`,
  );

  const portableSchemaPaths = sharedSchemaErrorPaths(portableAllErrors, data);
  const portableReaderPaths = readerSharedErrorPaths(portableReader);
  assert.deepEqual(
    sortedArray(portableSchemaPaths),
    sortedArray(portableReaderPaths),
    `${label}: portable shared schema error paths disagree`,
  );

  assert.deepEqual(
    sortedArray(localSchemaPaths),
    sortedArray(portableSchemaPaths),
    `${label}: local and portable shared schema error paths disagree`,
  );

  assert.deepEqual(
    sortedArray(portableOriginErrorPaths(portableAllErrors, data)),
    sortedArray(readerPortableOriginPaths(portableReader)),
    `${label}: portable origin error paths disagree`,
  );
  assert.equal(
    readerPortableOriginPaths(localReader).size,
    0,
    `${label}: local mode must not report portable origin errors`,
  );

  return {
    label,
    text,
    state: structuredClone(state),
    localReader,
    portableReader,
    localSchemaPaths,
    portableSchemaPaths,
    portableOriginPaths: readerPortableOriginPaths(portableReader),
  };
}

function expectedFaultLine(text, state, pointer) {
  const serverOriginMatch = /^\/items\/(\d+)$/.exec(pointer);
  if (serverOriginMatch) {
    const serverName = state.items[Number(serverOriginMatch[1])].server;
    const serverLine = lineOf(text, `server: ${serverName}`);
    const lines = text.split(/\r?\n/);
    assert.equal(
      lines[serverLine - 2],
      "  - kind: tool",
      `expected tool item header before server: ${serverName}`,
    );
    return serverLine - 1;
  }
  return lineOf(text, faultLineNeedle(state, pointer));
}

function assertSurvivingLocations(result, session, label) {
  for (const problem of session.remaining) {
    const pointer = fieldToPointer(problem.field);
    const expectedLine = expectedFaultLine(result.text, result.state, pointer);
    assert.equal(
      problem.line,
      expectedLine,
      `${label}: surviving problem ${problem.field} line mismatch`,
    );
  }
}

function pointerDifference(before, after) {
  return sortedArray([...before].filter((path) => !after.has(path)));
}

function runSequence(steps) {
  const state = makeInitialState();
  let previous = inspectStep(state, "initial");

  for (const step of steps) {
    const removedPointer = step.apply(state);
    const current = inspectStep(state, step.label);

    for (const mode of ["local", "portable"]) {
      const prevReader =
        mode === "local" ? previous.localReader : previous.portableReader;
      const currReader =
        mode === "local" ? current.localReader : current.portableReader;
      const prevShared =
        mode === "local"
          ? previous.localSchemaPaths
          : previous.portableSchemaPaths;
      const currShared =
        mode === "local"
          ? current.localSchemaPaths
          : current.portableSchemaPaths;

      const session = compareBeltCorrectionSession(
        prevReader,
        previous.text,
        currReader,
        current.text,
      );

      assert.deepEqual(
        session.newlyReported,
        [],
        `${step.label} (${mode}): unexpected newly reported problems`,
      );
      assertSurvivingLocations(current, session, `${step.label} (${mode})`);

      if (step.kind === "reorder") {
        assert.deepEqual(
          session.resolved,
          [],
          `${step.label} (${mode}): reordering must not resolve problems`,
        );
        assert.equal(
          session.remaining.length,
          currReader.ok ? 0 : currReader.problems.length,
          `${step.label} (${mode}): reordering must preserve all remaining problems`,
        );
      } else if (step.kind === "shared-repair") {
        assert.deepEqual(
          pointerDifference(prevShared, currShared),
          [removedPointer],
          `${step.label} (${mode}): Ajv should drop only ${removedPointer}`,
        );
        assert.deepEqual(
          session.resolved.map((problem) => fieldToPointer(problem.field)),
          [removedPointer],
          `${step.label} (${mode}): reader session should resolve only ${removedPointer}`,
        );
        assert.deepEqual(
          sortedArray(
            new Set(
              session.remaining.map((problem) => fieldToPointer(problem.field)),
            ),
          ),
          sortedArray(
            new Set([
              ...currShared,
              ...(mode === "portable" ? current.portableOriginPaths : []),
            ]),
          ),
          `${step.label} (${mode}): remaining problems should match surviving Ajv errors`,
        );
      } else if (step.kind === "supply-package") {
        if (mode === "local") {
          assert.equal(
            prevReader.ok,
            true,
            `${step.label} (local): already valid before package`,
          );
          assert.equal(
            currReader.ok,
            true,
            `${step.label} (local): stays valid after package`,
          );
          assert.deepEqual(session.resolved, []);
          assert.deepEqual(session.remaining, []);
        } else {
          assert.deepEqual(
            pointerDifference(
              previous.portableOriginPaths,
              current.portableOriginPaths,
            ),
            [removedPointer],
            `${step.label} (portable): Ajv should drop portable origin error at ${removedPointer}`,
          );
          assert.deepEqual(
            session.resolved.map((problem) => fieldToPointer(problem.field)),
            [removedPointer],
            `${step.label} (portable): reader session should resolve portable origin error`,
          );
          assert.deepEqual(session.remaining, []);
          assert.equal(
            currReader.ok,
            true,
            `${step.label} (portable): valid after package`,
          );
        }
      }
    }

    previous = current;
  }

  assert.equal(previous.localReader.ok, true);
  assert.equal(previous.portableReader.ok, true);
}

const repairs = {
  version: {
    label: "repair belt version",
    kind: "shared-repair",
    apply(state) {
      state.version = "1.2.0";
      return "/version";
    },
  },
  skillPath: {
    label: "repair skill path",
    kind: "shared-repair",
    apply(state) {
      const idx = indexById(state.items, "alpha-skill");
      state.items[idx].path = "skills/alpha";
      return `/items/${idx}/path`;
    },
  },
  toolName: {
    label: "repair tool name",
    kind: "shared-repair",
    apply(state) {
      const idx = indexById(state.items, "beta-tools");
      state.items[idx].tools[0].name = "run_beta";
      return `/items/${idx}/tools/0/name`;
    },
  },
  packageVersion: {
    label: "repair package version",
    kind: "shared-repair",
    apply(state) {
      const idx = indexById(state.items, "gamma-tools");
      state.items[idx].package = "npm:@example-org/gamma-tools@1.2.3";
      return `/items/${idx}/package`;
    },
  },
  reorderItems: {
    label: "reorder items",
    kind: "reorder",
    apply(state) {
      state.items.reverse();
      return null;
    },
  },
  supplyPackage: {
    label: "supply exact package for local server",
    kind: "supply-package",
    apply(state) {
      const idx = indexById(state.items, "local-bridge");
      state.items[idx].package = "npm:@example-org/local-bridge@1.0.0";
      return `/items/${idx}`;
    },
  },
};

test("repairing mixed schema faults in different orders agrees with strict Ajv and reader sessions", async (t) => {
  await t.test(
    "version, skill path, reorder, tool name, package version, then local package",
    () => {
      runSequence([
        repairs.version,
        repairs.skillPath,
        repairs.reorderItems,
        repairs.toolName,
        repairs.packageVersion,
        repairs.supplyPackage,
      ]);
    },
  );

  await t.test(
    "tool name, reorder, package version, skill path, version, then local package",
    () => {
      runSequence([
        repairs.toolName,
        repairs.reorderItems,
        repairs.packageVersion,
        repairs.skillPath,
        repairs.version,
        repairs.supplyPackage,
      ]);
    },
  );
});

test("reordering items before supplying the local server package keeps both modes consistent", () => {
  runSequence([
    repairs.skillPath,
    repairs.toolName,
    repairs.version,
    repairs.packageVersion,
    repairs.reorderItems,
    repairs.supplyPackage,
  ]);
});
