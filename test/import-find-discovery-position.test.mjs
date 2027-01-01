import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION,
  IMPORT_REVIEW_ITEM_FIND_PREV_ACTION,
  IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION,
  readImportReviewItemFindAction,
  searchImportReviewItems,
} from "../packages/picker/src/import-review-item-find.ts";
import { buildImportSourceLocations } from "../packages/picker/src/import-review-source-locations.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

async function localPreview(text) {
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: "/synthetic/import.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("local preview must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview", JSON.stringify(result));
  return result;
}

function fixture(precedingToolCount) {
  const precedingTools = Array.from({ length: precedingToolCount }, (_, i) => {
    const name = i === 0 ? "needle" : `helper-${i}`;
    return `      - name: ${name}\n        fingerprint: ${fingerprint(String.fromCharCode(97 + i))}`;
  }).join("\n");

  return `format_version: 1
name: discovery-position-${precedingToolCount}
version: 1.0.0
items:
  - kind: tool
    server: expanded-server
    package: npm:@example/expanded@1.0.0
    tools:
${precedingTools}
  - kind: skill
    name: needle
    repo: github.com/alpha-org/skills
    path: folders/first-needle
    commit: ${COMMIT_A}
    found_on: [skills.sh, skillsmp, agentskill.sh]
  - kind: tool
    server: middle-server
    package: npm:@example/middle@1.0.0
    tools:
      - name: middle-tool
        fingerprint: ${fingerprint("f")}
  - kind: skill
    name: needle
    repo: github.com/beta-org/skills
    path: folders/second-needle
    commit: ${COMMIT_B}
`;
}

function runAction(action, state, preview) {
  return readImportReviewItemFindAction(
    {
      action: [action],
      previewId: [importPreviewBinding(preview)],
    },
    state,
    preview,
  );
}

for (const precedingToolCount of [1, 3]) {
  test(`find navigation keeps discovery locations aligned after ${precedingToolCount} preceding tool rows`, async () => {
    const preview = await localPreview(fixture(precedingToolCount));
    const summary = buildImportSourceLocations(preview);
    assert.ok(summary);
    assert.equal(summary.approval, "none");
    assert.equal(summary.totalRows, precedingToolCount + 3);
    assert.deepEqual(
      summary.skills.map((skill) => ({
        itemIndex: skill.itemIndex,
        rowIndex: skill.rowIndex,
        rowPosition: skill.rowPosition,
        rowRef: skill.rowRef,
        path: skill.path,
        commit: skill.commit,
        foundOn: skill.foundOn,
        foundOnLabel: skill.foundOnLabel,
      })),
      [
        {
          itemIndex: 1,
          rowIndex: precedingToolCount,
          rowPosition: precedingToolCount + 1,
          rowRef: `row-${precedingToolCount + 1}`,
          path: "folders/first-needle",
          commit: COMMIT_A,
          foundOn: ["skills.sh", "skillsmp", "agentskill.sh"],
          foundOnLabel: "skills.sh, skillsmp, agentskill.sh",
        },
        {
          itemIndex: 3,
          rowIndex: precedingToolCount + 2,
          rowPosition: precedingToolCount + 3,
          rowRef: `row-${precedingToolCount + 3}`,
          path: "folders/second-needle",
          commit: COMMIT_B,
          foundOn: [],
          foundOnLabel: "Unspecified",
        },
      ],
    );

    const state = searchImportReviewItems(preview, "needle");
    assert.deepEqual(state.matches, [
      0,
      precedingToolCount,
      precedingToolCount + 2,
    ]);
    assert.equal(preview.rows[state.matches[0]].kind, "tool");

    const firstSkill = runAction(
      IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION,
      state,
      preview,
    );
    assert.equal(firstSkill.status, "updated");
    assert.equal(
      firstSkill.state.matches[firstSkill.state.activeMatchIndex],
      summary.skills[0].rowIndex,
    );
    assert.equal(summary.skills[0].itemIndex, 1);
    assert.equal(
      summary.skills[0].rowRef,
      `row-${summary.skills[0].rowPosition}`,
    );
    assert.equal(summary.skills[0].commit, COMMIT_A);
    assert.equal(
      preview.rows[summary.skills[0].rowIndex].path,
      "folders/first-needle",
    );

    const secondSkill = runAction(
      IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION,
      firstSkill.state,
      preview,
    );
    assert.equal(secondSkill.status, "updated");
    assert.equal(
      secondSkill.state.matches[secondSkill.state.activeMatchIndex],
      summary.skills[1].rowIndex,
    );
    assert.equal(summary.skills[1].itemIndex, 3);
    assert.equal(
      summary.skills[1].rowRef,
      `row-${summary.skills[1].rowPosition}`,
    );
    assert.equal(summary.skills[1].commit, COMMIT_B);
    assert.equal(
      preview.rows[summary.skills[1].rowIndex].path,
      "folders/second-needle",
    );

    const backToFirstSkill = runAction(
      IMPORT_REVIEW_ITEM_FIND_PREV_ACTION,
      secondSkill.state,
      preview,
    );
    assert.equal(backToFirstSkill.status, "updated");
    assert.equal(
      backToFirstSkill.state.matches[backToFirstSkill.state.activeMatchIndex],
      summary.skills[0].rowIndex,
    );

    const returned = runAction(
      IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION,
      backToFirstSkill.state,
      preview,
    );
    assert.equal(returned.status, "returned");
    assert.deepEqual(returned.view, importReviewView(preview));
  });
}
