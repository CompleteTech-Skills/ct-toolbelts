import assert from "node:assert/strict";
import test from "node:test";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const SHARED_ID =
  'skill:["repo","github.com/example-org/merge-lab","skills/shared"]';
const NEIGHBOUR_ID =
  'skill:["repo","github.com/example-org/merge-lab","skills/neighbour"]';

const TASKS_SCOPE = "scope:tasks";
const USE_CASES_SCOPE = "scope:use-cases";
const CATEGORY_SCOPE = "scope:category";
const SESSION_SCOPE = "scope:session";
const NEIGHBOUR_SCOPE = "scope:neighbour";

const TASK_VERB = "audit";
const TASK_OBJECT = "zephyrledger manifests";
const TASK_KEYWORD = "zephyrledger";
const USE_CASE_TEXT = "compare cobaltbeacon snapshots";
const USE_CASE_KEYWORD = "cobaltbeacon";
const CATEGORY_VALUE = "security";
const SESSION_DESCRIPTION = "Inspects ephemeral opalprism traces.";
const SESSION_KEYWORD = "opalprism";
const NEIGHBOUR_DESCRIPTION = "Reviews steady amberquill checklists.";
const NEIGHBOUR_KEYWORD = "amberquill";

function createMemoryIndexFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
    raw() {
      return text;
    },
  };
}

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "shared-merged",
    kind: { value: "skill", origin: "stated" },
    version: overrides.version ?? "1.0.0",
    sources: {
      value: overrides.sources ?? ["default-source"],
      origin: overrides.sourcesOrigin ?? "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
  };
}

function tasksEntry() {
  return makeEntry(SHARED_ID, {
    sources: ["tasks-source"],
    tasks: {
      value: [{ verb: TASK_VERB, object: TASK_OBJECT }],
      origin: "worked-out",
    },
  });
}

function useCasesEntry() {
  return makeEntry(SHARED_ID, {
    sources: ["use-cases-source"],
    useCases: {
      value: [USE_CASE_TEXT],
      origin: "stated",
    },
  });
}

function categoryEntry() {
  return makeEntry(SHARED_ID, {
    sources: ["category-source"],
    category: {
      value: CATEGORY_VALUE,
      origin: "worked-out",
    },
  });
}

function sessionEntry(isPrivate = false) {
  return makeEntry(SHARED_ID, {
    sources: ["session-source"],
    description: SESSION_DESCRIPTION,
    mayBeSaved: false,
    private: isPrivate,
  });
}

function neighbourEntry() {
  return makeEntry(NEIGHBOUR_ID, {
    name: "steady-neighbour",
    sources: ["neighbour-source"],
    description: NEIGHBOUR_DESCRIPTION,
  });
}

async function freshRebuild(replacements) {
  const rebuilt = await openLocalIndex(createMemoryIndexFile());
  if (replacements.length > 0) {
    await rebuilt.replaceScopes(replacements);
  }
  return rebuilt;
}

function assertStoredWithoutSession(file) {
  const raw = file.raw();
  assert.ok(raw !== undefined, "index file should have persisted text");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  for (const record of parsed.records) {
    assert.equal(record.entry.mayBeSaved, true);
    assert.notEqual(record.scope, SESSION_SCOPE);
  }
  assert.equal(
    raw.includes(SESSION_KEYWORD),
    false,
    "session-only metadata must not be written to storage",
  );
  assert.equal(
    raw.includes("session-source"),
    false,
    "session-only source must not be written to storage",
  );
}

function assertSearchState(entries, expected, label) {
  assert.equal(
    searchIndex(entries, { text: TASK_KEYWORD }).total,
    expected.tasks ? 1 : 0,
    `${label}: task text search`,
  );
  assert.equal(
    searchIndex(entries, {
      filters: { task: `${TASK_VERB} ${TASK_KEYWORD}` },
    }).total,
    expected.tasks ? 1 : 0,
    `${label}: task filter search`,
  );

  assert.equal(
    searchIndex(entries, { text: USE_CASE_KEYWORD }).total,
    expected.useCases ? 1 : 0,
    `${label}: useCase text search`,
  );
  assert.equal(
    searchIndex(entries, { filters: { useCase: USE_CASE_KEYWORD } }).total,
    expected.useCases ? 1 : 0,
    `${label}: useCase filter search`,
  );

  assert.equal(
    searchIndex(entries, { text: CATEGORY_VALUE }).total,
    expected.category ? 1 : 0,
    `${label}: category text search`,
  );
  assert.equal(
    searchIndex(entries, { filters: { category: CATEGORY_VALUE } }).total,
    expected.category ? 1 : 0,
    `${label}: category filter search`,
  );

  assert.equal(
    searchIndex(entries, { text: SESSION_KEYWORD }).total,
    expected.session ? 1 : 0,
    `${label}: session-only description search`,
  );

  assert.deepEqual(
    searchIndex(entries, { text: NEIGHBOUR_KEYWORD }).hits.map((hit) => hit.id),
    [NEIGHBOUR_ID],
    `${label}: neighbour entry should keep matching`,
  );
}

function assertSurvivingProvenance(entry, expected, label) {
  if (expected.tasks) {
    assert.deepEqual(
      entry.tasks,
      {
        value: [{ verb: TASK_VERB, object: TASK_OBJECT }],
        origin: "worked-out",
      },
      `${label}: tasks should keep worked-out provenance`,
    );
  } else {
    assert.equal(entry.tasks, undefined, `${label}: tasks should be absent`);
  }

  if (expected.useCases) {
    assert.deepEqual(
      entry.useCases,
      { value: [USE_CASE_TEXT], origin: "stated" },
      `${label}: useCases should keep stated provenance`,
    );
  } else {
    assert.equal(
      entry.useCases,
      undefined,
      `${label}: useCases should be absent`,
    );
  }

  if (expected.category) {
    assert.deepEqual(
      entry.category,
      { value: CATEGORY_VALUE, origin: "worked-out" },
      `${label}: category should keep worked-out provenance`,
    );
  } else {
    assert.equal(
      entry.category,
      undefined,
      `${label}: category should be absent`,
    );
  }
}

test("retires optional fields across revisions when contributing scopes drop entries", async (t) => {
  const file = createMemoryIndexFile();
  const live = await openLocalIndex(file);
  const neighbour = neighbourEntry();

  // Add a session-only contribution before replacing the durable scopes.
  await live.add(SESSION_SCOPE, [sessionEntry(false)]);

  const steps = [
    {
      label: "initial three scopes with session-only overlay",
      replacements: [
        { scope: TASKS_SCOPE, entries: [tasksEntry()] },
        { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
        { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      hasSharedSaved: true,
      expected: { tasks: true, useCases: true, category: true },
      outsideScopeChecks: [
        {
          excludeScope: TASKS_SCOPE,
          rebuildScopes: [
            { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
            { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
            { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
          ],
        },
        {
          excludeScope: USE_CASES_SCOPE,
          rebuildScopes: [
            { scope: TASKS_SCOPE, entries: [tasksEntry()] },
            { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
            { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
          ],
        },
      ],
    },
    {
      label: "revision 1: tasks scope removed",
      replacements: [
        { scope: TASKS_SCOPE, entries: [] },
        { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
        { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      hasSharedSaved: true,
      expected: { tasks: false, useCases: true, category: true },
      outsideScopeChecks: [
        {
          excludeScope: USE_CASES_SCOPE,
          rebuildScopes: [
            { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
            { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
          ],
        },
      ],
    },
    {
      label: "revision 2: useCases scope removed",
      replacements: [
        { scope: USE_CASES_SCOPE, entries: [] },
        { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      hasSharedSaved: true,
      expected: { tasks: false, useCases: false, category: true },
      outsideScopeChecks: [
        {
          excludeScope: CATEGORY_SCOPE,
          rebuildScopes: [{ scope: NEIGHBOUR_SCOPE, entries: [neighbour] }],
        },
      ],
    },
    {
      label: "revision 3: category scope removed",
      replacements: [
        { scope: CATEGORY_SCOPE, entries: [] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      hasSharedSaved: false,
      expected: { tasks: false, useCases: false, category: false },
      outsideScopeChecks: [
        {
          excludeScope: CATEGORY_SCOPE,
          rebuildScopes: [{ scope: NEIGHBOUR_SCOPE, entries: [neighbour] }],
        },
      ],
    },
  ];

  for (const step of steps) {
    await t.test(step.label, async () => {
      await live.replaceScopes(step.replacements);
      assertStoredWithoutSession(file);

      const rebuilt = await freshRebuild(step.replacements);
      const liveShared = live.get(SHARED_ID);
      assert.ok(liveShared, `${step.label}: live session entry still present`);
      assertSurvivingProvenance(
        liveShared,
        step.expected,
        `${step.label} live`,
      );
      assert.equal(liveShared.description, SESSION_DESCRIPTION);
      assert.equal(liveShared.mayBeSaved, true === step.hasSharedSaved);

      // Search immediately reflects disappearing fields while keeping surviving
      // fields and the live session-only description.
      assertSearchState(
        live.all(),
        { ...step.expected, session: true },
        `${step.label} live search`,
      );

      // getOutsideScope for the session scope must match only remaining saveable
      // entries from the fresh rebuild.
      assert.deepEqual(
        live.getOutsideScope(SESSION_SCOPE, SHARED_ID),
        rebuilt.get(SHARED_ID),
        `${step.label}: getOutsideScope(session) matches fresh rebuild`,
      );

      for (const check of step.outsideScopeChecks) {
        const subset = await freshRebuild(check.rebuildScopes);
        assert.deepEqual(
          live.getOutsideScope(check.excludeScope, SHARED_ID),
          subset.get(SHARED_ID),
          `${step.label}: getOutsideScope(${check.excludeScope}) excludes session-only entry`,
        );
      }

      // Reopen from the in-memory IndexFile and compare get and all against the
      // fresh rebuild.
      const reopened = await openLocalIndex(file);
      assert.deepEqual(
        reopened.get(SHARED_ID),
        rebuilt.get(SHARED_ID),
        `${step.label}: reopened.get matches fresh rebuild`,
      );
      assert.deepEqual(
        reopened.all(),
        rebuilt.all(),
        `${step.label}: reopened.all matches fresh rebuild`,
      );
      assert.deepEqual(
        reopened.getOutsideScope(SESSION_SCOPE, SHARED_ID),
        rebuilt.get(SHARED_ID),
        `${step.label}: reopened.getOutsideScope(session) matches fresh rebuild`,
      );

      if (step.hasSharedSaved) {
        const details = entryDetails(reopened.all(), SHARED_ID);
        assert.ok(details);
        assertSurvivingProvenance(
          details,
          step.expected,
          `${step.label} reopened`,
        );
        assert.equal(details.description, undefined);
      } else {
        assert.equal(entryDetails(reopened.all(), SHARED_ID), undefined);
      }

      assertSearchState(
        reopened.all(),
        { ...step.expected, session: false },
        `${step.label} reopened search`,
      );
    });
  }
});

test("retires optional fields when each contributing scope replaces its entry without the field", async (t) => {
  const file = createMemoryIndexFile();
  const live = await openLocalIndex(file);

  const bareTasks = makeEntry(SHARED_ID, { sources: ["tasks-source"] });
  const bareUseCases = makeEntry(SHARED_ID, { sources: ["use-cases-source"] });
  const bareCategory = makeEntry(SHARED_ID, { sources: ["category-source"] });
  const neighbour = neighbourEntry();

  await live.replaceScopes([
    { scope: TASKS_SCOPE, entries: [tasksEntry()] },
    { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
    { scope: CATEGORY_SCOPE, entries: [categoryEntry()] },
    { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
  ]);
  await live.add(SESSION_SCOPE, [sessionEntry(true)]);

  const revisions = [
    {
      label: "category omitted from category scope",
      replacements: [{ scope: CATEGORY_SCOPE, entries: [bareCategory] }],
      rebuildScopes: [
        { scope: TASKS_SCOPE, entries: [tasksEntry()] },
        { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
        { scope: CATEGORY_SCOPE, entries: [bareCategory] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      expected: { tasks: true, useCases: true, category: false },
    },
    {
      label: "tasks omitted from tasks scope",
      replacements: [{ scope: TASKS_SCOPE, entries: [bareTasks] }],
      rebuildScopes: [
        { scope: TASKS_SCOPE, entries: [bareTasks] },
        { scope: USE_CASES_SCOPE, entries: [useCasesEntry()] },
        { scope: CATEGORY_SCOPE, entries: [bareCategory] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      expected: { tasks: false, useCases: true, category: false },
    },
    {
      label: "useCases omitted from use-cases scope",
      replacements: [{ scope: USE_CASES_SCOPE, entries: [bareUseCases] }],
      rebuildScopes: [
        { scope: TASKS_SCOPE, entries: [bareTasks] },
        { scope: USE_CASES_SCOPE, entries: [bareUseCases] },
        { scope: CATEGORY_SCOPE, entries: [bareCategory] },
        { scope: NEIGHBOUR_SCOPE, entries: [neighbour] },
      ],
      expected: { tasks: false, useCases: false, category: false },
    },
  ];

  for (const revision of revisions) {
    await t.test(revision.label, async () => {
      await live.replaceScopes(revision.replacements);
      assertStoredWithoutSession(file);

      const rebuilt = await freshRebuild(revision.rebuildScopes);
      const expectedSaved = { ...rebuilt.get(SHARED_ID), private: true };
      const liveShared = live.get(SHARED_ID);
      assert.ok(liveShared);
      assertSurvivingProvenance(
        liveShared,
        revision.expected,
        `${revision.label} live`,
      );
      assert.equal(liveShared.private, true);
      assert.deepEqual(
        live.shareable().map((entry) => entry.id),
        [NEIGHBOUR_ID],
        `${revision.label}: private session overlay keeps live entry unshareable`,
      );
      assertSearchState(
        live.all(),
        { ...revision.expected, session: true },
        `${revision.label} live search`,
      );

      assert.deepEqual(
        live.getOutsideScope(SESSION_SCOPE, SHARED_ID),
        expectedSaved,
        `${revision.label}: getOutsideScope(session) matches saveable rebuild with propagated privacy`,
      );

      const reopened = await openLocalIndex(file);
      assert.deepEqual(
        reopened.get(SHARED_ID),
        expectedSaved,
        `${revision.label}: reopened.get matches fresh rebuild with propagated privacy`,
      );
      assert.deepEqual(
        reopened.all(),
        rebuilt
          .all()
          .map((entry) =>
            entry.id === SHARED_ID ? { ...entry, private: true } : entry,
          ),
        `${revision.label}: reopened.all matches fresh rebuild with propagated privacy`,
      );
      assert.deepEqual(
        reopened.shareable().map((entry) => entry.id),
        [NEIGHBOUR_ID],
        `${revision.label}: reopened shareable excludes private entry`,
      );
      assertSearchState(
        reopened.all(),
        { ...revision.expected, session: false },
        `${revision.label} reopened search`,
      );
    });
  }
});
