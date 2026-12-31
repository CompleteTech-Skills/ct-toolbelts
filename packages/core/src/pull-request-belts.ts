import {
  checkPublicBeltForSubmission,
  checkPublicBeltIndex,
  isPublicBeltFileName,
} from "./public-belt-file.ts";

export type RunGit = (args: readonly string[]) => Promise<Uint8Array>;

export type PullRequestCheck = {
  ok: boolean;
  checked: number;
  lines: string[];
};

const PR_NUMBER_PATTERN = /^[1-9][0-9]{0,9}$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const LS_TREE_META_PATTERN =
  /^([0-7]{6}) (blob|tree|commit|tag) ([0-9a-f]{40}) +(-|[0-9]+)$/;
const ALLOWED_EXTRA_FILES = new Set([
  "LICENSING.md",
  "README.md",
  "index.json",
]);
const REGULAR_FILE_MODE = "100644";
const MAX_BLOB_BYTES = 256 * 1024;
const BELTS_PREFIX = "belts/";

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const lossyUtf8 = new TextDecoder("utf-8", { fatal: false });

function line(message: string): string {
  return `- ${message}`;
}

function decodeStrict(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

function splitNullRecords(data: Uint8Array): {
  records: Uint8Array[];
  malformed: boolean;
} {
  if (data.byteLength === 0) return { records: [], malformed: false };
  const records: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < data.byteLength; i += 1) {
    if (data[i] === 0) {
      records.push(data.subarray(start, i));
      start = i + 1;
    }
  }
  if (start !== data.byteLength) {
    records.push(data.subarray(start));
    return { records, malformed: true };
  }
  return { records, malformed: false };
}

type ParsedEntry =
  | {
      ok: true;
      mode: string;
      type: string;
      oid: string;
      size: number;
      name: string;
    }
  | { ok: false; reason: string };

function parseTreeRecord(raw: Uint8Array): ParsedEntry {
  const tabIndex = raw.indexOf(0x09);
  if (tabIndex === -1) {
    return {
      ok: false,
      reason: `Refused malformed tree entry ${JSON.stringify(lossyUtf8.decode(raw))}.`,
    };
  }
  const metaText = decodeStrict(raw.subarray(0, tabIndex));
  const pathBytes = raw.subarray(tabIndex + 1);
  const pathText = decodeStrict(pathBytes);
  if (metaText === undefined || pathText === undefined) {
    return {
      ok: false,
      reason: `Refused entry with invalid UTF-8 ${JSON.stringify(lossyUtf8.decode(pathBytes))}.`,
    };
  }
  const match = LS_TREE_META_PATTERN.exec(metaText);
  if (!match) {
    return {
      ok: false,
      reason: `Refused malformed tree entry ${JSON.stringify(pathText)}.`,
    };
  }
  const [, mode, type, oid, rawSize] = match;
  if (!pathText.startsWith(BELTS_PREFIX)) {
    return {
      ok: false,
      reason: `Refused unexpected path ${JSON.stringify(pathText)}.`,
    };
  }
  const name = pathText.slice(BELTS_PREFIX.length);
  if (name.includes("/") || name.includes("\\")) {
    return {
      ok: false,
      reason: `Refused subfolder entry ${JSON.stringify(name)}.`,
    };
  }
  if (mode !== REGULAR_FILE_MODE || type !== "blob") {
    return {
      ok: false,
      reason: `Refused non-regular entry ${JSON.stringify(name)} (mode ${JSON.stringify(mode)}, type ${JSON.stringify(type)}).`,
    };
  }
  const size = rawSize === "-" ? Number.NaN : Number(rawSize);
  if (!Number.isSafeInteger(size) || size < 0) {
    return {
      ok: false,
      reason: `Refused entry with invalid size ${JSON.stringify(name)}.`,
    };
  }
  if (size > MAX_BLOB_BYTES) {
    return {
      ok: false,
      reason: `Refused oversized blob ${JSON.stringify(name)} (${size} bytes).`,
    };
  }
  return { ok: true, mode, type, oid, size, name };
}

export async function checkPullRequestBelts(o: {
  number: string;
  headSha: string;
  git: RunGit;
}): Promise<PullRequestCheck> {
  if (typeof o.number !== "string" || !PR_NUMBER_PATTERN.test(o.number)) {
    throw new Error("Invalid pull request number.");
  }
  if (typeof o.headSha !== "string" || !SHA_PATTERN.test(o.headSha)) {
    throw new Error("Invalid pull request head SHA.");
  }

  await o.git([
    "fetch",
    "--no-tags",
    "--depth=1",
    "origin",
    `refs/pull/${o.number}/head`,
  ]);

  const revBytes = await o.git(["rev-parse", "FETCH_HEAD"]);
  const actualHead = (decodeStrict(revBytes) ?? "").trim();
  if (actualHead !== o.headSha) {
    return {
      ok: false,
      checked: 0,
      lines: [
        line(
          `Refused changed head: expected ${JSON.stringify(o.headSha)}, got ${JSON.stringify(actualHead)}.`,
        ),
      ],
    };
  }

  const treeBytes = await o.git([
    "ls-tree",
    "-r",
    "-z",
    "--long",
    "FETCH_HEAD",
    "--",
    "belts/",
  ]);
  const { records, malformed } = splitNullRecords(treeBytes);
  const lines: string[] = [];
  let ok = true;
  let checked = 0;
  let indexText: string | undefined;
  const beltFiles = new Set<string>();

  if (malformed) {
    ok = false;
    lines.push(line("Refused malformed ls-tree output."));
  }

  for (const record of records) {
    const entry = parseTreeRecord(record);
    if (!entry.ok) {
      ok = false;
      lines.push(line(entry.reason));
      continue;
    }
    if (ALLOWED_EXTRA_FILES.has(entry.name)) {
      const blob = await o.git(["cat-file", "blob", entry.oid]);
      if (blob.byteLength > MAX_BLOB_BYTES) {
        ok = false;
        lines.push(
          line(
            `Refused oversized blob ${JSON.stringify(entry.name)} (${blob.byteLength} bytes).`,
          ),
        );
        continue;
      }
      const text = decodeStrict(blob);
      if (text === undefined) {
        ok = false;
        lines.push(
          line(`Refused invalid UTF-8 in ${JSON.stringify(entry.name)}.`),
        );
      } else if (entry.name === "index.json") {
        indexText = text;
      }
      continue;
    }
    if (!isPublicBeltFileName(entry.name)) {
      ok = false;
      lines.push(
        line(`Refused disallowed file ${JSON.stringify(entry.name)}.`),
      );
      continue;
    }
    beltFiles.add(entry.name);

    const blob = await o.git(["cat-file", "blob", entry.oid]);
    checked += 1;
    if (blob.byteLength > MAX_BLOB_BYTES) {
      ok = false;
      lines.push(
        line(
          `Refused oversized blob ${JSON.stringify(entry.name)} (${blob.byteLength} bytes).`,
        ),
      );
      continue;
    }
    const text = decodeStrict(blob);
    if (text === undefined) {
      ok = false;
      lines.push(
        line(`Refused invalid UTF-8 in ${JSON.stringify(entry.name)}.`),
      );
      continue;
    }
    const result = checkPublicBeltForSubmission(entry.name, text);
    if (!result.ok) {
      ok = false;
      for (const problem of result.problems) {
        lines.push(
          line(
            `${JSON.stringify(entry.name)} line ${problem.line} (${JSON.stringify(problem.field)}): ${JSON.stringify(problem.message)}`,
          ),
        );
      }
    } else {
      lines.push(line(`OK ${JSON.stringify(entry.name)}.`));
    }
  }

  if (indexText !== undefined && !checkPublicBeltIndex(indexText, beltFiles)) {
    ok = false;
    lines.push(line('Refused invalid "index.json" for the belt files.'));
  }

  if (ok && checked === 0 && lines.length === 0) {
    lines.push(line("No belt files to check."));
  }

  return { ok, checked, lines };
}
