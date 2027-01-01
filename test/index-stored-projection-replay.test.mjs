import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry({ id, name = id, version, provider, task, mayBeSaved = true }) {
  return {
    id,
    name,
    ...(version === undefined ? {} : { version }),
    ...(provider === undefined ? {} : { provider: marked(provider) }),
    ...(task === undefined
      ? {}
      : { tasks: marked([{ verb: "inspect", object: task }]) }),
    kind: marked("skill"),
    sources: marked([provider ?? "synthetic"]),
    private: false,
    mayBeSaved,
  };
}

function memoryIndexFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    serialized() {
      return text === undefined ? undefined : JSON.parse(text);
    },
  };
}

function storedEntries(entries) {
  return entries.filter((item) => item.mayBeSaved);
}

function storageProjection(value) {
  if (!Array.isArray(value)) return value;
  if (value.every((item) => item && typeof item.scope === "string")) {
    return value.map((item) => ({
      scope: item.scope,
      entries: storedEntries(item.entries),
    }));
  }
  return storedEntries(value);
}

test("stored projection replay matches fresh handles after every mixed publication", async () => {
  const storage = memoryIndexFile();
  const controlStorage = memoryIndexFile();
  const running = await openLocalIndex(storage);
  const storedOnly = await openLocalIndex(controlStorage);
  const sharedId = "skill:shared-provider-task";
  const transientId = "skill:session-only";
  const stableId = "skill:stable";
  const scopeA = "provider:alpha";
  const scopeB = "provider:beta";
  const scopeSession = "session:active";

  const steps = [
    {
      label: "add saveable and transient overlaps",
      apply: async (index, project) => {
        const durable = entry({
          id: sharedId,
          name: "Shared",
          version: "1",
          provider: "durable-alpha-v1",
          task: "durable-alpha-task-v1",
        });
        const transient = entry({
          id: transientId,
          name: "Session only",
          provider: "transient-session-provider",
          task: "transient-session-task",
          mayBeSaved: false,
        });
        const other = entry({
          id: stableId,
          version: "1",
          provider: "durable-stable",
          task: "stable-task",
        });
        await index.add(scopeA, project([durable, other]));
        await index.add(scopeSession, project([transient]));
        return { durable, transient, other };
      },
    },
    {
      label: "refresh scope with changed provider and task",
      apply: async (index, project) => {
        const refreshed = entry({
          id: sharedId,
          name: "Shared",
          version: "2",
          provider: "durable-alpha-v2",
          task: "durable-alpha-task-v2",
        });
        await index.refresh(scopeA, project([refreshed]));
        return { refreshed };
      },
    },
    {
      label: "add a saveable copy in the second provider",
      apply: async (index, project) => {
        const beta = entry({
          id: sharedId,
          name: "Shared",
          version: "2",
          provider: "durable-beta-v2",
          task: "durable-beta-task-v2",
        });
        await index.add(scopeB, project([beta]));
        return { beta };
      },
    },
    {
      label: "batch exchanges the saveable version between scopes",
      apply: async (index, project) => {
        const alphaTransient = entry({
          id: sharedId,
          name: "Shared",
          version: "3",
          provider: "transient-alpha-v3",
          task: "transient-alpha-task-v3",
          mayBeSaved: false,
        });
        const betaSaved = entry({
          id: sharedId,
          name: "Shared",
          version: "3",
          provider: "durable-beta-v3",
          task: "durable-beta-task-v3",
        });
        await index.replaceScopes(
          project([
            { scope: scopeA, entries: [alphaTransient] },
            { scope: scopeB, entries: [betaSaved] },
          ]),
        );
        return { alphaTransient, betaSaved };
      },
    },
    {
      label: "remove the saveable copy and retain only session data in memory",
      apply: async (index, project) => {
        await index.replaceScope(scopeB, project([]));
        return {};
      },
    },
  ];

  let sessionEntry;
  let latestTransientShared;
  for (const step of steps) {
    const capture = await step.apply(running, (value) => value);
    await step.apply(storedOnly, storageProjection);

    if (capture.transient) sessionEntry = capture.transient;
    if (capture.alphaTransient) latestTransientShared = capture.alphaTransient;

    const reopened = await openLocalIndex(storage);
    assert.deepEqual(
      reopened.all(),
      storedOnly.all(),
      `${step.label}: all stored entries match`,
    );
    assert.deepEqual(
      reopened.shareable(),
      storedOnly.shareable(),
      `${step.label}: shareable stored entries match`,
    );
    for (const id of [sharedId, transientId, stableId]) {
      assert.deepEqual(
        reopened.get(id),
        storedOnly.get(id),
        `${step.label}: get(${id}) matches`,
      );
      for (const scope of [scopeA, scopeB, scopeSession]) {
        assert.deepEqual(
          reopened.getOutsideScope(scope, id),
          storedOnly.getOutsideScope(scope, id),
          `${step.label}: getOutsideScope(${scope}, ${id}) matches`,
        );
      }
    }

    assert.ok(
      running.get(transientId),
      `${step.label}: session entry remains active`,
    );
    if (latestTransientShared) {
      assert.ok(
        running
          .get(sharedId)
          ?.sources.value.includes(latestTransientShared.provider.value),
        `${step.label}: overlapping transient source remains active`,
      );
    }
    const serialized = JSON.stringify(storage.serialized());
    assert.equal(serialized.includes("transient-session"), false);
    assert.equal(serialized.includes("transient-alpha"), false);
    assert.equal(serialized.includes("transient-alpha-task"), false);
  }

  assert.deepEqual(running.get(transientId), sessionEntry);
  assert.ok(
    running.get(sharedId)?.sources.value.includes("transient-alpha-v3"),
  );
  assert.equal((await openLocalIndex(storage)).get(transientId), undefined);
  assert.equal((await openLocalIndex(storage)).get(sharedId), undefined);
});
