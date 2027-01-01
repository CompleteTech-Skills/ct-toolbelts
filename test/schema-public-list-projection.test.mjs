import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { stringify as stringifyYaml } from "yaml";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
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

const SHA1_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SHA256_COMMIT =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const fp = (char) => `sha256:${char.repeat(64)}`;

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "schema-list-projection-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeFixtures() {
  const minimalOmitted = {
    format_version: 1,
    name: "minimal-omitted",
    version: "0.1.0-alpha.1+build.4",
    license: "CC-BY-4.0",
    items: [
      {
        kind: "skill",
        name: "root-helper",
        repo: "github.com/example-org/root-skill",
        path: ".",
        commit: SHA1_COMMIT,
      },
      {
        kind: "tool",
        server: "unscoped-npm",
        package: "npm:example-tools@1.2.3-beta.2+sha.5114f85",
        tools: [{ name: "check_root", fingerprint: fp("a") }],
      },
    ],
  };

  const emptyAndMixed = {
    format_version: 1,
    name: "empty-and-mixed",
    version: "2.0.0-rc.1",
    description: "Mixed belt with empty allowed collections and many servers.",
    license: "CC-BY-4.0",
    tasks: [],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "root-empty-found-on",
        repo: "github.com/example-org/alpha-skills",
        path: ".",
        commit: SHA256_COMMIT,
        found_on: [],
      },
      {
        kind: "skill",
        name: "nested-skill",
        repo: "github.com/example-org/beta-skills",
        path: "skills/nested-skill",
        commit: SHA1_COMMIT,
        found_on: ["skills.sh", "skillsmp"],
      },
      {
        kind: "tool",
        server: "scoped-npm-server",
        package: "npm:@example-org/scoped-tools@3.4.5+build.12",
        tools: [
          { name: "inspect_site", fingerprint: fp("b") },
          { name: "audit_links", fingerprint: fp("c") },
        ],
      },
      {
        kind: "tool",
        server: "oci-registry-server",
        package: "oci:registry.example.org:5000/example-org/runner@4.5.6-rc.2",
        tools: [{ name: "run_checks", fingerprint: fp("d") }],
      },
      {
        kind: "tool",
        server: "oci-plain-server",
        package: "oci:example-org/plain-runner@1.0.0",
        tools: [{ name: "summarize", fingerprint: fp("e") }],
      },
      {
        kind: "tool",
        server: "remote-https-server",
        url: "https://mcp.example.org/tools/v1?mode=read",
        tools: [
          { name: "fetch_report", fingerprint: fp("f") },
          { name: "list_targets", fingerprint: fp("0") },
        ],
      },
    ],
  };

  const unscopedAndOci = {
    format_version: 1,
    name: "unscoped-and-oci",
    version: "1.0.0+meta.9",
    license: "CC-BY-4.0",
    tasks: ["verify outputs"],
    items: [
      {
        kind: "tool",
        server: "npm-exact-plain",
        package: "npm:plain-mcp@2.3.4",
        tools: [{ name: "ping", fingerprint: fp("1") }],
      },
      {
        kind: "tool",
        server: "oci-prerelease",
        package: "oci:ghcr.io/example-org/mcp-box@0.9.1-alpha.3",
        tools: [{ name: "scan", fingerprint: fp("2") }],
      },
      {
        kind: "skill",
        name: "docs-root",
        repo: "github.com/example-org/docs-root",
        path: ".",
        commit: SHA1_COMMIT,
      },
    ],
  };

  return [minimalOmitted, emptyAndMixed, unscopedAndOci];
}

function makeAddresslessFixture() {
  return {
    format_version: 1,
    name: "local-only-addressless",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "root-local",
        repo: "github.com/example-org/local-skills",
        path: ".",
        commit: SHA1_COMMIT,
      },
      {
        kind: "tool",
        server: "unaddressed-server",
        tools: [{ name: "local_check", fingerprint: fp("9") }],
      },
    ],
  };
}

function assertBeltMatchesFieldByField(actual, expected, label) {
  assert.deepEqual(
    Object.keys(actual).sort(),
    Object.keys(expected).sort(),
    label,
  );
  for (const key of ["description", "license", "tasks", "category"]) {
    assert.equal(
      Object.hasOwn(actual, key),
      Object.hasOwn(expected, key),
      `${label}: presence of optional field ${key}`,
    );
  }
  assert.equal(
    actual.format_version,
    expected.format_version,
    `${label}.format_version`,
  );
  assert.equal(actual.name, expected.name, `${label}.name`);
  assert.equal(actual.version, expected.version, `${label}.version`);
  if (Object.hasOwn(expected, "description")) {
    assert.equal(
      actual.description,
      expected.description,
      `${label}.description`,
    );
  }
  if (Object.hasOwn(expected, "license")) {
    assert.equal(actual.license, expected.license, `${label}.license`);
  }
  if (Object.hasOwn(expected, "tasks")) {
    assert.deepEqual(actual.tasks, expected.tasks, `${label}.tasks`);
  }
  if (Object.hasOwn(expected, "category")) {
    assert.equal(actual.category, expected.category, `${label}.category`);
  }
  assert.equal(
    actual.items.length,
    expected.items.length,
    `${label}.items.length`,
  );
  for (let i = 0; i < expected.items.length; i++) {
    const actualItem = actual.items[i];
    const expectedItem = expected.items[i];
    assert.deepEqual(
      Object.keys(actualItem).sort(),
      Object.keys(expectedItem).sort(),
      `${label}.items[${i}] keys`,
    );
    if (expectedItem.kind === "skill") {
      assert.equal(
        Object.hasOwn(actualItem, "found_on"),
        Object.hasOwn(expectedItem, "found_on"),
        `${label}.items[${i}].found_on presence`,
      );
      assert.deepEqual(actualItem, expectedItem, `${label}.items[${i}]`);
    } else {
      assert.equal(
        Object.hasOwn(actualItem, "package"),
        Object.hasOwn(expectedItem, "package"),
        `${label}.items[${i}].package presence`,
      );
      assert.equal(
        Object.hasOwn(actualItem, "url"),
        Object.hasOwn(expectedItem, "url"),
        `${label}.items[${i}].url presence`,
      );
      assert.equal(
        actualItem.tools.length,
        expectedItem.tools.length,
        `${label}.items[${i}].tools.length`,
      );
      for (let j = 0; j < expectedItem.tools.length; j++) {
        assert.deepEqual(
          Object.keys(actualItem.tools[j]).sort(),
          Object.keys(expectedItem.tools[j]).sort(),
          `${label}.items[${i}].tools[${j}] keys`,
        );
        assert.deepEqual(
          actualItem.tools[j],
          expectedItem.tools[j],
          `${label}.items[${i}].tools[${j}]`,
        );
      }
      assert.deepEqual(actualItem, expectedItem, `${label}.items[${i}]`);
    }
  }
  assert.deepEqual(actual, expected, `${label}: full object`);
}

function assertFailureAt(belt, expectedInstancePath, label) {
  const valid = validatePortable(belt);
  assert.equal(valid, false, `${label}: expected portable validation failure`);
  const errors = validatePortable.errors ?? [];
  assert.ok(
    errors.some((error) => error.instancePath === expectedInstancePath),
    `${label}: expected failure at ${expectedInstancePath}, got ${JSON.stringify(errors)}`,
  );
}

test("serialized public list preserves portable schema validity and field fidelity", async () => {
  const fixtures = makeFixtures();
  const byFile = new Map(
    fixtures.map((belt) => [`belts/${belt.name}.yaml`, belt]),
  );

  for (const fixture of fixtures) {
    assert.equal(
      validateLocal(fixture),
      true,
      `fixture ${fixture.name} passes local schema: ${JSON.stringify(validateLocal.errors)}`,
    );
    assert.equal(
      validatePortable(fixture),
      true,
      `fixture ${fixture.name} passes portable schema: ${JSON.stringify(validatePortable.errors)}`,
    );
  }

  await withTempDir(async (dir) => {
    for (let i = 0; i < fixtures.length; i++) {
      const fixture = fixtures[i];
      const yamlText = stringifyYaml(fixture);
      const encoded = i === 1 ? yamlText.replace(/\r?\n/g, "\r\n") : yamlText;
      await writeFile(path.join(dir, `${fixture.name}.yaml`), encoded, "utf8");
    }

    const folderFiles = await readBeltFolder(dir);
    const built = buildBeltList(folderFiles);
    assert.equal(
      built.ok,
      true,
      `buildBeltList failed: ${built.ok ? "" : JSON.stringify(built.problems)}`,
    );

    const parsed = JSON.parse(built.text);
    assert.equal(parsed.list_version, 1);
    assert.equal(parsed.belts.length, fixtures.length);

    for (const entry of parsed.belts) {
      const expected = byFile.get(entry.file);
      assert.ok(expected, `unexpected entry file ${entry.file}`);
      assert.equal(
        validateLocal(entry.belt),
        true,
        `${entry.file}: local schema errors: ${JSON.stringify(validateLocal.errors)}`,
      );
      assert.equal(
        validatePortable(entry.belt),
        true,
        `${entry.file}: portable schema errors: ${JSON.stringify(validatePortable.errors)}`,
      );
      assertBeltMatchesFieldByField(entry.belt, expected, entry.file);
    }
  });
});

test("negative controls mutate nested definitions after serialization and report exact locations", async (t) => {
  const fixtures = makeFixtures();
  const mixed = fixtures.find((belt) => belt.name === "empty-and-mixed");
  assert.ok(mixed);

  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, `${mixed.name}.yaml`),
      stringifyYaml(mixed),
      "utf8",
    );
    const built = buildBeltList(await readBeltFolder(dir));
    assert.equal(built.ok, true);
    const serializedBelt = JSON.parse(built.text).belts[0].belt;
    assert.equal(validatePortable(serializedBelt), true);

    const controls = [
      {
        label: "skill repo URL scheme",
        instancePath: "/items/0/repo",
        mutate(belt) {
          belt.items[0].repo = "https://github.com/example-org/alpha-skills";
        },
      },
      {
        label: "skill path traversal",
        instancePath: "/items/1/path",
        mutate(belt) {
          belt.items[1].path = "../escape";
        },
      },
      {
        label: "skill truncated commit",
        instancePath: "/items/0/commit",
        mutate(belt) {
          belt.items[0].commit = SHA1_COMMIT.slice(0, 12);
        },
      },
      {
        label: "skill found_on empty entry",
        instancePath: "/items/1/found_on/0",
        mutate(belt) {
          belt.items[1].found_on[0] = "";
        },
      },
      {
        label: "npm floating package tag",
        instancePath: "/items/2/package",
        mutate(belt) {
          belt.items[2].package = "npm:@example-org/scoped-tools@latest";
        },
      },
      {
        label: "oci package with build metadata",
        instancePath: "/items/3/package",
        mutate(belt) {
          belt.items[3].package =
            "oci:registry.example.org:5000/example-org/runner@4.5.6+build.1";
        },
      },
      {
        label: "https server URL with credentials",
        instancePath: "/items/5/url",
        mutate(belt) {
          belt.items[5].url = "https://user:secret@mcp.example.org/tools/v1";
        },
      },
      {
        label: "server with both package and url",
        instancePath: "/items/2",
        mutate(belt) {
          belt.items[2].url = "https://mcp.example.org/conflict";
        },
      },
      {
        label: "server missing both package and url",
        instancePath: "/items/4",
        mutate(belt) {
          delete belt.items[4].package;
        },
      },
      {
        label: "nested tool name invalid character",
        instancePath: "/items/2/tools/1/name",
        mutate(belt) {
          belt.items[2].tools[1].name = "audit links";
        },
      },
      {
        label: "nested tool fingerprint malformed",
        instancePath: "/items/5/tools/0/fingerprint",
        mutate(belt) {
          belt.items[5].tools[0].fingerprint = "sha256:not-hex";
        },
      },
      {
        label: "nested tool extra unknown property",
        instancePath: "/items/3/tools/0",
        mutate(belt) {
          belt.items[3].tools[0].unexpected = true;
        },
      },
    ];

    for (const control of controls) {
      await t.test(control.label, () => {
        const mutated = structuredClone(serializedBelt);
        control.mutate(mutated);
        assertFailureAt(mutated, control.instancePath, control.label);
      });
    }
  });
});

test("addressless local fixture passes base schema but cannot enter a portable list", async () => {
  const addressless = makeAddresslessFixture();
  const addresslessYaml = stringifyYaml(addressless);

  assert.equal(
    validateLocal(addressless),
    true,
    `expected base schema to accept local fixture: ${JSON.stringify(validateLocal.errors)}`,
  );
  assert.equal(readBelt(addresslessYaml, "local").ok, true);
  assertFailureAt(addressless, "/items/1", "addressless fixture");

  await withTempDir(async (dir) => {
    const portable = makeFixtures()[0];
    await writeFile(
      path.join(dir, `${portable.name}.yaml`),
      stringifyYaml(portable),
      "utf8",
    );
    await writeFile(
      path.join(dir, `${addressless.name}.yaml`),
      addresslessYaml,
      "utf8",
    );

    const built = buildBeltList(await readBeltFolder(dir));
    assert.equal(built.ok, false);
    assert.ok(
      built.problems.some(
        (problem) =>
          problem.file === `belts/${addressless.name}.yaml` &&
          problem.message.includes("items[1]") &&
          /origin/i.test(problem.message),
      ),
      `expected addressless problem, got ${JSON.stringify(built.problems)}`,
    );
  });
});
