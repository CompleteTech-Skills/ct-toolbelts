/** Exact, read-only search across both version fields of current update warnings. */

import {
  OPEN_CHANGE_COMPARISON_ACTION,
  type NoticeUnreadChangeReturnState,
  type ResolvedUnreadChange,
} from "./notice-unread-change-return.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const FIND_NOTICE_VERSION_ACTION = "find-notice-version";

export type NoticeVersionSide = "previous" | "current";

export type NoticeVersionFindResult = {
  readonly entry: ResolvedUnreadChange;
  readonly sides: readonly NoticeVersionSide[];
};

export type NoticeVersionFindState = {
  readonly query: string;
  readonly results: readonly NoticeVersionFindResult[];
  readonly view: PickerView;
};

/** Return current warnings whose complete previous or current version equals the query. */
export function findNoticeVersions(
  state: NoticeUnreadChangeReturnState,
  query: string,
): readonly NoticeVersionFindResult[] {
  if (query.length === 0) return Object.freeze([]);

  const results: NoticeVersionFindResult[] = [];
  for (const entry of state.entries) {
    const sides: NoticeVersionSide[] = [];
    if (entry.previousVersion === query) sides.push("previous");
    if (entry.currentVersion === query) sides.push("current");
    if (sides.length > 0) {
      results.push(Object.freeze({ entry, sides: Object.freeze(sides) }));
    }
  }
  return Object.freeze(results);
}

/** Apply the read-only exact-version search action to the current unread list. */
export function applyNoticeVersionFindAction(
  state: NoticeUnreadChangeReturnState,
  values: ActionValues,
): NoticeVersionFindState | null {
  if (
    values === null ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    !Array.isArray(values.action) ||
    values.action.length !== 1 ||
    values.action[0] !== FIND_NOTICE_VERSION_ACTION ||
    !Array.isArray(values.version) ||
    values.version.length !== 1 ||
    typeof values.version[0] !== "string"
  ) {
    return null;
  }

  const query = values.version[0];
  const results = findNoticeVersions(state, query);
  return Object.freeze({
    query,
    results,
    view: renderNoticeVersionFindView(results, query),
  });
}

function targetLabel(entry: ResolvedUnreadChange): string {
  return entry.kind === "skill"
    ? `${entry.name} (${entry.folder ?? ""}) in ${entry.repository ?? ""}`
    : `${entry.name} on server ${entry.server ?? ""}`;
}

/** Render exact matches with the existing unread detail navigation action. */
export function renderNoticeVersionFindView(
  results: readonly NoticeVersionFindResult[],
  query?: string,
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, "Update warnings matching this version"),
    el(
      "p",
      {},
      "Matches are exact and include previous and current versions. Searching does not mark warnings as read.",
    ),
    actionForm(
      FIND_NOTICE_VERSION_ACTION,
      {},
      el("label", { for: "notice-version-query" }, "Full version"),
      el("input", {
        id: "notice-version-query",
        name: "version",
        type: "search",
        required: true,
        autocomplete: "off",
        ...(query === undefined ? {} : { value: query }),
      }),
      el("button", { type: "submit" }, "Find warnings"),
    ),
  ];

  if (query !== undefined) {
    body.push(el("p", {}, "Version: ", el("code", {}, query)));
  }

  if (results.length === 0) {
    body.push(el("p", {}, "No current update warnings match this version."));
  } else {
    body.push(
      el(
        "ol",
        {},
        ...results.map(({ entry, sides }, index) => {
          const label = targetLabel(entry);
          const sideText = sides.map((side) => `${side} version`).join(" and ");
          return el(
            "li",
            { id: `version-match-${index + 1}`, "data-unread": "true" },
            el("h3", {}, `${entry.kind}: ${label}`),
            el("p", {}, `Exact match in ${sideText}.`),
            el(
              "p",
              {},
              "Previous version: ",
              el("code", {}, entry.previousVersion),
              "; current version: ",
              el("code", {}, entry.currentVersion),
              ".",
            ),
            actionForm(
              OPEN_CHANGE_COMPARISON_ACTION,
              { change: entry.changeKey },
              el("button", { type: "submit" }, "Inspect comparison"),
            ),
          );
        }),
      ),
    );
  }

  return {
    title: "Find update warnings by version",
    body,
    announcement: `${results.length} exact ${results.length === 1 ? "match" : "matches"}. Warnings remain unread.`,
  };
}
