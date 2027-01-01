import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";

const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;
const VALID_FP_C = `sha256:${"c".repeat(64)}`;
const BAD_FP = "sha256:not-a-valid-digest";
const REPEATED_TOOL_NAME = "check_links";
const FINGERPRINT_FIX =
  /sha256: followed by exactly 64 lowercase hexadecimal characters/i;

function makeTool(name, fingerprint, tag = "") {
  return { name, fingerprint, tag };
}

function makeServer(server, pkg, tools) {
  return { kind: "tool", server, package: pkg, tools };
}

function buildBeltFixture({
  leadingComments = [],
  insertedSiblingsBeforeTarget = [],
  insertedServersBeforeTarget = [],
  repaired = false,
  lineEnding = "\n",
}) {
  const lines = [];
  const push = (text, meta = null) => {
    lines.push({ text, meta });
  };

  push("format_version: 1");
  push("name: diagnostic-repair-digits");
  push('version: "1.0.0"');
  push("items:");

  for (const comment of leadingComments) {
    push(`# ${comment}`);
  }

  const alphaServer = makeServer(
    "alpha-tools",
    "npm:@example-org/alpha-tools@1.0.0",
    [
      makeTool(REPEATED_TOOL_NAME, VALID_FP_A),
      makeTool("inspect_page", VALID_FP_A),
      makeTool("scan_assets", VALID_FP_B),
    ],
  );

  const targetToolsBefore = Array.from({ length: 9 }, (_, i) =>
    makeTool(`verify_step_${i}`, i % 2 === 0 ? VALID_FP_A : VALID_FP_B),
  );
  const targetTool = makeTool(
    REPEATED_TOOL_NAME,
    repaired ? VALID_FP_C : BAD_FP,
    "target",
  );
  const targetToolsAfter = [
    makeTool("audit_headers", VALID_FP_B),
    makeTool("summarize_report", VALID_FP_A),
  ];

  const targetServer = makeServer(
    "target-tools",
    "npm:@example-org/target-tools@2.1.0",
    [
      ...targetToolsBefore,
      ...insertedSiblingsBeforeTarget,
      targetTool,
      ...targetToolsAfter,
    ],
  );

  const omegaServer = makeServer(
    "omega-tools",
    "npm:@example-org/omega-tools@1.4.0",
    [
      makeTool(REPEATED_TOOL_NAME, VALID_FP_A),
      makeTool("publish_summary", VALID_FP_B),
    ],
  );

  const servers = [
    alphaServer,
    ...insertedServersBeforeTarget,
    targetServer,
    omegaServer,
  ];

  let targetMarker = null;
  const expectedBeltItems = [];

  for (let itemIndex = 0; itemIndex < servers.length; itemIndex++) {
    const server = servers[itemIndex];
    push("  - kind: tool");
    push(`    server: ${server.server}`);
    push(`    package: ${server.package}`);
    push("    tools:");

    const expectedTools = [];
    for (let toolIndex = 0; toolIndex < server.tools.length; toolIndex++) {
      const tool = server.tools[toolIndex];
      push(`      - name: ${tool.name}`);
      const isTarget = tool.tag === "target";
      push(
        `        fingerprint: ${tool.fingerprint}`,
        isTarget ? { isTarget: true } : null,
      );
      if (isTarget) {
        targetMarker = {
          field: `items[${itemIndex}].tools[${toolIndex}].fingerprint`,
          line: lines.length,
          rawLine: `        fingerprint: ${tool.fingerprint}`,
          itemIndex,
          toolIndex,
        };
      }
      expectedTools.push({ name: tool.name, fingerprint: tool.fingerprint });
    }

    expectedBeltItems.push({
      kind: "tool",
      server: server.server,
      package: server.package,
      tools: expectedTools,
    });
  }

  assert.ok(
    targetMarker,
    "fixture must contain the independently marked target",
  );

  const text = `${lines.map((entry) => entry.text).join(lineEnding)}${lineEnding}`;
  const expectedBelt = {
    format_version: 1,
    name: "diagnostic-repair-digits",
    version: "1.0.0",
    items: expectedBeltItems,
  };

  return { text, targetMarker, expectedBelt };
}

function assertSingleFingerprintFailure(fixture, label) {
  const result = readBelt(fixture.text, "portable");
  assert.equal(result.ok, false, `${label}: expected readBelt to fail`);
  assert.equal(
    Object.hasOwn(result, "belt"),
    false,
    `${label}: failed read must not return a partial belt`,
  );
  assert.equal(
    result.problems.length,
    1,
    `${label}: expected exactly one problem`,
  );

  const [problem] = result.problems;
  assert.equal(problem.field, fixture.targetMarker.field, `${label}: field`);
  assert.equal(problem.line, fixture.targetMarker.line, `${label}: line`);
  assert.match(problem.message, /does not match/i, `${label}: message`);
  assert.match(problem.fix, FINGERPRINT_FIX, `${label}: fix`);
  assert.equal(
    problem.fix.includes(BAD_FP),
    false,
    `${label}: fix must not echo the malformed fingerprint`,
  );

  const excerpt = formatBeltErrorExcerpt(fixture.text, result.problems);
  const expectedMarkerPrefix = `> ${String(fixture.targetMarker.line).padStart(4)} | ${fixture.targetMarker.rawLine}`;
  assert.ok(
    excerpt.includes(
      `- ${fixture.targetMarker.field} (line ${fixture.targetMarker.line}):`,
    ),
    `${label}: excerpt header must name the exact field and line`,
  );
  assert.ok(
    excerpt.includes(expectedMarkerPrefix),
    `${label}: excerpt must mark the exact source line (${expectedMarkerPrefix})`,
  );
  assert.ok(
    excerpt.includes(`  Fix: ${problem.fix}`),
    `${label}: excerpt must include the actionable fix`,
  );

  return result;
}

function runDigitBoundaryScenario(label, lineEnding) {
  test(`tracks a single malformed fingerprint across digit boundaries (${label})`, () => {
    // Include repeated tool names in comments so a naive text lookup fails.
    const baseComments = [
      `comment referencing ${REPEATED_TOOL_NAME} and fingerprint: ${BAD_FP}`,
      ...Array.from(
        { length: 60 },
        (_, i) => `header note ${i + 1}: keep ${REPEATED_TOOL_NAME} valid`,
      ),
    ];

    // Stage 0: 2-digit physical line (< 100), 1-digit tool index (tools[9]).
    const stage0 = buildBeltFixture({
      leadingComments: baseComments,
      lineEnding,
    });
    assert.ok(
      stage0.targetMarker.line < 100,
      `expected stage 0 line < 100, got ${stage0.targetMarker.line}`,
    );
    assert.equal(stage0.targetMarker.toolIndex, 9);
    const res0 = assertSingleFingerprintFailure(stage0, "stage 0 (baseline)");

    // Naive text lookup would select the comment or an earlier repeated tool name.
    const firstDisplayMatchLine =
      stage0.text
        .split(/\r\n|\n/)
        .findIndex((line) => line.includes(REPEATED_TOOL_NAME)) + 1;
    assert.notEqual(firstDisplayMatchLine, stage0.targetMarker.line);

    // Stage 1: comments-only edit crosses physical line 99 -> 100 while keeping tools[9].
    const stage1 = buildBeltFixture({
      leadingComments: [
        ...baseComments,
        ...Array.from({ length: 12 }, (_, i) => `added comment ${i + 1}`),
      ],
      lineEnding,
    });
    assert.ok(
      stage1.targetMarker.line >= 100,
      `expected stage 1 line >= 100, got ${stage1.targetMarker.line}`,
    );
    assert.equal(stage1.targetMarker.toolIndex, 9);
    const res1 = assertSingleFingerprintFailure(
      stage1,
      "stage 1 (comments cross line 100)",
    );

    const commentShift = trackBeltDiagnosticEdits(res0, res1);
    assert.equal(commentShift.moved.length, 1);
    assert.equal(commentShift.moved[0].field, stage1.targetMarker.field);
    assert.equal(commentShift.moved[0].previousLine, stage0.targetMarker.line);
    assert.equal(commentShift.moved[0].line, stage1.targetMarker.line);

    // Stage 2: insert a valid sibling tool before target so tool index crosses 9 -> 10,
    // and insert a valid sibling server before target so item index shifts 1 -> 2.
    const stage2 = buildBeltFixture({
      leadingComments: [
        ...baseComments,
        ...Array.from({ length: 12 }, (_, i) => `added comment ${i + 1}`),
      ],
      insertedServersBeforeTarget: [
        makeServer("middle-tools", "npm:@example-org/middle-tools@1.0.0", [
          makeTool(REPEATED_TOOL_NAME, VALID_FP_B),
        ]),
      ],
      insertedSiblingsBeforeTarget: [
        makeTool("inserted_valid_a", VALID_FP_A),
        makeTool("inserted_valid_b", VALID_FP_B),
      ],
      lineEnding,
    });
    assert.ok(stage2.targetMarker.line > stage1.targetMarker.line);
    assert.equal(stage2.targetMarker.itemIndex, 2);
    assert.equal(stage2.targetMarker.toolIndex, 11);
    const res2 = assertSingleFingerprintFailure(
      stage2,
      "stage 2 (siblings cross tool index 9 -> 11 and shift server)",
    );

    const indexShift = trackBeltDiagnosticEdits(res1, res2);
    assert.equal(indexShift.disappeared.length, 1);
    assert.equal(indexShift.disappeared[0].field, stage1.targetMarker.field);
    assert.equal(indexShift.added.length, 1);
    assert.equal(indexShift.added[0].field, stage2.targetMarker.field);

    // Stage 3: remove the inserted comments, server, and siblings so both
    // physical line (>= 100 -> < 100) and tool index (11 -> 9) cross back down.
    const stage3 = buildBeltFixture({
      leadingComments: baseComments,
      lineEnding,
    });
    assert.equal(stage3.targetMarker.line, stage0.targetMarker.line);
    assert.equal(stage3.targetMarker.itemIndex, 1);
    assert.equal(stage3.targetMarker.toolIndex, 9);
    assertSingleFingerprintFailure(
      stage3,
      "stage 3 (removals cross line and tool index back down)",
    );

    // Stage 4: repair only the intended occurrence and confirm every neighbor is intact.
    const stage4 = buildBeltFixture({
      leadingComments: baseComments,
      repaired: true,
      lineEnding,
    });
    const repairedResult = readBelt(stage4.text, "portable");
    assert.equal(repairedResult.ok, true);
    assert.deepEqual(repairedResult.belt, stage4.expectedBelt);
  });
}

runDigitBoundaryScenario("LF", "\n");
runDigitBoundaryScenario("CRLF", "\r\n");
