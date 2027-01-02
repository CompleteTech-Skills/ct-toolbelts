import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { FIND_NOTICE_VERSION_ACTION } from "../packages/picker/src/notice-version-find.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  applyVersionMatchFolderComparisonAction,
  createVersionMatchFolderComparison,
} from "../packages/picker/src/version-match-folder-comparison.ts";

const repo = "github.com/example/skills";
const a = "a".repeat(40);
const b = "b".repeat(40);
const c = "c".repeat(40);

function warning(identity, item, previous, current) {
  const scope = {
    scope: "belt",
    scopeId: "belt:sample",
    setting: "one-time-plus-updates",
    itemId: item.itemId,
  };
  const facts = {
    ...scope,
    operation: "load",
    scan: "passed",
    isNewItem: false,
    currentVersion: current,
    evidence: {
      ...scope,
      valid: true,
      operations: ["load"],
      approvedVersion: previous,
    },
  };
  const id =
    identity.kind === "skill"
      ? ["skill", identity.repo, identity.path]
      : ["tool", identity.server, identity.name];
  return {
    row: {
      id: JSON.stringify(id),
      kind: item.kind,
      name: item.name,
      version: current,
      decision: decideApproval(facts),
    },
    evidence: { identity, facts, item },
  };
}

function skill(path, previous = a, current = b, repository = repo) {
  return warning(
    { kind: "skill", repo: repository, path },
    {
      kind: "skill",
      name: "shared & local",
      itemId: `${repository}/${path}`,
      repository,
      currentCommit: current,
    },
    previous,
    current,
  );
}

function review(items, compareRevisions) {
  return {
    rows: items.map(({ row }) => row),
    binding: {
      operation: "load",
      evidence: items.map(({ evidence }) => evidence).reverse(),
    },
    cacheRoot: "fixture-cache",
    compareRevisions,
  };
}

function complete(from, to, added = []) {
  return {
    complete: true,
    identities: { from, to },
    added,
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  };
}

// Submit the actual hidden fields from the rendered picker forms.
function forms(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.tag !== "form") return forms(node.children);
    return [
      Object.fromEntries(
        node.children
          .filter((child) => child.attrs?.type === "hidden")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      ),
    ];
  });
}

function inspect(state, index, input) {
  const actions = forms(state.view.body).filter(
    (values) => values.action[0] === OPEN_CHANGE_COMPARISON_ACTION,
  );
  return applyVersionMatchFolderComparisonAction(state, actions[index], input);
}

function back(state, input) {
  const values = forms(state.view.body);
  assert.deepEqual(values, [{ action: [RETURN_TO_CHANGE_LIST_ACTION] }]);
  return applyVersionMatchFolderComparisonAction(state, values[0], input);
}

test("opens only the selected range and keeps each folder's evidence beside its path", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected fetch");
  });
  const requests = [];
  const input = review(
    [
      skill("skills/edited"),
      skill("skills/reverse", b, a),
      skill("skills/missing"),
      skill("skills/same"),
      skill("skills/edited", a, b, "github.com/example/other"),
      skill("skills/other-range", a, c),
    ],
    async ({ from, to, cacheRoot }) => {
      requests.push([from, to, cacheRoot]);
      if (from.folder === "skills/missing") {
        return { complete: false, identities: { from, to }, missing: [to] };
      }
      return complete(
        from,
        to,
        from.folder === "skills/edited" ? ["guide.md"] : [],
      );
    },
  );
  const snapshot = structuredClone({
    rows: input.rows,
    binding: input.binding,
  });
  const search = createVersionMatchFolderComparison(input, a);
  assert.deepEqual(
    search.results.map((row) => row.sides),
    [
      ["previous"],
      ["current"],
      ["previous"],
      ["previous"],
      ["previous"],
      ["previous"],
    ],
  );
  assert.deepEqual(requests, []);

  const detail = await inspect(search, 2, input);
  assert.equal(detail.mode, "detail");
  assert.equal(detail.selected.entry.folder, "skills/missing");
  assert.deepEqual(detail.selected.sides, ["previous"]);
  const paths = ["skills/edited", "skills/missing", "skills/same"];
  assert.deepEqual(
    requests,
    paths.map((folder) => [
      { repository: repo, folder, commit: a },
      { repository: repo, folder, commit: b },
      input.cacheRoot,
    ]),
  );
  assert.deepEqual(
    detail.folderEvidence.map(({ evidence }) => [
      evidence.folder,
      evidence.status,
      evidence.added,
      evidence.unavailableReason,
    ]),
    [
      ["skills/edited", "changed", ["guide.md"], null],
      ["skills/missing", "unavailable", [], "missing-pins"],
      ["skills/same", "unchanged", [], null],
    ],
  );

  const html = renderNodes(detail.view.body);
  assert.equal(html.match(/<a\b/g)?.length, 1);
  assert.ok(html.includes(`href="https://${repo}/compare/${a}...${b}"`));
  assert.ok(
    html.includes(
      `aria-label="Compare repository versions for ${repo} from ${a} to ${b}"`,
    ),
  );
  assert.match(html, /shared &amp; local/);
  assert.ok(html.includes(`Previous version: <code>${a}</code>`));
  assert.ok(html.includes(`Current version: <code>${b}</code>`));
  const rows = html.match(/<li\b.*?<\/li>/g);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /skills\/edited.*changed.*1 added/);
  assert.match(
    rows[1],
    /aria-current="true".*Selected folder.*skills\/missing.*unavailable.*not cached/,
  );
  assert.match(rows[2], /skills\/same.*unchanged/);
  assert.equal(html.match(/aria-current="true"/g)?.length, 1);
  assert.doesNotMatch(
    html,
    /skills\/reverse|skills\/other-range|example\/other/,
  );

  const returned = await back(detail, input);
  assert.equal(returned.query, a);
  assert.deepEqual(returned.selected.sides, ["previous"]);
  assert.equal(
    returned.selected.entry.changeKey,
    search.results[2].entry.changeKey,
  );
  assert.ok(returned.results.every(({ entry }) => !entry.reviewed));
  assert.deepEqual({ rows: input.rows, binding: input.binding }, snapshot);
  assert.equal(requests.length, 3);
  assert.equal(fetch.mock.callCount(), 0);
});

test("submitting a full version opens the latest group and never uses a default comparison", async () => {
  const selected = skill("skills/selected");
  const input = review(
    [selected, skill("skills/removed")],
    async ({ from, to }) => complete(from, to),
  );
  const initial = createVersionMatchFolderComparison(input);
  const [find] = forms(initial.view.body);
  const search = await applyVersionMatchFolderComparisonAction(
    initial,
    { ...find, version: [b] },
    input,
  );
  assert.equal(search.query, b);
  assert.equal(search.results.length, 2);
  await assert.rejects(
    inspect(search, 0, { ...input, compareRevisions: undefined }),
    /fixture comparison/,
  );
  const latest = review(
    [skill("skills/added"), selected],
    input.compareRevisions,
  );
  const detail = await inspect(search, 0, latest);
  assert.deepEqual(
    detail.folderEvidence.map(({ evidence }) => evidence.folder),
    ["skills/added", "skills/selected"],
  );
  assert.equal(detail.selected.entry.folder, "skills/selected");
  assert.deepEqual(detail.selected.sides, ["current"]);
  const [returnAction] = forms(detail.view.body);
  assert.equal(
    await applyVersionMatchFolderComparisonAction(
      detail,
      { ...returnAction, version: [a] },
      latest,
    ),
    detail,
  );
  const returned = await back(detail, latest);
  assert.equal(returned.selected, returned.results[1]);
  assert.equal(returned.query, b);
});

test("returns to the current-version match by change key after a reorder and a new match", async () => {
  const forward = skill("skills/forward");
  const reverse = skill("skills/reverse", b, a);
  const input = review([forward, reverse], async ({ from, to }) =>
    complete(from, to),
  );
  const search = createVersionMatchFolderComparison(input, a);
  const detail = await inspect(search, 1, input);
  assert.deepEqual(detail.selected.sides, ["current"]);
  const html = renderNodes(detail.view.body);
  assert.match(html, /Exact match in current version/);
  assert.ok(html.includes(`href="https://${repo}/compare/${b}...${a}"`));
  assert.doesNotMatch(html, /skills\/forward/);

  const returned = await back(
    detail,
    review(
      [reverse, skill("skills/new", c, a), forward],
      input.compareRevisions,
    ),
  );
  assert.equal(returned.mode, "search");
  assert.equal(returned.query, a);
  assert.equal(returned.results.length, 3);
  assert.equal(returned.selected, returned.results[0]);
  assert.deepEqual(returned.selected.sides, ["current"]);
  assert.deepEqual(returned.folderEvidence, []);
  const results = renderNodes(returned.view.body);
  assert.ok(results.includes(`value="${a}"`));
  assert.match(
    results,
    /<li [^>]*aria-current="true"[^>]*>.*?skills\/reverse.*?Exact match in current version/,
  );
  assert.equal(results.match(/aria-current="true"/g)?.length, 1);
  assert.match(results, /skills\/new/);
});

test("does not transfer selection to a sibling, a new range or a reversed match", async () => {
  const selected = skill("skills/selected");
  const sibling = skill("skills/sibling");
  const compare = async ({ from, to }) => complete(from, to);
  const input = review([selected, sibling], compare);
  const search = createVersionMatchFolderComparison(input, a);
  const detail = await inspect(search, 0, input);
  for (const items of [
    [sibling],
    [skill("skills/selected", a, c)],
    [skill("skills/selected", b, a), sibling],
    [],
  ]) {
    const returned = await back(detail, review(items, compare));
    assert.equal(returned.mode, "search");
    assert.equal(returned.query, a);
    assert.equal(returned.selected, null);
    assert.equal(returned.results.length, items.length);
    assert.match(
      returned.view.announcement,
      /previous version.*changed or disappeared/i,
    );
    assert.doesNotMatch(
      renderNodes(returned.view.body),
      /aria-current|Folder evidence|<a\b/,
    );
  }
});

test("rechecks the latest review and rejects stale, ambiguous and out-of-search opens without comparisons", async () => {
  let calls = 0;
  const compare = async ({ from, to }) => {
    calls++;
    return complete(from, to);
  };
  const selected = skill("skills/selected");
  const other = skill("skills/other", b, c);
  const input = review([selected, other], compare);
  const search = createVersionMatchFolderComparison(input, a);
  const otherKey = createVersionMatchFolderComparison(input, c).results[0].entry
    .changeKey;
  const open = {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [search.results[0].entry.changeKey],
  };
  for (const values of [
    null,
    {},
    { action: ["approve"] },
    { action: [RETURN_TO_CHANGE_LIST_ACTION] },
    { ...open, action: [OPEN_CHANGE_COMPARISON_ACTION, "approve"] },
    { ...open, change: [otherKey] },
    { ...open, change: [...open.change, otherKey] },
    { ...open, side: ["current"] },
  ]) {
    assert.equal(
      await applyVersionMatchFolderComparisonAction(search, values, input),
      search,
    );
  }
  const ambiguous = review([selected], compare);
  ambiguous.binding.evidence.push(selected.evidence);
  const paused = skill("skills/selected");
  paused.evidence.facts.scan = "failed";
  paused.row.decision = decideApproval(paused.evidence.facts);
  for (const latest of [
    review([other], compare),
    review([selected, selected], compare),
    ambiguous,
    review([paused], compare),
    review([skill("skills/selected", b, a)], compare),
  ]) {
    const stale = await inspect(search, 0, latest);
    assert.equal(stale.mode, "search");
    assert.equal(stale.selected, null);
    assert.ok(
      stale.results.every(({ entry }) => entry.changeKey !== open.change[0]),
    );
  }
  const partial = await applyVersionMatchFolderComparisonAction(
    search,
    {
      action: [FIND_NOTICE_VERSION_ACTION],
      version: [a.slice(0, 12)],
    },
    input,
  );
  assert.deepEqual(partial.results, []);
  assert.equal(calls, 0);
});

test("keeps concurrent inspections independent when local evidence fails or belongs to a different folder", async () => {
  const left = skill("skills/left");
  const right = skill("skills/right");
  const input = review([left, right], async ({ from, to }) => {
    if (from.folder === "skills/left")
      throw new Error("private fixture detail");
    return complete({ ...from, folder: "skills/left" }, to, ["unrelated.md"]);
  });
  const search = createVersionMatchFolderComparison(input, b);
  const [first, second] = await Promise.all([
    inspect(search, 0, input),
    inspect(search, 1, input),
  ]);
  assert.equal(search.selected, null);
  assert.equal(first.selected.entry.folder, "skills/left");
  assert.equal(second.selected.entry.folder, "skills/right");
  for (const detail of [first, second]) {
    assert.deepEqual(
      detail.folderEvidence.map(({ evidence }) => evidence.unavailableReason),
      ["comparison-error", "identity-mismatch"],
    );
    assert.doesNotMatch(
      renderNodes(detail.view.body),
      /private fixture detail|unrelated.md/,
    );
  }
});

test("a matching tool keeps its server and fields without any folder lookup or invented link", async () => {
  const previous = `sha256:${"1".repeat(64)}`;
  const current = `sha256:${"2".repeat(64)}`;
  const identity = { kind: "tool", server: "sample", name: "check" };
  const tool = warning(
    identity,
    {
      ...identity,
      itemId: "sample/check",
      currentFingerprint: current,
      changedFields: ["description"],
    },
    previous,
    current,
  );
  let calls = 0;
  const input = review([tool, skill("skills/check")], async () => {
    calls++;
  });
  const search = createVersionMatchFolderComparison(input, previous);
  const detail = await inspect(search, 0, input);
  const html = renderNodes(detail.view.body);
  assert.match(html, /check on server sample/);
  assert.match(html, /description/);
  assert.doesNotMatch(html, /<a\b|skills\/check|Folder evidence/);
  assert.equal((await back(detail, input)).query, previous);
  assert.equal(calls, 0);
});
