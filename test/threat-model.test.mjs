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

test("all twenty threats have five filled cells and disclose the one unowned risk", () => {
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
    const owner = cells[4];
    if (cells[0] === "Server changes behaviour behind the same definition") {
      assert.equal(
        owner,
        "No owner issue or written maintainer acceptance is recorded; maintainer decision needed before merge.",
      );
      continue;
    }
    for (const link of owner.split(", ")) {
      assert.match(
        link,
        /^\[#(\d+)\]\(https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts\/issues\/\1\)$/,
        row,
      );
    }
  }
});

test("local markdown links in the model resolve", async () => {
  const links = [...model.matchAll(/\]\(([^)]+\.md(?:#[^)]+)?)\)/g)];
  assert.ok(links.length > 0);
  for (const [, href] of links)
    await access(resolve(dirname(file), href.split("#")[0]));
});

test("scope and maintenance rule are stated", () => {
  const introduction = model.split("\n|")[0];
  assert.match(introduction, /planned safeguards, not test results/);
  assert.match(
    introduction,
    /Only the maintainer can accept a risk, in writing/,
  );
  assert.match(
    introduction,
    /Nineteen threats have linked owner issues; the remaining risk has no owner issue or written maintainer acceptance and remains unresolved/,
  );
  assert.match(
    model,
    /## Keeping this current[\s\S]*new threat needs an owner issue, or the maintainer's written reason/,
  );
  assert.match(
    model,
    /Report acceptance only after the maintainer records the reason in \[decisions\.md\]\(decisions\.md\) and that text has been reviewed/,
  );
  assert.match(
    model,
    /The risk that a server changes its behaviour behind an unchanged definition is unresolved/,
  );
});

test("unchanged-definition server behaviour is disclosed as unresolved", async () => {
  const row = rows.find((line) =>
    line.startsWith("| Server changes behaviour behind the same definition |"),
  );
  assert.ok(row);
  assert.match(
    row,
    /No planned defence detects behaviour changes behind an unchanged definition/,
  );
  assert.match(
    row,
    /A matching fingerprint cannot reveal changed server behaviour/,
  );
  assert.match(
    row,
    /No owner issue or written maintainer acceptance is recorded; maintainer decision needed before merge/,
  );
  const decisions = await readFile(
    resolve(dirname(file), "decisions.md"),
    "utf8",
  );
  const section = decisions.split("## Tools in a Belt")[1].split("\n## ")[0];
  assert.match(section, /\*\*Unresolved risk:\*/);
  assert.match(section, /no owner issue or recorded maintainer acceptance/);
  assert.match(section, /remains open for a maintainer decision before merge/);
  assert.doesNotMatch(
    section,
    /Accepted risk|The approval setting is the only limit/,
  );
});

test("only the unresolved risk has no owner issue or acceptance", () => {
  const unowned = rows.filter((row) => {
    const owner = row.split("|").slice(1, -1)[4].trim();
    return !owner
      .split(", ")
      .every((link) =>
        /^\[#(\d+)\]\(https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts\/issues\/\1\)$/.test(
          link,
        ),
      );
  });

  assert.equal(unowned.length, 1);
  assert.match(
    unowned[0],
    /Server changes behaviour behind the same definition/,
  );
  assert.match(
    unowned[0],
    /No owner issue or written maintainer acceptance is recorded; maintainer decision needed before merge/,
  );
});

test("changed definitions follow update approval rules", () => {
  const row = rows.find((line) =>
    /^\| Tool definition changed after approval\s+\|/.test(line),
  );
  assert.ok(row);
  assert.match(row, /apply update approval rules before the agent sees them/);
  assert.doesNotMatch(row, /require approval when the fingerprint changes/);
});

test("scanner defences cover selected scanners and the all-off case", () => {
  const scannerRows = ["Harmful skill", "Skill built to attack the scanner"];

  for (const threat of scannerRows) {
    const row = rows.find((line) => line.startsWith(`| ${threat} `));
    assert.ok(row, `missing row: ${threat}`);
    assert.match(row, /user-selected scanners|selected scanners/, threat);
    assert.match(row, /If all scanners are off/, threat);
    assert.match(row, /“not scanned”/, threat);
    assert.match(row, /approval for every new version/, threat);
  }
});

test("tools count as not scanned, whichever scanners are on", async () => {
  const design = (
    await readFile(
      new URL("../docs/defensive-design.md", import.meta.url),
      "utf8",
    )
  ).split("\n");
  for (const [lines, name] of [
    [rows, "Hostile tool description"],
    [rows, "Tool definition changed after approval"],
    [design, "Belt input and tool definitions"],
    [design, "Tool descriptions"],
  ]) {
    const row = lines.find((line) => line.startsWith(`| ${name} `));
    assert.ok(row, `missing row: ${name}`);
    assert.match(row, /No connected scanner reads tool definitions yet/, name);
    assert.match(row, /mark every tool “not scanned”/, name);
    assert.match(row, /every exact version, whichever scanners are on/, name);
  }
});
