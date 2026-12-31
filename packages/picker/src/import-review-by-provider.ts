/** Read-only provider summary accompanying the flat file import review. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const LOCAL_ONLY_LABEL = "Local only";

export type ImportSkillRowReference = {
  /** One-based position in the original ImportRow array, including tool rows. */
  readonly rowPosition: number;
  /** Stable row reference independent of display names. */
  readonly rowRef: string;
  readonly repo: string;
  readonly folder: string;
  readonly commit: string;
};

export type ImportSkillOwnerGroup = {
  readonly owner: string;
  readonly repositories: readonly string[];
  readonly folders: readonly string[];
  readonly revisions: readonly string[];
  readonly rows: readonly ImportSkillRowReference[];
};

export type ImportToolRowReference = {
  /** One-based position in the original ImportRow array, including skill rows. */
  readonly rowPosition: number;
  /** Stable row reference independent of display names. */
  readonly rowRef: string;
  readonly server: string;
  readonly tool: string;
  readonly address: string | null;
  readonly addressLabel: string;
  readonly fingerprint: string;
};

export type ImportToolServerGroup = {
  readonly server: string;
  readonly addresses: readonly string[];
  readonly rows: readonly ImportToolRowReference[];
};

export type ImportProviderSummary = {
  readonly skillOwners: readonly ImportSkillOwnerGroup[];
  readonly toolServers: readonly ImportToolServerGroup[];
  readonly totalRows: number;
};

type MutableOwnerGroup = {
  readonly owner: string;
  readonly repositories: string[];
  readonly seenRepositories: Set<string>;
  readonly folders: string[];
  readonly seenFolders: Set<string>;
  readonly revisions: string[];
  readonly seenRevisions: Set<string>;
  readonly rows: ImportSkillRowReference[];
};

type MutableServerGroup = {
  readonly server: string;
  readonly addresses: string[];
  readonly seenAddresses: Set<string>;
  readonly rows: ImportToolRowReference[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function rowRefFor(rowPosition: number): string {
  return `row-${rowPosition}`;
}

function resolveRepositoryOwner(
  row: Extract<ImportRow, { kind: "skill" }>,
): string {
  const cleanedRepo = cleanText(row.repo).trim();
  const segments = cleanedRepo.split("/").filter((part) => part.length > 0);
  if (segments.length >= 3 && segments[1].length > 0) {
    return segments[1].toLowerCase();
  }
  const cleanedProvider = cleanText(row.provider).trim();
  if (cleanedProvider.length > 0) {
    return cleanedProvider.toLowerCase();
  }
  return "unknown-owner";
}

function resolveAddress(rawAddress: string | null): {
  address: string | null;
  addressLabel: string;
} {
  if (rawAddress === null) {
    return { address: null, addressLabel: LOCAL_ONLY_LABEL };
  }
  const cleaned = cleanText(rawAddress).trim();
  if (cleaned.length === 0) {
    return { address: null, addressLabel: LOCAL_ONLY_LABEL };
  }
  return { address: cleaned, addressLabel: cleaned };
}

function pushUnique(target: string[], seen: Set<string>, value: string): void {
  if (!seen.has(value)) {
    seen.add(value);
    target.push(value);
  }
}

/** Group preview rows by skill repository owner and separate tool server sections. */
export function summarizeImportRowsByProvider(
  rows: readonly ImportRow[],
): ImportProviderSummary {
  const owners = new Map<string, MutableOwnerGroup>();
  const servers = new Map<string, MutableServerGroup>();

  for (const [index, row] of rows.entries()) {
    const rowPosition = index + 1;
    const rowRef = rowRefFor(rowPosition);

    if (row.kind === "skill") {
      const owner = resolveRepositoryOwner(row);
      const repo = cleanText(row.repo);
      const folder = cleanText(row.path);
      const commit = cleanText(row.commit);

      let group = owners.get(owner);
      if (group === undefined) {
        group = {
          owner,
          repositories: [],
          seenRepositories: new Set(),
          folders: [],
          seenFolders: new Set(),
          revisions: [],
          seenRevisions: new Set(),
          rows: [],
        };
        owners.set(owner, group);
      }

      pushUnique(group.repositories, group.seenRepositories, repo);
      pushUnique(group.folders, group.seenFolders, folder);
      pushUnique(group.revisions, group.seenRevisions, commit);
      group.rows.push(
        Object.freeze({
          rowPosition,
          rowRef,
          repo,
          folder,
          commit,
        }),
      );
      continue;
    }

    const server = cleanText(row.server);
    const tool = cleanText(row.tool);
    const fingerprint = cleanText(row.fingerprint);
    const { address, addressLabel } = resolveAddress(row.address);

    let group = servers.get(server);
    if (group === undefined) {
      group = {
        server,
        addresses: [],
        seenAddresses: new Set(),
        rows: [],
      };
      servers.set(server, group);
    }

    pushUnique(group.addresses, group.seenAddresses, addressLabel);
    group.rows.push(
      Object.freeze({
        rowPosition,
        rowRef,
        server,
        tool,
        address,
        addressLabel,
        fingerprint,
      }),
    );
  }

  return Object.freeze({
    skillOwners: Object.freeze(
      [...owners.values()].map((group) =>
        Object.freeze({
          owner: group.owner,
          repositories: Object.freeze([...group.repositories]),
          folders: Object.freeze([...group.folders]),
          revisions: Object.freeze([...group.revisions]),
          rows: Object.freeze([...group.rows]),
        }),
      ),
    ),
    toolServers: Object.freeze(
      [...servers.values()].map((group) =>
        Object.freeze({
          server: group.server,
          addresses: Object.freeze([...group.addresses]),
          rows: Object.freeze([...group.rows]),
        }),
      ),
    ),
    totalRows: rows.length,
  });
}

/** Derive a provider summary solely from a valid preview result's rows. */
export function summarizeImportByProvider(
  result: ImportResult,
): ImportProviderSummary | null {
  if (result.status !== "preview") return null;
  return summarizeImportRowsByProvider(result.rows);
}

function codeList(values: readonly string[]): ViewNode[] {
  return values.flatMap((value, index) =>
    index === 0 ? [el("code", {}, value)] : [", ", el("code", {}, value)],
  );
}

function renderOwnerGroup(group: ImportSkillOwnerGroup): ViewNode {
  return el(
    "li",
    {},
    el("h4", {}, group.owner),
    el(
      "dl",
      {},
      el("dt", {}, "Repositories"),
      el("dd", {}, ...codeList(group.repositories)),
      el("dt", {}, "Folders"),
      el("dd", {}, ...codeList(group.folders)),
      el("dt", {}, "Pinned revisions"),
      el("dd", {}, ...codeList(group.revisions)),
    ),
    el(
      "ul",
      {},
      ...group.rows.map((row) =>
        el(
          "li",
          {},
          `Row ${row.rowPosition} (${row.rowRef}): `,
          el("code", {}, row.repo),
          " / ",
          el("code", {}, row.folder),
          " @ ",
          el("code", {}, row.commit),
        ),
      ),
    ),
  );
}

function renderServerGroup(group: ImportToolServerGroup): ViewNode {
  return el(
    "li",
    {},
    el("h4", {}, group.server),
    el(
      "dl",
      {},
      el("dt", {}, "Addresses"),
      el("dd", {}, ...codeList(group.addresses)),
    ),
    el(
      "ul",
      {},
      ...group.rows.map((row) =>
        el(
          "li",
          {},
          `Row ${row.rowPosition} (${row.rowRef}): `,
          el("code", {}, row.tool),
          " (",
          el("code", {}, row.addressLabel),
          ") ",
          el("code", {}, row.fingerprint),
        ),
      ),
    ),
  );
}

/** Render a passive provider summary section; return null when there are no preview rows. */
export function importProviderSummarySection(
  rows: readonly ImportRow[],
): ViewElement | null {
  const summary = summarizeImportRowsByProvider(rows);
  if (summary.totalRows === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Summary by provider"),
    el(
      "p",
      {},
      "Derived from preview rows only. No items were downloaded, trusted, configured, or written.",
    ),
  ];

  if (summary.skillOwners.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, `Skill providers (${summary.skillOwners.length})`),
        el("ul", {}, ...summary.skillOwners.map(renderOwnerGroup)),
      ),
    );
  }

  if (summary.toolServers.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, `Tool servers (${summary.toolServers.length})`),
        el("ul", {}, ...summary.toolServers.map(renderServerGroup)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/** Build the full flat import review view accompanied by a provider summary for valid previews. */
export function importReviewByProviderView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") return base;

  const summary = importProviderSummarySection(result.rows);
  if (summary === null) return base;

  const body = [...base.body];
  const insertAt = Math.max(0, body.length - 2);
  body.splice(insertAt, 0, summary);

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}
