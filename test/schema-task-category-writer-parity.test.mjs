import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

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
const taskAtLimit = "t".repeat(120);
const categoryAtLimit = "c".repeat(64);

function baseBelt() {
  return {
    format_version: 1,
    name: "metadata-parity",
    version: "1.0.0",
    license: "CC-BY-4.0",
    tasks: ["check a website", "review a release"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "local-tools",
        url: "https://mcp.example.org/local-tools",
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function cloneBelt() {
  return structuredClone(baseBelt());
}

function schemaPaths(validate, belt) {
  assert.equal(validate(belt), false);
  return new Set(
    (validate.errors ?? []).map((error) =>
      JSON.stringify([error.instancePath, error.keyword]),
    ),
  );
}

const metadataWitnesses = [
  {
    name: "omitted optional metadata",
    edit(belt) {
      delete belt.tasks;
      delete belt.category;
    },
    accepted: true,
  },
  {
    name: "documented other category",
    edit(belt) {
      belt.category = "other";
    },
    accepted: true,
  },
  {
    name: "empty task list",
    edit(belt) {
      belt.tasks = [];
    },
    accepted: true,
  },
  {
    name: "minimum string lengths",
    edit(belt) {
      belt.tasks = ["x"];
      belt.category = "y";
    },
    accepted: true,
  },
  {
    name: "maximum task list and string lengths",
    edit(belt) {
      belt.tasks = Array.from(
        { length: 20 },
        (_, index) => `${index}-${taskAtLimit.slice(String(index).length + 1)}`,
      );
      belt.category = categoryAtLimit;
    },
    accepted: true,
  },
  {
    name: "task list over maximum",
    edit(belt) {
      belt.tasks = Array.from({ length: 21 }, (_, index) => `task ${index}`);
    },
    accepted: false,
    path: "/tasks",
    keyword: "maxItems",
  },
  {
    name: "empty task label",
    edit(belt) {
      belt.tasks = [""];
    },
    accepted: false,
    path: "/tasks/0",
    keyword: "minLength",
  },
  {
    name: "task label over maximum",
    edit(belt) {
      belt.tasks = [`${taskAtLimit}x`];
    },
    accepted: false,
    path: "/tasks/0",
    keyword: "maxLength",
  },
  {
    name: "empty category",
    edit(belt) {
      belt.category = "";
    },
    accepted: false,
    path: "/category",
    keyword: "minLength",
  },
  {
    name: "category over maximum",
    edit(belt) {
      belt.category = `${categoryAtLimit}x`;
    },
    accepted: false,
    path: "/category",
    keyword: "maxLength",
  },
];

test("task and category schema witnesses agree with the belt reader", async (t) => {
  for (const witness of metadataWitnesses) {
    await t.test(witness.name, () => {
      const belt = cloneBelt();
      witness.edit(belt);
      const text = JSON.stringify(belt);
      for (const mode of ["local", "portable"]) {
        const validate = validators[mode];
        assert.equal(validate(belt), witness.accepted, `${mode} schema`);
        if (!witness.accepted) {
          assert.ok(
            validate.errors?.some(
              (error) =>
                error.instancePath === witness.path &&
                error.keyword === witness.keyword,
            ),
            `${mode} expected ${witness.keyword} at ${witness.path}; got ${JSON.stringify(validate.errors)}`,
          );
        }
        assert.equal(
          readBelt(text, mode).ok,
          witness.accepted,
          `${mode} reader`,
        );
      }
    });
  }
});

test("accepted metadata survives the belt list writer and validates again", () => {
  const belt = cloneBelt();
  belt.tasks = ["check a website", "review a release", taskAtLimit];
  belt.category = "other";
  const built = buildBeltList([
    { name: "metadata-parity.yaml", text: JSON.stringify(belt) },
  ]);
  assert.equal(
    built.ok,
    true,
    JSON.stringify(built.ok ? null : built.problems),
  );
  const writtenBelt = JSON.parse(built.text).belts[0].belt;
  assert.deepEqual(writtenBelt.tasks, belt.tasks);
  assert.equal(writtenBelt.category, belt.category);
  for (const mode of ["local", "portable"]) {
    assert.equal(validators[mode](writtenBelt), true);
    assert.equal(readBelt(JSON.stringify(writtenBelt), mode).ok, true);
  }
});

test("schema-valid values can still fail the reader's URL parser check", () => {
  const belt = cloneBelt();
  belt.items[1].url = "https://256.1.1.1/";
  assert.equal(validators.local(belt), true);
  assert.equal(validators.portable(belt), true);
  const result = readBelt(JSON.stringify(belt), "portable");
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.field === "items[1].url"),
    JSON.stringify(result.problems),
  );
});

test("a mixed local belt may contain an addressless tool server", () => {
  const belt = cloneBelt();
  delete belt.items[1].url;
  assert.equal(validators.local(belt), true);
  assert.equal(validators.portable(belt), false);
  assert.equal(readBelt(JSON.stringify(belt), "local").ok, true);
  assert.equal(readBelt(JSON.stringify(belt), "portable").ok, false);
});

test("simultaneous metadata and item errors expose both schema paths", () => {
  const belt = cloneBelt();
  belt.tasks = ["check a website", "check a website"];
  belt.items[0].commit = "invalid";
  for (const mode of ["local", "portable"]) {
    const paths = schemaPaths(validators[mode], belt);
    assert.ok(paths.has(JSON.stringify(["/tasks", "uniqueItems"])));
    assert.ok(paths.has(JSON.stringify(["/items/0/commit", "pattern"])));
    assert.equal(readBelt(JSON.stringify(belt), mode).ok, false);
  }
});
