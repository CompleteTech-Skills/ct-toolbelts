/** Read-only navigation from a full version match to its folder comparison. */

import type { CompareCachedSkillFolderRevisionsFn } from "./notice-folder-change-evidence.ts";
import { bindNoticeReviewChanges } from "./notice-review-binding.ts";
import {
  buildNoticeSharedLinkFolderStatus,
  type NoticeSharedLinkFolderStatusInput,
  type NoticeSharedLinkFolderStatusResult,
} from "./notice-shared-link-folder-status.ts";
import {
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
  type NoticeUnreadChangeInput,
} from "./notice-unread-change-return.ts";
import {
  FIND_NOTICE_VERSION_ACTION,
  findNoticeVersions,
  renderNoticeVersionFindView,
  type NoticeVersionFindResult,
  type NoticeVersionFindState,
} from "./notice-version-find.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type VersionMatchFolderComparisonInput = Pick<
  NoticeSharedLinkFolderStatusInput,
  "rows" | "binding" | "cacheRoot"
> & {
  readonly compareRevisions: CompareCachedSkillFolderRevisionsFn;
};

type FolderEvidence = NoticeSharedLinkFolderStatusResult["folderEvidence"];

export type VersionMatchFolderComparisonState = NoticeVersionFindState &
  (
    | {
        readonly mode: "search";
        readonly selected: NoticeVersionFindResult | null;
        readonly folderEvidence: readonly [];
      }
    | {
        readonly mode: "detail";
        readonly selected: NoticeVersionFindResult;
        readonly folderEvidence: FolderEvidence;
      }
  );

// Use the complete review for binding before filtering. Duplicate rows or
// evidence must never become unique just because the search hid a conflict.
function matches(
  { rows, binding }: VersionMatchFolderComparisonInput,
  query: string,
): readonly NoticeVersionFindResult[] {
  if (!rows || !binding) return Object.freeze([]);
  const changes = bindNoticeReviewChanges(rows, binding);
  const folders = new Map<string, string>();
  for (const { identity } of binding.evidence) {
    if (identity.kind === "skill") {
      folders.set(
        JSON.stringify(["skill", identity.repo, identity.path]),
        identity.path,
      );
    }
  }
  const warnings: NoticeUnreadChangeInput[] = [];
  for (const { id, decision } of rows) {
    const changedItem = changes.get(id);
    if (!changedItem) continue;
    const folder = folders.get(id);
    if (changedItem.kind === "skill" && !folder?.trim()) continue;
    warnings.push({ decision, changedItem, folder });
  }
  return findNoticeVersions(createNoticeUnreadChangeReturn(warnings), query);
}

function label({ entry }: NoticeVersionFindResult): string {
  return entry.kind === "skill"
    ? `${entry.name} (${entry.folder}) in ${entry.repository}`
    : `${entry.name} on server ${entry.server}`;
}

function markLastViewed(node: ViewNode, index: number): ViewNode {
  if (typeof node === "string" || node.tag !== "ol") return node;
  const row = node.children[index];
  if (!row || typeof row === "string") return node;
  const children = [...node.children];
  children[index] = el(
    row.tag,
    { ...row.attrs, "aria-current": "true" },
    el("strong", {}, "Last viewed"),
    ...row.children,
  );
  return { ...node, children };
}

function searchState(
  query: string,
  results: readonly NoticeVersionFindResult[],
  previous?: NoticeVersionFindResult,
): VersionMatchFolderComparisonState {
  const view = renderNoticeVersionFindView(results, query);
  // The change key contains the item and both ordered versions. With the
  // same query it can only restore the original side, even after a reorder.
  const index = previous
    ? results.findIndex(
        ({ entry }) => entry.changeKey === previous.entry.changeKey,
      )
    : -1;
  const selected = results[index] ?? null;
  if (previous) {
    const side = previous.sides[0];
    const message = selected
      ? `Returned to the ${side} version match for ${label(selected)}, result ${index + 1} of ${results.length}.`
      : `The ${side} version match for ${label(previous)} changed or disappeared. Showing the updated results.`;
    view.announcement = message;
    view.body = [
      el("p", {}, message),
      ...view.body.map((node) => markLastViewed(node, index)),
    ];
  }
  return Object.freeze({
    mode: "search",
    query,
    results,
    selected,
    folderEvidence: Object.freeze([] as const),
    view,
  });
}

/** Search only the current bound soft warnings, without reading any snapshots. */
export function createVersionMatchFolderComparison(
  input: VersionMatchFolderComparisonInput,
  query = "",
): VersionMatchFolderComparisonState {
  return searchState(query, matches(input, query));
}

async function compareFolders(
  input: VersionMatchFolderComparisonInput,
  results: readonly NoticeVersionFindResult[],
  selected: NoticeVersionFindResult,
): Promise<FolderEvidence> {
  const url = selected.entry.notice.changesUrl;
  if (url === null) return Object.freeze([]);
  if (typeof input.compareRevisions !== "function") {
    throw new TypeError("A fixture comparison function is required");
  }
  const ids = new Set(
    results
      .filter(({ entry }) => entry.notice.changesUrl === url)
      .map(({ entry }) => entry.itemKey),
  );
  const status = await buildNoticeSharedLinkFolderStatus({
    rows: input.rows?.filter((row) => ids.has(row.id)),
    binding: input.binding,
    cacheRoot: input.cacheRoot,
    compareRevisions: input.compareRevisions,
  });
  return status.folderEvidence;
}

function detailView(
  selected: NoticeVersionFindResult,
  folders: FolderEvidence,
): PickerView {
  const { entry, sides } = selected;
  const title = label(selected);
  const match = `Exact match in ${sides[0]} version.`;
  const body: ViewNode[] = [
    el("h2", {}, title),
    el("p", {}, match),
    el("p", {}, "Previous version: ", el("code", {}, entry.previousVersion)),
    el("p", {}, "Current version: ", el("code", {}, entry.currentVersion)),
  ];
  if (entry.notice.changesUrl !== null) {
    body.push(
      el(
        "p",
        {},
        el(
          "a",
          {
            href: entry.notice.changesUrl,
            "aria-label": `Compare repository versions for ${entry.repository} from ${entry.previousVersion} to ${entry.currentVersion}`,
          },
          "Compare repository versions",
        ),
      ),
      el(
        "p",
        {},
        "The link covers the whole repository. Each folder summary uses local snapshots.",
      ),
      el(
        "ul",
        {},
        ...folders.map(({ id, evidence }) => {
          const current = id === entry.itemKey;
          return el(
            "li",
            current ? { "aria-current": "true" } : {},
            ...(current ? [el("strong", {}, "Selected folder")] : []),
            el(
              "h3",
              {},
              evidence.name,
              " (",
              el("code", {}, evidence.folder),
              ")",
            ),
            el("p", {}, `Folder evidence: ${evidence.status}.`),
            el("p", {}, evidence.summaryText),
          );
        }),
      ),
    );
  } else {
    body.push(el("p", {}, entry.notice.text));
  }
  body.push(
    actionForm(
      RETURN_TO_CHANGE_LIST_ACTION,
      {},
      el("button", { type: "submit" }, "Back to version matches"),
    ),
  );
  return {
    title: "Update warning comparison",
    announcement: `${title}. ${match} Still unread.`,
    body,
  };
}

function single(values: ActionValues, key: string): string | null {
  const field = values[key];
  return Object.hasOwn(values, key) &&
    Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : null;
}

/** Recheck the displayed match against the latest review on both open and return. */
export async function applyVersionMatchFolderComparisonAction(
  state: VersionMatchFolderComparisonState,
  values: ActionValues,
  input: VersionMatchFolderComparisonInput,
): Promise<VersionMatchFolderComparisonState> {
  if (!values || typeof values !== "object" || Array.isArray(values))
    return state;
  const action = single(values, "action");
  const { query } = state;
  if (state.mode === "detail") {
    if (
      action !== RETURN_TO_CHANGE_LIST_ACTION ||
      Object.keys(values).length !== 1
    )
      return state;
    return searchState(query, matches(input, query), state.selected);
  }

  if (Object.keys(values).length !== 2) return state;
  if (action === FIND_NOTICE_VERSION_ACTION) {
    const version = single(values, "version");
    return version === null
      ? state
      : createVersionMatchFolderComparison(input, version);
  }
  if (action !== OPEN_CHANGE_COMPARISON_ACTION) return state;
  const key = single(values, "change");
  const previous = state.results.find(({ entry }) => entry.changeKey === key);
  if (!previous) return state;

  const results = matches(input, query);
  const selected = results.find(({ entry }) => entry.changeKey === key);
  if (!selected) return searchState(query, results, previous);
  const folderEvidence = await compareFolders(input, results, selected);
  return Object.freeze({
    mode: "detail",
    query,
    results,
    selected,
    folderEvidence,
    view: detailView(selected, folderEvidence),
  });
}
