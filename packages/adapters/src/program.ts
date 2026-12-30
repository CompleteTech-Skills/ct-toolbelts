import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { createAgentskillShConnector } from "../../connectors/src/agentskill-sh.ts";
import type {
  Connector,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import { createGitHubSnapshotReader } from "../../connectors/src/github-snapshot.ts";
import { createHeadReader } from "../../connectors/src/git-protocol.ts";
import { createSkillsmpConnector } from "../../connectors/src/skillsmp.ts";
import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import { libraryRoot, openBeltLibrary } from "../../core/src/belt-library.ts";
import {
  readBelt,
  type Belt,
  type BeltProblem,
} from "../../core/src/belt-reader.ts";
import type { BeltSource } from "../../core/src/belt-search.ts";
import { createMembershipCheck } from "../../core/src/commit-membership.ts";
import { previewImport } from "../../core/src/import-preview.ts";
import { discoverBelts } from "../../core/src/offline-belt-discovery.ts";
import { checkPublicBelt } from "../../core/src/public-belt-file.ts";
import { createPublicBeltIndex } from "../../core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../../core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../../core/src/search-cache.ts";
import { openLockFile, type LockFileHandle } from "../../core/src/lock-file.ts";
import { searchAllSources } from "../../core/src/parallel-search.ts";
import {
  runScanners,
  type RunProgram,
  type ScanReport,
  type SkillScanner,
} from "../../core/src/scan-runner.ts";
import {
  BUILT_IN_SCANNERS,
  defaultScannerChoice,
  type ScannerChoice,
} from "../../core/src/scanner-choice.ts";
import { runProgram } from "../../core/src/scanner-process.ts";
import {
  addOverrides,
  checkOverrides,
  isMalwareType,
  type ScanOverride,
} from "../../core/src/scan-overrides.ts";
import { skillSpector } from "../../core/src/scanners.ts";
import { ciscoSkillScanner } from "../../core/src/scanners/cisco-skill-scanner.ts";
import { razin } from "../../core/src/scanners/razin.ts";
import {
  cacheSkillFolder,
  type CacheSkillFolderOptions,
  type SkillFolderIdentity,
} from "../../core/src/skill-folder-cache.ts";
import { createBeltBackend, withBelts } from "../../server/src/belt-backend.ts";
import { createServer } from "../../server/src/mcp-server.ts";
import {
  createSkillBackend,
  type GrantStore,
  type OriginStore,
} from "../../server/src/skill-backend.ts";
import {
  createToolBackend,
  readServers,
  withTools,
  type ServerEntry,
} from "../../server/src/tool-backend.ts";
import type { AgentId } from "./adapter-contract.ts";
import { runCommand } from "./command.ts";
import { createPersonQuestions } from "./person-questions.ts";
import {
  codexThread,
  createSessionRouter,
  sessionFromMeta,
  type MessageHandler,
} from "./session-router.ts";

export type ProgramDeps = {
  version: string;
  nodeVersion: string;
  platform: string;
  env: Record<string, string | undefined>;
  home: string;
  input: AsyncIterable<string>;
  output: { write(data: string): unknown };
  errors: { write(data: string): unknown };
  fetch: typeof fetch;
  run?: RunProgram;
  scanners?: readonly SkillScanner[];
  readSnapshot?: CacheSkillFolderOptions["readSnapshot"];
  answerTimeoutMs?: number;
  serverTimeoutMs?: number;
  /** How long the newest commit of a repository is remembered. */
  keepCommitMs?: number;
};

const connectedScanners: readonly SkillScanner[] = [
  ciscoSkillScanner,
  skillSpector,
  razin,
];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} is damaged. Fix or delete it, then try again.`);
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Approvals live in a file of their own. No tool the agent has can change them. */
const STALE_LOCK_MS = 10_000;
const grantWrites = new Map<string, Promise<void>>();
async function withGrantFileLock<T>(
  path: string,
  operation: (stillMine: () => Promise<void>) => Promise<T>,
): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const handle = await openLockFile(lock, {
    async onExist() {
      // A save takes milliseconds. An old lock was left by a program that stopped.
      const age = await stat(lock).then(
        ({ mtimeMs }) => Date.now() - mtimeMs,
        () => 0,
      );
      if (age > STALE_LOCK_MS) {
        // Only one process may remove a stale lock. Without this guard, two
        // readers can both observe the old mtime and the slower one can remove
        // the fresh lock created by the faster one.
        let recovery: LockFileHandle | undefined;
        try {
          recovery = await openLockFile(`${lock}.recovery`, { maxAttempts: 0 });
        } catch (recoveryError) {
          if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST")
            throw recoveryError;
        }
        if (recovery) {
          try {
            const currentAge = await stat(lock).then(
              ({ mtimeMs }) => Date.now() - mtimeMs,
              () => 0,
            );
            if (currentAge > STALE_LOCK_MS) await rm(lock, { force: true });
          } finally {
            await recovery.close();
            await rm(`${lock}.recovery`, { force: true });
          }
        } else {
          // A stopped process may have left the recovery claim behind too.
          // Recheck its age after observing EEXIST so a live claim is not
          // removed merely because another process previously saw it stale.
          const recoveryPath = `${lock}.recovery`;
          const recoveryAge = await stat(recoveryPath).then(
            ({ mtimeMs }) => Date.now() - mtimeMs,
            () => 0,
          );
          if (recoveryAge > STALE_LOCK_MS) {
            const currentRecoveryAge = await stat(recoveryPath).then(
              ({ mtimeMs }) => Date.now() - mtimeMs,
              () => 0,
            );
            if (currentRecoveryAge > STALE_LOCK_MS)
              await rm(recoveryPath, { force: true });
          }
        }
      }
    },
  });
  const mark = randomUUID();
  const isMine = async () =>
    (await readFile(lock, "utf8").catch(() => "")) === mark;
  try {
    await handle.close();
    // "r+" never creates the file, so a lock that was taken over stays theirs.
    await writeFile(lock, mark, { flag: "r+" });
    return await operation(async () => {
      // After a very slow save, another program may have taken over.
      if (!(await isMine()))
        throw new Error("Saving took too long. Nothing was saved. Try again.");
    });
  } finally {
    if (await isMine()) await rm(lock, { force: true });
  }
}

export function openGrants(path: string, now: () => Date): GrantStore {
  type Saved = { grant: ApprovalEvidence; label: string; savedAt: string };
  const read = async (): Promise<{
    grants: Saved[];
    organizations: unknown[];
  }> => {
    const value = await readJson(path);
    if (value === undefined) return { grants: [], organizations: [] };
    if (
      !isRecord(value) ||
      !Array.isArray(value.grants) ||
      !Array.isArray(value.organizations) ||
      !value.grants.every((entry) => isRecord(entry) && isRecord(entry.grant))
    )
      throw new Error(`${path} is damaged. Fix or delete it, then try again.`);
    return {
      grants: value.grants as Saved[],
      organizations: value.organizations,
    };
  };
  return {
    async find(scope, scopeId) {
      return (await read()).grants.find(
        ({ grant }) => grant.scope === scope && grant.scopeId === scopeId,
      )?.grant;
    },
    async save(grant, label) {
      const previous = grantWrites.get(path) ?? Promise.resolve();
      const write = previous.then(async () => {
        await withGrantFileLock(path, async (stillMine) => {
          const saved = await read();
          const others = saved.grants.filter(
            (entry) =>
              entry.grant.scope !== grant.scope ||
              entry.grant.scopeId !== grant.scopeId,
          );
          const next = {
            ...saved,
            grants: [...others, { grant, label, savedAt: now().toISOString() }],
          };
          await stillMine();
          await writeJson(path, next);
        });
      });
      grantWrites.set(
        path,
        write.catch(() => {}),
      );
      await write;
    },
  };
}

function openOrigins(path: string): OriginStore {
  const read = async () => {
    const value = await readJson(path);
    return isRecord(value) ? value : {};
  };
  return {
    async get(name) {
      const saved = await read();
      const value = Object.hasOwn(saved, name) ? saved[name] : undefined;
      return isRecord(value) &&
        typeof value.repository === "string" &&
        typeof value.folder === "string" &&
        typeof value.commit === "string"
        ? {
            repository: value.repository,
            folder: value.folder,
            commit: value.commit,
          }
        : undefined;
    },
    async set(name, identity) {
      const entries = Object.entries(await read()).filter(
        ([key]) => key !== name,
      );
      await writeJson(path, Object.fromEntries([...entries, [name, identity]]));
    },
  };
}

function openOverrides(path: string) {
  const list = async () => {
    const value = await readJson(path);
    if (value === undefined) return [];
    // A type that is allowed finding by finding by now does not count for the
    // whole type any more. Leaving it out only means asking again.
    const outdated = (entry: unknown) =>
      isRecord(entry) &&
      entry.kind === "type" &&
      typeof entry.type === "string" &&
      isMalwareType(entry.type);
    return checkOverrides(
      Array.isArray(value) ? value.filter((entry) => !outdated(entry)) : value,
    );
  };
  return {
    list,
    add: (added: readonly ScanOverride[]) =>
      withGrantFileLock(path, async (stillMine) => {
        const all = addOverrides(await list(), added);
        await stillMine();
        await writeJson(path, all);
      }),
  };
}

function openFingerprints(path: string) {
  const read = async () => {
    const value = await readJson(path);
    return isRecord(value) ? value : {};
  };
  return {
    async get(name: string) {
      const saved = await read();
      const value = Object.hasOwn(saved, name) ? saved[name] : undefined;
      return typeof value === "string" ? value : undefined;
    },
    async set(name: string, fingerprint: string) {
      const entries = Object.entries(await read()).filter(
        ([key]) => key !== name,
      );
      await writeJson(
        path,
        Object.fromEntries([...entries, [name, fingerprint]]),
      );
    },
  };
}

async function readScannerChoice(path: string): Promise<ScannerChoice> {
  const value = await readJson(path);
  if (value === undefined) return defaultScannerChoice;
  const known = new Set(BUILT_IN_SCANNERS.map((scanner) => scanner.id));
  if (
    !isRecord(value) ||
    !Array.isArray(value.enabled) ||
    !value.enabled.every((id) => typeof id === "string" && known.has(id)) ||
    // Turning every scanner off only counts when a person confirmed it.
    (value.enabled.length === 0 &&
      (typeof value.allOffConfirmedAt !== "string" ||
        !Number.isFinite(Date.parse(value.allOffConfirmedAt))))
  )
    throw new Error(`${path} is not a valid scanner choice.`);
  return {
    enabled: value.enabled as string[],
    allOffConfirmedAt:
      typeof value.allOffConfirmedAt === "string"
        ? value.allOffConfirmedAt
        : null,
  };
}

/** Finds a listed folder at the newest commit of the default branch. */
export function createLocator(
  readHead: (repo: string) => Promise<{
    commit: string;
    branch: string | null;
  }>,
) {
  return async (place: {
    repo: string;
    path?: string;
    refAndPath?: string;
  }): Promise<SkillFolderIdentity> => {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(place.repo))
      throw new Error("The listing does not name a GitHub repository.");
    const { commit, branch } = await readHead(place.repo);
    let folder = place.path;
    if (folder === undefined) {
      if (
        !branch ||
        (place.refAndPath !== branch &&
          !place.refAndPath?.startsWith(`${branch}/`))
      )
        throw new Error(
          "The listing does not point to the repository's default branch.",
        );
      folder =
        place.refAndPath === branch
          ? "."
          : place.refAndPath.slice(branch.length + 1);
    }
    return { repository: place.repo.toLowerCase(), folder, commit };
  };
}

const PUBLIC_BELTS =
  "https://raw.githubusercontent.com/CompleteTech-Skills/ct-toolbelts/main/belts/";

/** The belts on this computer, and the public ones when "online" is true. */
function openBelts(
  root: string,
  o: Pick<ProgramDeps, "fetch">,
  now: () => Date,
) {
  const mode = (origin: "saved" | "imported") =>
    origin === "saved" ? "local" : "portable";
  const library = openBeltLibrary({
    root: join(root, "belts"),
    read: (text, origin) => readBelt(text, mode(origin)),
    now,
  });
  const publicIndex = createPublicBeltIndex({
    url: `${PUBLIC_BELTS}index.json`,
    file: nodeCacheFile(join(root, "public-belts.json")),
    fetch: o.fetch,
    now,
    parse: parsePublicBeltList,
  });
  const readLink = (url: string) =>
    previewImport({ kind: "link", url }, { fetch: o.fetch, openFile });
  return {
    library,
    readLink,
    find: (needs: readonly string[], online: boolean) =>
      discoverBelts({ needs, library, ...(online ? { publicIndex } : {}) }),
    async open(
      name: string,
      source: BeltSource,
      online: boolean,
    ): Promise<Belt | undefined> {
      if (source === "public") {
        if (!online || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name))
          return undefined;
        const found = await readLink(`${PUBLIC_BELTS}${name}.yaml`);
        if (found.status === "failed") {
          if (found.reason === "not-found") return undefined;
          throw new Error(
            `The public belt could not be read. ${found.message}`,
          );
        }
        const checked =
          found.status === "preview"
            ? checkPublicBelt(`${name}.yaml`, found.text)
            : undefined;
        if (!checked?.ok)
          throw new Error(`The public belt ${name} is damaged.`);
        return checked.belt;
      }
      const { entries } = await library.list();
      const entry = entries.find(
        (known) => known.name === name && known.origin === source,
      );
      const read = entry && readBelt(entry.text, mode(source));
      return read?.ok ? read.belt : undefined;
    },
  };
}

async function openFile(path: string) {
  const file = await open(path, "r");
  const isFile = (await file.stat()).isFile();
  if (!isFile) await file.close();
  return {
    isFile,
    chunks: isFile ? file.createReadStream() : Readable.from([]),
  };
}

/** Runs "ct-toolbelts import". Only a person uses it, from a terminal. */
async function importBelt(
  o: ProgramDeps,
  command: { from: string; mine: boolean; replace: boolean },
  now: () => Date,
): Promise<number> {
  const root = dirname(libraryRoot(o.platform, o.env, o.home));
  const { library, readLink } = openBelts(root, o, now);
  const isLink = /^https?:\/\//i.test(command.from);
  let text: string;
  if (command.mine && !isLink) text = await readFile(command.from, "utf8");
  else {
    const found = isLink
      ? await readLink(command.from)
      : await previewImport(
          { kind: "file", path: command.from },
          { fetch: o.fetch, openFile },
        );
    if (found.status === "failed") throw new Error(found.message);
    if (found.status === "invalid")
      throw new Error(problemText(found.problems));
    text = found.text;
  }
  const stored = await library.put(text, command.mine ? "saved" : "imported", {
    replace: command.replace,
  });
  if (stored.status === "invalid")
    throw new Error(problemText(stored.problems as BeltProblem[]));
  const { name, version } = stored.entry;
  if (stored.status === "exists") {
    if (stored.entry.text !== text)
      throw new Error(
        `You already have a belt named ${name}, version ${version}. Add --replace to put this one in its place.`,
      );
    o.output.write(`You already have this belt: ${name} ${version}.\n`);
    return 0;
  }
  o.output.write(
    `Added the belt ${name} ${version}. Nothing was downloaded or loaded. Ask your agent to load it.\n`,
  );
  return 0;
}

const problemText = (problems: readonly BeltProblem[]) =>
  `This is not a valid belt. ${problems
    .slice(0, 5)
    .map(({ line, message, fix }) => `Line ${line}: ${message} ${fix}`)
    .join(" ")}`;

const siteNames: Record<string, string> = {
  skillsmp: "SkillsMP",
  "agentskill.sh": "agentskill.sh",
};

export async function runProgramCommand(
  args: readonly string[],
  o: ProgramDeps,
): Promise<number> {
  const now = () => new Date();
  const questions = createPersonQuestions({
    write: (data) => o.output.write(data),
    timeoutMs: o.answerTimeoutMs ?? 10 * 60 * 1000,
  });

  const closers: (() => Promise<void>)[] = [];
  const createHandler = async ({
    agent,
    session,
    contextWindow = null,
  }: {
    agent: AgentId;
    session: string | null;
    contextWindow?: number | null;
  }): Promise<MessageHandler> => {
    const root = dirname(libraryRoot(o.platform, o.env, o.home));
    const connectors: Connector[] = [
      createSkillsmpConnector({ fetch: o.fetch, now: Date.now }),
      createAgentskillShConnector({ fetch: o.fetch, now: Date.now }),
    ];
    const grants = openGrants(join(root, "trust.json"), now);
    const readSnapshot =
      o.readSnapshot ?? createGitHubSnapshotReader({ fetch: o.fetch });
    const readHead = createHeadReader({
      fetch: o.fetch,
      now: Date.now,
      ...(o.keepCommitMs === undefined ? {} : { keepMs: o.keepCommitMs }),
    });
    const locate = createLocator(readHead);
    const checkMember = createMembershipCheck({
      fetch: o.fetch,
      now: Date.now,
    });
    /** Only an older commit needs GitHub's API, which allows few requests. */
    const belongs = async (repository: string, commit: string) => {
      const head = await readHead(repository).catch(() => undefined);
      return head?.branch && head.commit === commit
        ? { status: "member" as const, branch: head.branch, tip: commit }
        : checkMember(repository, commit);
    };
    const belts = openBelts(root, o, now);
    let servers = new Map<string, ServerEntry>();
    let serverProblem: string | undefined;
    try {
      servers = readServers(await readJson(join(root, "servers.json")));
    } catch (error) {
      // Skills still work, and a search for tools says what is wrong.
      serverProblem = `servers.json was not used. ${error instanceof Error ? error.message : ""}`;
    }
    const available = o.scanners ?? connectedScanners;
    const choice = await readScannerChoice(join(root, "scanners.json"));
    const infos = choice.enabled.map((id) =>
      BUILT_IN_SCANNERS.find((scanner) => scanner.id === id)!,
    );

    const openOne = async (sessionKey: string): Promise<MessageHandler> => {
      const file = createHash("sha256").update(sessionKey).digest("hex");
      const skills = createSkillBackend({
        siteNames: connectors.map(({ source }) => siteNames[source] ?? source),
        async search(text) {
          const result = await searchAllSources<SearchInput, SourceListing>(
            connectors,
            { text, limit: 10 },
            { timeLimitMs: 8_000 },
          );
          return {
            found: result.found.flatMap((entry) => entry.results),
            skipped: result.skipped.map(({ source, message }) => ({
              source: siteNames[source] ?? source,
              message,
            })),
          };
        },
        locate,
        download: (identity) =>
          cacheSkillFolder({
            ...identity,
            cacheRoot: join(root, "skills"),
            readSnapshot,
          }),
        scanners: {
          names: infos.map((info) => info.name),
          sendDataOut: infos.some((info) => info.sendsDataOut),
        },
        async scan(folder): Promise<ScanReport> {
          const missing = infos.filter(
            (info) => !available.some((scanner) => scanner.id === info.id),
          );
          const report = await runScanners(
            folder,
            available.filter((scanner) => choice.enabled.includes(scanner.id)),
            o.run ?? runProgram,
          );
          if (missing.length === 0) return report;
          return {
            ...report,
            evidence: "failed",
            summary: "scan failed",
            failures: [
              ...report.failures,
              ...missing.map((info) => ({
                scanner: info.name,
                reason: "Tool Belts cannot run this scanner yet.",
              })),
            ],
          };
        },
        ask: questions.ask,
        grants,
        origins: openOrigins(join(root, "origins", `${file}.json`)),
        overrides: openOverrides(join(root, "overrides.json")),
        contextWindow: async () => contextWindow,
      });
      const tools = createToolBackend({
        servers,
        ...(serverProblem === undefined ? {} : { problem: serverProblem }),
        surroundings: o.env,
        ask: questions.ask,
        grants,
        fingerprints: openFingerprints(join(root, "tools", `${file}.json`)),
        timeoutMs: o.serverTimeoutMs ?? 60_000,
      });
      closers.push(tools.close);
      return createServer({
        backend: withBelts(
          withTools(skills, tools),
          createBeltBackend({
            find: belts.find,
            open: belts.open,
            belongs,
            skills: skills.parts,
            tools: tools.parts,
            ask: questions.ask,
            grants,
            contextWindow: async () => contextWindow,
          }),
          skills.parts,
        ),
        root: join(root, "sessions"),
        sessionId: sessionKey,
      });
    };

    if (session !== null) return openOne(JSON.stringify([agent, session]));
    return createSessionRouter({
      agent,
      sessionOf:
        agent === "codex"
          ? codexThread
          : sessionFromMeta("antigravity.google/conversation_id"),
      // Only answers questions that belong to no session, such as tools/list.
      base: await openOne(JSON.stringify([agent, "no session"])),
      open: openOne,
    });
  };

  try {
    return await runCommand(args, {
      version: o.version,
      nodeVersion: o.nodeVersion,
      newSessionId: randomUUID,
      input: questions.messages(o.input),
      output: o.output,
      errors: o.errors,
      createHandler,
      importBelt: (command) => importBelt(o, command, now),
    });
  } finally {
    // The servers this program started stop with it.
    await Promise.all(closers.map((close) => close()));
  }
}
