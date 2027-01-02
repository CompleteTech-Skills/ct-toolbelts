import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_ADDRESS_GROUP_JUMP_ACTION,
  IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION,
  IMPORT_ADDRESS_GROUP_RETURN_ACTION,
  IMPORT_ADDRESS_GROUP_SELECT_ACTION,
  buildImportAddressNavigationGroups,
  importAddressGroupNavigationView,
  readImportAddressGroupNavigationAction,
} from "../packages/picker/src/import-address-group-navigation.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_D = `sha256:${"d".repeat(64)}`;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";

async function filePreviewFromChunks(text, chunkSize = 64) {
  const bytes = new TextEncoder().encode(text);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, offset + chunkSize));
  }
  return previewImport(
    { kind: "file", path: "/synthetic/import.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            for (const chunk of chunks) {
              yield chunk;
            }
          })(),
        };
      },
      async fetch() {
        throw new Error(
          "local synthetic file preview must not contact network",
        );
      },
    },
  );
}

function makeBeltYaml({
  name = "shared-tools-belt",
  version = "1.2.3",
  items,
}) {
  return `format_version: 1
name: ${name}
version: ${version}
items:
${items}
`;
}

function sharedAndAddresslessItems() {
  return `  - kind: skill
    name: check-guide
    repo: github.com/example/skills
    path: skills/check-guide
    commit: ${COMMIT_A}
  - kind: tool
    server: alpha-server
    package: npm:@example/shared@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_A}
  - kind: tool
    server: local-one
    tools:
      - name: inspect
        fingerprint: ${FP_B}
  - kind: tool
    server: beta-server
    package: npm:@example/shared@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_C}
  - kind: tool
    server: local-two
    tools:
      - name: inspect
        fingerprint: ${FP_D}`;
}

test("groups a shared package and separates two addressless servers with identical tool names", async () => {
  const preview = await filePreviewFromChunks(
    makeBeltYaml({ items: sharedAndAddresslessItems() }),
  );
  assert.equal(preview.status, "preview");

  const groups = buildImportAddressNavigationGroups(preview);
  assert.equal(groups.length, 3);
  assert.equal(new Set(groups.map((g) => g.id)).size, 3);

  assert.deepEqual(
    groups.map((g) => ({
      groupPosition: g.groupPosition,
      address: g.address,
      label: g.label,
      serverCount: g.serverCount,
      toolCount: g.toolCount,
      servers: g.servers.map((s) => ({
        name: s.name,
        tools: s.tools.map((t) => ({
          rowIndex: t.rowIndex,
          tool: t.tool,
          fingerprint: t.fingerprint,
        })),
      })),
    })),
    [
      {
        groupPosition: 1,
        address: "npm:@example/shared@1.0.0",
        label: "npm:@example/shared@1.0.0",
        serverCount: 2,
        toolCount: 2,
        servers: [
          {
            name: "alpha-server",
            tools: [{ rowIndex: 1, tool: "inspect", fingerprint: FP_A }],
          },
          {
            name: "beta-server",
            tools: [{ rowIndex: 3, tool: "inspect", fingerprint: FP_C }],
          },
        ],
      },
      {
        groupPosition: 2,
        address: null,
        label: "Address not provided (local-one)",
        serverCount: 1,
        toolCount: 1,
        servers: [
          {
            name: "local-one",
            tools: [{ rowIndex: 2, tool: "inspect", fingerprint: FP_B }],
          },
        ],
      },
      {
        groupPosition: 3,
        address: null,
        label: "Address not provided (local-two)",
        serverCount: 1,
        toolCount: 1,
        servers: [
          {
            name: "local-two",
            tools: [{ rowIndex: 4, tool: "inspect", fingerprint: FP_D }],
          },
        ],
      },
    ],
  );
});

test("selects a shared group, inspects servers and tools, jumps to original row, and returns to the same group", async () => {
  const preview = await filePreviewFromChunks(
    makeBeltYaml({ version: "2.4.1", items: sharedAndAddresslessItems() }),
  );
  assert.equal(preview.status, "preview");
  const before = JSON.stringify(preview);
  const binding = importPreviewBinding(preview);
  const groups = buildImportAddressNavigationGroups(preview);
  const sharedGroup = groups[0];

  // Initial overview view keeps full preview, version details, and ordinary controls.
  const overviewHtml = renderPage(importAddressGroupNavigationView(preview));
  assert.match(overviewHtml, /Tool address groups/);
  assert.match(overviewHtml, /Group 1 of 3/);
  assert.match(overviewHtml, /npm:@example\/shared@1\.0\.0/);
  assert.match(overviewHtml, /Address not provided \(local-one\)/);
  assert.match(overviewHtml, /Address not provided \(local-two\)/);
  assert.match(overviewHtml, /2\.4\.1/);
  assert.match(overviewHtml, /Preview items \(5\)/);
  assert.match(overviewHtml, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(overviewHtml, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));

  // Select shared address group.
  const selectedGroup = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_SELECT_ACTION],
      previewId: [binding],
      groupId: [sharedGroup.id],
    },
    preview,
  );
  assert.equal(selectedGroup.status, "group-selected");
  assert.equal(selectedGroup.group.id, sharedGroup.id);
  assert.match(
    selectedGroup.view.announcement ?? "",
    /Address group 1 of 3: npm:@example\/shared@1\.0\.0 in shared-tools-belt version 2\.4\.1 \(2 servers, 2 tools\)\./,
  );
  const groupHtml = renderPage(selectedGroup.view);
  assert.match(groupHtml, /Server: alpha-server \(1 tool\)/);
  assert.match(groupHtml, /Server: beta-server \(1 tool\)/);
  assert.match(groupHtml, /Row 2 of 5:/);
  assert.match(groupHtml, /Row 4 of 5:/);
  assert.match(groupHtml, new RegExp(FP_A));
  assert.match(groupHtml, new RegExp(FP_C));
  assert.match(groupHtml, /id="address-group-select-1" aria-current="true"/);

  // Jump to beta-server's "inspect" row (rowIndex 3 -> Preview row 4 of 5).
  const jumped = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
      previewId: [binding],
      groupId: [sharedGroup.id],
      rowIndex: ["3"],
    },
    preview,
  );
  assert.equal(jumped.status, "row-selected");
  assert.equal(jumped.rowIndex, 3);
  assert.equal(jumped.rowPosition, 4);
  assert.equal(jumped.row, preview.rows[3]);
  assert.equal(jumped.group.id, sharedGroup.id);
  assert.match(
    jumped.view.announcement ?? "",
    /Preview row 4 of 5: tool inspect on server beta-server from group 1 of 3 \(npm:@example\/shared@1\.0\.0\) in shared-tools-belt version 2\.4\.1\./,
  );

  const jumpedHtml = renderPage(jumped.view);
  assert.match(
    jumpedHtml,
    /id="selected-address-row" tabindex="-1">Preview row 4 of 5: inspect on beta-server/,
  );
  assert.match(
    jumpedHtml,
    /<tr id="preview-row-4" tabindex="-1" aria-current="true">/,
  );
  assert.match(jumpedHtml, new RegExp(FP_C));
  assert.match(jumpedHtml, /shared-tools-belt version 2\.4\.1/);
  assert.match(jumpedHtml, /Return to address group 1:/);
  assert.match(jumpedHtml, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(jumpedHtml, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));

  // Return to the same group.
  const returned = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_RETURN_ACTION],
      previewId: [binding],
      groupId: [sharedGroup.id],
    },
    preview,
    { selectedGroupId: sharedGroup.id, selectedRowIndex: 3 },
  );
  assert.equal(returned.status, "group-selected");
  assert.equal(returned.group.id, sharedGroup.id);
  const returnedHtml = renderPage(returned.view);
  assert.match(
    returnedHtml,
    /Returned to address group 1 of 3: npm:@example\/shared@1\.0\.0\./,
  );
  assert.match(returnedHtml, /id="selected-address-group"/);
  assert.doesNotMatch(returnedHtml, /id="selected-address-row"/);

  // Return to overview.
  const overview = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION],
      previewId: [binding],
    },
    preview,
    { selectedGroupId: sharedGroup.id },
  );
  assert.equal(overview.status, "overview");
  const returnedOverviewHtml = renderPage(overview.view);
  assert.match(
    returnedOverviewHtml,
    /Returned to address groups for shared-tools-belt version 2\.4\.1\./,
  );
  assert.doesNotMatch(returnedOverviewHtml, /id="selected-address-group"/);
  assert.equal(JSON.stringify(preview), before);
});

test("uses importPreviewBinding to block stale jumps after a replacement preview reorders rows", async () => {
  const original = await filePreviewFromChunks(
    makeBeltYaml({
      version: "1.0.0",
      items: sharedAndAddresslessItems(),
    }),
  );
  const reordered = await filePreviewFromChunks(
    makeBeltYaml({
      version: "1.1.0",
      items: `  - kind: tool
    server: local-two
    tools:
      - name: inspect
        fingerprint: ${FP_D}
  - kind: tool
    server: beta-server
    package: npm:@example/shared@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_C}
  - kind: skill
    name: check-guide
    repo: github.com/example/skills
    path: skills/check-guide
    commit: ${COMMIT_A}
  - kind: tool
    server: alpha-server
    package: npm:@example/shared@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_A}
  - kind: tool
    server: local-one
    tools:
      - name: inspect
        fingerprint: ${FP_B}`,
    }),
  );
  assert.equal(original.status, "preview");
  assert.equal(reordered.status, "preview");

  const originalBinding = importPreviewBinding(original);
  const reorderedBinding = importPreviewBinding(reordered);
  assert.notEqual(originalBinding, reorderedBinding);

  const originalGroups = buildImportAddressNavigationGroups(original);
  const reorderedGroups = buildImportAddressNavigationGroups(reordered);
  assert.notEqual(originalGroups[0].id, reorderedGroups[0].id);

  // Confirm row 1 in reordered preview is beta-server (not alpha-server from original).
  assert.equal(reordered.rows[1].server, "beta-server");
  assert.equal(original.rows[1].server, "alpha-server");

  // Stale jump from original preview is refused against reordered preview.
  const staleJump = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
      previewId: [originalBinding],
      groupId: [originalGroups[0].id],
      rowIndex: ["1"],
    },
    reordered,
  );
  assert.equal(staleJump.status, "refreshed");
  assert.equal(staleJump.reason, "invalid-preview-binding");
  const staleHtml = renderPage(staleJump.view);
  assert.match(staleHtml, /1\.1\.0/);
  assert.doesNotMatch(staleHtml, /id="selected-address-row"/);

  // Stale select, return, and overview actions are also refused.
  for (const action of [
    IMPORT_ADDRESS_GROUP_SELECT_ACTION,
    IMPORT_ADDRESS_GROUP_RETURN_ACTION,
    IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION,
  ]) {
    const refused = readImportAddressGroupNavigationAction(
      {
        action: [action],
        previewId: [originalBinding],
        groupId: [originalGroups[0].id],
      },
      reordered,
    );
    assert.equal(refused.status, "refreshed");
    assert.equal(refused.reason, "invalid-preview-binding");
  }

  // New binding with stale groupId is refused.
  const staleGroup = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_SELECT_ACTION],
      previewId: [reorderedBinding],
      groupId: [originalGroups[0].id],
    },
    reordered,
  );
  assert.equal(staleGroup.status, "refreshed");
  assert.equal(staleGroup.reason, "invalid-group");

  // New binding with a valid rowIndex belonging to a DIFFERENT group is refused.
  const crossGroupJump = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
      previewId: [reorderedBinding],
      groupId: [reorderedGroups[0].id], // local-two (rowIndex 0)
      rowIndex: ["1"], // beta-server (belongs to shared group)
    },
    reordered,
  );
  assert.equal(crossGroupJump.status, "refreshed");
  assert.equal(crossGroupJump.reason, "invalid-row");

  // Ordinary continue check rejects stale binding and allows fresh binding.
  const staleContinue = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [originalBinding],
    },
    reordered,
  );
  assert.equal(staleContinue.status, "refreshed");
  assert.equal(staleContinue.reason, "invalid-preview-binding");

  const validContinue = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [reorderedBinding],
    },
    reordered,
  );
  assert.equal(validContinue.status, "continue");
  assert.equal(validContinue.previewId, reorderedBinding);
  assert.equal(validContinue.preview, reordered);

  // Ordinary cancel still cancels cleanly.
  const cancelled = readImportAddressGroupNavigationAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    reordered,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(renderPage(cancelled.view), /Import cancelled/);
});

test("omits address groups for skills-only files and rejects invalid inputs and non-previews", async () => {
  const skillsOnly = await filePreviewFromChunks(
    makeBeltYaml({
      name: "skills-only",
      version: "0.9.0",
      items: `  - kind: skill
    name: solo-skill
    repo: github.com/example/skills
    path: skills/solo
    commit: ${COMMIT_A}`,
    }),
  );
  assert.equal(skillsOnly.status, "preview");
  assert.deepEqual(buildImportAddressNavigationGroups(skillsOnly), []);

  const html = renderPage(importAddressGroupNavigationView(skillsOnly));
  assert.doesNotMatch(html, /Tool address groups/);
  assert.match(html, /0\.9\.0/);
  assert.match(html, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(html, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));

  const preview = await filePreviewFromChunks(
    makeBeltYaml({ items: sharedAndAddresslessItems() }),
  );
  assert.equal(preview.status, "preview");
  const binding = importPreviewBinding(preview);
  const group = buildImportAddressNavigationGroups(preview)[0];

  assert.equal(
    readImportAddressGroupNavigationAction(null, preview).reason,
    "invalid-action",
  );
  assert.equal(
    readImportAddressGroupNavigationAction(
      { action: ["unknown"], previewId: [binding] },
      preview,
    ).reason,
    "invalid-action",
  );
  assert.equal(
    readImportAddressGroupNavigationAction(
      {
        action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
        previewId: [binding, binding],
        groupId: [group.id],
        rowIndex: ["1"],
      },
      preview,
    ).reason,
    "invalid-preview-binding",
  );
  assert.equal(
    readImportAddressGroupNavigationAction(
      {
        action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
        previewId: [binding],
        groupId: [group.id],
        rowIndex: ["1", "3"],
      },
      preview,
    ).reason,
    "invalid-row",
  );
  assert.equal(
    readImportAddressGroupNavigationAction(
      {
        action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
        previewId: [binding],
        groupId: [group.id],
        rowIndex: ["-1"],
      },
      preview,
    ).reason,
    "invalid-row",
  );
  assert.equal(
    readImportAddressGroupNavigationAction(
      {
        action: [IMPORT_ADDRESS_GROUP_JUMP_ACTION],
        previewId: [binding],
        groupId: [group.id],
        rowIndex: ["1.5"],
      },
      preview,
    ).reason,
    "invalid-row",
  );

  const failed = {
    status: "failed",
    reason: "unreachable",
    message: "Offline.",
  };
  const failedResult = readImportAddressGroupNavigationAction(
    {
      action: [IMPORT_ADDRESS_GROUP_SELECT_ACTION],
      previewId: [binding],
      groupId: [group.id],
    },
    failed,
  );
  assert.equal(failedResult.status, "refreshed");
  assert.equal(failedResult.reason, "not-previewable");
  assert.match(renderPage(failedResult.view), /Offline\./);
});
