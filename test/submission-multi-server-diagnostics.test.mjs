import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { checkPublicBeltForSubmission } from "../packages/core/src/public-belt-file.ts";

const BELT_NAME = "multi-server-sample";
const FILE_NAME = `${BELT_NAME}.yaml`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FP_1 = `sha256:${"a".repeat(64)}`;
const VALID_FP_2 = `sha256:${"b".repeat(64)}`;
const VALID_FP_3 = `sha256:${"c".repeat(64)}`;
const VALID_FP_4 = `sha256:${"d".repeat(64)}`;
const VALID_FP_5 = `sha256:${"e".repeat(64)}`;
const VALID_FP_6 = `sha256:${"f".repeat(64)}`;
const BAD_FINGERPRINT = "sha256:short-not-hex";

function makeBelt({
  includeAlphaOrigin = true,
  bravoSecondFingerprint = VALID_FP_4,
} = {}) {
  const alphaServer = {
    kind: "tool",
    server: "alpha-tools",
    ...(includeAlphaOrigin
      ? { package: "npm:@example-org/alpha-tools@1.2.3" }
      : {}),
    tools: [
      { name: "fetch_page", fingerprint: VALID_FP_1 },
      { name: "check_links", fingerprint: VALID_FP_2 },
    ],
  };
  const bravoServer = {
    kind: "tool",
    server: "bravo-tools",
    url: "https://tools.example.org/bravo",
    tools: [
      { name: "fetch_page", fingerprint: VALID_FP_3 },
      { name: "check_links", fingerprint: bravoSecondFingerprint },
    ],
  };
  const gammaServer = {
    kind: "tool",
    server: "gamma-tools",
    package: "npm:@example-org/gamma-tools@2.0.0",
    tools: [
      { name: "fetch_page", fingerprint: VALID_FP_5 },
      { name: "check_links", fingerprint: VALID_FP_6 },
    ],
  };
  return {
    format_version: 1,
    name: BELT_NAME,
    version: "1.0.0",
    description: "Synthetic multi-server belt for diagnostic tests.",
    license: "CC-BY-4.0",
    tasks: ["check a sample website"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/site-check",
        commit: COMMIT,
      },
      alphaServer,
      bravoServer,
      gammaServer,
    ],
  };
}

function renderYaml(options) {
  const belt = makeBelt(options);
  const lines = [
    `format_version: ${belt.format_version}`,
    `name: ${belt.name}`,
    `version: ${belt.version}`,
    `description: ${belt.description}`,
    `license: ${belt.license}`,
    "tasks:",
    ...belt.tasks.map((task) => `  - ${task}`),
    `category: ${belt.category}`,
    "items:",
  ];
  let alphaItemLine = 0;
  let bravoSecondFingerprintLine = 0;
  for (const item of belt.items) {
    if (item.kind === "skill") {
      lines.push(
        "  - kind: skill",
        `    name: ${item.name}`,
        `    repo: ${item.repo}`,
        `    path: ${item.path}`,
        `    commit: ${item.commit}`,
      );
      continue;
    }
    const itemLine = lines.length + 1;
    if (item.server === "alpha-tools") alphaItemLine = itemLine;
    lines.push("  - kind: tool", `    server: ${item.server}`);
    if (item.package !== undefined) lines.push(`    package: ${item.package}`);
    if (item.url !== undefined) lines.push(`    url: ${item.url}`);
    lines.push("    tools:");
    for (const tool of item.tools) {
      lines.push(`      - name: ${tool.name}`);
      const fpLine = lines.length + 1;
      if (item.server === "bravo-tools" && tool.name === "check_links") {
        bravoSecondFingerprintLine = fpLine;
      }
      lines.push(`        fingerprint: ${tool.fingerprint}`);
    }
  }
  return {
    text: `${lines.join("\n")}\n`,
    alphaItemLine,
    bravoSecondFingerprintLine,
  };
}

function renderJson(options) {
  const text = `${JSON.stringify(makeBelt(options), null, 2)}\n`;
  const lines = text.split("\n");
  const alphaServerLine = lines.findIndex((line) =>
    line.includes('"server": "alpha-tools"'),
  );
  // In pretty-printed JSON, the item's opening "{" is two lines above "server".
  const alphaItemLine = alphaServerLine - 1;
  const bravoStart = lines.findIndex((line) =>
    line.includes('"server": "bravo-tools"'),
  );
  const bravoCheckLinks = lines.findIndex(
    (line, index) =>
      index > bravoStart && line.includes('"name": "check_links"'),
  );
  const bravoSecondFingerprintLine = bravoCheckLinks + 2;
  assert.ok(alphaItemLine > 0, "expected alpha item line in JSON");
  assert.ok(
    bravoSecondFingerprintLine > bravoStart,
    "expected bravo nested fingerprint line in JSON",
  );
  return { text, alphaItemLine, bravoSecondFingerprintLine };
}

const formats = [
  { label: "YAML", render: renderYaml },
  { label: "JSON", render: renderJson },
];

for (const { label, render } of formats) {
  test(`public submission checker pinpoints and clears multi-server diagnostics separately (${label})`, async (t) => {
    const expectedBelt = makeBelt();

    await t.test(
      "reports missing origin and malformed nested fingerprint together",
      () => {
        const rendered = render({
          includeAlphaOrigin: false,
          bravoSecondFingerprint: BAD_FINGERPRINT,
        });

        const publicResult = checkPublicBeltForSubmission(
          FILE_NAME,
          rendered.text,
        );
        assert.equal(publicResult.ok, false);
        assert.deepEqual(publicResult.problems, [
          {
            line: rendered.alphaItemLine,
            field: "items[1]",
            message: "Portable tool servers require an origin.",
            fix: "Add exactly one package or URL origin.",
          },
          {
            line: rendered.bravoSecondFingerprintLine,
            field: "items[2].tools[1].fingerprint",
            message: "Text does not match the belt format or its limits.",
            fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
          },
        ]);

        // Local mode accepts the addressless server and reports only the bad fingerprint.
        const localResult = readBelt(rendered.text, "local");
        assert.equal(localResult.ok, false);
        assert.deepEqual(localResult.problems, [
          {
            line: rendered.bravoSecondFingerprintLine,
            field: "items[2].tools[1].fingerprint",
            message: "Text does not match the belt format or its limits.",
            fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
          },
        ]);
      },
    );

    await t.test(
      "correcting only the fingerprint leaves only the public origin boundary",
      () => {
        const rendered = render({
          includeAlphaOrigin: false,
          bravoSecondFingerprint: VALID_FP_4,
        });

        const localResult = readBelt(rendered.text, "local");
        assert.equal(localResult.ok, true);
        assert.deepEqual(
          localResult.belt,
          makeBelt({ includeAlphaOrigin: false }),
        );

        const publicResult = checkPublicBeltForSubmission(
          FILE_NAME,
          rendered.text,
        );
        assert.equal(publicResult.ok, false);
        assert.deepEqual(publicResult.problems, [
          {
            line: rendered.alphaItemLine,
            field: "items[1]",
            message: "Portable tool servers require an origin.",
            fix: "Add exactly one package or URL origin.",
          },
        ]);
      },
    );

    await t.test(
      "correcting only the missing origin leaves only the nested fingerprint problem",
      () => {
        const rendered = render({
          includeAlphaOrigin: true,
          bravoSecondFingerprint: BAD_FINGERPRINT,
        });

        const expectedFingerprintProblem = [
          {
            line: rendered.bravoSecondFingerprintLine,
            field: "items[2].tools[1].fingerprint",
            message: "Text does not match the belt format or its limits.",
            fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
          },
        ];

        const publicResult = checkPublicBeltForSubmission(
          FILE_NAME,
          rendered.text,
        );
        assert.equal(publicResult.ok, false);
        assert.deepEqual(publicResult.problems, expectedFingerprintProblem);

        const localResult = readBelt(rendered.text, "local");
        assert.equal(localResult.ok, false);
        assert.deepEqual(localResult.problems, expectedFingerprintProblem);
      },
    );

    await t.test(
      "correcting both faults succeeds with identical belt data",
      () => {
        const rendered = render({
          includeAlphaOrigin: true,
          bravoSecondFingerprint: VALID_FP_4,
        });

        const publicResult = checkPublicBeltForSubmission(
          FILE_NAME,
          rendered.text,
        );
        assert.equal(publicResult.ok, true);
        assert.deepEqual(publicResult.belt, expectedBelt);

        const localResult = readBelt(rendered.text, "local");
        assert.equal(localResult.ok, true);
        assert.deepEqual(localResult.belt, expectedBelt);
      },
    );
  });
}

test("YAML and JSON produce matching diagnostics and final belt with CRLF line endings", () => {
  const brokenYaml = renderYaml({
    includeAlphaOrigin: false,
    bravoSecondFingerprint: BAD_FINGERPRINT,
  }).text.replaceAll("\n", "\r\n");
  const brokenJson = renderJson({
    includeAlphaOrigin: false,
    bravoSecondFingerprint: BAD_FINGERPRINT,
  }).text.replaceAll("\n", "\r\n");

  const yamlBrokenResult = checkPublicBeltForSubmission(FILE_NAME, brokenYaml);
  const jsonBrokenResult = checkPublicBeltForSubmission(FILE_NAME, brokenJson);
  assert.equal(yamlBrokenResult.ok, false);
  assert.equal(jsonBrokenResult.ok, false);

  const stripLines = (problems) =>
    problems.map(({ field, message, fix }) => ({ field, message, fix }));
  assert.deepEqual(
    stripLines(yamlBrokenResult.problems),
    stripLines(jsonBrokenResult.problems),
  );

  const validYaml = renderYaml().text.replaceAll("\n", "\r\n");
  const validJson = renderJson().text.replaceAll("\n", "\r\n");

  const yamlValidResult = checkPublicBeltForSubmission(FILE_NAME, validYaml);
  const jsonValidResult = checkPublicBeltForSubmission(FILE_NAME, validJson);
  assert.equal(yamlValidResult.ok, true);
  assert.equal(jsonValidResult.ok, true);
  assert.deepEqual(yamlValidResult.belt, jsonValidResult.belt);
});
