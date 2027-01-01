import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  organizationCheckPage,
  readOrganizationCheckPage,
} from "../packages/picker/src/organization-check-page.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "abcdef0123456789abcdef0123456789abcdef01";
const sharedRepo = "github.com/acme/skills";

function entry(id, origin, name, skills) {
  return {
    id,
    origin,
    name,
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      "items:",
      ...skills.flatMap(({ repo, path, commit }, index) => [
        "  - kind: skill",
        `    name: ${name}-${index}`,
        `    repo: ${repo}`,
        `    path: ${path}`,
        `    commit: ${commit}`,
      ]),
      "",
    ].join("\n"),
  };
}

function page(input) {
  return renderUpdate(organizationCheckPage(input).view).main;
}

test("shows copies, folders and exact pins for the reviewed organization", () => {
  const text = page({
    previous: {
      organizations: [{ login: "acme", membership: "unchecked" }],
      facts: [],
    },
    reviewing: "acme",
    ownerFacts: [
      { repository: sharedRepo, owner: "Acme" },
      { repository: "github.com/acme/other", owner: "Acme" },
      { repository: "github.com/elsewhere/skills", owner: "elsewhere" },
    ],
    libraryEntries: [
      entry("saved-a", "saved", "same-name", [
        { repo: sharedRepo, path: "skills/check", commit: COMMIT_A },
        {
          repo: "github.com/acme/other",
          path: "skills/other",
          commit: COMMIT_A,
        },
      ]),
      entry("imported-a", "imported", "same-name", [
        { repo: sharedRepo, path: "skills/check", commit: COMMIT_B },
      ]),
      entry("other-org", "saved", "other-org", [
        {
          repo: "github.com/elsewhere/skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
      ]),
    ],
  });

  assert.match(text, /2 distinct belt copies across 3 belt references/i);
  assert.match(text, /2 exact commit pins/i);
  assert.match(text, /2 repository folders/i);
  assert.match(text, /saved.*same-name/i);
  assert.match(text, /imported.*same-name/i);
  assert.doesNotMatch(text, /elsewhere/);
  assert.match(text, /return to reviewing acme/i);
});

test("keeps unknown ownership unresolved and updates the reviewed owner after facts change", () => {
  const previous = {
    organizations: [{ login: "acme", membership: "unchecked" }],
    facts: [],
  };
  const libraryEntries = [
    entry("copy", "saved", "unresolved", [
      { repo: sharedRepo, path: "skills/check", commit: COMMIT_A },
    ]),
  ];
  const unresolved = page({
    previous,
    reviewing: "acme",
    libraryEntries,
    ownerFacts: [{ repository: sharedRepo, owner: null }],
  });
  assert.match(unresolved, /unresolved repository ownership/i);
  assert.match(unresolved, /github\.com\/acme\/skills/i);
  assert.doesNotMatch(unresolved, /attributed to acme/i);

  const changed = page({
    previous,
    reviewing: "acme",
    libraryEntries,
    ownerFacts: [{ repository: sharedRepo, owner: "elsewhere" }],
  });
  assert.match(changed, /affected copies: none found for acme/i);
});

test("keeps the warning and return control visible with an empty installation", () => {
  const text = page({
    previous: {
      organizations: [{ login: "acme", membership: "unchecked" }],
      facts: [],
    },
    reviewing: "acme",
    libraryEntries: [],
    ownerFacts: [],
  });
  assert.match(text, /unchecked organizations/i);
  assert.match(text, /affected copies: none found/i);
  assert.match(text, /return to reviewing acme/i);
  assert.deepEqual(noOrganizations, []);
});

test("counts references when the reviewed organization is confirmed", () => {
  const text = page({
    previous: {
      organizations: [{ login: "acme", membership: "confirmed" }],
      facts: [],
    },
    reviewing: "acme",
    libraryEntries: [
      entry("saved-a", "saved", "acme-tools", [
        { repo: sharedRepo, path: "skills/check", commit: COMMIT_A },
      ]),
    ],
    ownerFacts: [{ repository: sharedRepo, owner: "acme" }],
  });

  assert.match(text, /1 distinct belt copies across 1 belt references/i);
  assert.doesNotMatch(text, /affected copies: none found/i);
});

test("counts references when the reviewed organization left the marked list", () => {
  const text = page({
    previous: {
      organizations: [{ login: "acme", membership: "unchecked" }],
      facts: [],
    },
    current: { organizations: [], facts: [] },
    reviewing: "acme",
    libraryEntries: [
      entry("saved-a", "saved", "acme-tools", [
        { repo: sharedRepo, path: "skills/check", commit: COMMIT_A },
      ]),
    ],
    ownerFacts: [{ repository: sharedRepo, owner: "acme" }],
  });

  assert.match(
    text,
    /no longer present in the fresh marked organization list/i,
  );
  assert.match(text, /1 distinct belt copies across 1 belt references/i);
  assert.doesNotMatch(text, /affected copies: none found/i);
});

test("removed owner return form goes to the overview as labeled", () => {
  const input = {
    previous: {
      organizations: [{ login: "Acme", membership: "unchecked" }],
      facts: [],
    },
    current: { organizations: [], facts: [] },
    reviewing: "acme",
  };
  const view = organizationCheckPage(input).view;
  function elements(nodes) {
    return nodes.flatMap((node) =>
      typeof node === "string" ? [] : [node, ...elements(node.children)],
    );
  }
  const form = elements(view.body).find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "button" &&
          child.children.includes("Return to organization overview"),
      ),
  );
  assert.ok(form, "the removed owner's panel offers a return to the overview");
  const values = Object.fromEntries(
    form.children
      .filter((child) => typeof child !== "string" && child.tag === "input")
      .map((child) => [child.attrs.name, [child.attrs.value]]),
  );
  const result = readOrganizationCheckPage(values, input);
  assert.equal(result.reviewedOrganization, null);
  assert.doesNotMatch(renderUpdate(result.view).main, /Reviewing acme/i);
});

test("return action keeps the reviewed organization after the list is reordered", () => {
  const input = {
    previous: {
      organizations: [
        { login: "Acme", membership: "unchecked" },
        { login: "other", membership: "unchecked" },
      ],
      facts: [],
    },
    current: {
      organizations: [
        { login: "other", membership: "unchecked" },
        { login: "ACME", membership: "unchecked" },
      ],
      facts: [],
    },
    libraryEntries: [],
    ownerFacts: [],
  };
  assert.match(
    page({ ...input, reviewing: "acme" }),
    /return to reviewing acme/i,
  );
  const result = readOrganizationCheckPage(
    {
      action: ["organization-check-page-review"],
      organization: ["acme"],
    },
    input,
  );
  assert.equal(result.reviewedOrganization, "acme");
  assert.match(renderUpdate(result.view).main, /reviewing acme/i);
});
