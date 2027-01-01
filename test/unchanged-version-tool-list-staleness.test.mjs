import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function toolItem({ server, url, name = "shared_tool" }) {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    `    url: ${url}`,
    "    tools:",
    `      - name: ${name}`,
    `        fingerprint: ${FINGERPRINT}`,
  ];
}

function beltYaml({ name, items, comment = "" }) {
  return [
    ...(comment === "" ? [] : [`# ${comment}`]),
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: Synthetic ${name} belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check tools",
    "category: testing-and-quality",
    "items:",
    ...items.flat(),
    "",
  ].join("\n");
}

function filesAt({ moved, address, comment }) {
  return [
    {
      name: "addressed.yaml",
      text: beltYaml({
        name: "addressed",
        items: [toolItem({ server: "address-server", url: address })],
      }),
    },
    {
      name: "commented.yaml",
      text: beltYaml({
        name: "commented",
        items: [
          toolItem({
            server: "comment-server",
            url: "https://comment.example.test/mcp",
          }),
        ],
        comment,
      }),
    },
    {
      name: "other-belt.yaml",
      text: beltYaml({
        name: "other-belt",
        items: [
          toolItem({
            server: "other-server",
            url: "https://other.example.test/mcp",
          }),
        ],
      }),
    },
    {
      name: "target.yaml",
      text: beltYaml({
        name: "target",
        items: [
          toolItem({
            server: moved ? "new-server" : "old-server",
            url: "https://move.example.test/mcp",
          }),
        ],
      }),
    },
  ];
}

function mustBuild(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("unchanged belt versions expose moved tools as stale parsed list members", () => {
  const moveOnlyPrevious = mustBuild(
    filesAt({
      moved: false,
      address: "https://address.example.test/mcp",
      comment: "unchanged source comment",
    }),
  );
  const moveOnlyNext = mustBuild(
    filesAt({
      moved: true,
      address: "https://address.example.test/mcp",
      comment: "unchanged source comment",
    }),
  );
  assert.equal(isListCurrent(moveOnlyPrevious.text, moveOnlyNext.text), false);

  const previous = mustBuild(
    filesAt({
      moved: false,
      address: "https://address-old.example.test/mcp",
      comment: "original source comment",
    }),
  );
  const nextFiles = filesAt({
    moved: true,
    address: "https://address-new.example.test/mcp",
    comment: "edited source comment",
  });
  const next = mustBuild(nextFiles);

  assert.equal(isListCurrent(previous.text, next.text), false);

  const review = reviewPublicListVersionReuse(previous.list, next.list);
  assert.deepEqual(
    review.reusedVersions.map(({ file, changedGroups }) => ({
      file,
      changedGroups,
    })),
    [
      { file: "belts/addressed.yaml", changedGroups: ["member_pins"] },
      { file: "belts/target.yaml", changedGroups: ["tool_definitions"] },
    ],
  );
  assert.deepEqual(
    review.sourceOnlyChanges.map(({ file, previousSha256, nextSha256 }) => ({
      file,
      previousSha256,
      nextSha256,
    })),
    [
      {
        file: "belts/commented.yaml",
        previousSha256: previous.list.belts.find(
          ({ file }) => file === "belts/commented.yaml",
        ).sha256,
        nextSha256: next.list.belts.find(
          ({ file }) => file === "belts/commented.yaml",
        ).sha256,
      },
    ],
  );
  assert.notEqual(
    review.sourceOnlyChanges[0].previousSha256,
    review.sourceOnlyChanges[0].nextSha256,
  );

  const drift = comparePublicListToolDrift(previous.list, next.list);
  assert.deepEqual(
    drift.tools.filter(({ belt }) => belt === "belts/target.yaml"),
    [
      {
        belt: "belts/target.yaml",
        server: "new-server",
        tool: "shared_tool",
        change: "added",
        newFingerprint: FINGERPRINT,
      },
      {
        belt: "belts/target.yaml",
        server: "old-server",
        tool: "shared_tool",
        change: "removed",
        oldFingerprint: FINGERPRINT,
      },
    ],
  );
  assert.deepEqual(drift.addresses, [
    {
      belt: "belts/addressed.yaml",
      server: "address-server",
      oldAddress: "url:https://address-old.example.test/mcp",
      newAddress: "url:https://address-new.example.test/mcp",
    },
  ]);

  const otherBeltTools = drift.tools.filter(
    ({ belt }) => belt === "belts/other-belt.yaml",
  );
  assert.deepEqual(otherBeltTools, []);
  assert.equal(
    previous.list.belts.find(({ file }) => file === "belts/other-belt.yaml")
      .belt.items[0].tools[0].name,
    "shared_tool",
  );

  const reversed = mustBuild([...nextFiles].reverse());
  assert.equal(reversed.text, next.text);
  assert.equal(isListCurrent(next.text, reversed.text), true);
  assert.deepEqual(reviewPublicListVersionReuse(next.list, reversed.list), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
  assert.deepEqual(comparePublicListToolDrift(next.list, reversed.list), {
    tools: [],
    addresses: [],
  });
});
