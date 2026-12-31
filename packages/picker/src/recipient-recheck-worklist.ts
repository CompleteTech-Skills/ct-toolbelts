/** Outstanding recipient checks, derived only from the current availability result. */
import type { Belt } from "../../core/src/belt-reader.ts";
import type {
  Availability,
  LoadableItem,
  RecipientFacts,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  recipientChoiceView,
  reviewRecipientAvailability,
  type RecipientChoice,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import { groupRecipientUnavailableReasons } from "./recipient-grouped-reasons.ts";

type Folder = { readonly name: string; readonly path: string };
type RepositoryCheck = {
  readonly repo: string;
  readonly skills: readonly Folder[];
};
type ServerCheck = {
  readonly server: string;
  readonly tools: readonly string[];
};
type ConfirmedUnavailable =
  | (Folder & { readonly repo: string; readonly reason: "repo-no-access" })
  | (ServerCheck & { readonly reason: "server-without-address" });

export type RecipientRecheckWorklist = {
  readonly repositories: readonly RepositoryCheck[];
  readonly servers: readonly ServerCheck[];
  readonly confirmedUnavailable: readonly ConfirmedUnavailable[];
  readonly choices: readonly RecipientChoice[];
};

/** Freeze only the detached rows and choices produced by the grouping helper. */
export function buildRecipientRecheckWorklist(
  availability: Availability<LoadableItem>,
): RecipientRecheckWorklist {
  const { unavailable, choices } =
    groupRecipientUnavailableReasons(availability);
  const repositories: RepositoryCheck[] = [];
  const servers: ServerCheck[] = [];
  const confirmedUnavailable: ConfirmedUnavailable[] = [];

  for (const group of unavailable) {
    const { reason } = group;
    if (group.kind === "repository") {
      for (const { repo, folders } of group.repositories) {
        if (reason === "repo-not-checked") {
          for (const folder of folders) Object.freeze(folder);
          repositories.push(
            Object.freeze({ repo, skills: Object.freeze(folders) }),
          );
        } else if (reason === "repo-no-access") {
          for (const folder of folders) {
            confirmedUnavailable.push(
              Object.freeze({ reason, repo, ...folder }),
            );
          }
        }
      }
    } else {
      for (const { server, tools } of group.servers) {
        Object.freeze(tools);
        if (reason === "server-presence-not-checked") {
          servers.push(Object.freeze({ server, tools }));
        } else if (reason === "server-without-address") {
          confirmedUnavailable.push(Object.freeze({ reason, server, tools }));
        }
      }
    }
  }
  return Object.freeze({
    repositories: Object.freeze(repositories),
    servers: Object.freeze(servers),
    confirmedUnavailable: Object.freeze(confirmedUnavailable),
    choices: Object.freeze(choices),
  });
}

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function describeFolder({ name, path }: Folder): string {
  return `${cleanText(name)} (${cleanText(path)})`;
}

function describeServer({ server, tools }: ServerCheck): string {
  return `${cleanText(server)} (${tools.map(cleanText).join(", ")})`;
}

function announcement(list: RecipientRecheckWorklist): string {
  const checks = [
    ...list.repositories.map(
      ({ repo }) => `Check access to ${cleanText(repo)}.`,
    ),
    ...list.servers.map(
      ({ server }) => `Check for local server ${cleanText(server)}.`,
    ),
  ];
  if (checks.length) {
    const count =
      checks.length === 1
        ? "1 check remains"
        : `${checks.length} checks remain`;
    return `${count}. ${checks.join(" ")}`;
  }
  const confirmed = list.confirmedUnavailable.reduce(
    (total, entry) =>
      total + (entry.reason === "repo-no-access" ? 1 : entry.tools.length),
    0,
  );
  if (!confirmed) return "No checks remain.";
  return `No checks remain. ${confirmed === 1 ? "1 item is" : `${confirmed} items are`} confirmed unavailable.`;
}

function worklistSections(list: RecipientRecheckWorklist): ViewNode[] {
  const rows = [
    ...list.repositories.map(({ repo, skills }) =>
      el(
        "li",
        {},
        `Check access to ${cleanText(repo)} for ${skills.map(describeFolder).join(", ")}.`,
      ),
    ),
    ...list.servers.map((server) =>
      el("li", {}, `Check for local server ${describeServer(server)}.`),
    ),
  ];
  const sections = [
    el(
      "section",
      {},
      el("h2", {}, "Checks still needed"),
      rows.length ? el("ul", {}, ...rows) : el("p", {}, "No checks remain."),
    ),
  ];
  if (list.confirmedUnavailable.length) {
    sections.push(
      el(
        "section",
        {},
        el("h2", {}, "Confirmed unavailable"),
        el(
          "ul",
          {},
          ...list.confirmedUnavailable.map((entry) =>
            el(
              "li",
              {},
              entry.reason === "repo-no-access"
                ? `No access to ${cleanText(entry.repo)} for ${describeFolder(entry)}.`
                : `Local server ${describeServer(entry)} is missing and has no address.`,
            ),
          ),
        ),
      ),
    );
  }
  return sections;
}

/** Keep all actions and their review binding on the ordinary choice screen. */
export function recipientRecheckWorklistView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): {
  review: RecipientChoiceReview<T>;
  worklist: RecipientRecheckWorklist;
  view: PickerView;
} {
  const worklist = buildRecipientRecheckWorklist(review.availability);
  const base = recipientChoiceView(review, {
    announcement: announcement(worklist),
  });
  return {
    review,
    worklist,
    view: { ...base, body: [...worklistSections(worklist), ...base.body] },
  };
}

/** Rebuild from the whole preview so newly unknown checks are included too. */
export function refreshRecipientRecheckWorklist(
  belt: Pick<Belt, "name" | "version" | "items">,
  facts: RecipientFacts,
) {
  return recipientRecheckWorklistView(reviewRecipientAvailability(belt, facts));
}
