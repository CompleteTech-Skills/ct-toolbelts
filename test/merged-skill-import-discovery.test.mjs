import assert from "node:assert/strict";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";
import {
  buildImportDiscoverySiteIndex,
  importReviewByDiscoverySiteView,
  readImportReviewDiscoverySiteAction,
} from "../packages/picker/src/import-review-by-discovery-site.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPO = "github.com/example-org/original-skills";
const REPO_MIXED = "GitHub.com/Example-Org/Original-Skills";
const MAIN_PATH = "skills/audit-main";
const ALT_PATH = "skills/audit-alt";
const MAIN_HASH = "sha256:audit-main-content";
const ALT_HASH = "sha256:audit-alt-content";
const ORPHAN_HASH = "sha256:orphan-only-content";
const MAIN_COMMIT = "1".repeat(40);
const ALT_COMMIT = "2".repeat(40);

const FIXTURE_LISTINGS = [
  // Three repository+path listings for one folder, plus a repeated appearance from skillsmp.
  {
    source: "skills.sh",
    name: "audit",
    listingUrl: "https://skills.sh/example/audit-main",
    repo: REPO,
    path: MAIN_PATH,
    contentHash: MAIN_HASH,
  },
  {
    source: "skillsmp",
    name: "audit",
    listingUrl: "https://skillsmp.example/example/audit-main-1",
    repo: REPO_MIXED,
    path: MAIN_PATH,
  },
  {
    source: "skillsmp",
    name: "audit",
    listingUrl: "https://skillsmp.example/example/audit-main-2",
    repo: REPO,
    path: MAIN_PATH,
  },
  {
    source: "catalog.example",
    name: "audit",
    listingUrl: "https://catalog.example/example/audit-main",
    repo: REPO,
    path: MAIN_PATH,
  },
  // Content match with missing repository information.
  {
    source: "mirror.example",
    name: "audit",
    listingUrl: "https://mirror.example/example/audit-main",
    contentHash: MAIN_HASH,
  },
  // Namesake in another folder.
  {
    source: "skillsmp",
    name: "audit",
    listingUrl: "https://skillsmp.example/example/audit-alt",
    repo: REPO,
    path: ALT_PATH,
    contentHash: ALT_HASH,
  },
  {
    source: "index.example",
    name: "audit",
    listingUrl: "https://index.example/example/audit-alt",
    repo: REPO,
    path: ALT_PATH,
  },
  // Unresolved origin: same name, missing repository, unique content hash.
  {
    source: "orphan.example",
    name: "audit",
    listingUrl: "https://orphan.example/example/audit",
    contentHash: ORPHAN_HASH,
  },
];

const EXPECTED_SKILLS = [
  {
    name: "audit",
    repo: REPO,
    path: ALT_PATH,
    commit: ALT_COMMIT,
    found_on: ["index.example", "skillsmp"],
  },
  {
    name: "audit",
    repo: REPO,
    path: MAIN_PATH,
    commit: MAIN_COMMIT,
    found_on: ["catalog.example", "mirror.example", "skills.sh", "skillsmp"],
  },
];

function commitForGroup(group) {
  if (group.origin?.path === MAIN_PATH) return MAIN_COMMIT;
  if (group.origin?.path === ALT_PATH) return ALT_COMMIT;
  return "3".repeat(40);
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function submitForm(view, button, site) {
  const target = elements(view.body, "form").find((node) =>
    elements(node.children, "button").some((b) => b.children.includes(button)),
  );
  assert.ok(target, button);
  const values = Object.fromEntries(
    elements(target.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
  if (site !== undefined) {
    const [select] = elements(target.children, "select");
    const option = select.children.find((entry) =>
      entry.children[0].startsWith(site + " ("),
    );
    assert.ok(option, site);
    values[select.attrs.name] = [option.attrs.value];
  }
  return values;
}

function localFileDeps() {
  return {
    async openFile(filePath) {
      const handle = await open(filePath, "r");
      try {
        const stats = await handle.stat();
        if (!stats.isFile()) {
          await handle.close();
          return { isFile: false, chunks: (async function* () {})() };
        }
        return {
          isFile: true,
          chunks: (async function* () {
            try {
              const buffer = new Uint8Array(64 * 1024);
              for (;;) {
                const { bytesRead } = await handle.read(
                  buffer,
                  0,
                  buffer.byteLength,
                  null,
                );
                if (bytesRead === 0) break;
                yield buffer.slice(0, bytesRead);
              }
            } finally {
              await handle.close();
            }
          })(),
        };
      } catch (error) {
        await handle.close().catch(() => undefined);
        throw error;
      }
    },
    fetch: () => assert.fail("unexpected network request"),
  };
}

function permuteInterleaved(items) {
  const evens = items.filter((_, index) => index % 2 === 0);
  const odds = items.filter((_, index) => index % 2 === 1).reverse();
  return [...evens, ...odds];
}

function rotate(items, offset) {
  const shift = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

async function runPipeline(dir, label, listings) {
  const merged = mergeListings(listings);
  assert.equal(merged.length, 3);

  const converted = [];
  const unresolved = [];
  for (const group of merged) {
    const result = mergeOriginToBeltDiscovery(group, commitForGroup(group));
    if (result.status === "converted") {
      converted.push({
        ref: { kind: "skill", id: group.id },
        item: result.item,
      });
    } else {
      unresolved.push(result);
    }
  }

  assert.equal(converted.length, 2);
  assert.deepEqual(unresolved, [
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["orphan.example"],
    },
  ]);

  const question = buildSaveQuestion({
    candidates: converted,
    events: converted.map(({ ref }) => ({
      type: "use",
      item: ref,
      at: "2027-01-01T00:00:00.000Z",
    })),
    job: "audit",
    takenNames: [],
  });

  const beltPath = path.join(dir, `${label}.json`);
  const saved = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: `merged-${label}`,
      selected: question.items.map((item) => item.ref),
    },
    async (text, origin) => {
      assert.equal(origin, "saved");
      await writeBeltList(beltPath, text);
      return {
        status: "stored",
        entry: {
          id: `merged-${label}`,
          name: `merged-${label}`,
          origin,
          storedAt: "2027-01-01T00:00:00.000Z",
        },
      };
    },
  );
  assert.equal(saved.status, "saved");

  const preview = await previewImport(
    { kind: "file", path: beltPath },
    localFileDeps(),
  );
  assert.equal(preview.status, "preview");
  return preview;
}

test("merged skill discovery sites survive serialization into recipient import preview across input orders", async (t) => {
  const rawDir = await mkdtemp(path.join(tmpdir(), "merged-import-discovery-"));
  const dir = await realpath(rawDir);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const orderings = [
    ["original", FIXTURE_LISTINGS],
    ["reversed", [...FIXTURE_LISTINGS].reverse()],
    ["rotated", rotate(FIXTURE_LISTINGS, 3)],
    ["interleaved", permuteInterleaved(FIXTURE_LISTINGS)],
  ];

  let baselineIndex = null;
  for (const [label, listings] of orderings) {
    const preview = await runPipeline(dir, label, listings);

    // Document keeps resolved items only and excludes unresolved origins.
    assert.equal(preview.belt.items.length, 2);
    assert.doesNotMatch(preview.text, /orphan\.example/);

    const observedSkills = preview.belt.items
      .map((item) => ({
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        found_on: item.found_on,
      }))
      .sort((left, right) => left.path.localeCompare(right.path));
    assert.deepEqual(observedSkills, EXPECTED_SKILLS);

    const index = buildImportDiscoverySiteIndex(preview);
    assert.ok(index);
    assert.equal(index.totalRows, 2);

    const projectedGroups = index.groups.map((group) => ({
      site: group.site,
      skills: group.skills.map((skill) => ({
        name: skill.name,
        provider: skill.provider,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
        foundOn: [...skill.foundOn],
      })),
    }));

    assert.deepEqual(
      projectedGroups.map((group) => group.site),
      [
        "catalog.example",
        "mirror.example",
        "skills.sh",
        "skillsmp",
        "index.example",
      ],
    );
    assert.equal(
      index.groups.some((group) => group.site === null),
      false,
    );
    assert.equal(
      index.groups.some((group) => group.site === "orphan.example"),
      false,
    );

    if (baselineIndex === null) {
      baselineIndex = projectedGroups;
    } else {
      assert.deepEqual(projectedGroups, baselineIndex);
    }

    const view = importReviewByDiscoverySiteView(preview);
    assert.doesNotMatch(renderNodes(view.body), /orphan\.example/);

    // Verify each site selection displays resolved coordinates and all distinct credited sites.
    for (const expectedSite of [
      {
        site: "catalog.example",
        entries: [{ path: MAIN_PATH, commit: MAIN_COMMIT }],
        foundOnLabel: "catalog.example, mirror.example, skills.sh, skillsmp",
      },
      {
        site: "mirror.example",
        entries: [{ path: MAIN_PATH, commit: MAIN_COMMIT }],
        foundOnLabel: "catalog.example, mirror.example, skills.sh, skillsmp",
      },
      {
        site: "skills.sh",
        entries: [{ path: MAIN_PATH, commit: MAIN_COMMIT }],
        foundOnLabel: "catalog.example, mirror.example, skills.sh, skillsmp",
      },
      {
        site: "skillsmp",
        entries: [
          { path: ALT_PATH, commit: ALT_COMMIT },
          { path: MAIN_PATH, commit: MAIN_COMMIT },
        ],
        foundOnLabel: "index.example, skillsmp",
      },
      {
        site: "index.example",
        entries: [{ path: ALT_PATH, commit: ALT_COMMIT }],
        foundOnLabel: "index.example, skillsmp",
      },
    ]) {
      const reply = readImportReviewDiscoverySiteAction(
        submitForm(view, "Show skills", expectedSite.site),
        preview,
      );
      assert.equal(reply.status, "selected");
      assert.deepEqual(
        reply.group.skills
          .map((skill) => ({ path: skill.path, commit: skill.commit }))
          .sort((left, right) => left.path.localeCompare(right.path)),
        expectedSite.entries,
      );
      for (const skill of reply.group.skills) {
        assert.equal(skill.repo, REPO);
        assert.equal(skill.provider, "example-org");
      }
      const html = renderNodes(reply.view.body);
      assert.ok(html.includes(REPO));
      assert.ok(html.includes(expectedSite.foundOnLabel));
      for (const entry of expectedSite.entries) {
        assert.ok(html.includes(entry.path));
        assert.ok(html.includes(entry.commit));
      }
      assert.doesNotMatch(html, /orphan\.example/);
    }
  }
});
