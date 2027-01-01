import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { withYamlQuotingExample } from "../packages/core/src/CONTRIBUTING.md.ts";
import { parseBeltSource, readBelt } from "../packages/core/src/belt-reader.ts";
import {
  checkPublicBelt,
  checkPublicBeltForSubmission,
} from "../packages/core/src/public-belt-file.ts";

const guide = withYamlQuotingExample(
  await readFile(new URL("../CONTRIBUTING.md", import.meta.url), "utf8"),
).replaceAll("\r\n", "\n");
const sample = guide.match(/^```yaml\n([\s\S]*?)\n```$/m)?.[1];
assert.ok(sample, "Missing the complete example belt in CONTRIBUTING.md");
const sampleLines = sample.split("\n");

// Each marked bullet gives the original YAML lines and then one replacement.
const edits = [
  ...guide.matchAll(/^- \*\*`([^`]+)` \(line (\d+)\)\*\* (.+)$/gm),
].map(([, field, line, text]) => {
  const lines = [...text.matchAll(/`([^`]+)`/g)].map(([, code]) => code);
  const after = lines.pop();
  return { field, line: Number(line), before: lines.join("\n"), after };
});

function exampleWith(side, ...changes) {
  const lines = [...sampleLines];
  for (const edit of changes) {
    const index = edit.line - 1;
    const indent = lines[index].match(/^ */)[0];
    lines[index] = indent + edit[side];
  }
  return lines.join("\n");
}

const [name, commit, description] = edits;

test("the correction fits the guide and points to the sample fields", () => {
  assert.ok(guide.split("\n").length < 130);
  assert.deepEqual(
    edits.map((edit) => edit.field),
    ["name", "items[0].commit", "description"],
  );
  assert.match(guide, /`belts\/true\.yaml`/);
  for (const edit of edits) {
    const key = edit.field.split(".").at(-1);
    assert.ok(
      sampleLines[edit.line - 1].trimStart().startsWith(key + ": "),
      edit.field,
    );
  }
});

test("the reader locates the boolean name and numeric commit and recommends quotes", () => {
  const text = exampleWith("before", name, commit);
  const { value } = parseBeltSource(text);
  assert.equal(value.name, true);
  assert.equal(typeof value.items[0].commit, "number");
  assert.match(commit.before, /^commit: 0[0-9]{39}$/);
  assert.deepEqual(readBelt(text, "portable"), {
    ok: false,
    problems: [name, commit].map(({ field, line }) => ({
      field,
      line,
      message: "Expected text; this scalar resolves as another YAML type.",
      fix: "Quote this value to keep it as text.",
    })),
  });
});

test("the reader reports the unsupported block at the description line", () => {
  const text = exampleWith("before", description);
  assert.match(description.before, /^description: >\n  \S.+\n  \S.+$/);
  assert.deepEqual(readBelt(text, "portable"), {
    ok: false,
    problems: [
      {
        field: description.field,
        line: description.line,
        message: "Block scalars are not supported.",
        fix: "Use a quoted single-line string.",
      },
    ],
  });
});

test("the quoted values survive portable and public belt checks", () => {
  const text = exampleWith("after", ...edits);
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  assert.equal(result.belt.name, "true");
  assert.equal(
    result.belt.items[0].commit,
    commit.before.slice("commit: ".length),
  );
  const folded = description.before
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .join(" ");
  assert.equal(description.after, `description: "${folded}"`);
  assert.equal(result.belt.description, folded);
  assert.equal(result.belt.license, "CC-BY-4.0");
  assert.equal(result.belt.category, "testing-and-quality");
  assert.deepEqual(checkPublicBelt("true.yaml", text), result);
  assert.deepEqual(checkPublicBeltForSubmission("true.yaml", text), result);
});
