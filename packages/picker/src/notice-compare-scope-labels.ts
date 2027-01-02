/** Read-only picker view clarifying repository-wide comparison link scope for folder notices. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type NoticeCompareFolderFact = {
  readonly folder?: string | null;
  readonly repository?: string | null;
};

export type NoticeCompareFolderStatus =
  "provided" | "missing" | "mismatch" | "not-applicable";

export type NoticeCompareScopeItem = {
  readonly index: number;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly identity: string;
  readonly folder: string | null;
  readonly folderLabel: string | null;
  readonly folderStatus: NoticeCompareFolderStatus;
  readonly factRepository: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly destination: string | null;
  readonly isGithubCompare: boolean;
  readonly sharedCount: number;
  readonly sharedDistinctFolders: number;
  readonly sharedHasMissingFolder: boolean;
  readonly visibleLinkText: string | null;
  readonly accessibleLinkName: string | null;
  readonly scopeNote: string;
  readonly changedFields: readonly string[];
};

export type NoticeCompareSharedDestination = {
  readonly changesUrl: string;
  readonly destination: string;
  readonly noticeCount: number;
  readonly distinctFolders: readonly string[];
  readonly hasMissingFolder: boolean;
  readonly noticeIndexes: readonly number[];
  readonly explanation: string;
};

export type NoticeCompareScopeLabelsResult = {
  readonly items: readonly NoticeCompareScopeItem[];
  readonly sharedDestinations: readonly NoticeCompareSharedDestination[];
};

export type NoticeCompareScopeViewOptions = {
  readonly title?: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function optionalText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = safeText(value).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeRepository(value: string | null | undefined): string | null {
  const cleaned = optionalText(value);
  if (cleaned === null) return null;
  const withoutHost = cleaned.startsWith("github.com/")
    ? cleaned.slice("github.com/".length)
    : cleaned;
  return withoutHost.length > 0 ? withoutHost : null;
}

function parseSafeHttpsUrl(value: string | null | undefined): URL | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return null;
  }
  return url;
}

function extractDestination(changesUrl: string): {
  readonly destination: string;
  readonly isGithubCompare: boolean;
  readonly repository: string | null;
} {
  const url = parseSafeHttpsUrl(changesUrl);
  if (url === null) {
    return {
      destination: "unknown repository",
      isGithubCompare: false,
      repository: null,
    };
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const compareIndex = parts.indexOf("compare");
  if (
    url.hostname === "github.com" &&
    compareIndex === 2 &&
    parts[0] !== undefined &&
    parts[1] !== undefined
  ) {
    const repository = safeText(`${parts[0]}/${parts[1]}`);
    return {
      destination: repository,
      isGithubCompare: true,
      repository,
    };
  }
  return {
    destination: safeText(`${url.hostname}${url.pathname}`),
    isGithubCompare: false,
    repository: null,
  };
}

function formatFolderLabel(folder: string): string {
  return folder === "." ? "Root folder (.)" : folder;
}

function noticeIdentity(
  kind: "skill" | "tool",
  name: string,
  server: string | null,
): string {
  return kind === "tool" && server !== null
    ? `${name} on server ${server}`
    : name;
}

function buildLinkTexts(params: {
  readonly kind: "skill" | "tool";
  readonly identity: string;
  readonly folderLabel: string | null;
  readonly folderStatus: NoticeCompareFolderStatus;
  readonly destination: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly sharedCount: number;
  readonly sharedDistinctFolders: number;
}): {
  readonly visibleLinkText: string;
  readonly accessibleLinkName: string;
} {
  const scopePart =
    params.kind === "skill"
      ? params.folderStatus === "provided" && params.folderLabel !== null
        ? `for skill ${params.identity} in folder ${params.folderLabel}`
        : params.folderStatus === "mismatch"
          ? `for skill ${params.identity} (folder repository mismatch)`
          : `for skill ${params.identity} (folder not provided)`
      : `for tool ${params.identity}`;

  const visibleLinkText = `Compare repository-wide changes in ${params.destination} ${scopePart} from ${params.previousVersion} to ${params.currentVersion}`;

  if (params.sharedCount > 1) {
    const folderNote =
      params.sharedDistinctFolders > 0
        ? ` across ${params.sharedDistinctFolders} distinct ${params.sharedDistinctFolders === 1 ? "folder" : "folders"}`
        : "";
    const accessibleLinkName = `${visibleLinkText} (shared destination used by ${params.sharedCount} notices${folderNote})`;
    return { visibleLinkText, accessibleLinkName };
  }

  return { visibleLinkText, accessibleLinkName: visibleLinkText };
}

function buildScopeNote(params: {
  readonly kind: "skill" | "tool";
  readonly changesUrl: string | null;
  readonly destination: string | null;
  readonly folderStatus: NoticeCompareFolderStatus;
  readonly folderLabel: string | null;
  readonly factRepository: string | null;
  readonly sharedCount: number;
  readonly sharedDistinctFolders: number;
  readonly sharedHasMissingFolder: boolean;
}): string {
  if (params.changesUrl === null) {
    return params.kind === "tool"
      ? "No comparison link is available for this tool notice."
      : "No comparison link is available for this notice.";
  }

  const dest = params.destination ?? "this repository";
  const parts: string[] = [
    `This link opens a repository-wide comparison for ${dest} between both exact versions shown above, not a folder-only diff.`,
  ];

  if (params.kind === "skill") {
    if (params.folderStatus === "missing") {
      parts.push(
        "Folder evidence is missing for this skill notice, so the affected folder inside the repository is not named.",
      );
    } else if (params.folderStatus === "mismatch") {
      const repoLabel =
        params.factRepository !== null ? ` (${params.factRepository})` : "";
      parts.push(
        `Supplied folder fact${repoLabel} does not match the comparison destination ${dest}; folder scope was not assumed.`,
      );
    } else if (params.folderLabel !== null) {
      parts.push(
        `This notice refers to folder ${params.folderLabel}; not every change in the repository-wide comparison necessarily concerns this skill or folder.`,
      );
    }
  }

  if (params.sharedCount > 1) {
    const folderSummary =
      params.sharedDistinctFolders === 0
        ? ""
        : ` covering ${params.sharedDistinctFolders} distinct ${params.sharedDistinctFolders === 1 ? "folder" : "folders"}`;
    const missingNote = params.sharedHasMissingFolder
      ? " (including at least one notice with missing folder evidence)"
      : "";
    parts.push(
      `This exact comparison destination is shared by ${params.sharedCount} notices${folderSummary}${missingNote}; do not assume every change shown there concerns each skill.`,
    );
  }

  return parts.join(" ");
}

type PreliminaryItem = {
  readonly index: number;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly identity: string;
  readonly folder: string | null;
  readonly folderLabel: string | null;
  readonly folderStatus: NoticeCompareFolderStatus;
  readonly factRepository: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly destination: string | null;
  readonly isGithubCompare: boolean;
  readonly changedFields: readonly string[];
};

/**
 * Compose existing update notices and positional folder facts into labeled
 * comparison scope records. Matches folder facts strictly by index (never by
 * skill name), preserves exact full versions and exact comparison URLs
 * (keeping reversed version pairs distinct), and never makes network requests
 * or invents URLs.
 */
export function buildNoticeCompareScopeLabels(
  notices: readonly UpdateNotice[] | null | undefined,
  folderFacts?: readonly (NoticeCompareFolderFact | null | undefined)[] | null,
): NoticeCompareScopeLabelsResult {
  if (notices === null || notices === undefined || notices.length === 0) {
    return Object.freeze({
      items: Object.freeze([]),
      sharedDestinations: Object.freeze([]),
    });
  }

  const preliminary: PreliminaryItem[] = notices.map((notice, index) => {
    const kind = notice.kind;
    const name = safeText(notice.name);
    const server = kind === "tool" ? optionalText(notice.server) : null;
    const identity = noticeIdentity(kind, name, server);
    const previousVersion = safeText(notice.previousVersion);
    const currentVersion = safeText(notice.currentVersion);
    const rawUrl = optionalText(notice.changesUrl);
    const parsedUrl = parseSafeHttpsUrl(rawUrl);
    const changesUrl = parsedUrl !== null ? rawUrl : null;
    const parsedDest =
      changesUrl !== null ? extractDestination(changesUrl) : null;
    const changedFields = Object.freeze(
      (notice.changedFields ?? [])
        .filter((field): field is string => typeof field === "string")
        .map((field) => safeText(field).trim())
        .filter((field) => field.length > 0),
    );

    const fact = folderFacts?.[index] ?? null;
    const rawFolder = fact !== null ? optionalText(fact.folder) : null;
    const factRepository =
      fact !== null ? normalizeRepository(fact.repository) : null;

    let folder: string | null = null;
    let folderLabel: string | null = null;
    let folderStatus: NoticeCompareFolderStatus;

    if (kind === "tool") {
      folderStatus = "not-applicable";
    } else if (rawFolder === null) {
      folderStatus = "missing";
    } else if (
      factRepository !== null &&
      parsedDest?.repository !== null &&
      parsedDest !== null &&
      factRepository.toLowerCase() !== parsedDest.repository.toLowerCase()
    ) {
      folderStatus = "mismatch";
    } else {
      folder = rawFolder;
      folderLabel = formatFolderLabel(rawFolder);
      folderStatus = "provided";
    }

    return {
      index,
      kind,
      name,
      server,
      identity,
      folder,
      folderLabel,
      folderStatus,
      factRepository,
      previousVersion,
      currentVersion,
      changesUrl,
      destination: parsedDest?.destination ?? null,
      isGithubCompare: parsedDest?.isGithubCompare ?? false,
      changedFields,
    };
  });

  // Group strictly by exact changesUrl so reversed version pairs stay distinct.
  const groups = new Map<string, PreliminaryItem[]>();
  for (const item of preliminary) {
    if (item.changesUrl === null) continue;
    let group = groups.get(item.changesUrl);
    if (group === undefined) {
      group = [];
      groups.set(item.changesUrl, group);
    }
    group.push(item);
  }

  const sharedDestinations: NoticeCompareSharedDestination[] = [];
  for (const [changesUrl, group] of groups) {
    if (group.length < 2) continue;
    const distinctFolders = [
      ...new Set(
        group
          .filter((item) => item.folder !== null)
          .map((item) => item.folder!),
      ),
    ];
    const hasMissingFolder = group.some(
      (item) =>
        item.kind === "skill" &&
        (item.folderStatus === "missing" || item.folderStatus === "mismatch"),
    );
    const destination = group[0]!.destination ?? "unknown repository";
    const folderSummary =
      distinctFolders.length > 0
        ? ` across ${distinctFolders.length} distinct ${distinctFolders.length === 1 ? "folder" : "folders"} (${distinctFolders.map(formatFolderLabel).join(", ")})`
        : "";
    const missingSummary = hasMissingFolder
      ? " Some notices do not have matching folder evidence."
      : "";
    sharedDestinations.push(
      Object.freeze({
        changesUrl,
        destination,
        noticeCount: group.length,
        distinctFolders: Object.freeze(distinctFolders),
        hasMissingFolder,
        noticeIndexes: Object.freeze(group.map((item) => item.index)),
        explanation: `${group.length} notices share the repository-wide comparison for ${destination}${folderSummary}.${missingSummary} This comparison shows all repository changes between those exact versions; not every change necessarily concerns each skill.`,
      }),
    );
  }

  const items: NoticeCompareScopeItem[] = preliminary.map((item) => {
    const group =
      item.changesUrl !== null ? (groups.get(item.changesUrl) ?? []) : [];
    const sharedCount = group.length;
    const sharedDistinctFolders = new Set(
      group
        .filter((entry) => entry.folder !== null)
        .map((entry) => entry.folder!),
    ).size;
    const sharedHasMissingFolder = group.some(
      (entry) =>
        entry.kind === "skill" &&
        (entry.folderStatus === "missing" || entry.folderStatus === "mismatch"),
    );

    const linkTexts =
      item.changesUrl !== null
        ? buildLinkTexts({
            kind: item.kind,
            identity: item.identity,
            folderLabel: item.folderLabel,
            folderStatus: item.folderStatus,
            destination: item.destination ?? "unknown repository",
            previousVersion: item.previousVersion,
            currentVersion: item.currentVersion,
            sharedCount,
            sharedDistinctFolders,
          })
        : null;

    const scopeNote = buildScopeNote({
      kind: item.kind,
      changesUrl: item.changesUrl,
      destination: item.destination,
      folderStatus: item.folderStatus,
      folderLabel: item.folderLabel,
      factRepository: item.factRepository,
      sharedCount,
      sharedDistinctFolders,
      sharedHasMissingFolder,
    });

    return Object.freeze({
      index: item.index,
      kind: item.kind,
      name: item.name,
      server: item.server,
      identity: item.identity,
      folder: item.folder,
      folderLabel: item.folderLabel,
      folderStatus: item.folderStatus,
      factRepository: item.factRepository,
      previousVersion: item.previousVersion,
      currentVersion: item.currentVersion,
      changesUrl: item.changesUrl,
      destination: item.destination,
      isGithubCompare: item.isGithubCompare,
      sharedCount,
      sharedDistinctFolders,
      sharedHasMissingFolder,
      visibleLinkText: linkTexts?.visibleLinkText ?? null,
      accessibleLinkName: linkTexts?.accessibleLinkName ?? null,
      scopeNote,
      changedFields: item.changedFields,
    });
  });

  return Object.freeze({
    items: Object.freeze(items),
    sharedDestinations: Object.freeze(sharedDestinations),
  });
}

function renderScopeItem(item: NoticeCompareScopeItem): ViewElement {
  const headingText =
    item.kind === "skill" && item.folderLabel !== null
      ? `skill: ${item.identity} (${item.folderLabel})`
      : `${item.kind}: ${item.identity}`;

  const children: ViewNode[] = [el("h3", {}, headingText)];

  if (item.kind === "skill") {
    if (item.folderStatus === "provided" && item.folderLabel !== null) {
      children.push(
        el("p", {}, "Folder: ", el("code", {}, item.folderLabel), "."),
      );
    } else if (item.folderStatus === "mismatch") {
      children.push(
        el(
          "p",
          {},
          "Folder: Not assumed (supplied folder fact does not match the comparison destination).",
        ),
      );
    } else {
      children.push(el("p", {}, "Folder: Not provided (evidence missing)."));
    }
  }

  children.push(
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, item.previousVersion),
      "; current version: ",
      el("code", {}, item.currentVersion),
      ".",
    ),
  );

  if (item.kind === "tool" && item.changedFields.length > 0) {
    children.push(
      el("p", {}, "Changed fields: ", item.changedFields.join(", "), "."),
    );
  }

  if (
    item.changesUrl !== null &&
    item.visibleLinkText !== null &&
    item.accessibleLinkName !== null
  ) {
    children.push(
      el(
        "p",
        {},
        "Comparison destination: ",
        el("code", {}, item.destination ?? "unknown repository"),
        " (repository-wide).",
      ),
      el(
        "p",
        {},
        el(
          "a",
          {
            href: item.changesUrl,
            "aria-label": item.accessibleLinkName,
          },
          item.visibleLinkText,
        ),
      ),
    );
  }

  children.push(el("p", {}, item.scopeNote));

  return el("li", { id: `notice-compare-scope-${item.index}` }, ...children);
}

/** Render a section labeling the repository-wide scope of update comparison links. */
export function noticeCompareScopeLabelsSection(
  notices: readonly UpdateNotice[] | null | undefined,
  folderFacts?: readonly (NoticeCompareFolderFact | null | undefined)[] | null,
): ViewElement | null {
  const result = buildNoticeCompareScopeLabels(notices, folderFacts);
  if (result.items.length === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Comparison link scope for update notices"),
  ];

  if (result.sharedDestinations.length > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Shared repository comparison destinations" },
        el("h3", {}, "Shared comparison destinations"),
        el(
          "ul",
          {},
          ...result.sharedDestinations.map((group) =>
            el(
              "li",
              {},
              el("p", {}, el("strong", {}, group.destination), ": "),
              el("p", {}, group.explanation),
              el("p", {}, el("code", {}, group.changesUrl)),
            ),
          ),
        ),
      ),
    );
  }

  children.push(el("ul", {}, ...result.items.map(renderScopeItem)));

  return el(
    "section",
    { "aria-label": "Comparison link scope for update notices" },
    ...children,
  );
}

/** Compose existing update notices and supplied folder facts into a PickerView. */
export function noticeCompareScopeLabelsView(
  notices: readonly UpdateNotice[] | null | undefined,
  folderFacts?: readonly (NoticeCompareFolderFact | null | undefined)[] | null,
  options?: NoticeCompareScopeViewOptions,
): PickerView {
  const title = optionalText(options?.title) ?? "Update comparison link scope";
  const section = noticeCompareScopeLabelsSection(notices, folderFacts);
  if (section === null) {
    return {
      title,
      body: [el("p", {}, "No update notices to display.")],
      announcement: null,
    };
  }
  const result = buildNoticeCompareScopeLabels(notices, folderFacts);
  const sharedCount = result.sharedDestinations.length;
  const announcement =
    sharedCount > 0
      ? `${result.items.length} ${result.items.length === 1 ? "notice" : "notices"}; ${sharedCount} shared repository-wide comparison ${sharedCount === 1 ? "destination" : "destinations"}.`
      : `${result.items.length} ${result.items.length === 1 ? "notice" : "notices"}.`;

  return {
    title,
    body: [section],
    announcement,
  };
}
