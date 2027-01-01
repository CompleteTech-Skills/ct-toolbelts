import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  checkPublicBeltForSubmission,
  isPublicBeltFileName,
} from "../packages/core/src/public-belt-file.ts";

test("contribution guide pin examples pass portable public belt checks", async () => {
  const guide = await readFile(
    new URL("../CONTRIBUTING.md", import.meta.url),
    "utf8",
  );
  const examples = [...guide.matchAll(/```yaml\r?\n([\s\S]*?)```/g)];

  assert.equal(examples.length, 1);
  const text = examples[0][1];
  const fileName = "sample-belt.yaml";
  assert.equal(isPublicBeltFileName(fileName), true);

  const portable = readBelt(text, "portable");
  assert.equal(portable.ok, true);
  if (!portable.ok) return;

  assert.deepEqual(
    portable.belt.items
      .filter((item) => item.kind === "skill")
      .map((item) => ({ path: item.path, commit: item.commit })),
    [
      { path: ".", commit: "0123456789abcdef0123456789abcdef01234567" },
      {
        path: "skills/site-check",
        commit:
          "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      },
    ],
  );
  assert.deepEqual(
    portable.belt.items
      .filter((item) => item.kind === "skill")
      .map((item) => item.commit.length),
    [40, 64],
  );

  const publicResult = checkPublicBeltForSubmission(fileName, text);
  assert.equal(publicResult.ok, true);
});
