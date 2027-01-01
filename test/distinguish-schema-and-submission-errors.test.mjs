import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  checkPublicBelt,
  checkPublicBeltForSubmission,
} from "../packages/core/src/public-belt-file.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const example = docs.match(/```js belt-validation\r?\n([\s\S]*?)\r?\n```/)?.[1];
assert.ok(example, "the belt reference includes the mandatory URL check");
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(example)}`
);

const original = {
  format_version: 1,
  name: "site-review",
  version: "1.0.0",
  license: "CC-BY-4.0",
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "check-site",
      repo: "github.com/example-org/sample-skills",
      path: "skills/check-site",
      commit: "a".repeat(40),
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: `sha256:${"b".repeat(64)}` }],
    },
    {
      kind: "tool",
      server: "preview-tools",
      url: "https://mcp.example.org/preview",
      tools: [
        { name: "preview", fingerprint: `sha256:${"c".repeat(64)}` },
        { name: "inspect", fingerprint: `sha256:${"d".repeat(64)}` },
      ],
    },
  ],
};
const matchingFile = "site-review.yaml";
const otherFile = "another-belt.yaml";
const unlisted = "web-development";

function assertResult(result, belt, fields, label) {
  if (fields.length === 0) {
    assert.deepEqual(result, { ok: true, belt }, label);
    return;
  }
  assert.equal(result.ok, false, label);
  assert.equal(Object.hasOwn(result, "belt"), false, label);
  assert.deepEqual(
    result.problems.map((problem) => problem.field),
    fields,
    label,
  );
}

function checkMode(mode, belt, text, issues) {
  const validate = validators[mode];
  const expected = issues.flatMap((issue) => issue.errors);
  assert.equal(validate(belt), expected.length === 0, `${mode} schema`);
  if (expected.length === 0) {
    assert.equal(validate.errors, null, `${mode} clears previous errors`);
  } else {
    // Ajv also tries the skill branch for a rejected tool server.
    const errors = validate.errors
      .filter(
        ({ keyword, params }) =>
          keyword !== "additionalProperties" &&
          keyword !== "const" &&
          (keyword !== "required" ||
            ["package", "url"].includes(params.missingProperty)),
      )
      .map(({ instancePath, keyword, schemaPath, params }) => [
        instancePath,
        keyword,
        schemaPath,
        ...("missingProperty" in params ? [params.missingProperty] : []),
      ]);
    assert.deepEqual(
      errors.sort(),
      expected.sort(),
      `${mode} schema diagnostics`,
    );
  }

  assert.equal(
    validateBelt(belt, validate),
    issues.length === 0,
    `${mode} with URL parsing`,
  );
  const result = readBelt(text, mode);
  assertResult(
    result,
    belt,
    issues.map((issue) => issue.field),
    `readBelt ${mode}`,
  );
  return result;
}

function check(
  belt,
  {
    fileName = matchingFile,
    local = [],
    portable = local,
    publicFields = [],
    submissionFields = publicFields,
  } = {},
) {
  const text = JSON.stringify(belt, null, 2);
  checkMode("local", belt, text, local);
  const read = checkMode("portable", belt, text, portable);
  const basic = checkPublicBelt(fileName, text);
  const submission = checkPublicBeltForSubmission(fileName, text);
  if (portable.length) {
    // A failed portable read must pass through unchanged, before public policy.
    assert.deepEqual(
      basic,
      read,
      "public check returns only portable problems",
    );
    assert.deepEqual(
      submission,
      read,
      "submission returns only portable problems",
    );
  } else {
    assertResult(basic, belt, publicFields, "checkPublicBelt");
    assertResult(
      submission,
      belt,
      submissionFields,
      "checkPublicBeltForSubmission",
    );
  }
  assert.deepEqual(
    belt,
    JSON.parse(text),
    "validation leaves the input unchanged",
  );
}

test("filename and license affect both public checks, category only submission", async (t) => {
  const { license, category, ...base } = original;
  for (const [fileName, nameFields] of [
    [matchingFile, []],
    [otherFile, ["name"]],
  ]) {
    for (const [licensePart, licenseFields] of [
      [{ license }, []],
      [{ license: "MIT" }, ["license"]],
      [{}, ["license"]],
    ]) {
      for (const [categoryPart, categoryFields] of [
        [{ category }, []],
        [{ category: unlisted }, ["category"]],
        [{}, []],
      ]) {
        const belt = { ...base, ...licensePart, ...categoryPart };
        const label = `${fileName}, license ${belt.license ?? "omitted"}, category ${belt.category ?? "omitted"}`;
        await t.test(label, () => {
          const publicFields = [...licenseFields, ...nameFields];
          check(belt, {
            fileName,
            publicFields,
            submissionFields: [...publicFields, ...categoryFields],
          });
        });
      }
    }
  }
});

test("a 65-character category fails both schemas before any public rules", () => {
  const belt = { ...original, category: "x".repeat(65) };
  const tooLong = {
    field: "category",
    errors: [["/category", "maxLength", "#/properties/category/maxLength"]],
  };
  check(belt, { local: [tooLong] });
  delete belt.license;
  check(belt, { fileName: otherFile, local: [tooLong] });

  belt.license = original.license;
  belt.category = belt.category.slice(0, 64);
  check(belt, { submissionFields: ["category"] });
  belt.category = original.category;
  check(belt);
});

test("a URI accepted by both schemas can fail URL parsing before public checks", () => {
  const belt = structuredClone(original);
  belt.items[2].url = "https://256.1.1.1/";
  check(belt, {
    fileName: otherFile,
    local: [{ field: "items[2].url", errors: [] }],
  });
  belt.items[2].url = original.items[2].url;
  check(belt);
});

test("repairing the fingerprint restores local reads before the origin restores portable reads", () => {
  const missingOrigin = {
    field: "items[1]",
    errors: [
      [
        "/items/1",
        "required",
        "#/allOf/1/properties/items/items/anyOf/1/required",
        "package",
      ],
      [
        "/items/1",
        "required",
        "#/allOf/1/properties/items/items/anyOf/2/required",
        "url",
      ],
      ["/items/1", "anyOf", "#/allOf/1/properties/items/items/anyOf"],
    ],
  };
  const badFingerprint = {
    field: "items[2].tools[1].fingerprint",
    errors: [
      [
        "/items/2/tools/1/fingerprint",
        "pattern",
        "#/$defs/tool/properties/fingerprint/pattern",
      ],
      ["/items/2", "oneOf", "#/properties/items/items/oneOf"],
    ],
  };

  const belt = structuredClone(original);
  check(belt);
  belt.license = "MIT";
  belt.category = unlisted;
  belt.items[2].tools[1].fingerprint = `sha256:${"d".repeat(63)}`;
  check(belt, { fileName: otherFile, local: [badFingerprint] });

  delete belt.items[1].package;
  check(belt, {
    fileName: otherFile,
    local: [badFingerprint],
    portable: [missingOrigin, badFingerprint],
  });

  belt.items[2].tools[1].fingerprint = original.items[2].tools[1].fingerprint;
  check(belt, { fileName: otherFile, portable: [missingOrigin] });

  belt.items[1].package = original.items[1].package;
  check(belt, {
    fileName: otherFile,
    publicFields: ["license", "name"],
    submissionFields: ["license", "name", "category"],
  });

  belt.license = original.license;
  check(belt, {
    fileName: otherFile,
    publicFields: ["name"],
    submissionFields: ["name", "category"],
  });
  check(belt, { submissionFields: ["category"] });
  belt.category = original.category;
  assert.deepEqual(belt, original);
  check(belt);
});
