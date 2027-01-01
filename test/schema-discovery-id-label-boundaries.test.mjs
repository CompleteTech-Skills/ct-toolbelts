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

const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const modes = ["local", "portable"];
const foundOnPattern = schema.$defs.skill.properties.found_on.items.pattern;
const namePattern = schema.$defs.name.pattern;

function makeMixedBelt({ skillName = "site-check", foundOn = ["skills.sh"] }) {
  return {
    format_version: 1,
    name: "discovery-id-label-boundaries",
    version: "1.0.0",
    description: "Exercise discovery source identifier label boundaries.",
    license: "MIT",
    tasks: ["verify discovery source ids"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: skillName,
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
        found_on: [...foundOn],
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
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

function assertAccepted(belt, label) {
  const expectedOrder = [...belt.items[0].found_on];
  const text = JSON.stringify(belt);

  for (const mode of modes) {
    const validate = validators[mode];
    assert.equal(
      validate(belt),
      true,
      `${mode}: expected accept for ${label}; got ${JSON.stringify(validate.errors)}`,
    );

    const result = readBelt(text, mode);
    assert.equal(
      result.ok,
      true,
      `${mode}: expected readBelt ok for ${label}; got ${JSON.stringify(result.ok ? null : result.problems)}`,
    );
    assert.deepEqual(result.belt.items[0].found_on, expectedOrder);
  }
}

function assertFoundOnRejected(belt, index, keyword, label) {
  const text = JSON.stringify(belt);
  const ajvPath = `/items/0/found_on/${index}`;
  const readerField = `items[0].found_on[${index}]`;

  for (const mode of modes) {
    const validate = validators[mode];
    assert.equal(
      validate(belt),
      false,
      `${mode}: expected reject for ${label}`,
    );
    const matching = validate.errors?.filter(
      (error) => error.instancePath === ajvPath,
    );
    assert.ok(
      matching?.some((error) => error.keyword === keyword),
      `${mode}: expected ${keyword} at ${ajvPath} for ${label}; got ${JSON.stringify(validate.errors)}`,
    );
    if (keyword === "pattern") {
      assert.ok(
        matching.some((error) => error.params.pattern === foundOnPattern),
        `${mode}: expected found_on pattern at ${ajvPath} for ${label}`,
      );
    }
    assert.equal(
      validate.errors?.some((error) => error.instancePath === "/items/0/name"),
      false,
      `${mode}: did not expect error on /items/0/name for ${label}; got ${JSON.stringify(validate.errors)}`,
    );

    const result = readBelt(text, mode);
    assert.equal(
      result.ok,
      false,
      `${mode}: expected readBelt reject for ${label}`,
    );
    assert.equal(
      result.problems.length,
      1,
      `${mode}: expected a single problem for ${label}; got ${JSON.stringify(result.problems)}`,
    );
    assert.equal(result.problems[0].field, readerField);
  }
}

test("valid discovery ids vary initial chars, digits near periods, internal dashes, and preserve order", async (t) => {
  const orderedGroups = [
    {
      label: "initial letter and initial digit",
      ids: ["a", "0", "z9-source", "9-source", "0.1"],
    },
    {
      label: "digits adjacent to periods and internal dashes",
      ids: ["a0.9b", "skills.0.sh", "9.a", "a.0", "new-site.example"],
    },
    {
      label: "reversed order survives in reader",
      ids: ["new-site.example", "a.0", "9.a", "skills.0.sh", "a0.9b"],
    },
    {
      label: "multiple internal dashes and trailing punctuation",
      ids: ["a-b", "a--b", "0-9.test", "a-0.1-b", "end-."],
    },
  ];

  for (const group of orderedGroups) {
    await t.test(group.label, () => {
      assertAccepted(makeMixedBelt({ foundOn: group.ids }), group.label);
    });
  }
});

test("64-character boundary and distinct ids differing only at the last position", () => {
  const prefix63 = `0${"a-9.".repeat(15)}ab`;
  assert.equal(prefix63.length, 63);

  const distinctAtLast = ["a", "z", "0", ".", "-"].map(
    (tail) => `${prefix63}${tail}`,
  );
  for (const id of distinctAtLast) {
    assert.equal(id.length, 64);
  }
  assert.equal(new Set(distinctAtLast).size, 5);

  assertAccepted(
    makeMixedBelt({ foundOn: distinctAtLast }),
    "five 64-character ids differing only at last position",
  );
  assertAccepted(
    makeMixedBelt({ foundOn: [...distinctAtLast].reverse() }),
    "reversed five 64-character ids differing only at last position",
  );

  const tooLong = `${prefix63}ab`;
  assert.equal(tooLong.length, 65);
  assertFoundOnRejected(
    makeMixedBelt({ foundOn: [distinctAtLast[0], tooLong] }),
    1,
    "pattern",
    "65-character id",
  );
});

test("discovery ids are stricter than skill names for the same strings", async (t) => {
  const nameOnly = [
    "A",
    "Skills.sh",
    "skills.SH",
    "skills_sh",
    "My_Skill.1-beta",
    `${"A".repeat(63)}Z`,
  ];
  const acceptedBoth = ["0.1", "a-0.1-b", "new-site.example"];
  const rejectedBoth = [
    "",
    ".source",
    "-source",
    "_source",
    "skills sh",
    "skills.sh\n",
    `${"a".repeat(65)}`,
  ];

  for (const candidate of nameOnly) {
    await t.test(
      `legal as skill.name only: ${JSON.stringify(candidate)}`,
      () => {
        const belt = makeMixedBelt({
          skillName: candidate,
          foundOn: ["skills.sh", candidate, "lobehub"],
        });
        assertFoundOnRejected(
          belt,
          1,
          "pattern",
          `found_on rejects ${JSON.stringify(candidate)} even while skill.name accepts it`,
        );

        // Removing the value from found_on leaves the exact same skill.name valid.
        const repaired = makeMixedBelt({
          skillName: candidate,
          foundOn: ["skills.sh", "lobehub"],
        });
        assertAccepted(
          repaired,
          `skill.name accepts ${JSON.stringify(candidate)}`,
        );
      },
    );
  }

  for (const candidate of acceptedBoth) {
    await t.test(`legal in both: ${JSON.stringify(candidate)}`, () => {
      assertAccepted(
        makeMixedBelt({ skillName: candidate, foundOn: [candidate] }),
        `both accept ${JSON.stringify(candidate)}`,
      );
    });
  }

  for (const candidate of rejectedBoth) {
    await t.test(`rejected in both: ${JSON.stringify(candidate)}`, () => {
      const belt = makeMixedBelt({
        skillName: candidate,
        foundOn: [candidate],
      });
      for (const mode of modes) {
        const validate = validators[mode];
        assert.equal(validate(belt), false);
        assert.ok(
          validate.errors?.some(
            (error) =>
              error.instancePath === "/items/0/name" &&
              (error.keyword === "pattern" ||
                error.keyword === "minLength" ||
                error.keyword === "maxLength") &&
              (error.keyword !== "pattern" ||
                error.params.pattern === namePattern),
          ),
          `${mode}: expected skill.name failure for ${JSON.stringify(candidate)}; got ${JSON.stringify(validate.errors)}`,
        );
        assert.ok(
          validate.errors?.some(
            (error) =>
              error.instancePath === "/items/0/found_on/0" &&
              error.keyword === "pattern" &&
              error.params.pattern === foundOnPattern,
          ),
          `${mode}: expected found_on failure for ${JSON.stringify(candidate)}; got ${JSON.stringify(validate.errors)}`,
        );
      }
    });
  }
});

test("invalid and duplicate discovery entries point to the intended array element", async (t) => {
  const sharedName = "Mixed_Label.1";

  for (const index of [0, 2, 4]) {
    await t.test(`invalid element at index ${index}`, () => {
      const foundOn = [
        "skills.sh",
        "skillsmp",
        "skillsdirectory",
        "lobehub",
        "agentskill.sh",
      ];
      foundOn[index] = sharedName;
      assertFoundOnRejected(
        makeMixedBelt({ skillName: sharedName, foundOn }),
        index,
        "pattern",
        `invalid discovery id at index ${index}`,
      );
    });
  }

  await t.test(
    "duplicate 64-character id points to the repeated element",
    () => {
      const id64 = `a${"0-b.".repeat(15)}123`;
      assert.equal(id64.length, 64);
      const foundOn = ["skills.sh", id64, "lobehub", id64];
      const belt = makeMixedBelt({ foundOn });
      const text = JSON.stringify(belt);

      for (const mode of modes) {
        const validate = validators[mode];
        assert.equal(validate(belt), false);
        assert.ok(
          validate.errors?.some(
            (error) =>
              error.keyword === "uniqueItems" &&
              error.instancePath === "/items/0/found_on" &&
              error.params.i === 1 &&
              error.params.j === 3,
          ),
          `${mode}: expected uniqueItems pointing to i=1, j=3; got ${JSON.stringify(validate.errors)}`,
        );

        const result = readBelt(text, mode);
        assert.equal(result.ok, false);
        assert.equal(result.problems.length, 1);
        assert.equal(result.problems[0].field, "items[0].found_on[3]");
      }
    },
  );
});
