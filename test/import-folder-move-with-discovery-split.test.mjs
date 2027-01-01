import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  buildImportDiscoverySiteIndex,
  importReviewByDiscoverySiteView,
  readImportReviewDiscoverySiteAction,
} from "../packages/picker/src/import-review-by-discovery-site.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
} from "../packages/picker/src/import-review-folder-moves.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/shared-skills";
const provider = "example-org";
const sharedCommit = "a".repeat(40);
const server = {
  kind: "tool",
  server: "check-tools",
  package: "npm:@example-org/check-tools@1.0.0",
  tools: [
    {
      name: "check_links",
      fingerprint: "sha256:" + "b".repeat(64),
    },
  ],
};

function skill(path, foundOn, extra = {}) {
  return {
    kind: "skill",
    name: "site-check",
    repo,
    path,
    commit: sharedCommit,
    ...(foundOn === undefined ? {} : { found_on: foundOn }),
    ...extra,
  };
}

async function localPreview(version, items) {
  let fetchCalls = 0;
  const text = JSON.stringify({
    format_version: 1,
    name: "shared-review",
    version,
    items,
  });
  const result = await previewImport(
    { kind: "file", path: "shared-review.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("unexpected fetch");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  assert.equal(result.status, "preview");
  return result;
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function formValues(view, buttonLabel, siteLabel) {
  const form = elements(view.body, "form").find((node) =>
    elements(node.children, "button").some((button) =>
      button.children.includes(buttonLabel),
    ),
  );
  assert.ok(form, `missing form for button: ${buttonLabel}`);
  const values = Object.fromEntries(
    elements(form.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
  if (siteLabel !== undefined) {
    const [select] = elements(form.children, "select");
    assert.ok(select, "missing discovery site select");
    const option = select.children.find((entry) =>
      entry.children[0].startsWith(`${siteLabel} (`),
    );
    assert.ok(option, `missing site option: ${siteLabel}`);
    values[select.attrs.name] = [option.attrs.value];
  }
  return values;
}

test("one folder moves while a sibling stays at the shared commit and overlapping discovery sites split", async () => {
  const previous = await localPreview("1.0.0", [
    skill("skills/alpha", ["skills.sh", "skillsmp"]),
    server,
    skill("skills/beta", ["skills.sh", "skillsmp"]),
  ]);
  const current = await localPreview("1.1.0", [
    skill("skills/beta", ["skillsmp"]),
    server,
    skill("skills/gamma", ["skills.sh"]),
  ]);
  const before = structuredClone([previous, current]);

  const previousIndex = buildImportDiscoverySiteIndex(previous);
  assert.equal(previousIndex.totalRows, 3);
  assert.deepEqual(
    previousIndex.groups.map(({ site, skills }) => [
      site,
      skills.map((entry) => [entry.rowPosition, entry.path]),
    ]),
    [
      [
        "skills.sh",
        [
          [1, "skills/alpha"],
          [3, "skills/beta"],
        ],
      ],
      [
        "skillsmp",
        [
          [1, "skills/alpha"],
          [3, "skills/beta"],
        ],
      ],
    ],
  );

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 2);
  assert.deepEqual(
    comparison.removed.map((row) => row.path),
    ["skills/alpha"],
  );
  assert.deepEqual(
    comparison.added.map((row) => row.path),
    ["skills/gamma"],
  );
  assert.deepEqual(possibleMoves, [
    {
      repo,
      name: "site-check",
      commit: sharedCommit,
      previousPath: "skills/alpha",
      currentPath: "skills/gamma",
    },
  ]);

  const currentIndex = buildImportDiscoverySiteIndex(current);
  assert.equal(currentIndex.totalRows, 3);
  assert.deepEqual(
    currentIndex.groups.map(({ site, skills }) => [
      site,
      skills.map((entry) => [
        entry.rowPosition,
        entry.rowRef,
        entry.path,
        entry.provider,
        entry.repo,
        entry.commit,
      ]),
    ]),
    [
      ["skillsmp", [[1, "row-1", "skills/beta", provider, repo, sharedCommit]]],
      [
        "skills.sh",
        [[3, "row-3", "skills/gamma", provider, repo, sharedCommit]],
      ],
    ],
  );

  const moveView = importReviewFolderMovesView(previous, current);
  const moveHtml = renderNodes(moveView.body);
  assert.match(moveHtml, /Possible move/);
  assert.ok(moveHtml.includes("1.1.0"));
  assert.ok(moveHtml.includes("skills/alpha"));
  assert.ok(moveHtml.includes("skills/beta"));
  assert.ok(moveHtml.includes("skills/gamma"));
  assert.ok(moveHtml.includes("check_links"));

  const previousFull = importReviewByDiscoverySiteView(previous);
  const currentFull = importReviewByDiscoverySiteView(current);
  const staleSubmit = formValues(previousFull, "Show skills", "skills.sh");
  const staleReply = readImportReviewDiscoverySiteAction(staleSubmit, current);
  assert.equal(staleReply.status, "refreshed");
  assert.equal(staleReply.reason, "invalid-preview-binding");

  const staying = readImportReviewDiscoverySiteAction(
    formValues(currentFull, "Show skills", "skillsmp"),
    current,
  );
  assert.equal(staying.status, "selected");
  assert.deepEqual(
    staying.group.skills.map((entry) => [
      entry.rowPosition,
      entry.path,
      entry.commit,
    ]),
    [[1, "skills/beta", sharedCommit]],
  );
  const stayingHtml = renderNodes(staying.view.body);
  assert.match(stayingHtml, /Row 1 of 3/);
  assert.match(stayingHtml, /Repository provider/);
  assert.ok(stayingHtml.includes(provider));
  assert.ok(stayingHtml.includes(repo));
  assert.ok(stayingHtml.includes("skills/beta"));
  assert.ok(stayingHtml.includes(sharedCommit));
  assert.doesNotMatch(stayingHtml, /skills\/alpha|skills\/gamma|check_links/);

  const moved = readImportReviewDiscoverySiteAction(
    formValues(staying.view, "Show skills", "skills.sh"),
    current,
  );
  assert.equal(moved.status, "selected");
  assert.deepEqual(
    moved.group.skills.map((entry) => [
      entry.rowPosition,
      entry.path,
      entry.commit,
    ]),
    [[3, "skills/gamma", sharedCommit]],
  );
  const movedHtml = renderNodes(moved.view.body);
  assert.match(movedHtml, /Row 3 of 3/);
  assert.match(movedHtml, /Repository provider/);
  assert.ok(movedHtml.includes(provider));
  assert.ok(movedHtml.includes(repo));
  assert.ok(movedHtml.includes("skills/gamma"));
  assert.ok(movedHtml.includes(sharedCommit));
  assert.doesNotMatch(movedHtml, /skills\/alpha|skills\/beta|check_links/);

  const returned = readImportReviewDiscoverySiteAction(
    formValues(moved.view, "Return to complete list"),
    current,
  );
  assert.equal(returned.status, "returned");
  assert.deepEqual(returned.view, currentFull);
  assert.deepEqual(
    elements(returned.view.body, "table"),
    elements(importReviewView(current).body, "table"),
  );
  const returnedHtml = renderNodes(returned.view.body);
  assert.ok(returnedHtml.includes("1.1.0"));
  assert.ok(returnedHtml.includes(provider));
  assert.ok(returnedHtml.includes(repo));
  assert.ok(returnedHtml.includes("skills/beta"));
  assert.ok(returnedHtml.includes("check_links"));
  assert.ok(returnedHtml.includes("skills/gamma"));

  const continued = readImportReviewDiscoverySiteAction(
    formValues(returned.view, "Continue to review"),
    current,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.preview, current);

  assert.deepEqual([previous, current], before);
});

test("two plausible destinations for a removed path suppress the move hint and keep every site distinct", async () => {
  const previous = await localPreview("1.0.0", [
    skill("skills/legacy", ["skills.sh", "skillsmp"]),
    skill("skills/keep", ["skills.sh", "skillsmp"]),
  ]);
  const current = await localPreview("2.0.0", [
    skill("skills/keep", ["skills.sh"]),
    skill("skills/dest-one", ["skillsmp"]),
    skill("skills/dest-two", ["new-site.example"]),
  ]);
  const before = structuredClone([previous, current]);

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(
    comparison.removed.map((row) => row.path),
    ["skills/legacy"],
  );
  assert.deepEqual(
    comparison.added.map((row) => row.path),
    ["skills/dest-one", "skills/dest-two"],
  );
  assert.deepEqual(possibleMoves, []);

  const moveView = importReviewFolderMovesView(previous, current);
  const moveHtml = renderNodes(moveView.body);
  assert.doesNotMatch(moveHtml, /Possible move|Possible folder moves/);
  assert.ok(moveHtml.includes("2.0.0"));
  assert.ok(moveHtml.includes("skills/keep"));
  assert.ok(moveHtml.includes("skills/dest-one"));
  assert.ok(moveHtml.includes("skills/dest-two"));

  const index = buildImportDiscoverySiteIndex(current);
  assert.equal(index.totalRows, 3);
  assert.deepEqual(
    index.groups.map(({ site, skills }) => [
      site,
      skills.map((entry) => [
        entry.rowPosition,
        entry.path,
        entry.provider,
        entry.repo,
        entry.commit,
      ]),
    ]),
    [
      ["skills.sh", [[1, "skills/keep", provider, repo, sharedCommit]]],
      ["skillsmp", [[2, "skills/dest-one", provider, repo, sharedCommit]]],
      [
        "new-site.example",
        [[3, "skills/dest-two", provider, repo, sharedCommit]],
      ],
    ],
  );

  const full = importReviewByDiscoverySiteView(current);
  const expected = [
    ["skills.sh", 1, "skills/keep"],
    ["skillsmp", 2, "skills/dest-one"],
    ["new-site.example", 3, "skills/dest-two"],
  ];
  let view = full;
  for (const [site, rowPosition, path] of expected) {
    const selected = readImportReviewDiscoverySiteAction(
      formValues(view, "Show skills", site),
      current,
    );
    assert.equal(selected.status, "selected");
    assert.deepEqual(
      selected.group.skills.map((entry) => [
        entry.rowPosition,
        entry.path,
        entry.provider,
        entry.repo,
        entry.commit,
      ]),
      [[rowPosition, path, provider, repo, sharedCommit]],
    );
    const html = renderNodes(selected.view.body);
    assert.match(html, new RegExp(`Row ${rowPosition} of 3`));
    assert.ok(html.includes(provider));
    assert.ok(html.includes(repo));
    assert.ok(html.includes(path));
    assert.ok(html.includes(sharedCommit));
    for (const [, , otherPath] of expected) {
      if (otherPath !== path) {
        assert.ok(!html.includes(otherPath));
      }
    }
    view = selected.view;
  }

  const returned = readImportReviewDiscoverySiteAction(
    formValues(view, "Return to complete list"),
    current,
  );
  assert.equal(returned.status, "returned");
  assert.deepEqual(returned.view, full);
  const returnedHtml = renderNodes(returned.view.body);
  assert.ok(returnedHtml.includes("2.0.0"));
  assert.ok(returnedHtml.includes(provider));
  assert.ok(returnedHtml.includes(repo));
  assert.ok(returnedHtml.includes("skills/keep"));
  assert.ok(returnedHtml.includes("skills/dest-one"));
  assert.ok(returnedHtml.includes("skills/dest-two"));

  assert.deepEqual([previous, current], before);
});
