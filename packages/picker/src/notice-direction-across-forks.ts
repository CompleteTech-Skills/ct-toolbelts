/** Read-only comparison of soft-warning destinations that share a prior item version. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type DirectionNoticeEntry = {
  readonly notice: UpdateNotice;
  readonly folder?: string | null;
};

export type DirectionNoticeInput = UpdateNotice | DirectionNoticeEntry;

type NormalizedEntry = {
  readonly notice: UpdateNotice;
  readonly folder: string | null;
};

const comparePathPattern =
  /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function normalize(entry: DirectionNoticeInput): NormalizedEntry {
  if ("notice" in entry) {
    const folder =
      typeof entry.folder === "string" && entry.folder.trim().length > 0
        ? safeText(entry.folder.trim())
        : null;
    return { notice: entry.notice, folder };
  }
  return { notice: entry, folder: null };
}

function itemIdentity(entry: NormalizedEntry): readonly string[] {
  const { notice, folder } = entry;
  return notice.kind === "skill"
    ? [notice.kind, notice.name, folder ?? ""]
    : [notice.kind, notice.name, notice.server ?? ""];
}

function groupKey(entry: NormalizedEntry): string {
  return JSON.stringify([entry.notice.previousVersion, ...itemIdentity(entry)]);
}

function existingSkillLink(notice: UpdateNotice): string | null {
  if (notice.kind !== "skill" || notice.changesUrl === null) return null;
  let url: URL;
  try {
    url = new URL(notice.changesUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  const match = url.pathname.match(comparePathPattern);
  if (match === null) return null;
  const [, owner, repo, previous, current] = match;
  if (
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    previous !== notice.previousVersion ||
    current !== notice.currentVersion
  ) {
    return null;
  }
  return notice.changesUrl;
}

function renderDestination(entry: NormalizedEntry): ViewNode {
  const { notice, folder } = entry;
  const safeName = safeText(notice.name);
  if (notice.kind === "skill") {
    const identity = folder === null ? safeName : `${safeName} (${folder})`;
    const link = existingSkillLink(notice);
    return el(
      "li",
      {},
      el("h4", {}, `Skill destination: ${identity}`),
      ...(folder === null
        ? []
        : [el("p", {}, "Folder: ", el("code", {}, folder), ".")]),
      el(
        "p",
        {},
        "Proposed version: ",
        el("code", {}, notice.currentVersion),
        ".",
      ),
      ...(link === null
        ? [el("p", {}, "No comparison is available.")]
        : [
            el(
              "p",
              {},
              el(
                "a",
                {
                  href: link,
                  "aria-label": `Compare ${identity} from ${notice.previousVersion} to ${notice.currentVersion}`,
                },
                "Compare previous version to proposed version",
              ),
            ),
          ]),
    );
  }

  const server =
    notice.server === null ? "(server not reported)" : safeText(notice.server);
  const fields = notice.changedFields.map(safeText);
  return el(
    "li",
    {},
    el("h4", {}, `Tool destination: ${safeName} on server ${server}`),
    el(
      "p",
      {},
      "Proposed version: ",
      el("code", {}, notice.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      fields.length === 0
        ? "No comparison is available."
        : `Reported definition changes: ${fields.join(", ")}.`,
    ),
  );
}

function renderGroup(entries: readonly NormalizedEntry[]): ViewNode {
  const first = entries[0];
  const label =
    first.notice.kind === "skill"
      ? `skill ${safeText(first.notice.name)}${first.folder === null ? "" : ` in ${first.folder}`}`
      : `tool ${safeText(first.notice.name)} on server ${first.notice.server === null ? "(server not reported)" : safeText(first.notice.server)}`;
  return el(
    "li",
    {},
    el("h3", {}, `Changes from one previous ${label}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, first.notice.previousVersion),
      ".",
    ),
    el("ul", {}, ...entries.map(renderDestination)),
  );
}

/** Group existing soft-warning notices by full prior version and item identity. */
export function noticeDirectionAcrossForksSection(
  inputs: readonly DirectionNoticeInput[] | null | undefined,
): ViewElement | null {
  if (inputs === undefined || inputs === null || inputs.length === 0)
    return null;
  const groups = new Map<string, NormalizedEntry[]>();
  for (const input of inputs) {
    const entry = normalize(input);
    const key = groupKey(entry);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry]);
    else group.push(entry);
  }
  const rows = [...groups.values()].map(renderGroup);
  return el(
    "section",
    {},
    el("h2", {}, "Update directions from previous versions"),
    el("ul", {}, ...rows),
  );
}
