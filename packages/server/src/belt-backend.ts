import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import type {
  Belt,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type {
  BeltMatch,
  BeltSearchResult,
  BeltSource,
} from "../../core/src/belt-search.ts";
import type { CommitMembership } from "../../core/src/commit-membership.ts";
import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import { describeScore } from "../../picker/src/score-warning.ts";
import type { PreparedForBelt } from "./belt-item-prepare.ts";
import type { PreparedItem } from "./belt-load.ts";
import { loadBelt } from "./belt-load.ts";
import type { Backend } from "./mcp-server.ts";
import { projectSessionLoad } from "./project-session-load.ts";
import type { SessionState } from "./session-state.ts";
import {
  plainLine,
  skillId,
  waiting,
  type AskPerson,
  type GrantStore,
  type SkillParts,
} from "./skill-backend.ts";
import type { ToolParts } from "./tool-backend.ts";

export type BeltBackendDeps = {
  /** Finds belts that fit. The public list is only read when "online" is true. */
  find(needs: readonly string[], online: boolean): Promise<BeltSearchResult>;
  open(
    name: string,
    source: BeltSource,
    online: boolean,
  ): Promise<Belt | undefined>;
  /** Tells whether a commit really belongs to the repository a belt names. */
  belongs(repository: string, commit: string): Promise<CommitMembership>;
  skills: SkillParts;
  tools: ToolParts;
  ask: AskPerson;
  grants: GrantStore;
  contextWindow(): Promise<number | null>;
};

const SOURCES: readonly BeltSource[] = ["saved", "imported", "public"];
const MAX_BELTS = 5;
const MAX_PARTIAL = 2;
const sourceText: Record<BeltSource, string> = {
  saved: "saved by you",
  imported: "imported from a file or link",
  public: "from the public belt list",
};

/** A saved belt goes by its name. Others say where they come from. */
const loadName = (name: string, source: BeltSource) =>
  source === "saved" ? name : `${name}@${source}`;

function readName(name: string): { name: string; sources: BeltSource[] } {
  const at = name.lastIndexOf("@");
  const source = SOURCES.find((known) => known === name.slice(at + 1));
  return at > 0 && source
    ? { name: name.slice(0, at), sources: [source] }
    : { name, sources: [...SOURCES] };
}

const count = (number: number, thing: string) =>
  `${number} ${thing}${number === 1 ? "" : "s"}`;

/** One item of a belt, after looking at it and before anybody is asked. */
type Row = {
  label: string;
  line: string;
  /** Why it can't load. */
  blocked?: string;
  /** Set when the person has to say yes to exactly this version first. */
  ask?: (updates: boolean) => ApprovalEvidence;
  grant?: ApprovalEvidence;
};
type SkillRow = Row & { identity: SkillFolderIdentity };
type ToolRow = Row & { fingerprint?: string };

export function createBeltBackend(deps: BeltBackendDeps) {
  const scannersOn = deps.skills.scannerNames.length > 0;

  async function lookAtSkill(
    item: SkillItem,
    beltGrant: ApprovalEvidence | undefined,
    belongs: BeltBackendDeps["belongs"],
  ): Promise<SkillRow> {
    const repository = item.repo.replace(/^github\.com\//, "");
    const identity = { repository, folder: item.path, commit: item.commit };
    const label = skillId(identity);
    const line = `skill ${label}, commit ${item.commit.slice(0, 12)}`;
    const own = await deps.grants.find("skill", label);
    const grant = own ?? beltGrant;
    const { outcome } = deps.skills.decide(
      label,
      item.commit,
      scannersOn ? "passed" : "disabled",
      grant,
    );
    const row: SkillRow = { label, line, identity };
    if (own?.approvedVersion !== item.commit) {
      // GitHub also serves commits of forks under the name of the original.
      const found = await belongs(repository, item.commit);
      if (found.status === "not-member")
        return {
          ...row,
          blocked: `its commit is not part of github.com/${repository}, so it may come from somebody else`,
        };
      if (found.status === "unknown")
        return {
          ...row,
          blocked: `nobody could check that its commit belongs to github.com/${repository} (${found.reason})`,
        };
    }
    if (outcome === "allowed" || outcome === "soft-warning")
      return { ...row, grant };
    return {
      ...row,
      line: own ? `${line}, another version than you approved` : line,
      ask: (updates) => ({
        valid: true,
        scope: "skill",
        scopeId: label,
        setting: updates ? "one-time-plus-updates" : "one-time",
        operations: ["download", "load"],
        itemId: label,
        approvedVersion: item.commit,
      }),
    };
  }

  async function lookAtTools(item: ToolServerItem): Promise<ToolRow[]> {
    const seen = await deps.tools.look(
      item.server,
      item.tools.map(({ name }) => name),
    );
    return item.tools.map(({ name, fingerprint }) => {
      const label = `${item.server}/${name}`;
      const tool = seen.get(name)!;
      const line = `tool ${label}`;
      if ("reason" in tool) return { label, line, blocked: tool.reason };
      const row: ToolRow = { label, line, fingerprint: tool.fingerprint };
      if (tool.outcome === "allowed") return row;
      const changed =
        tool.fingerprint === fingerprint
          ? ""
          : ", which differs from the one in the belt";
      const says = tool.readOnlyLabel ? " The server says it only reads" : "";
      return {
        ...row,
        line: `${line}${changed}: "${tool.about}"${says}`,
        ask: () => deps.tools.grantFor(label, tool.fingerprint),
      };
    });
  }

  function question(
    belt: Belt,
    source: BeltSource,
    rows: { skills: readonly SkillRow[]; tools: readonly ToolRow[] },
  ): string {
    const all = [...rows.skills, ...rows.tools];
    const list = (title: string, some: readonly Row[], why = false) =>
      some.length
        ? [
            title,
            // Some agents show it all on one line, so it has to read well there.
            ...some.map(
              (row, index) =>
                `(${index + 1}) ${row.line}${why ? `: ${row.blocked}` : ""}${index + 1 === some.length ? "." : ";"}`,
            ),
          ]
        : [];
    const byProvider = [...rows.skills].sort((a, b) =>
      a.label < b.label ? -1 : 1,
    );
    const known = all.filter((row) => !row.ask && row.blocked === undefined);
    return [
      `Load the belt ${belt.name} ${belt.version}, ${sourceText[source]}?`,
      ...list(
        scannersOn
          ? `Skills to download from GitHub, scanned by ${deps.skills.scannerNames.join(" and ")} before they load:`
          : "Skills to download from GitHub. No scanner is on, so they will not be scanned:",
        byProvider.filter((row) => row.ask),
      ),
      ...list(
        "Tools from your own servers, which were not scanned. The agent can run them without asking again until a definition changes. A server can change what a tool does without that:",
        rows.tools.filter((row) => row.ask),
      ),
      ...(known.length
        ? [`Already allowed: ${known.map((row) => row.label).join(", ")}.`]
        : []),
      ...list(
        "Left out:",
        all.filter((row) => row.blocked !== undefined),
        true,
      ),
    ].join("\n");
  }

  const yes = async (message: string): Promise<boolean | null> => {
    const answer = await deps.ask({ kind: "go-on", message });
    return answer === "unavailable" ? null : answer === "this-version";
  };

  async function load(
    name: string,
    state: SessionState,
  ): ReturnType<Backend["load"]> {
    const wanted = readName(name);
    const online = await deps.skills.searchAllowed();
    let belt: Belt | undefined;
    let source: BeltSource = "saved";
    for (source of wanted.sources) {
      belt = await deps.open(wanted.name, source, online);
      if (belt) break;
    }
    if (!belt)
      return {
        status: "refused",
        message: `${plainLine(name, 200)} is not a belt you have or a public one. Search first, then load a name from the results.`,
      };

    const scopeId = `${source}:${belt.name}`;
    // An imported belt only changes when another file takes its name, and an
    // answer about one file says nothing about the next.
    const mayGrow = source !== "imported";
    const beltGrant = mayGrow
      ? await deps.grants.find("belt", scopeId)
      : undefined;
    const checks = new Map<string, Promise<CommitMembership>>();
    const belongs = (repository: string, commit: string) => {
      const key = `${repository}@${commit}`;
      const check = checks.get(key) ?? deps.belongs(repository, commit);
      checks.set(key, check);
      return check;
    };
    const [skillRows, toolRows] = await Promise.all([
      Promise.all(
        belt.items
          .filter((item) => item.kind === "skill")
          .map((item) => lookAtSkill(item, beltGrant, belongs)),
      ),
      Promise.all(
        belt.items.filter((item) => item.kind === "tool").map(lookAtTools),
      ).then((servers) => servers.flat()),
    ]);
    const rows = [...skillRows, ...toolRows];
    const byLabel = new Map<string, Row>();
    for (const row of rows) {
      if (byLabel.has(row.label)) {
        row.blocked = "the belt lists it twice";
        row.ask = undefined;
      } else byLabel.set(row.label, row);
    }
    const asking = rows.filter((row) => row.ask);
    const blocked = rows.filter((row) => row.blocked !== undefined);
    if (blocked.length === rows.length)
      return {
        status: "refused",
        message: `Nothing in the belt ${belt.name} can be loaded. ${blocked.map((row) => `${row.label}: ${row.blocked}`).join("; ")}.`,
      };

    let newItemsToo = false;
    if (asking.length) {
      const answer = await deps.ask({
        kind: mayGrow ? "belt" : "belt-as-is",
        message: question(belt, source, { skills: skillRows, tools: toolRows }),
      });
      if (answer === "no")
        return {
          status: "refused",
          message: `The user did not allow the belt ${belt.name}.`,
        };
      if (answer === "unavailable")
        return {
          status: "waiting",
          message: `The belt ${belt.name} was not loaded. ${waiting}`,
        };
      newItemsToo = answer === "new-items-too";
      for (const row of asking) row.grant = row.ask!(answer !== "this-version");
    }

    // The question already named what is left out, so only new trouble asks.
    const alreadyNamed = new Set(
      asking.length ? blocked.map((row) => row.label) : [],
    );
    const given = new Map(
      toolRows
        .filter((row) => row.ask)
        .map((row) => [`tool:${row.label}`, row.grant!]),
    );
    const window = await deps.contextWindow();
    const keep = new Map<string, PreparedForBelt["keep"]>();
    const result = await loadBelt(belt.items, {
      async prepare(item): Promise<PreparedItem> {
        const nothing = async () => {};
        if (item.kind === "skill") {
          const row = skillRows.find(
            ({ identity }) =>
              item.repo.endsWith(`/${identity.repository}`) &&
              identity.folder === item.path &&
              identity.commit === item.commit,
          )!;
          if (row.blocked !== undefined)
            return {
              ready: [],
              failed: [
                { label: row.label, status: "failed", reason: row.blocked },
              ],
              release: nothing,
            };
          const prepared = await deps.skills.prepare(
            row.label,
            row.identity,
            row.grant,
          );
          keep.set(row.label, prepared.keep);
          return prepared;
        }
        const usable = item.tools.filter(
          (tool) =>
            byLabel.get(`${item.server}/${tool.name}`)!.blocked === undefined,
        );
        const failed: PreparedItem["failed"] = item.tools
          .map((tool) => byLabel.get(`${item.server}/${tool.name}`)!)
          .filter((row) => row.blocked !== undefined)
          .map((row) => ({
            label: row.label,
            status: "failed",
            reason: row.blocked!,
          }));
        if (!usable.length) return { ready: [], failed, release: nothing };
        const prepared = await deps.tools.prepare(
          {
            ...item,
            // The version that the person was shown, not the one in the belt.
            tools: usable.map((tool) => ({
              name: tool.name,
              fingerprint: (
                byLabel.get(`${item.server}/${tool.name}`) as ToolRow
              ).fingerprint!,
            })),
          },
          given,
        );
        for (const tool of usable)
          keep.set(`${item.server}/${tool.name}`, prepared.keep);
        return { ...prepared, failed: [...failed, ...prepared.failed] };
      },
      score: async (items) =>
        describeScore(
          projectSessionLoad(state, items, { totalContext: window }).after,
          { estimate: true, personPresent: true },
        ),
      async keepRest(failures, ready) {
        const fresh = failures.filter(({ label }) => !alreadyNamed.has(label));
        if (!fresh.length) return true;
        return yes(
          `Part of the belt ${belt.name} can't be loaded: ${fresh.map(({ label, reason }) => `${label}: ${plainLine(reason, 300)}`).join("; ")}. Load the other ${count(ready.length, "item")}?`,
        );
      },
      confirmScore: (warning, items) =>
        yes(
          `${warning.message ?? ""} The load score would be ${warning.score} with the ${count(items.length, "item")} of the belt ${belt.name}. Load it anyway?`.trim(),
        ),
    });
    if (result.status !== "loaded")
      return { status: result.status, message: result.message };

    for (const item of result.items) {
      const label =
        item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
      const row = byLabel.get(label)!;
      await keep.get(label)!(label);
      // A tool saves its own, because its definition may have changed since.
      if (item.kind === "skill" && row.ask && row.grant)
        await deps.grants.save(row.grant, label);
    }
    if (newItemsToo)
      await deps.grants.save(
        {
          valid: true,
          scope: "belt",
          scopeId,
          setting: "never-ask",
          operations: ["download", "load"],
        },
        `Belt ${belt.name}, ${sourceText[source]}`,
      );
    return {
      status: "loaded",
      items: result.items,
      message: [
        `Loaded ${count(result.items.length, "item")} of the belt ${belt.name} ${belt.version}.`,
        ...(result.failures.length
          ? [
              `Not loaded: ${result.failures.map(({ label, reason }) => `${label}: ${plainLine(reason, 300)}`).join("; ")}.`,
            ]
          : []),
        ...(result.warning.level === null
          ? []
          : [`Load score: ${result.warning.score} (${result.warning.label}).`]),
      ].join(" "),
    };
  }

  function resultLine({ candidate, covers, missing }: BeltMatch): string {
    const { entry, source } = candidate;
    const about = plainLine(entry.description ?? "no description", 160);
    return `belt ${loadName(entry.name, source)}: ${about} (${sourceText[source]}, version ${entry.version ?? "unknown"}${covers ? "" : `; nothing in it about: ${plainLine(missing.join(", "), 100)}`})`;
  }

  return {
    /** Skill names always have a slash, and so do tool names. */
    owns: (name: string) => !name.includes("/"),
    load,
    async search(
      args: Record<string, unknown>,
      online: boolean,
    ): Promise<{ lines: string[]; covers: boolean; note?: string }> {
      const words = (["query", "task", "use_case"] as const)
        .flatMap((key) =>
          typeof args[key] === "string" ? args[key].split(/\s+/) : [],
        )
        .filter(Boolean);
      const found = await deps.find([...new Set(words)], online);
      const covering = found.matches.filter((match) => match.covers);
      const shown = covering.length
        ? covering.slice(0, MAX_BELTS)
        : found.matches.slice(0, MAX_PARTIAL);
      return {
        lines: shown.map(resultLine),
        covers: covering.length > 0,
        ...(online && found.publicUnavailable
          ? { note: "The public belt list could not be read." }
          : {}),
      };
    },
  };
}

/** Puts belts in front of single items, behind the same six tools. */
export function withBelts(
  items: Backend,
  belts: ReturnType<typeof createBeltBackend>,
  skills: SkillParts,
): Backend {
  return {
    ...items,
    async search(args) {
      if (args.type === "skill" || args.type === "tool")
        return items.search(args);
      if (args.type === "belt") {
        // A belt on this computer needs no permission and no network.
        let found = await belts.search(args, false);
        let note = "";
        if (!found.covers) {
          const allowed = await skills.maySearch();
          if (allowed === "allowed") found = await belts.search(args, true);
          else
            note =
              allowed === "no"
                ? "The user did not allow searching the public belts."
                : `The public belts were not searched. ${waiting}`;
        }
        return [
          found.lines.length
            ? "Load one by the name before the colon."
            : "No belt fits. Search again without a type to find single items.",
          ...found.lines,
          ...(found.note ? [found.note] : []),
          ...(note ? [note] : []),
        ].join("\n");
      }
      const single = await items.search(args);
      const found = await belts.search(args, await skills.searchAllowed());
      return [...found.lines, ...(found.note ? [found.note] : []), single].join(
        "\n",
      );
    },
    load: (name, options) =>
      belts.owns(name)
        ? belts.load(name, { loads: {}, inContext: {} })
        : items.load(name, options),
    loadInto: (name, state) =>
      belts.owns(name) ? belts.load(name, state) : items.load(name),
  };
}
