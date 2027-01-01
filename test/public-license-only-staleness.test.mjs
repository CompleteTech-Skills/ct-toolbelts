import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { comparePublicListLicenseDrift } from "../packages/core/src/public-list-license-drift.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(name, { comment = "" } = {}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect synthetic fixtures",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    comment,
    "",
  ].join("\n");
}

async function writeBelts(folder, declarations) {
  for (const [name, options] of declarations) {
    await writeFile(
      path.join(folder, `${name}.yaml`),
      belt(name, options),
      "utf8",
    );
  }
}

function withLicenses(built, licenses) {
  const list = structuredClone(built.list);
  for (const entry of list.belts) {
    if (Object.hasOwn(licenses, entry.belt.name)) {
      const license = licenses[entry.belt.name];
      if (license === undefined) delete entry.belt.license;
      else entry.belt.license = license;
    }
  }
  return { list, text: `${JSON.stringify(list, null, 2)}\n` };
}

async function build(folder, reverseInput = false) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(reverseInput ? [...files].reverse() : files);
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

test("license-only edits make the generated public list stale and report exact drift", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-license-only-staleness-"),
  );
  const root = await realpath(temporary);
  const folder = path.join(root, "belts");
  await mkdir(folder);
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeBelts(folder, [["alpha"], ["bravo"]]);
  const original = withLicenses(await build(folder), {
    alpha: "MIT",
    bravo: undefined,
  });
  assert.equal(isListCurrent(original.text, original.text), true);
  const reversedOriginal = withLicenses(await build(folder, true), {
    alpha: "MIT",
    bravo: undefined,
  });
  assert.equal(reversedOriginal.text, original.text);

  await t.test("adding an optional declaration is stale", async () => {
    await writeBelts(folder, [["alpha"], ["bravo"]]);
    const added = withLicenses(await build(folder), {
      alpha: "MIT",
      bravo: "Apache-2.0",
    });
    assert.equal(isListCurrent(original.text, added.text), false);
    assert.deepEqual(comparePublicListLicenseDrift(original.list, added.list), [
      {
        beltName: "bravo",
        change: "changed",
        previous: { version: "1.0.0" },
        current: { version: "1.0.0", license: "Apache-2.0" },
      },
    ]);
    assert.equal(
      withLicenses(await build(folder, true), {
        alpha: "MIT",
        bravo: "Apache-2.0",
      }).text,
      added.text,
    );
  });

  await t.test("removing an optional declaration is stale", async () => {
    await writeBelts(folder, [["alpha"], ["bravo"]]);
    const removed = withLicenses(await build(folder), {
      alpha: undefined,
      bravo: undefined,
    });
    assert.equal(isListCurrent(original.text, removed.text), false);
    assert.deepEqual(
      comparePublicListLicenseDrift(original.list, removed.list),
      [
        {
          beltName: "alpha",
          change: "changed",
          previous: { version: "1.0.0", license: "MIT" },
          current: { version: "1.0.0" },
        },
      ],
    );
    assert.equal(
      withLicenses(await build(folder, true), {
        alpha: undefined,
        bravo: undefined,
      }).text,
      removed.text,
    );
  });

  await t.test(
    "changing the declared value is stale without other belt edits",
    async () => {
      await writeBelts(folder, [["alpha"], ["bravo"]]);
      const changed = withLicenses(await build(folder), {
        alpha: "BSD-3-Clause",
        bravo: undefined,
      });
      assert.equal(isListCurrent(original.text, changed.text), false);
      assert.deepEqual(
        comparePublicListLicenseDrift(original.list, changed.list),
        [
          {
            beltName: "alpha",
            change: "changed",
            previous: { version: "1.0.0", license: "MIT" },
            current: { version: "1.0.0", license: "BSD-3-Clause" },
          },
        ],
      );
      assert.equal(
        withLicenses(await build(folder, true), {
          alpha: "BSD-3-Clause",
          bravo: undefined,
        }).text,
        changed.text,
      );
    },
  );

  await t.test(
    "moving a declaration between names is stale at equal count",
    async () => {
      await writeBelts(folder, [["alpha"], ["bravo"]]);
      const moved = withLicenses(await build(folder), {
        alpha: undefined,
        bravo: "MIT",
      });
      assert.equal(
        ["alpha", "bravo"].filter(
          (name) =>
            moved.list.belts.find((entry) => entry.belt.name === name)?.belt
              .license !== undefined,
        ).length,
        1,
      );
      assert.equal(isListCurrent(original.text, moved.text), false);
      assert.deepEqual(
        comparePublicListLicenseDrift(original.list, moved.list),
        [
          {
            beltName: "alpha",
            change: "changed",
            previous: { version: "1.0.0", license: "MIT" },
            current: { version: "1.0.0" },
          },
          {
            beltName: "bravo",
            change: "changed",
            previous: { version: "1.0.0" },
            current: { version: "1.0.0", license: "MIT" },
          },
        ],
      );
      assert.equal(
        withLicenses(await build(folder, true), {
          alpha: undefined,
          bravo: "MIT",
        }).text,
        moved.text,
      );
    },
  );

  await t.test(
    "formatting-only source edits leave parsed drift empty",
    async () => {
      await writeBelts(folder, [
        ["alpha", { comment: "# harmless note" }],
        ["bravo"],
      ]);
      const formatted = withLicenses(await build(folder), {
        alpha: "MIT",
        bravo: undefined,
      });
      assert.equal(isListCurrent(original.text, formatted.text), false);
      assert.deepEqual(
        comparePublicListLicenseDrift(original.list, formatted.list),
        [],
      );
      assert.equal(
        withLicenses(await build(folder, true), {
          alpha: "MIT",
          bravo: undefined,
        }).text,
        formatted.text,
      );
    },
  );
});
