import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceListRevisionActivityView } from "../packages/picker/src/source-list-revision-activity.ts";

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function sectionRows(view, heading) {
  const index = view.body.findIndex(
    (node) => node.tag === "h2" && text(node) === heading,
  );
  assert.notEqual(index, -1, `missing section: ${heading}`);
  return view.body[index + 1].children.map(({ children }) => ({
    name: text(elements(children, "strong")[0]),
    id: text(elements(children, "code")[0]),
    details: elements(children, "dd").map(text),
  }));
}

function assertInformational(view) {
  assert.deepEqual(elements(view.body, "form"), []);
  assert.deepEqual(elements(view.body, "button"), []);
  assert.deepEqual(elements(view.body, "input"), []);
}

const catalogBase = {
  id: "catalog",
  name: "Catalog",
  connector: "skillsmp",
  baseUrl: "https://catalog-old.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
};

const disabledNamesake = {
  id: "catalog-shadow",
  name: "Catalog",
  connector: "skills-directory",
  baseUrl: "https://shadow.example",
  enabled: false,
  saveResults: false,
};

const freshSite = {
  id: "fresh-site",
  name: "Fresh Site",
  connector: "skills.sh",
  baseUrl: "https://fresh.example",
  enabled: true,
  saveResults: false,
};

const listAt = (revision, sources) => ({ format: 1, revision, sources });

test("disabled retained site with pending replacement, namesake, reenable, withdrawal, failed update, and reopen", async () => {
  const initialState = {
    list: listAt(1, [catalogBase, disabledNamesake]),
    waiting: [],
  };

  // Revision 2: address change disables the retained entry while proposing a replacement
  // and adding a separate new waiting site.
  const disabledUpdate = applySourceUpdate(
    initialState,
    listAt(2, [
      {
        ...catalogBase,
        baseUrl: "https://catalog-new.example",
        enabled: false,
      },
      disabledNamesake,
      freshSite,
    ]),
  );
  const beforeView = structuredClone(disabledUpdate);
  const disabledView = sourceListRevisionActivityView(disabledUpdate);
  assert.deepEqual(disabledUpdate, beforeView);
  assertInformational(disabledView);
  assert.equal(
    text(disabledView.body[0]),
    "Retained list revision 2. 0 active sites; 2 disabled.",
  );
  assert.equal(disabledView.announcement, "2 disabled, 2 waiting for review");
  assert.deepEqual(sectionRows(disabledView, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
    {
      name: "Catalog",
      id: "catalog-shadow",
      details: ["https://shadow.example", "Disabled"],
    },
  ]);
  assert.deepEqual(sectionRows(disabledView, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-new.example",
        "Replacement waiting for review; not active",
      ],
    },
    {
      name: "Fresh Site",
      id: "fresh-site",
      details: ["https://fresh.example", "Waiting for review; not active"],
    },
  ]);
  assert.doesNotMatch(renderNodes(disabledView.body), /remains active/i);

  // Revision 3: reenable the retained entry while its connector/address replacement stays pending.
  const reenabledUpdate = applySourceUpdate(
    disabledUpdate.state,
    listAt(3, [
      {
        ...catalogBase,
        connector: "skills-directory",
        baseUrl: "https://catalog-new.example",
        enabled: true,
      },
      disabledNamesake,
      freshSite,
    ]),
  );
  const reenabledView = sourceListRevisionActivityView(reenabledUpdate);
  assertInformational(reenabledView);
  assert.equal(
    text(reenabledView.body[0]),
    "Retained list revision 3. 1 active site; 1 disabled.",
  );
  assert.equal(
    reenabledView.announcement,
    "1 enabled site, 1 disabled, 2 waiting for review",
  );
  assert.deepEqual(sectionRows(reenabledView, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Active; current entry remains active while replacement waits for review",
      ],
    },
    {
      name: "Catalog",
      id: "catalog-shadow",
      details: ["https://shadow.example", "Disabled"],
    },
  ]);
  assert.deepEqual(sectionRows(reenabledView, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-new.example",
        "Replacement waiting for review; not active",
      ],
    },
    {
      name: "Fresh Site",
      id: "fresh-site",
      details: ["https://fresh.example", "Waiting for review; not active"],
    },
  ]);

  // Revision 4: disable retained entry again and withdraw the new-site proposal.
  const withdrawnUpdate = applySourceUpdate(
    reenabledUpdate.state,
    listAt(4, [
      {
        ...catalogBase,
        baseUrl: "https://catalog-v3.example",
        enabled: false,
      },
      disabledNamesake,
    ]),
  );
  assert.equal(
    withdrawnUpdate.state.waiting.some((entry) => entry.id === "fresh-site"),
    false,
  );
  const withdrawnView = sourceListRevisionActivityView(withdrawnUpdate);
  assertInformational(withdrawnView);
  assert.equal(
    text(withdrawnView.body[0]),
    "Retained list revision 4. 0 active sites; 2 disabled.",
  );
  assert.equal(withdrawnView.announcement, "2 disabled, 1 waiting for review");
  assert.deepEqual(sectionRows(withdrawnView, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
    {
      name: "Catalog",
      id: "catalog-shadow",
      details: ["https://shadow.example", "Disabled"],
    },
  ]);
  assert.deepEqual(sectionRows(withdrawnView, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-v3.example",
        "Replacement waiting for review; not active",
      ],
    },
  ]);

  // Withdrawn proposal accompanied by a removed notice updates both body and announcement.
  const withdrawnWithNoticeView = sourceListRevisionActivityView({
    state: withdrawnUpdate.state,
    notices: [
      ...withdrawnUpdate.notices,
      {
        kind: "removed",
        id: "fresh-site",
        message: "Fresh Site proposal was withdrawn.",
      },
    ],
  });
  assert.equal(
    withdrawnWithNoticeView.announcement,
    "2 disabled, 1 waiting for review, 1 removed",
  );
  assert.match(
    renderNodes(withdrawnWithNoticeView.body),
    /<code>fresh-site<\/code>: Fresh Site proposal was withdrawn\./,
  );

  // Failed remote update keeps the last good saved state at revision 4.
  let savedText = JSON.stringify(withdrawnUpdate.state);
  const saveCalls = [];
  const failedLoad = await loadSources({
    readSaved: async () => savedText,
    save: async (next) => {
      saveCalls.push(next);
      savedText = next;
    },
    fetchText: async () => {
      throw new Error("network unavailable");
    },
  });
  assert.deepEqual(saveCalls, []);
  const failedView = sourceListRevisionActivityView(failedLoad);
  assertInformational(failedView);
  assert.equal(
    text(failedView.body[0]),
    "Retained list revision 4. 0 active sites; 2 disabled.",
  );
  assert.equal(
    failedView.announcement,
    "2 disabled, 1 waiting for review, 1 read failures",
  );
  assert.deepEqual(sectionRows(failedView, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
    {
      name: "Catalog",
      id: "catalog-shadow",
      details: ["https://shadow.example", "Disabled"],
    },
  ]);
  assert.deepEqual(sectionRows(failedView, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-v3.example",
        "Replacement waiting for review; not active",
      ],
    },
  ]);
  assert.match(renderNodes(failedView.body), /Source update read failed/);

  // Reopening the last good state offline preserves revision 4, row statuses, and summary.
  const reopenedLoad = await loadSources({
    readSaved: async () => savedText,
    save: async () => {
      assert.fail("reopening unchanged last good state must not save");
    },
  });
  const reopenedView = sourceListRevisionActivityView(reopenedLoad);
  assertInformational(reopenedView);
  assert.equal(
    text(reopenedView.body[0]),
    "Retained list revision 4. 0 active sites; 2 disabled.",
  );
  assert.equal(reopenedView.announcement, "2 disabled, 1 waiting for review");
  assert.deepEqual(sectionRows(reopenedView, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
    {
      name: "Catalog",
      id: "catalog-shadow",
      details: ["https://shadow.example", "Disabled"],
    },
  ]);
  assert.deepEqual(sectionRows(reopenedView, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-v3.example",
        "Replacement waiting for review; not active",
      ],
    },
  ]);
  assert.doesNotMatch(renderNodes(reopenedView.body), /remains active/i);
});

test("connector change leaving retained site disabled and unopted lobehub both report disabled", () => {
  const lobehub = {
    id: "lobehub",
    name: "LobeHub",
    connector: "lobehub",
    baseUrl: "https://market.lobehub.com",
    enabled: false,
    saveResults: false,
  };
  const initialState = {
    list: listAt(1, [catalogBase, lobehub]),
    waiting: [],
    lobehubAvailability: { lobehub: true },
  };

  // Catalog gets a connector change with enabled: false.
  // LobeHub gets an address change with enabled: true, but without local opt-in it stays disabled.
  const updated = applySourceUpdate(
    initialState,
    listAt(2, [
      { ...catalogBase, connector: "skills-directory", enabled: false },
      { ...lobehub, baseUrl: "https://lobehub-next.example", enabled: true },
    ]),
  );
  const view = sourceListRevisionActivityView(updated);
  assertInformational(view);
  assert.equal(
    text(view.body[0]),
    "Retained list revision 2. 0 active sites; 2 disabled.",
  );
  assert.equal(view.announcement, "2 disabled, 2 waiting for review");
  assert.deepEqual(sectionRows(view, "Active and disabled sites"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
    {
      name: "LobeHub",
      id: "lobehub",
      details: [
        "https://market.lobehub.com",
        "Disabled; current entry remains disabled while replacement waits for review",
      ],
    },
  ]);
  assert.deepEqual(sectionRows(view, "Waiting for review"), [
    {
      name: "Catalog",
      id: "catalog",
      details: [
        "https://catalog-old.example",
        "Replacement waiting for review; not active",
      ],
    },
    {
      name: "LobeHub",
      id: "lobehub",
      details: [
        "https://lobehub-next.example",
        "Replacement waiting for review; not active",
      ],
    },
  ]);
  assert.doesNotMatch(renderNodes(view.body), /remains active/i);
});
