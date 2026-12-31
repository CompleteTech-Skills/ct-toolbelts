import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

type NoticeCategory = {
  readonly id: string;
  readonly title: string;
  readonly notices: readonly {
    readonly notice: UpdateNotice;
    readonly index: number;
  }[];
};

function categoryFor(notice: UpdateNotice): number {
  if (notice.changesUrl !== null) return 0;
  if (notice.kind === "tool" && notice.changedFields.length > 0) return 1;
  return 2;
}

function identity(notice: UpdateNotice): string {
  return notice.kind === "tool" && notice.server !== null
    ? `${notice.name} on server ${notice.server}`
    : notice.name;
}

function noticeDetail(notice: UpdateNotice, index: number): ViewNode {
  const id = `notice-${index}`;
  return el(
    "li",
    { id },
    el("h3", {}, `${notice.kind}: ${identity(notice)}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, notice.previousVersion),
      "; current version: ",
      el("code", {}, notice.currentVersion),
      ".",
    ),
    ...(notice.kind === "tool" && notice.changedFields.length > 0
      ? [el("p", {}, "Changed fields: ", notice.changedFields.join(", "), ".")]
      : []),
    ...(notice.changesUrl === null
      ? []
      : [
          el("p", {}, el("a", { href: notice.changesUrl }, "Compare versions")),
        ]),
    el("p", {}, el("a", { href: "#notice-list" }, "Return to all notices")),
  );
}

/** Summarize the comparison evidence already present in update notices. */
export function noticeComparisonAvailability(
  notices: readonly UpdateNotice[] | null | undefined,
): ViewElement | null {
  if (notices === null || notices === undefined || notices.length === 0) {
    return null;
  }

  const categories: NoticeCategory[] = [
    {
      id: "repository-comparisons",
      title: "Repository comparison links",
      notices: [],
    },
    {
      id: "tool-field-changes",
      title: "Tool changes with field details",
      notices: [],
    },
    {
      id: "version-evidence-only",
      title: "Version evidence only",
      notices: [],
    },
  ];
  const grouped = categories.map(
    () => [] as { notice: UpdateNotice; index: number }[],
  );
  notices.forEach((notice, index) =>
    grouped[categoryFor(notice)]!.push({ notice, index }),
  );

  const populated = categories.map((category, index) => ({
    ...category,
    notices: grouped[index]!,
  }));
  const summary = el(
    "section",
    {},
    el("h2", {}, "Update comparison availability"),
    el(
      "ul",
      {},
      ...populated.map((category) =>
        el(
          "li",
          {},
          el(
            "a",
            { href: `#${category.id}` },
            `${category.title}: ${category.notices.length}`,
          ),
        ),
      ),
    ),
  );
  const details = populated.map((category) =>
    el(
      "section",
      { id: category.id },
      el("h2", {}, category.title),
      category.notices.length === 0
        ? el("p", {}, "No notices in this category.")
        : el(
            "ul",
            {},
            ...category.notices.map(({ notice, index }) =>
              noticeDetail(notice, index),
            ),
          ),
      el("p", {}, el("a", { href: "#notice-list" }, "Return to all notices")),
    ),
  );

  return el(
    "section",
    {},
    summary,
    el("div", { id: "notice-list" }, ...details),
  );
}
