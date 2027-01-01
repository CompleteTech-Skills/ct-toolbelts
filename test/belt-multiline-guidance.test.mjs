import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const prefix = `format_version: 1
name: multiline-guidance
version: "1.0.0"
`;
const suffix = `items:
  - kind: skill
    name: site-review
    repo: github.com/example-org/skills
    path: skills/site-review
    commit: "0123456789abcdef0123456789abcdef01234567"
`;

test("reports literal and folded description blocks with a complete fix", async (t) => {
  const examples = [
    {
      label: "literal",
      text: `${prefix}description: |
  Build a small site.
  Verify the release.
${suffix}`,
    },
    {
      label: "folded",
      text: `${prefix}description: >
  Build a small site
  and verify the release.
${suffix}`,
    },
  ];

  for (const example of examples) {
    await t.test(example.label, () => {
      for (const mode of ["local", "portable"]) {
        const result = readBelt(example.text, mode);
        assert.equal(result.ok, false);
        assert.equal("belt" in result, false);
        assert.deepEqual(result.problems, [
          {
            line: 4,
            field: "description",
            message: "Block scalars are not supported.",
            fix: "Use a quoted single-line string.",
          },
        ]);
      }
    });
  }
});

test("reads a folded description rewritten as a single quoted line", async (t) => {
  const text = `${prefix}description: 'Build a small site and verify the release.'
${suffix}`;
  for (const mode of ["local", "portable"]) {
    await t.test(mode, () => {
      const result = readBelt(text, mode);
      assert.equal(result.ok, true);
      assert.equal(
        result.belt.description,
        "Build a small site and verify the release.",
      );
    });
  }
});

test("reads intended description line breaks from JSON escapes", async (t) => {
  const belt = {
    format_version: 1,
    name: "multiline-guidance",
    version: "1.0.0",
    description: "Build a small site.\nVerify the release.",
    items: [
      {
        kind: "skill",
        name: "site-review",
        repo: "github.com/example-org/skills",
        path: "skills/site-review",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    ],
  };
  const text = JSON.stringify(belt, null, 2);

  for (const mode of ["local", "portable"]) {
    await t.test(mode, () => {
      const result = readBelt(text, mode);
      assert.equal(result.ok, true);
      assert.equal(
        result.belt.description,
        "Build a small site.\nVerify the release.",
      );
    });
  }
});
