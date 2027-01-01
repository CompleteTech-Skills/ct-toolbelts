import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const validCommit = "0123456789abcdef0123456789abcdef01234567";
const validPath = "skills/site-check";
const badPath = "../outside/skill";
const validFingerprint = `sha256:${"a".repeat(64)}`;
const badFingerprint = "sha256:bad";

const pathFix =
  "Use a relative skill folder with nonempty segments; use . for the repository root and do not use . or .. segments.";
const fingerprintFix =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";
const mixedDescription = "First line.\nKeep literal \\n here.\nThird line.";

function lineNumberFor(text, fragment, occurrence = 0) {
  const lines = text.split(/\r?\n/);
  const matches = lines
    .map((line, index) => (line.includes(fragment) ? index + 1 : -1))
    .filter((line) => line !== -1);
  assert.ok(
    matches.length > occurrence,
    `expected occurrence ${occurrence} of ${JSON.stringify(fragment)}`,
  );
  return matches[occurrence];
}

function lineText(text, line) {
  return text.split(/\r?\n/)[line - 1] ?? "";
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
}

function yamlDraft({
  descriptionLines,
  skillPath = badPath,
  fingerprint = badFingerprint,
}) {
  return [
    "format_version: 1",
    "name: escaped-line-breaks",
    'version: "1.0.0"',
    ...descriptionLines,
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    `    path: ${JSON.stringify(skillPath)}`,
    `    commit: ${JSON.stringify(validCommit)}`,
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example-org/site-tools@1.0.0",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${JSON.stringify(fingerprint)}`,
    "",
  ].join("\n");
}

function jsonDraft({
  description,
  skillPath = badPath,
  fingerprint = badFingerprint,
  license,
}) {
  const belt = {
    format_version: 1,
    name: "escaped-line-breaks",
    version: "1.0.0",
    description,
    ...(license ? { license } : {}),
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: skillPath,
        commit: validCommit,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.0.0",
        tools: [
          {
            name: "check_links",
            fingerprint,
          },
        ],
      },
    ],
  };
  return JSON.stringify(belt, null, 2);
}

test("paired literal and folded drafts report physical locations after single-line JSON escape repair", async (t) => {
  const pairs = [
    {
      label: "literal",
      multilineLines: [
        "description: |",
        "  First line.",
        "  Keep literal \\n here.",
        "  Third line.",
      ],
    },
    {
      label: "folded",
      multilineLines: [
        "description: >",
        "  First line.",
        "  Keep literal \\n here.",
        "  Third line.",
      ],
    },
  ];

  for (const pair of pairs) {
    for (const mode of ["local", "portable"]) {
      await t.test(`${pair.label} (${mode})`, () => {
        const initialText = yamlDraft({
          descriptionLines: pair.multilineLines,
        });
        const initial = readBelt(initialText, mode);
        assertNoPartialBelt(initial);
        assert.deepEqual(initial.problems, [
          {
            line: 4,
            field: "description",
            message: "Block scalars are not supported.",
            fix: "Use a quoted single-line string.",
          },
        ]);
        assert.match(lineText(initialText, 4), /^description: [|>]$/);

        const initialPathLine = lineNumberFor(initialText, badPath);
        const initialToolLine = lineNumberFor(initialText, badFingerprint);

        // Replace the unsupported multiline block with the documented single-line
        // JSON string containing both decoded newlines and a literal backslash-n.
        const singleLineDescription = `description: ${JSON.stringify(mixedDescription)}`;
        assert.equal(singleLineDescription.includes("\n"), false);

        const repairedDescText = yamlDraft({
          descriptionLines: [singleLineDescription],
        });
        const repairedDesc = readBelt(repairedDescText, mode);
        assertNoPartialBelt(repairedDesc);

        const pathLine = lineNumberFor(repairedDescText, badPath);
        const toolLine = lineNumberFor(repairedDescText, badFingerprint);
        assert.equal(pathLine, initialPathLine - 3);
        assert.equal(toolLine, initialToolLine - 3);

        assert.deepEqual(
          repairedDesc.problems.map(({ line, field, fix }) => ({
            line,
            field,
            fix,
          })),
          [
            { line: pathLine, field: "items[0].path", fix: pathFix },
            {
              line: toolLine,
              field: "items[1].tools[0].fingerprint",
              fix: fingerprintFix,
            },
          ],
        );
        assert.match(
          lineText(repairedDescText, pathLine),
          /path: "\.\.\/outside\/skill"/,
        );
        assert.match(
          lineText(repairedDescText, toolLine),
          /fingerprint: "sha256:bad"/,
        );

        // Fix the skill path first; only the nested tool diagnostic remains.
        const fixedPathText = yamlDraft({
          descriptionLines: [singleLineDescription],
          skillPath: validPath,
        });
        const fixedPath = readBelt(fixedPathText, mode);
        assertNoPartialBelt(fixedPath);
        const fixedToolLine = lineNumberFor(fixedPathText, badFingerprint);
        assert.deepEqual(
          fixedPath.problems.map(({ line, field, fix }) => ({
            line,
            field,
            fix,
          })),
          [
            {
              line: fixedToolLine,
              field: "items[1].tools[0].fingerprint",
              fix: fingerprintFix,
            },
          ],
        );
        assert.match(
          lineText(fixedPathText, fixedToolLine),
          /fingerprint: "sha256:bad"/,
        );

        // Fix the nested tool field; the corrected description survives parsing.
        const validText = yamlDraft({
          descriptionLines: [singleLineDescription],
          skillPath: validPath,
          fingerprint: validFingerprint,
        });
        const valid = readBelt(validText, mode);
        assert.equal(valid.ok, true);
        assert.equal(valid.belt.description, mixedDescription);
        assert.equal(valid.belt.description.includes("\n"), true);
        assert.equal(valid.belt.description.includes("\\n"), true);
        assert.equal(valid.belt.items[0].path, validPath);
        assert.equal(
          valid.belt.items[1].tools[0].fingerprint,
          validFingerprint,
        );
      });
    }
  }
});

test("paired JSON drafts preserve physical locations for decoded newline and literal backslash-n", async (t) => {
  const cases = [
    {
      label: "decoded-newline",
      description: "Build a small site.\nVerify the release.",
      rawNeedle: "Build a small site.\\nVerify the release.",
    },
    {
      label: "literal-backslash-n",
      description: "Build a small site.\\nVerify the release.",
      rawNeedle: "Build a small site.\\\\nVerify the release.",
    },
    {
      label: "mixed-newline-and-literal",
      description: mixedDescription,
      rawNeedle: "First line.\\nKeep literal \\\\n here.\\nThird line.",
    },
  ];

  for (const item of cases) {
    for (const mode of ["local", "portable"]) {
      await t.test(`${item.label} (${mode})`, () => {
        const text = jsonDraft({ description: item.description });
        const descriptionLine = lineNumberFor(text, '"description":');
        assert.ok(lineText(text, descriptionLine).includes(item.rawNeedle));

        const initial = readBelt(text, mode);
        assertNoPartialBelt(initial);

        const pathLine = lineNumberFor(text, badPath);
        const toolLine = lineNumberFor(text, badFingerprint);
        assert.deepEqual(
          initial.problems.map(({ line, field, fix }) => ({
            line,
            field,
            fix,
          })),
          [
            { line: pathLine, field: "items[0].path", fix: pathFix },
            {
              line: toolLine,
              field: "items[1].tools[0].fingerprint",
              fix: fingerprintFix,
            },
          ],
        );
        assert.ok(lineText(text, pathLine).includes(badPath));
        assert.ok(lineText(text, toolLine).includes(badFingerprint));

        // Fix skill path and insert a license line above items to shift lines down.
        const shiftedText = jsonDraft({
          description: item.description,
          skillPath: validPath,
          license: "CC-BY-4.0",
        });
        const shifted = readBelt(shiftedText, mode);
        assertNoPartialBelt(shifted);
        const shiftedToolLine = lineNumberFor(shiftedText, badFingerprint);
        assert.equal(shiftedToolLine, toolLine + 1);
        assert.deepEqual(
          shifted.problems.map(({ line, field, fix }) => ({
            line,
            field,
            fix,
          })),
          [
            {
              line: shiftedToolLine,
              field: "items[1].tools[0].fingerprint",
              fix: fingerprintFix,
            },
          ],
        );

        const validText = jsonDraft({
          description: item.description,
          skillPath: validPath,
          license: "CC-BY-4.0",
          fingerprint: validFingerprint,
        });
        const valid = readBelt(validText, mode);
        assert.equal(valid.ok, true);
        assert.equal(valid.belt.description, item.description);
      });
    }
  }
});

test("CRLF line endings preserve physical locations and escaped description decoding", async (t) => {
  const repairedYaml = yamlDraft({
    descriptionLines: [`description: ${JSON.stringify(mixedDescription)}`],
  }).replaceAll("\n", "\r\n");
  const repairedJson = jsonDraft({
    description: mixedDescription,
  }).replaceAll("\n", "\r\n");
  const validJson = jsonDraft({
    description: mixedDescription,
    skillPath: validPath,
    fingerprint: validFingerprint,
  }).replaceAll("\n", "\r\n");

  for (const mode of ["local", "portable"]) {
    await t.test(`yaml (${mode})`, () => {
      const result = readBelt(repairedYaml, mode);
      assertNoPartialBelt(result);
      assert.deepEqual(
        result.problems.map(({ line, field }) => ({ line, field })),
        [
          {
            line: lineNumberFor(repairedYaml, badPath),
            field: "items[0].path",
          },
          {
            line: lineNumberFor(repairedYaml, badFingerprint),
            field: "items[1].tools[0].fingerprint",
          },
        ],
      );
    });

    await t.test(`json (${mode})`, () => {
      const invalid = readBelt(repairedJson, mode);
      assertNoPartialBelt(invalid);
      assert.deepEqual(
        invalid.problems.map(({ line, field }) => ({ line, field })),
        [
          {
            line: lineNumberFor(repairedJson, badPath),
            field: "items[0].path",
          },
          {
            line: lineNumberFor(repairedJson, badFingerprint),
            field: "items[1].tools[0].fingerprint",
          },
        ],
      );

      const valid = readBelt(validJson, mode);
      assert.equal(valid.ok, true);
      assert.equal(valid.belt.description, mixedDescription);
    });
  }
});
