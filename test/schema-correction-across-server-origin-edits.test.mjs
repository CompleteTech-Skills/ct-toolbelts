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

function compileFreshValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

const ORIGIN_VALUES = {
  alpha: {
    package: "npm:@example-org/alpha-tools@1.2.3",
    url: "https://mcp.example.org/alpha",
  },
  beta: {
    package: "npm:@example-org/beta-tools@2.0.1",
    url: "https://mcp.example.org/beta",
  },
};

function makeServer(name, originState) {
  const values = ORIGIN_VALUES[name];
  const entry = {
    kind: "tool",
    server: name,
    tools: [
      {
        name: `${name}_check`,
        fingerprint: `sha256:${(name === "alpha" ? "a" : "b").repeat(64)}`,
      },
    ],
  };
  if (originState === "package" || originState === "both") {
    entry.package = values.package;
  }
  if (originState === "url" || originState === "both") {
    entry.url = values.url;
  }
  return entry;
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "server-origin-edits",
    version: "1.0.0",
    items,
  };
}

function indexByServer(items, serverName) {
  const idx = items.findIndex((item) => item.server === serverName);
  assert.notEqual(idx, -1, `missing server ${serverName}`);
  return idx;
}

function originKeywordsFor(mode, originState) {
  if (originState === "both") {
    return ["not"];
  }
  if (mode === "portable" && originState === "none") {
    return ["anyOf"];
  }
  return [];
}

function readerMessagesFor(mode, originState) {
  if (originState === "both") {
    return ["Conflicting origins."];
  }
  if (mode === "portable" && originState === "none") {
    return ["Portable tool servers require an origin."];
  }
  return [];
}

const EDIT_SEQUENCE = [
  {
    step: "start with two local servers",
    order: [
      ["alpha", "none"],
      ["beta", "none"],
    ],
  },
  {
    step: "fill alpha package and reorder servers",
    order: [
      ["beta", "none"],
      ["alpha", "package"],
    ],
  },
  {
    step: "give beta a package origin",
    order: [
      ["beta", "package"],
      ["alpha", "package"],
    ],
  },
  {
    step: "reorder and switch beta to HTTPS",
    order: [
      ["alpha", "package"],
      ["beta", "url"],
    ],
  },
  {
    step: "leave both origins on alpha while clearing beta",
    order: [
      ["alpha", "both"],
      ["beta", "none"],
    ],
  },
  {
    step: "reorder with both origins on alpha and beta cleared",
    order: [
      ["beta", "none"],
      ["alpha", "both"],
    ],
  },
  {
    step: "resolve alpha to HTTPS while beta remains local",
    order: [
      ["beta", "none"],
      ["alpha", "url"],
    ],
  },
  {
    step: "restore beta package and reorder",
    order: [
      ["alpha", "url"],
      ["beta", "package"],
    ],
  },
  {
    step: "leave both origins on beta while clearing alpha",
    order: [
      ["alpha", "none"],
      ["beta", "both"],
    ],
  },
  {
    step: "finish with valid reordered origins",
    order: [
      ["beta", "url"],
      ["alpha", "package"],
    ],
  },
];

test("strict Ajv validators and readBelt track failures across reordered server origin edits", async (t) => {
  const previousFailures = {
    local: new Map(),
    portable: new Map(),
  };

  for (const edit of EDIT_SEQUENCE) {
    await t.test(edit.step, () => {
      const items = edit.order.map(([name, state]) => makeServer(name, state));
      const doc = makeBelt(items);
      const validators = compileFreshValidators();

      for (const mode of ["local", "portable"]) {
        const expectedFaults = new Map();
        for (const [name, state] of edit.order) {
          const keywords = originKeywordsFor(mode, state);
          if (keywords.length > 0) {
            expectedFaults.set(name, {
              index: indexByServer(items, name),
              state,
              keywords,
              messages: readerMessagesFor(mode, state),
            });
          }
        }
        const expectedValid = expectedFaults.size === 0;

        // Fresh strict Ajv validation
        const ajvValid = validators[mode](doc);
        const errors = validators[mode].errors ?? [];
        assert.equal(ajvValid, expectedValid, `${mode} Ajv: ${edit.step}`);

        // readBelt validation in the corresponding mode
        const readerResult = readBelt(JSON.stringify(doc), mode);
        assert.equal(
          readerResult.ok,
          expectedValid,
          `${mode} readBelt: ${edit.step}`,
        );
        const problems = readerResult.ok ? [] : readerResult.problems;

        // Each currently failing server must be identifiable by item index and rule.
        for (const [name, fault] of expectedFaults) {
          const expectedPath = `/items/${fault.index}`;
          for (const keyword of fault.keywords) {
            assert.ok(
              errors.some(
                (error) =>
                  error.keyword === keyword &&
                  error.instancePath === expectedPath,
              ),
              `${mode} Ajv: expected ${keyword} for ${name} at ${expectedPath}; got ${JSON.stringify(errors)}`,
            );
          }
          const expectedField = `items[${fault.index}]`;
          for (const message of fault.messages) {
            assert.ok(
              problems.some(
                (problem) =>
                  problem.field === expectedField &&
                  problem.message === message,
              ),
              `${mode} readBelt: expected "${message}" for ${name} at ${expectedField}; got ${JSON.stringify(problems)}`,
            );
          }
        }

        // Healthy servers must not carry origin failure errors or reader problems.
        for (const [name] of edit.order) {
          if (expectedFaults.has(name)) continue;
          const idx = indexByServer(items, name);
          const itemPath = `/items/${idx}`;
          const itemField = `items[${idx}]`;
          assert.equal(
            errors.some(
              (error) =>
                error.instancePath === itemPath &&
                (error.keyword === "not" || error.keyword === "anyOf"),
            ),
            false,
            `${mode} Ajv: unexpected origin error for valid server ${name} at ${itemPath}; got ${JSON.stringify(errors)}`,
          );
          assert.equal(
            problems.some((problem) => problem.field === itemField),
            false,
            `${mode} readBelt: unexpected problem for valid server ${name} at ${itemField}; got ${JSON.stringify(problems)}`,
          );

          // An earlier failure on this server must disappear after correction.
          const prev = previousFailures[mode].get(name);
          if (prev) {
            assert.equal(
              errors.some(
                (error) =>
                  error.instancePath === itemPath &&
                  prev.keywords.includes(error.keyword),
              ),
              false,
              `${mode} Ajv: earlier ${prev.keywords.join("/")} failure on ${name} should disappear after correction`,
            );
            assert.equal(
              problems.some(
                (problem) =>
                  problem.field === itemField &&
                  prev.messages.includes(problem.message),
              ),
              false,
              `${mode} readBelt: earlier failure on ${name} should disappear after correction`,
            );
          }
        }

        previousFailures[mode] = expectedFaults;
      }
    });
  }
});

test("keeps application-only duplicate server name and URL parser checks separate from schema validation", () => {
  const duplicateServerDoc = makeBelt([
    makeServer("alpha", "package"),
    {
      ...makeServer("beta", "url"),
      server: "alpha",
    },
  ]);

  const validators = compileFreshValidators();
  for (const mode of ["local", "portable"]) {
    assert.equal(
      validators[mode](duplicateServerDoc),
      true,
      `${mode} Ajv allows distinct entries with a repeated server name`,
    );
    const readerResult = readBelt(JSON.stringify(duplicateServerDoc), mode);
    assert.equal(readerResult.ok, false);
    assert.ok(
      readerResult.problems.some(
        (problem) =>
          problem.field === "items[1].server" &&
          problem.message === "Server name is repeated.",
      ),
      `${mode} readBelt reports repeated server name separately`,
    );
  }

  for (const url of [ORIGIN_VALUES.alpha.url, ORIGIN_VALUES.beta.url]) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, "https:");
  }
});
