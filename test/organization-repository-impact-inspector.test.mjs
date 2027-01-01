import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { organizationRepositoryImpactInspector as inspect } from "../packages/picker/src/organization-repository-impact-inspector.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const alpha = "github.com/example/alpha";
const beta = "github.com/example/beta";
const mark = { login: "Example", membership: "unchecked" };
const other = { login: "example-labs", membership: "confirmed" };

function item(repository, path, operation, changes = {}) {
  return {
    repository,
    path,
    label: "Check",
    itemId: `${repository}/${path}`,
    operation,
    version: "v2",
    isNewItem: true,
    scan: "passed",
    setting: "never-ask",
    evidence: {
      valid: true,
      scope: "organization",
      scopeId: "example",
      setting: "never-ask",
      operations: ["load"],
    },
    ...changes,
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

// Follow the actual controls, including their hidden targets, across snapshots.
function submit(view, button) {
  const forms = elements(view.body, "form").filter((form) =>
    elements(form.children, "button").some(
      (node) => renderNodes(node.children) === button,
    ),
  );
  assert.equal(forms.length, 1, button);
  return Object.fromEntries(
    elements(forms[0].children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
}

function rows(view) {
  return elements(view.body, "tr")
    .filter((row) => elements(row.children, "td").length > 0)
    .map((row) => row.children.map((cell) => renderNodes(cell.children)));
}

function repositories(input) {
  return inspect(input, submit(inspect(input), "Preview removal of example"));
}

function details(input, repository = alpha) {
  return inspect(input, submit(repositories(input), `Inspect ${repository}`));
}

test("the list starts empty and never infers marks from inventory or approvals", () => {
  const skill = item(
    "github.com/completetech-skills/example",
    "skills/test",
    "load",
  );
  skill.evidence.scopeId = "completetech-skills";
  const input = { items: [skill], grants: [skill.evidence] };
  const empty = inspect(input);
  assert.match(
    renderUpdate(empty).main,
    /no organizations are marked as yours/i,
  );
  assert.doesNotMatch(
    renderUpdate(empty).main,
    /completetech-skills|preview removal of/i,
  );

  const marked = { ...input, organizations: [mark] };
  const refreshed = inspect(marked, submit(empty, "Refresh organizations"));
  const overview = inspect(
    marked,
    submit(refreshed, "Preview removal of example"),
  );
  assert.match(renderUpdate(overview).main, /no affected repositories/i);
  assert.match(renderUpdate(overview).main, /could not be checked/i);
  assert.doesNotMatch(renderUpdate(overview).main, /completetech-skills/);
});

test("exact owners, repositories and paths keep namesakes separate through both back actions", () => {
  const input = {
    organizations: [{ login: "EXAMPLE", membership: "confirmed" }, mark, other],
    items: [
      item(beta, "skills/api", "load", { version: "v3" }),
      item(alpha, "skills/cli", "load", { label: "Check & report" }),
      item("github.com/example-labs/alpha", "skills/api", "load"),
      item(alpha, "skills/api", "download"),
      item("github.com/example/alpha/sub", "skills/other", "download"),
      item(alpha, "skills/api", "load", { scan: "failed" }),
    ],
  };
  const before = structuredClone(input);
  const list = inspect(input);
  const overview = repositories(input);
  const summary = renderUpdate(overview).main;
  assert.ok(
    summary.indexOf(alpha) >= 0 &&
      summary.indexOf(alpha) < summary.indexOf(beta),
  );
  assert.doesNotMatch(summary, /example-labs|alpha\/sub/);
  assert.match(summary, /1 download, 2 loads/i);
  assert.match(summary, /failed scan/i);

  const first = inspect(input, submit(overview, `Inspect ${alpha}`));
  const back = inspect(input, submit(first, "Back to repositories"));
  const second = inspect(input, submit(back, `Inspect ${beta}`));
  const returned = inspect(input, submit(second, "Back to organizations"));
  for (const page of [list, overview, first, back, second, returned]) {
    assert.deepEqual(accessibilityProblems(page), []);
    assert.match(
      renderUpdate(page).main,
      /membership for example could not be checked/i,
    );
    assert.match(renderUpdate(page).main, /offline/i);
  }
  assert.deepEqual(returned, list);
  assert.deepEqual(back, overview);
  assert.doesNotMatch(renderUpdate(first).main, /example\/beta|v3/);
  assert.doesNotMatch(renderUpdate(second).main, /example\/alpha|skills\/cli/);
  const [download, cli, paused] = rows(first);
  assert.equal(rows(first).length, 3);
  assert.match(download[0], /Check.*skills\/api.*v2/);
  assert.match(download[1], /download/i);
  assert.match(download[2], /allowed/i);
  assert.match(download[3], /ordinary approval rules/i);
  assert.match(cli[0], /Check &amp; report.*skills\/cli/);
  assert.match(cli[1], /load/i);
  assert.match(paused[0], /Check.*skills\/api/);
  assert.match(paused[2], /paused/i);
  assert.match(paused[3], /paused/i);
  assert.equal(rows(second).length, 1);
  assert.match(rows(second)[0][0], /Check.*skills\/api.*v3/);
  assert.deepEqual(input, before);
});

test("independent approvals follow the exact item, operation, version and scan", () => {
  const download = item(alpha, "skills/api", "download");
  const input = {
    organizations: [mark],
    items: [
      download,
      { ...download, operation: "load" },
      item(alpha, "skills/cli", "load", { source: "catalog" }),
      item(alpha, "skills/bad", "load", { source: "catalog", scan: "failed" }),
      item(beta, "skills/api", "download"),
    ],
    grants: [
      download.evidence,
      {
        valid: true,
        scope: "skill",
        scopeId: download.itemId,
        setting: "one-time",
        operations: ["download"],
        itemId: download.itemId,
        approvedVersion: "v2",
      },
      {
        valid: true,
        scope: "source",
        scopeId: "catalog",
        setting: "never-ask",
        operations: ["load"],
      },
    ],
  };
  const before = structuredClone(input);
  const first = details(input);
  const [kept, ask, source, failed] = rows(first);
  assert.match(kept[3], /covered independently/i);
  assert.match(ask[2], /allowed/i);
  assert.match(ask[3], /approval required/i);
  assert.match(source[3], /covered independently/i);
  assert.match(failed[3], /paused/i);
  assert.doesNotMatch(failed[3], /covered independently/i);
  assert.match(rows(details(input, beta))[0][3], /ordinary approval rules/i);
  assert.deepEqual(input, before);

  const changed = { ...input, items: [{ ...download, version: "v3" }] };
  const refreshed = inspect(changed, submit(first, "Refresh repository"));
  assert.match(rows(refreshed)[0][3], /approval required/i);
  assert.doesNotMatch(
    renderUpdate(refreshed).main,
    /covered independently|skills\/cli/i,
  );
});

test("a missing scan can precede download but cannot clear a load, even with overlapping approvals", () => {
  const download = item(alpha, "skills/api", "download", {
    scan: "missing",
    source: "catalog",
  });
  const input = {
    organizations: [mark],
    items: [download, { ...download, operation: "load" }],
    grants: [{ ...download.evidence, scope: "source", scopeId: "catalog" }],
  };
  const [beforeScan, missing] = rows(details(input));
  assert.match(beforeScan[2], /Allowed/);
  assert.match(beforeScan[3], /Covered independently/);
  assert.match(missing[2], /Unverified/);
  assert.match(missing[3], /Unverified/);
  assert.doesNotMatch(missing[3], /covered independently/i);
});

test("provider coverage requires supplied official attribution on the default branch and retains update warnings", () => {
  const update = item(alpha, "skills/api", "load", {
    isNewItem: false,
    publisher: { status: "official", providerId: "sample" },
    commitOnDefaultBranch: true,
  });
  const input = {
    organizations: [mark],
    items: [update, { ...update, commitOnDefaultBranch: false }],
    grants: [
      {
        valid: true,
        scope: "provider",
        scopeId: "sample",
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: update.itemId, version: "v1" }],
      },
    ],
  };
  const [official, offBranch] = rows(details(input));
  assert.match(official[2], /unverified/i);
  assert.match(official[3], /covered independently/i);
  assert.match(official[3], /soft warning/i);
  assert.match(offBranch[3], /ordinary approval rules/i);
});

test("a disappearing mark returns the fresh list without stale repository details or a replacement selection", () => {
  const input = {
    organizations: [mark, other],
    items: [item(alpha, "skills/cli", "load")],
  };
  const page = details(input);
  const latest = {
    ...input,
    organizations: [other, { login: "new-org", membership: "unchecked" }],
  };
  for (const button of ["Refresh repository", "Back to repositories"]) {
    const refreshed = inspect(latest, submit(page, button));
    assert.equal(refreshed.title, inspect(latest).title);
    assert.match(refreshed.announcement, /no longer marked/i);
    assert.match(renderUpdate(refreshed).main, /new-org could not be checked/i);
    assert.doesNotMatch(
      renderUpdate(refreshed).main,
      /skills\/cli|example\/alpha|removal of example</,
    );
    submit(refreshed, "Preview removal of example-labs");
  }
  const empty = inspect({ items: [] }, submit(page, "Refresh repository"));
  assert.match(renderUpdate(empty).main, /no organizations are marked/i);
});

test("stale, unrelated and ambiguous repository selections cannot open another item's details", () => {
  const input = {
    organizations: [mark, other],
    items: [
      item(alpha, "skills/api", "download"),
      item(beta, "skills/api", "load"),
    ],
  };
  const selection = submit(repositories(input), `Inspect ${alpha}`);
  const updated = {
    organizations: [{ login: "EXAMPLE", membership: "confirmed" }, other],
    items: [input.items[1]],
  };
  const stale = inspect(updated, selection);
  assert.match(stale.announcement, /no longer affected/i);
  assert.doesNotMatch(renderUpdate(stale).main, /could not be checked/i);
  submit(stale, `Inspect ${beta}`);
  const before = structuredClone(input);
  for (const changes of [
    { organization: ["example-labs"] },
    { organization: ["example", "example-labs"] },
    { repository: [alpha, beta] },
    { action: ["unknown"] },
  ]) {
    assert.deepEqual(rows(inspect(input, { ...selection, ...changes })), []);
  }
  assert.deepEqual(input, before);
});
