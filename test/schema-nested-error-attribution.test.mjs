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

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function server(name, origin = "package", toolFingerprint = fingerprint) {
  return {
    kind: "tool",
    server: name,
    ...(origin === "package"
      ? { package: `npm:@example-org/${name}@1.2.3` }
      : { url: `https://mcp.example.org/${name}` }),
    tools: [{ name: `${name}_check`, fingerprint: toolFingerprint }],
  };
}

function makeBelt() {
  const brokenRepoPath = skill("broken-repo-path");
  brokenRepoPath.repo = "../private";
  brokenRepoPath.path = "../escape";

  const brokenUrl = server("broken-url", "url");
  brokenUrl.url = "https://user:secret@mcp.example.org/secure";

  const brokenFingerprint = server("broken-fingerprint");
  brokenFingerprint.tools[0].fingerprint = "sha256:not-a-fingerprint";

  return {
    format_version: 1,
    name: "nested-error-attribution",
    version: "v1",
    items: [
      skill("valid-before"),
      brokenRepoPath,
      server("valid-package"),
      brokenUrl,
      skill("valid-between"),
      brokenFingerprint,
      server("valid-after", "url"),
    ],
  };
}

function findPatternError(validate, instancePath) {
  return validate.errors?.find(
    (error) =>
      error.keyword === "pattern" && error.instancePath === instancePath,
  );
}

function assertPatternFailure(validate, value, instancePath, pattern) {
  assert.equal(validate(value), false);
  const error = findPatternError(validate, instancePath);
  assert.ok(
    error,
    `expected pattern error at ${instancePath}; got ${JSON.stringify(validate.errors)}`,
  );
  assert.equal(error.params.pattern, pattern);
}

function assertErrorsFollowItems(validate, value, indexes) {
  assertPatternFailure(
    validate,
    value,
    "/version",
    schema.properties.version.pattern,
  );
  assertPatternFailure(
    validate,
    value,
    `/items/${indexes.brokenRepoPath}/repo`,
    schema.$defs.skill.properties.repo.pattern,
  );
  assertPatternFailure(
    validate,
    value,
    `/items/${indexes.brokenRepoPath}/path`,
    schema.$defs.skill.properties.path.pattern,
  );
  assertPatternFailure(
    validate,
    value,
    `/items/${indexes.brokenUrl}/url`,
    schema.$defs.toolServer.properties.url.pattern,
  );
  assertPatternFailure(
    validate,
    value,
    `/items/${indexes.brokenFingerprint}/tools/0/fingerprint`,
    schema.$defs.tool.properties.fingerprint.pattern,
  );
}

function indexesFor(items) {
  return {
    brokenRepoPath: items.findIndex((item) => item.name === "broken-repo-path"),
    brokenUrl: items.findIndex((item) => item.server === "broken-url"),
    brokenFingerprint: items.findIndex(
      (item) => item.server === "broken-fingerprint",
    ),
  };
}

test("strict local and portable validators attribute simultaneous nested errors", async (t) => {
  const original = makeBelt();
  const indexes = indexesFor(original.items);

  for (const [mode, validate] of Object.entries(validators)) {
    await t.test(`${mode}: every invalid field has its own location`, () => {
      assertErrorsFollowItems(validate, structuredClone(original), indexes);
    });

    await t.test(
      `${mode}: repairing one value leaves the others attributed`,
      async (t) => {
        const repairs = [
          {
            label: "repo",
            path: `/items/${indexes.brokenRepoPath}/repo`,
            apply(value) {
              value.items[indexes.brokenRepoPath].repo =
                "github.com/example-org/repaired";
            },
          },
          {
            label: "path",
            path: `/items/${indexes.brokenRepoPath}/path`,
            apply(value) {
              value.items[indexes.brokenRepoPath].path = "skills/repaired";
            },
          },
          {
            label: "version",
            path: "/version",
            apply(value) {
              value.version = "1.0.0";
            },
          },
          {
            label: "url",
            path: `/items/${indexes.brokenUrl}/url`,
            apply(value) {
              value.items[indexes.brokenUrl].url =
                "https://mcp.example.org/repaired";
            },
          },
          {
            label: "nested fingerprint",
            path: `/items/${indexes.brokenFingerprint}/tools/0/fingerprint`,
            apply(value) {
              value.items[indexes.brokenFingerprint].tools[0].fingerprint =
                `sha256:${"b".repeat(64)}`;
            },
          },
        ];

        for (const repair of repairs) {
          await t.test(repair.label, () => {
            const value = structuredClone(original);
            repair.apply(value);
            assert.equal(validate(value), false);
            assert.equal(
              validate.errors?.some(
                (error) =>
                  error.keyword === "pattern" &&
                  error.instancePath === repair.path,
              ),
              false,
              `repaired field still has a pattern error: ${JSON.stringify(validate.errors)}`,
            );
            for (const other of repairs) {
              if (other === repair) continue;
              assert.ok(
                validate.errors?.some(
                  (error) =>
                    error.keyword === "pattern" &&
                    error.instancePath === other.path,
                ),
                `expected remaining ${other.label} error after repairing ${repair.label}; got ${JSON.stringify(validate.errors)}`,
              );
            }
          });
        }
      },
    );

    await t.test(`${mode}: reordering keeps errors with their entries`, () => {
      const value = structuredClone(original);
      value.items.reverse();
      assertErrorsFollowItems(validate, value, indexesFor(value.items));
    });
  }
});
