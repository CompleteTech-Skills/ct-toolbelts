import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../docs/threat-model.md", import.meta.url));
const model = await readFile(file, "utf8");
const expectedThreats = [
  "Harmful skill",
  "Skill changed after approval",
  "Override hiding a new finding",
  "Fake provider",
  "Fork commit shown under the original address",
  "Hostile belt file",
  "Hostile tool description",
  "Tool definition changed after approval",
  "Server changes behaviour behind the same definition",
  "Website calling the local picker",
  "Agent approving its own request",
  "Compromised account in a trusted organization",
  "Script escaping the sandbox",
  "Script sending data out through an approved tool",
  "One permission covering many tools",
  "Private data in a decision model request",
  "Description written to win the pick",
  "Scanner misses something",
  "Scanner sends data out",
  "Skill built to attack the scanner",
];

const rows = model
  .split("\n")
  .filter((line) => line.startsWith("|"))
  .filter((line) => !/^\|\s*[-| ]+\s*\|$/.test(line))
  .filter((line) => line.split("|")[1]?.trim() !== "Threat");

test("all twenty threats have five filled cells and matching issue links", () => {
  assert.equal(rows.length, 20);
  assert.deepEqual(
    rows.map(
      (row) =>
        row
          .split("|")
          .slice(1, -1)
          .map((cell) => cell.trim())[0],
    ),
    expectedThreats,
  );

  for (const row of rows) {
    const cells = row
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.equal(cells.length, 5, row);
    assert.ok(
      cells.every((cell) => cell.length > 0),
      row,
    );
    const links = [
      ...cells[4].matchAll(
        /\[#(\d+)\]\(https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts\/issues\/(\d+)\)/g,
      ),
    ];
    if (cells[0] === "Server changes behaviour behind the same definition") {
      assert.match(
        cells[4],
        /No owner issue is identified; maintainer assignment or written acceptance is needed/,
      );
    } else {
      assert.ok(links.length > 0, row);
    }
    for (const [, label, urlNumber] of links)
      assert.equal(label, urlNumber, row);
    assert.doesNotMatch(cells[4], /Accepted/i, row);
  }
});

test("local markdown links in the model resolve", async () => {
  const links = [...model.matchAll(/\]\(([^)]+\.md(?:#[^)]+)?)\)/g)];
  assert.ok(links.length > 0);
  for (const [, href] of links)
    await access(resolve(dirname(file), href.split("#")[0]));
});

test("scope and maintenance rule are stated", () => {
  assert.match(model, /planned safeguards, not test results/);
  assert.match(
    model,
    /No risk is accepted; only the maintainer can accept a risk in writing/,
  );
  assert.match(
    model,
    /## Keeping this current[\s\S]*new threat needs an owner issue, or the maintainer's written reason/,
  );
  assert.match(
    model,
    /unchanged-definition server behaviour risk above still needs that decision/,
  );
});

test("unchanged-definition server behaviour stays explicitly unresolved", () => {
  const row = rows.find((line) =>
    line.startsWith("| Server changes behaviour behind the same definition |"),
  );
  assert.ok(row);
  assert.doesNotMatch(row, /#163|#144/);
  assert.match(
    row,
    /No planned defence detects behaviour changes behind an unchanged definition/,
  );
  assert.match(
    model,
    /Before merge, the maintainer must identify an owner issue for this risk or record a written reason for accepting it/,
  );
  assert.match(
    row,
    /No owner issue is identified; maintainer assignment or written acceptance is needed/,
  );
});

test("changed definitions follow update approval rules", () => {
  const row = rows.find((line) =>
    line.startsWith("| Server changes behaviour behind the same definition |"),
  );
  assert.ok(row);
  assert.match(row, /apply update approval rules before the agent sees them/);
  assert.doesNotMatch(row, /require approval when the fingerprint changes/);
});

test("scanner defences cover selected scanners and the all-off case", () => {
  const scannerRows = [
    "Harmful skill",
    "Hostile tool description",
    "Tool definition changed after approval",
    "Skill built to attack the scanner",
  ];

  for (const threat of scannerRows) {
    const row = rows.find((line) => line.startsWith(`| ${threat} `));
    assert.ok(row, `missing row: ${threat}`);
    assert.match(row, /user-selected scanners|selected scanners/, threat);
    assert.match(row, /If all scanners are off/, threat);
    assert.match(row, /“not scanned”/, threat);
    assert.match(row, /approval for every new version/, threat);
  }
});
