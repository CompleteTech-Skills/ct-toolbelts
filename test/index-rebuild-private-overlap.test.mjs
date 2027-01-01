import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const control = {
  id: "skill:control",
  name: "Public control",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
};
const shared = {
  id: "skill:review",
  name: "Review",
  kind: marked("skill"),
  version: "1",
  mayBeSaved: true,
};
const source = {
  ...shared,
  private: false,
  sources: marked(["directory"]),
  provider: marked("Original publisher"),
  category: marked("software-development", "worked-out"),
};
const saved = {
  ...shared,
  private: true,
  sources: marked(["library"], "worked-out"),
  tasks: marked([{ verb: "review", object: "changes" }]),
  category: marked("testing-and-quality"),
};
const session = {
  ...shared,
  private: true,
  mayBeSaved: false,
  sources: marked(["session-listing"]),
  useCases: marked(["session-only review"], "worked-out"),
};

function capture(index) {
  return {
    get: index.get(shared.id),
    control: index.get(control.id),
    outsideSaved: index.getOutsideScope("saved", shared.id),
    outsideSource: index.getOutsideScope("source", shared.id),
    outsideSession: index.getOutsideScope("session", shared.id),
    all: index.all(),
    shareable: index.shareable(),
  };
}

// Outside-scope reads exclude unsavable contributions even on the live handle.
async function checkState(
  file,
  index,
  label,
  { saved, source, durable = saved ?? source, live = durable },
) {
  function expected(entry) {
    return {
      get: entry,
      control,
      outsideSaved: source,
      outsideSource: saved,
      outsideSession: durable,
      all: entry ? [control, entry] : [control],
      shareable: entry && !entry.private ? [control, entry] : [control],
    };
  }

  const current = capture(index);
  assert.deepEqual(current, expected(live), label);

  const raw = await file.read();
  assert.doesNotMatch(raw, /session/, label);
  const { records } = JSON.parse(raw);
  assert.equal(
    records.length,
    [control, saved, source].filter(Boolean).length,
    label,
  );
  for (const { entry } of records) assert.equal(entry.mayBeSaved, true, label);

  const reopened = capture(await openLocalIndex(file));
  assert.deepEqual(reopened, expected(durable), `${label} after reopen`);
  return { current, reopened };
}

test("private overlap survives scope changes and a rebuild from the remaining inputs", async (t) => {
  const folder = await realpath(
    await mkdtemp(path.join(tmpdir(), "index-overlap-")),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = nodeIndexFile(path.join(folder, "original.json"));
  const index = await openLocalIndex(file);
  const check = (label, state) => checkState(file, index, label, state);

  await index.replaceScopes([
    { scope: "catalog", entries: [control] },
    { scope: "source", entries: [source] },
  ]);
  await check("public listing", { source });

  // The session alone marks the stored listing private, without saving its fields.
  const protectedSource = { ...source, private: true };
  const withSession = {
    ...protectedSource,
    sources: marked(["session-listing", "directory"]),
    useCases: session.useCases,
  };
  await index.add("session", [session]);
  await check("private session", {
    source: protectedSource,
    live: withSession,
  });
  await index.refresh("session", []);
  await check("session withdrawn", { source: protectedSource });

  const overlap = {
    saved,
    source: protectedSource,
    durable: {
      ...saved,
      provider: source.provider,
      sources: marked(["directory", "library"], "worked-out"),
    },
  };
  await index.add("saved", [saved]);
  await check("saved category takes precedence", overlap);
  const triple = {
    ...overlap,
    live: {
      ...overlap.durable,
      sources: marked(
        ["session-listing", "directory", "library"],
        "worked-out",
      ),
      useCases: session.useCases,
    },
  };
  await index.add("session", [session]);
  await check("session restored", triple);

  await index.replaceScope("saved", []);
  await check("source category returns", {
    source: protectedSource,
    live: withSession,
  });
  await index.refresh("source", []);
  await check("only the session remains", { live: session });
  await index.replaceScope("session", []);
  await check("last contribution removed", {});

  await index.refresh("source", [source]);
  await check("fresh public listing", { source });
  await index.replaceScope("saved", [saved]);
  await check("saved privacy restored", overlap);
  await index.add("session", [session]);
  await check("all contributors restored", triple);

  // Replacing the version retires old fields from both other scopes.
  const savedV2 = {
    ...shared,
    version: "2",
    private: true,
    sources: marked(["revised-library"]),
    tasks: marked([{ verb: "review", object: "reports" }], "worked-out"),
    category: marked("other", "worked-out"),
  };
  await index.replaceScope("saved", [savedV2]);
  await check("new private version", { saved: savedV2 });

  const sourceV2 = {
    ...shared,
    version: "2",
    private: false,
    sources: marked(["revised-directory"]),
    category: marked("documents-and-files"),
  };
  const revised = {
    saved: savedV2,
    source: { ...sourceV2, private: true },
    durable: {
      ...savedV2,
      category: sourceV2.category,
      sources: marked(["revised-library", "revised-directory"]),
    },
  };
  await index.refresh("source", [sourceV2]);
  await check("public source joins private version", revised);

  const sessionV2 = { ...session, version: "2", private: false };
  const finalState = {
    ...revised,
    live: {
      ...revised.durable,
      sources: marked([
        "session-listing",
        "revised-library",
        "revised-directory",
      ]),
      useCases: sessionV2.useCases,
    },
  };
  await index.add("session", [sessionV2]);
  const original = await check(
    "public session joins private version",
    finalState,
  );

  // Replay only the surviving inputs, including the original public flags.
  const freshFile = nodeIndexFile(path.join(folder, "rebuilt.json"));
  const fresh = await openLocalIndex(freshFile);
  assert.deepEqual(fresh.all(), []);
  await fresh.replaceScopes([
    { scope: "catalog", entries: [control] },
    { scope: "saved", entries: [savedV2] },
    { scope: "source", entries: [sourceV2] },
    { scope: "session", entries: [sessionV2] },
  ]);
  const rebuilt = await checkState(freshFile, fresh, "rebuilt", finalState);
  assert.deepEqual(rebuilt, original);
});
