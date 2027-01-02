import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { comparePublicListLicenseDrift } from "../packages/core/src/public-list-license-drift.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const PIN_A = {
  name: "alpha-skill",
  repo: "github.com/example-org/synthetic-skills",
  path: "skills/alpha-skill",
  commit: "0123456789abcdef0123456789abcdef01234567",
};

const PIN_B = {
  name: "bravo-skill",
  repo: "github.com/example-org/synthetic-skills",
  path: "skills/bravo-skill",
  commit: "89abcdef0123456789abcdef0123456789abcdef",
};

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, "\n");
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function beltYaml({
  name,
  version,
  license,
  pin,
  description = `Synthetic ${name} belt.`,
  task = `inspect ${name} fixtures`,
  category = "testing-and-quality",
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
  ];
  if (license !== undefined) {
    lines.push(`license: ${JSON.stringify(license)}`);
  }
  lines.push(
    "tasks:",
    `  - ${task}`,
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${pin.name}`,
    `    repo: ${pin.repo}`,
    `    path: ${pin.path}`,
    `    commit: ${pin.commit}`,
    "",
  );
  return lines.join(eol);
}

/**
 * Build a portable list snapshot from synthetic belt files without applying
 * the public submission license restriction, so arbitrary and omitted license
 * declarations can be compared against comparePublicListLicenseDrift.
 */
function buildPortableList(files) {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.name, b.name));
  const belts = sorted.map(({ name, text }) => {
    const normalized = normalizeLineEndings(text);
    const parsed = readBelt(normalized, "portable");
    assert.equal(
      parsed.ok,
      true,
      parsed.ok ? undefined : JSON.stringify(parsed.problems),
    );
    const sha256 = createHash("sha256")
      .update(normalized, "utf8")
      .digest("hex");
    return {
      file: `belts/${name}`,
      sha256,
      belt: parsed.belt,
    };
  });
  const list = { list_version: 1, belts };
  const text = `${JSON.stringify(list, null, 2)}\n`;
  return { list: deepFreeze(list), text };
}

function pinInventory(list) {
  const pins = [];
  for (const entry of list.belts) {
    for (const item of entry.belt.items) {
      if (item.kind === "skill") {
        pins.push(`${item.name}|${item.repo}|${item.path}|${item.commit}`);
      }
    }
  }
  return pins.sort(compareCodeUnits);
}

function licenseValues(list) {
  return list.belts
    .map((entry) => entry.belt.license)
    .filter((value) => value !== undefined)
    .sort(compareCodeUnits);
}

function licenseSet(list) {
  return [...new Set(licenseValues(list))].sort(compareCodeUnits);
}

function expectedLicenseDrift(previous, current) {
  const prevByName = new Map(
    previous.belts.map((entry) => [entry.belt.name, entry.belt]),
  );
  const currByName = new Map(
    current.belts.map((entry) => [entry.belt.name, entry.belt]),
  );
  const names = [...new Set([...prevByName.keys(), ...currByName.keys()])].sort(
    compareCodeUnits,
  );
  const decl = (belt) => ({
    version: belt.version,
    ...(belt.license !== undefined ? { license: belt.license } : {}),
  });

  const drift = [];
  for (const beltName of names) {
    const before = prevByName.get(beltName);
    const after = currByName.get(beltName);
    if (before === undefined && after !== undefined) {
      drift.push({ beltName, change: "added", current: decl(after) });
    } else if (before !== undefined && after === undefined) {
      drift.push({ beltName, change: "removed", previous: decl(before) });
    } else if (
      before !== undefined &&
      after !== undefined &&
      before.license !== after.license
    ) {
      drift.push({
        beltName,
        change: "changed",
        previous: decl(before),
        current: decl(after),
      });
    }
  }
  return drift;
}

function perNameEntries(list) {
  const out = {};
  for (const entry of list.belts) {
    out[entry.belt.name] = {
      version: entry.belt.version,
      ...(entry.belt.license !== undefined
        ? { license: entry.belt.license }
        : {}),
      pins: entry.belt.items.map((item) =>
        item.kind === "skill" ? item.commit : item.server,
      ),
    };
  }
  return out;
}

async function writeFixtureFolder(folder, files) {
  await mkdir(folder, { recursive: true });
  for (const { name, text } of files) {
    await writeFile(path.join(folder, name), text, "utf8");
  }
}

test("detects license edits after two belts exchange skill pins with constant inventories", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-license-drift-pin-exchange-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));

  const oldFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.0.0",
        license: "MIT",
        pin: PIN_A,
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.0.0",
        license: "Apache-2.0",
        pin: PIN_B,
      }),
    },
  ];

  // Intermediate: belts exchange skill pins while keeping their previous licenses.
  const intermediateFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.1.0",
        license: "MIT",
        pin: PIN_B,
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.1.0",
        license: "Apache-2.0",
        pin: PIN_A,
      }),
    },
  ];

  // Final: licenses follow the exchanged pins, so aggregate pins and licenses stay constant.
  const finalFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.1.0",
        license: "Apache-2.0",
        pin: PIN_B,
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.1.0",
        license: "MIT",
        pin: PIN_A,
      }),
    },
  ];

  const oldDir = path.join(root, "old");
  const midDir = path.join(root, "intermediate");
  const finalDir = path.join(root, "final");
  await writeFixtureFolder(oldDir, oldFiles);
  await writeFixtureFolder(midDir, [...intermediateFiles].reverse());
  await writeFixtureFolder(
    finalDir,
    [...finalFiles].reverse().map((file) => ({
      name: file.name,
      text: file.text.replaceAll("\n", "\r\n"),
    })),
  );

  const oldList = buildPortableList(await readBeltFolder(oldDir));
  const midList = buildPortableList(await readBeltFolder(midDir));
  const finalList = buildPortableList(await readBeltFolder(finalDir));

  // Input order permutations produce byte-identical lists at every stage.
  assert.equal(
    isListCurrent(
      oldList.text,
      buildPortableList([...oldFiles].reverse()).text,
    ),
    true,
  );
  assert.equal(
    isListCurrent(
      midList.text,
      buildPortableList([...intermediateFiles].reverse()).text,
    ),
    true,
  );
  assert.equal(
    isListCurrent(
      finalList.text,
      buildPortableList([...finalFiles].reverse()).text,
    ),
    true,
  );

  // Aggregate pin inventory and overall license set stay constant across all three stages.
  assert.deepEqual(pinInventory(midList.list), pinInventory(oldList.list));
  assert.deepEqual(pinInventory(finalList.list), pinInventory(oldList.list));
  assert.deepEqual(licenseSet(midList.list), ["Apache-2.0", "MIT"]);
  assert.deepEqual(licenseSet(finalList.list), licenseSet(oldList.list));
  assert.deepEqual(licenseValues(finalList.list), licenseValues(oldList.list));

  // Confirm per-name entries reflect the pin exchange and license swap.
  assert.deepEqual(perNameEntries(oldList.list), {
    alpha: { version: "1.0.0", license: "MIT", pins: [PIN_A.commit] },
    bravo: { version: "1.0.0", license: "Apache-2.0", pins: [PIN_B.commit] },
  });
  assert.deepEqual(perNameEntries(midList.list), {
    alpha: { version: "1.1.0", license: "MIT", pins: [PIN_B.commit] },
    bravo: { version: "1.1.0", license: "Apache-2.0", pins: [PIN_A.commit] },
  });
  assert.deepEqual(perNameEntries(finalList.list), {
    alpha: { version: "1.1.0", license: "Apache-2.0", pins: [PIN_B.commit] },
    bravo: { version: "1.1.0", license: "MIT", pins: [PIN_A.commit] },
  });

  // Old -> intermediate: stale list, zero license drift.
  assert.equal(isListCurrent(oldList.text, midList.text), false);
  assert.deepEqual(
    comparePublicListLicenseDrift(oldList.list, midList.list),
    [],
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(oldList.list, midList.list),
    expectedLicenseDrift(oldList.list, midList.list),
  );

  // Intermediate -> final: stale list, both names report exact swapped licenses.
  const midToFinal = comparePublicListLicenseDrift(
    midList.list,
    finalList.list,
  );
  assert.equal(isListCurrent(midList.text, finalList.text), false);
  assert.deepEqual(midToFinal, [
    {
      beltName: "alpha",
      change: "changed",
      previous: { version: "1.1.0", license: "MIT" },
      current: { version: "1.1.0", license: "Apache-2.0" },
    },
    {
      beltName: "bravo",
      change: "changed",
      previous: { version: "1.1.0", license: "Apache-2.0" },
      current: { version: "1.1.0", license: "MIT" },
    },
  ]);
  assert.deepEqual(
    midToFinal,
    expectedLicenseDrift(midList.list, finalList.list),
  );

  // Old -> final: stale list, exact per-name drift matches actual entries.
  const oldToFinal = comparePublicListLicenseDrift(
    oldList.list,
    finalList.list,
  );
  assert.equal(isListCurrent(oldList.text, finalList.text), false);
  assert.deepEqual(oldToFinal, [
    {
      beltName: "alpha",
      change: "changed",
      previous: { version: "1.0.0", license: "MIT" },
      current: { version: "1.1.0", license: "Apache-2.0" },
    },
    {
      beltName: "bravo",
      change: "changed",
      previous: { version: "1.0.0", license: "Apache-2.0" },
      current: { version: "1.1.0", license: "MIT" },
    },
  ]);
  assert.deepEqual(
    oldToFinal,
    expectedLicenseDrift(oldList.list, finalList.list),
  );

  await t.test(
    "controls: omitted optional license, restored value, and version-only edit",
    async () => {
      const omittedFiles = [
        {
          name: "alpha.yaml",
          text: beltYaml({
            name: "alpha",
            version: "1.0.0",
            pin: PIN_A,
          }),
        },
        oldFiles[1],
      ];
      const omittedList = buildPortableList(omittedFiles);
      const omittedDrift = comparePublicListLicenseDrift(
        oldList.list,
        omittedList.list,
      );
      assert.equal(isListCurrent(oldList.text, omittedList.text), false);
      assert.deepEqual(omittedDrift, [
        {
          beltName: "alpha",
          change: "changed",
          previous: { version: "1.0.0", license: "MIT" },
          current: { version: "1.0.0" },
        },
      ]);
      assert.deepEqual(
        omittedDrift,
        expectedLicenseDrift(oldList.list, omittedList.list),
      );

      // Restore the exact original value for alpha.
      const restoredList = buildPortableList([...oldFiles].reverse());
      const restoredFromOmitted = comparePublicListLicenseDrift(
        omittedList.list,
        restoredList.list,
      );
      assert.equal(isListCurrent(omittedList.text, restoredList.text), false);
      assert.deepEqual(restoredFromOmitted, [
        {
          beltName: "alpha",
          change: "changed",
          previous: { version: "1.0.0" },
          current: { version: "1.0.0", license: "MIT" },
        },
      ]);
      assert.deepEqual(
        restoredFromOmitted,
        expectedLicenseDrift(omittedList.list, restoredList.list),
      );
      assert.equal(isListCurrent(oldList.text, restoredList.text), true);
      assert.deepEqual(
        comparePublicListLicenseDrift(oldList.list, restoredList.list),
        [],
      );

      // Version-only edit: list is stale, license drift is empty.
      const versionOnlyFiles = [
        {
          name: "alpha.yaml",
          text: beltYaml({
            name: "alpha",
            version: "1.0.1",
            license: "MIT",
            pin: PIN_A,
          }),
        },
        oldFiles[1],
      ];
      const versionOnlyList = buildPortableList(versionOnlyFiles);
      assert.equal(isListCurrent(oldList.text, versionOnlyList.text), false);
      assert.deepEqual(
        comparePublicListLicenseDrift(oldList.list, versionOnlyList.list),
        [],
      );
      assert.deepEqual(
        comparePublicListLicenseDrift(oldList.list, versionOnlyList.list),
        expectedLicenseDrift(oldList.list, versionOnlyList.list),
      );
    },
  );
});

test("rebuilt public list remains single-download searchable after pin exchange", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-license-drift-searchable-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));

  const beforeFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.0.0",
        license: "CC-BY-4.0",
        pin: PIN_A,
        task: "check alpha site",
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.0.0",
        license: "CC-BY-4.0",
        pin: PIN_B,
        task: "check bravo site",
      }),
    },
  ];
  const afterFiles = [
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.1.0",
        license: "CC-BY-4.0",
        pin: PIN_A,
        task: "check bravo site",
      }),
    },
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.1.0",
        license: "CC-BY-4.0",
        pin: PIN_B,
        task: "check alpha site",
      }),
    },
  ];

  const dir = path.join(root, "belts");
  await writeFixtureFolder(dir, beforeFiles);
  const before = buildBeltList(await readBeltFolder(dir));
  assert.equal(before.ok, true);

  await writeFixtureFolder(dir, afterFiles);
  const afterFromDisk = buildBeltList(await readBeltFolder(dir));
  const afterReversed = buildBeltList([...afterFiles].reverse());
  assert.equal(afterFromDisk.ok, true);
  assert.equal(afterReversed.ok, true);
  assert.equal(isListCurrent(afterFromDisk.text, afterReversed.text), true);
  assert.equal(isListCurrent(before.text, afterFromDisk.text), false);
  assert.deepEqual(
    comparePublicListLicenseDrift(before.list, afterFromDisk.list),
    [],
  );

  // One parsed list yields both searchable public belts in stable order.
  const entries = parsePublicBeltList(afterFromDisk.text);
  assert.deepEqual(
    entries.map((entry) => ({
      name: entry.name,
      version: entry.version,
      kind: entry.kind.value,
      sources: entry.sources.value,
      category: entry.category?.value,
      tasks: entry.tasks?.value,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    })),
    [
      {
        name: "alpha",
        version: "1.1.0",
        kind: "belt",
        sources: ["public-belt-list"],
        category: "testing-and-quality",
        tasks: [{ verb: "check", object: "alpha site" }],
        private: false,
        mayBeSaved: true,
      },
      {
        name: "bravo",
        version: "1.1.0",
        kind: "belt",
        sources: ["public-belt-list"],
        category: "testing-and-quality",
        tasks: [{ verb: "check", object: "bravo site" }],
        private: false,
        mayBeSaved: true,
      },
    ],
  );
});
