import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const MAX_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;
const codePointLength = (text) => [...text].length;
const normalizeText = (text) =>
  text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

const multibyteDescription = "café 日本語 🧭 ".repeat(40).trimEnd();
const portableBelt = {
  format_version: 1,
  name: "byte-boundary-belt",
  version: "1.0.0",
  description: multibyteDescription,
  license: "CC-BY-4.0",
  tasks: ["check links", "review pages"],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "site-review",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-review",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        {
          name: "check_links",
          fingerprint: `sha256:${"a".repeat(64)}`,
        },
      ],
    },
  ],
};

const toBlockYaml = (belt) => {
  const lines = [
    `format_version: ${belt.format_version}`,
    `name: ${belt.name}`,
    `version: ${belt.version}`,
    `description: ${JSON.stringify(belt.description)}`,
    `license: ${belt.license}`,
    "tasks:",
    ...belt.tasks.map((task) => `  - ${task}`),
    `category: ${belt.category}`,
    "items:",
    `  - kind: ${belt.items[0].kind}`,
    `    name: ${belt.items[0].name}`,
    `    repo: ${belt.items[0].repo}`,
    `    path: ${belt.items[0].path}`,
    `    commit: "${belt.items[0].commit}"`,
    `  - kind: ${belt.items[1].kind}`,
    `    server: ${belt.items[1].server}`,
    ...(belt.items[1].package ? [`    package: ${belt.items[1].package}`] : []),
    "    tools:",
    `      - name: ${belt.items[1].tools[0].name}`,
    `        fingerprint: ${belt.items[1].tools[0].fingerprint}`,
  ];
  return `${lines.join("\n")}\n`;
};

function padJsonWithWhitespace(belt, targetBytes) {
  const base = `\uFEFF${JSON.stringify(belt, null, 2).replaceAll("\n", "\r\n")}\r\n`;
  let remaining = targetBytes - byteLength(base);
  assert.ok(remaining >= 20, "JSON fixture must fit below target size");
  const crlfCount = 16;
  const crlfPad = "\r\n".repeat(crlfCount);
  remaining -= byteLength(crlfPad);
  const padded = `${base}${crlfPad}${" ".repeat(remaining)}`;
  assert.equal(byteLength(padded), targetBytes);
  return padded;
}

function padYamlWithComments(baseYaml, targetBytes) {
  const base = `\uFEFF${baseYaml.replaceAll("\n", "\r\n")}`;
  let remaining = targetBytes - byteLength(base);
  assert.ok(remaining >= 64, "YAML fixture must fit below target size");
  const parts = [];
  const lineTemplate = "# pad\r\n";
  for (let i = 0; i < 8; i++) {
    parts.push(lineTemplate);
    remaining -= byteLength(lineTemplate);
  }
  const chunkBody = "c".repeat(120);
  const chunkLine = `# ${chunkBody}\r\n`;
  const chunkBytes = byteLength(chunkLine);
  while (remaining >= chunkBytes + 4) {
    parts.push(chunkLine);
    remaining -= chunkBytes;
  }
  assert.ok(remaining >= 4, "Remaining comment padding must fit '# \\r\\n'");
  parts.push(`# ${"p".repeat(remaining - 4)}\r\n`);
  const padded = `${base}${parts.join("")}`;
  assert.equal(byteLength(padded), targetBytes);
  return padded;
}

function assertOversizedResult(result) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.equal(result.problems.length, 1);
  const [problem] = result.problems;
  assert.equal(problem.line, 1);
  assert.equal(problem.field, "$");
  assert.match(problem.message, /maximum size/i);
  assert.match(problem.fix, /256 KiB/i);
}

function assertOrdinaryFieldLocations(mode) {
  const yamlLines = [
    "format_version: 1",
    "name: follow-up-belt",
    "version: 1.0",
    "items:",
    "  - kind: skill",
    "    name: site-review",
    "    repo: github.com/example-org/sample-skills",
    "    path: ../escape",
    `    commit: "${"b".repeat(40)}"`,
  ];
  const yamlResult = readBelt(yamlLines.join("\n"), mode);
  assert.equal(yamlResult.ok, false);
  assert.equal("belt" in yamlResult, false);
  assert.ok(
    yamlResult.problems.some((p) => p.field === "version" && p.line === 3),
    JSON.stringify(yamlResult.problems),
  );
  assert.ok(
    yamlResult.problems.some(
      (p) => p.field === "items[0].path" && p.line === 8,
    ),
    JSON.stringify(yamlResult.problems),
  );

  const jsonText = JSON.stringify(
    {
      ...portableBelt,
      items: [{ ...portableBelt.items[0], path: "../escape" }],
      trusted: true,
    },
    null,
    2,
  );
  const jsonLines = jsonText.split("\n");
  const pathLine = jsonLines.findIndex((line) => line.includes('"path"')) + 1;
  const trustedLine =
    jsonLines.findIndex((line) => line.includes('"trusted"')) + 1;
  const jsonResult = readBelt(jsonText, mode);
  assert.equal(jsonResult.ok, false);
  assert.equal("belt" in jsonResult, false);
  assert.ok(
    jsonResult.problems.some(
      (p) => p.field === "items[0].path" && p.line === pathLine,
    ),
    JSON.stringify(jsonResult.problems),
  );
  assert.ok(
    jsonResult.problems.some(
      (p) => p.field === "trusted" && p.line === trustedLine,
    ),
    JSON.stringify(jsonResult.problems),
  );
}

test("multibyte description stays within field character limit while exceeding 500 UTF-8 bytes", () => {
  assert.ok(codePointLength(multibyteDescription) <= 500);
  assert.ok(byteLength(multibyteDescription) > 500);
  assert.ok(byteLength(multibyteDescription) > multibyteDescription.length);

  const maxCodePointDescription = "🧭".repeat(500);
  assert.equal(codePointLength(maxCodePointDescription), 500);
  assert.equal(maxCodePointDescription.length, 1000);
  assert.equal(byteLength(maxCodePointDescription), 2000);

  for (const mode of ["local", "portable"]) {
    const accepted = readBelt(
      JSON.stringify({ ...portableBelt, description: maxCodePointDescription }),
      mode,
    );
    assert.equal(accepted.ok, true);
    assert.equal(accepted.belt.description, maxCodePointDescription);

    const rejected = readBelt(
      JSON.stringify({
        ...portableBelt,
        description: `${maxCodePointDescription}🧭`,
      }),
      mode,
    );
    assert.equal(rejected.ok, false);
    assert.equal("belt" in rejected, false);
    assert.ok(rejected.problems.some((p) => p.field === "description"));
  }
});

test("enforces exact 256 KiB byte boundary for JSON and block YAML with BOM and CRLF", () => {
  const exactJson = padJsonWithWhitespace(portableBelt, MAX_BYTES);
  const oversizedJson = `${exactJson} `;
  assert.equal(byteLength(oversizedJson), MAX_BYTES + 1);
  assert.ok(exactJson.startsWith("\uFEFF"));
  assert.ok(exactJson.includes("\r\n"));
  assert.ok(byteLength(normalizeText(oversizedJson)) < MAX_BYTES);

  const baseYaml = toBlockYaml(portableBelt);
  const exactYaml = padYamlWithComments(baseYaml, MAX_BYTES);
  const oversizedYaml = padYamlWithComments(baseYaml, MAX_BYTES + 1);
  assert.equal(byteLength(oversizedYaml), MAX_BYTES + 1);
  assert.ok(exactYaml.startsWith("\uFEFF"));
  assert.ok(exactYaml.includes("\r\n"));
  assert.ok(byteLength(normalizeText(oversizedYaml)) < MAX_BYTES);

  for (const mode of ["local", "portable"]) {
    const jsonAccepted = readBelt(exactJson, mode);
    assert.equal(jsonAccepted.ok, true, `${mode} exact JSON should pass`);
    assert.deepEqual(jsonAccepted.belt, portableBelt);
    assertOrdinaryFieldLocations(mode);

    const yamlAccepted = readBelt(exactYaml, mode);
    assert.equal(yamlAccepted.ok, true, `${mode} exact YAML should pass`);
    assert.deepEqual(yamlAccepted.belt, portableBelt);
    assert.deepEqual(yamlAccepted.belt, jsonAccepted.belt);
    assertOrdinaryFieldLocations(mode);

    assertOversizedResult(readBelt(oversizedJson, mode));
    assertOrdinaryFieldLocations(mode);

    assertOversizedResult(readBelt(oversizedYaml, mode));
    assertOrdinaryFieldLocations(mode);
  }
});

test("checks whole-file byte limit before mode-specific origin rules", () => {
  const localOnlyBelt = structuredClone(portableBelt);
  delete localOnlyBelt.items[1].package;

  const exactJson = padJsonWithWhitespace(localOnlyBelt, MAX_BYTES);
  const oversizedJson = `${exactJson} `;
  const baseYaml = toBlockYaml(localOnlyBelt);
  const exactYaml = padYamlWithComments(baseYaml, MAX_BYTES);
  const oversizedYaml = padYamlWithComments(baseYaml, MAX_BYTES + 1);

  for (const [label, exact, oversized] of [
    ["JSON", exactJson, oversizedJson],
    ["YAML", exactYaml, oversizedYaml],
  ]) {
    const localAccepted = readBelt(exact, "local");
    assert.equal(localAccepted.ok, true, `local exact ${label} should pass`);
    assert.deepEqual(localAccepted.belt, localOnlyBelt);

    const portableRejected = readBelt(exact, "portable");
    assert.equal(portableRejected.ok, false);
    assert.equal("belt" in portableRejected, false);
    assert.ok(
      portableRejected.problems.some((p) => /origin/i.test(p.message)),
      JSON.stringify(portableRejected.problems),
    );

    assertOversizedResult(readBelt(oversized, "local"));
    assertOversizedResult(readBelt(oversized, "portable"));
    assertOrdinaryFieldLocations("portable");
  }
});
