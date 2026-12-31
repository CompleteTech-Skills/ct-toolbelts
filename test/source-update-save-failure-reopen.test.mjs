import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  applySourceUpdate,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewView } from "../packages/picker/src/source-review-actions.ts";
import {
  buildSourceProposalWithdrawalReport,
  sourceProposalWithdrawalView,
} from "../packages/picker/src/source-proposal-withdrawal.ts";

function revision(revisionNumber, mutate) {
  const sources = structuredClone(BUILT_IN_SOURCES.sources);
  mutate(sources);
  return { format: 1, revision: revisionNumber, sources };
}

function setSource(sources, id, patch) {
  const index = sources.findIndex((source) => source.id === id);
  assert.notEqual(index, -1, `expected synthetic source ${id}`);
  sources[index] = { ...sources[index], ...patch };
}

function source(state, id) {
  const entry = state.list.sources.find((item) => item.id === id);
  assert.ok(entry, `expected active source ${id}`);
  return entry;
}

function memoryStore(initialText) {
  let text = initialText;
  let saves = 0;
  return {
    readSaved: async () => text,
    save: async (next) => {
      saves += 1;
      text = next;
    },
    failSave: async () => {
      saves += 1;
      throw new Error("synthetic write failure");
    },
    getText: () => text,
    getSaves: () => saves,
    resetSaves: () => {
      saves = 0;
    },
  };
}

function findFormFields(node, matches, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    const visit = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        fields[child.attrs.name] = child.attrs.value;
      }
      for (const nested of child.children ?? []) visit(nested);
    };
    visit(node);
    if (matches(fields)) out.push(fields);
    return out;
  }
  for (const child of node.children ?? []) findFormFields(child, matches, out);
  return out;
}

test("failed source update keeps policy review in memory, reopens saved proposal offline, then withdraws it", async () => {
  const proposedAddress = "https://replacement-skillsmp.example";
  const rev2 = revision(2, (sources) => {
    setSource(sources, "skillsmp", { baseUrl: proposedAddress });
  });
  const initial = {
    list: structuredClone(BUILT_IN_SOURCES),
    waiting: [],
    lobehubAvailability: { lobehub: true },
  };
  const proposalState = applySourceUpdate(initial, rev2).state;
  const store = memoryStore(JSON.stringify(proposalState));

  const rev3 = revision(3, (sources) => {
    setSource(sources, "skillsmp", {
      baseUrl: proposedAddress,
      dailyLimit: 25,
    });
    setSource(sources, "skills.sh", {
      dailyLimit: 40,
      saveResults: false,
    });
  });
  const inMemory = await loadSources({
    readSaved: store.readSaved,
    save: store.failSave,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3);
    },
  });

  assert.equal(store.getSaves(), 1);
  assert.equal(JSON.parse(store.getText()).list.revision, 2);
  assert.equal(inMemory.state.list.revision, 3);
  assert.equal(source(inMemory.state, "skills.sh").dailyLimit, 40);
  assert.equal(source(inMemory.state, "skills.sh").saveResults, false);
  assert.equal(
    source(inMemory.state, "skillsmp").baseUrl,
    "https://skillsmp.com",
  );
  assert.deepEqual(
    inMemory.state.waiting.map(({ id, baseUrl, dailyLimit }) => ({
      id,
      baseUrl,
      dailyLimit,
    })),
    [{ id: "skillsmp", baseUrl: proposedAddress, dailyLimit: 25 }],
  );
  assert.deepEqual(
    inMemory.notices
      .filter((notice) => notice.id)
      .map(({ id, message }) => ({ id, message })),
    [
      {
        id: "skillsmp",
        message: `Address or connector changed for SkillsMP; approval is required.`,
      },
    ],
  );
  assert.equal(inMemory.notices.at(-1).kind, "save-failed");

  const inMemoryHtml = renderNodes(sourceReviewView(inMemory).body);
  assert.match(inMemoryHtml, /Save results<\/dt><dd>No/);
  assert.match(inMemoryHtml, /https:\/\/replacement-skillsmp\.example/);
  assert.match(inMemoryHtml, /Daily limit<\/dt><dd>25/);

  store.resetSaves();
  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaves(), 0);
  assert.deepEqual(reopened.notices, []);
  assert.equal(reopened.state.list.revision, 2);
  assert.equal(source(reopened.state, "skills.sh").dailyLimit, undefined);
  assert.equal(source(reopened.state, "skills.sh").saveResults, true);
  assert.equal(
    source(reopened.state, "skillsmp").baseUrl,
    "https://skillsmp.com",
  );
  assert.equal(reopened.state.waiting.length, 1);
  assert.equal(reopened.state.waiting[0].baseUrl, proposedAddress);
  const reopenedHtml = renderNodes(sourceReviewView(reopened).body);
  assert.match(reopenedHtml, /https:\/\/replacement-skillsmp\.example/);
  assert.doesNotMatch(reopenedHtml, /Daily limit<\/dt><dd>40/);

  const rev4 = revision(4, (sources) => {
    setSource(sources, "skills.sh", {
      dailyLimit: 40,
      saveResults: false,
    });
  });
  const withdrawn = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev4);
    },
  });
  assert.equal(withdrawn.state.list.revision, 4);
  assert.deepEqual(withdrawn.state.waiting, []);
  assert.equal(source(withdrawn.state, "skills.sh").dailyLimit, 40);
  assert.equal(source(withdrawn.state, "skills.sh").saveResults, false);
  assert.equal(
    source(withdrawn.state, "skillsmp").baseUrl,
    "https://skillsmp.com",
  );
  assert.ok(
    withdrawn.notices.every(
      (notice) =>
        (notice.id && notice.message.includes(notice.id)) ||
        notice.kind === "save-failed",
    ),
  );

  const withdrawal = buildSourceProposalWithdrawalReport(inMemory, withdrawn);
  assert.equal(withdrawal.hasRevisionGap, false);
  assert.equal(withdrawal.counts.revertedToActive, 1);
  assert.equal(withdrawal.outcomes[0].id, "skillsmp");
  assert.equal(
    withdrawal.outcomes[0].previousProposal.baseUrl,
    proposedAddress,
  );
  assert.equal(withdrawal.outcomes[0].nextProposal, null);
  const withdrawalHtml = renderNodes(
    sourceProposalWithdrawalView(inMemory, withdrawn).body,
  );
  assert.match(withdrawalHtml, /skillsmp/);
  assert.match(withdrawalHtml, /Withdrawn|Reverted to active destination/);
  const finalReviewHtml = renderNodes(sourceReviewView(withdrawn).body);
  assert.doesNotMatch(finalReviewHtml, /replacement-skillsmp\.example/);
  assert.equal(
    findFormFields(
      sourceReviewView(withdrawn).body,
      (fields) => fields.sourceId === "skillsmp",
    ).length,
    0,
  );
});
