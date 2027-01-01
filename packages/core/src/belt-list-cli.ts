import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBeltList, isListCurrent, readBeltFolder } from "./belt-list.ts";
import { writeBeltList } from "./write-belt-list.ts";

const UPDATE_COMMAND =
  "node --experimental-strip-types packages/core/src/belt-list-cli.ts";
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error(`Usage: ${UPDATE_COMMAND} [--check]`);
    process.exitCode = 1;
    return;
  }

  const checkOnly = args[0] === "--check";
  const beltsFolder = fileURLToPath(new URL("../../../belts", import.meta.url));
  const indexPath = path.join(beltsFolder, "index.json");

  let files: { name: string; text: string }[];
  try {
    files = await readBeltFolder(beltsFolder);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const result = buildBeltList(files);
  if (!result.ok) {
    for (const problem of result.problems) {
      console.error(`${problem.file}: ${problem.message}`);
    }
    process.exitCode = 1;
    return;
  }

  if (checkOnly) {
    let committed: string;
    try {
      committed = utf8Decoder.decode(await readFile(indexPath));
    } catch {
      console.error(
        `belts/index.json is missing or unreadable. Run: ${UPDATE_COMMAND}`,
      );
      process.exitCode = 1;
      return;
    }

    if (!isListCurrent(committed, result.text)) {
      console.error(`belts/index.json is out of date. Run: ${UPDATE_COMMAND}`);
      process.exitCode = 1;
      return;
    }
    return;
  }

  await writeBeltList(indexPath, result.text);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
