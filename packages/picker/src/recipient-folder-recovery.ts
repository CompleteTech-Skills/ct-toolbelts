import type {
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import type {
  RecipientChoice,
  RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type Skill = Extract<LoadableItem, { kind: "skill" }>;
type Folder = Pick<Skill, "name" | "path">;
type Failure = {
  readonly reason: UnavailableReason;
  readonly message: string;
};
type ServerFailure = Failure & {
  readonly server: string;
  readonly tools: readonly string[];
};

export type RecipientFolderGroup = {
  readonly repo: string;
  readonly commit: string;
  readonly unavailable: readonly (Folder & Failure)[];
  readonly available: readonly Folder[];
};

export type RecipientFolderRecovery = {
  readonly groups: readonly RecipientFolderGroup[];
  readonly otherRevisions: readonly Skill[];
  readonly servers: readonly ServerFailure[];
  readonly choices: readonly RecipientChoice[];
};

function revisionKey(skill: Skill): string {
  return JSON.stringify([skill.repo, skill.commit]);
}

/** Only failures start groups. Keep the review's order within each list. */
export function buildRecipientFolderRecovery({
  availability,
}: RecipientChoiceReview<LoadableItem>): RecipientFolderRecovery {
  const groups = new Map<
    string,
    {
      repo: string;
      commit: string;
      unavailable: (Folder & Failure)[];
      available: Folder[];
    }
  >();
  const affectedRepos = new Set<string>();
  const servers: ServerFailure[] = [];
  const otherRevisions: Skill[] = [];

  for (const { item, reason, message, tools } of availability.unavailable) {
    if (item.kind === "tool") {
      servers.push(
        Object.freeze({
          server: item.server,
          tools: Object.freeze([...tools]),
          reason,
          message,
        }),
      );
      continue;
    }
    const { repo, commit, name, path } = item;
    const key = revisionKey(item);
    let group = groups.get(key);
    if (!group) {
      group = { repo, commit, unavailable: [], available: [] };
      groups.set(key, group);
      affectedRepos.add(repo);
    }
    group.unavailable.push(Object.freeze({ name, path, reason, message }));
  }

  for (const item of availability.available) {
    if (item.kind !== "skill" || !affectedRepos.has(item.repo)) continue;
    const { repo, commit, name, path } = item;
    const group = groups.get(revisionKey(item));
    if (group) {
      group.available.push(Object.freeze({ name, path }));
    } else {
      otherRevisions.push(
        Object.freeze({ kind: "skill", repo, commit, name, path }),
      );
    }
  }

  return Object.freeze({
    groups: Object.freeze(
      Array.from(groups.values(), (group) => {
        Object.freeze(group.unavailable);
        Object.freeze(group.available);
        return Object.freeze(group);
      }),
    ),
    otherRevisions: Object.freeze(otherRevisions),
    servers: Object.freeze(servers),
    choices: Object.freeze([...availability.choices]),
  });
}

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function folderRow(folder: Folder, ...details: ViewNode[]): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(folder.name)),
    " ",
    el("code", {}, cleanText(folder.path)),
    ...details,
  );
}

function renderGroup(group: RecipientFolderGroup): ViewNode {
  return el(
    "section",
    {},
    el(
      "h2",
      {},
      cleanText(group.repo),
      " at ",
      el("code", {}, cleanText(group.commit)),
    ),
    el("h3", {}, `Unavailable folders (${group.unavailable.length})`),
    el(
      "ul",
      {},
      ...group.unavailable.map((folder) =>
        folderRow(folder, el("p", {}, cleanText(folder.message))),
      ),
    ),
    el("h3", {}, `Available folders (${group.available.length})`),
    group.available.length
      ? el("ul", {}, ...group.available.map((folder) => folderRow(folder)))
      : el(
          "p",
          {},
          "All listed folders for this repository and commit are unavailable.",
        ),
  );
}

/** Read-only detail screen. The original review still handles every choice. */
export function recipientFolderRecoveryView(
  review: RecipientChoiceReview<LoadableItem>,
): PickerView {
  const { groups, otherRevisions, servers } =
    buildRecipientFolderRecovery(review);
  const body: ViewNode[] = [
    el(
      "p",
      {},
      groups.length
        ? "Each result applies only to the listed folder at its pinned commit."
        : "No unavailable folders in this review.",
    ),
    ...groups.map(renderGroup),
  ];

  if (otherRevisions.length) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Available folders at other commits"),
        el(
          "ul",
          {},
          ...otherRevisions.map((folder) =>
            folderRow(
              folder,
              el(
                "p",
                {},
                cleanText(folder.repo),
                " at ",
                el("code", {}, cleanText(folder.commit)),
              ),
            ),
          ),
        ),
      ),
    );
  }
  if (servers.length) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, `Unavailable servers (${servers.length})`),
        el(
          "ul",
          {},
          ...servers.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(entry.server)),
              el("p", {}, entry.tools.map(cleanText).join(", ")),
              el("p", {}, cleanText(entry.message)),
            ),
          ),
        ),
      ),
    );
  }

  const blocked = groups.reduce(
    (count, group) => count + group.unavailable.length,
    0,
  );
  return {
    title: "Folder availability by repository and commit",
    body,
    announcement: `Unavailable folders (${blocked}). Unavailable servers (${servers.length}).`,
  };
}
