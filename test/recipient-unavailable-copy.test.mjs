import assert from "node:assert/strict";
import test from "node:test";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { recipientUnavailableCopy } from "../packages/picker/src/recipient-unavailable-copy.ts";

function skill(path, repo = "github.com/example-org/skills") {
  return {
    kind: "skill",
    name: "review",
    path,
    repo,
    commit: "a".repeat(40),
    found_on: ["example-source"],
  };
}

function server(name, ...tools) {
  return {
    kind: "tool",
    server: name,
    tools: tools.map((tool) => ({
      name: tool,
      fingerprint: "sha256:" + "b".repeat(64),
    })),
  };
}

test("keeps namesakes and each server's tools with their own reasons in belt order", () => {
  const availability = checkAvailability(
    [
      skill("skills/site/review"),
      server("reports", "read", "_export"),
      skill("skills/code/review"),
      server("checks", "read", "check.links"),
      skill(".", "github.com/example-org/other"),
      skill("skills/ready", "github.com/example-org/ready"),
      { ...server("remote", "publish"), url: "https://example.test/mcp" },
      { ...server("packaged", "build"), package: "npm:example@1.0.0" },
    ],
    {
      repoAccess(repo) {
        if (repo.endsWith("/ready")) return "readable";
        if (repo.endsWith("/other")) return "unknown";
        return "no-access";
      },
      serverPresent(name) {
        if (name === "checks") throw new Error("offline");
        return false;
      },
    },
  );

  const before = structuredClone(availability);
  assert.equal(
    recipientUnavailableCopy(availability),
    [
      "Skill review (skills/site/review) — Repository not accessible",
      "Server reports (read, _export) — Local server not present and has no address",
      "Skill review (skills/code/review) — Repository not accessible",
      "Server checks (read, check.links) — Local server presence could not be checked",
      "Skill review (.) — Repository access could not be checked",
    ].join("\n"),
  );
  assert.deepEqual(availability, before);
});

test("each recheck drops recovered items and reflects the current reason", () => {
  const items = [skill("skills/review"), server("reports", "read")];
  const initial = checkAvailability(items, {
    repoAccess() {
      throw new Error("offline");
    },
    serverPresent: () => false,
  });
  const partial = checkAvailability(items, {
    repoAccess: () => "no-access",
    serverPresent: () => true,
  });
  const resolved = checkAvailability(items, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  assert.equal(
    recipientUnavailableCopy(initial),
    "Skill review (skills/review) — Repository access could not be checked\n" +
      "Server reports (read) — Local server not present and has no address",
  );
  assert.deepEqual(initial.choices, ["cancel"]);
  assert.equal(
    recipientUnavailableCopy(partial),
    "Skill review (skills/review) — Repository not accessible",
  );
  assert.deepEqual(partial.choices, ["load-rest", "cancel"]);
  assert.equal(recipientUnavailableCopy(resolved), "");
  assert.deepEqual(resolved.choices, ["load-all", "cancel"]);
});

test("withholds non-belt paths, addresses and extra metadata even on unavailable items", () => {
  const availability = checkAvailability(
    [
      { ...skill("skills/review"), localPath: "/cache/example" },
      skill("/cache/outside"),
      skill("C:\\cache\\outside"),
      skill("skills/../outside"),
      server("https://example.test/mcp", "read"),
      server("checks", "inspect", "/cache/tool"),
    ],
    { repoAccess: () => "unknown", serverPresent: () => false },
  );

  assert.equal(
    recipientUnavailableCopy(availability),
    [
      "Skill review (skills/review) — Repository access could not be checked",
      ...Array(3).fill(
        "Skill review ([omitted]) — Repository access could not be checked",
      ),
      "Server [omitted] (read) — Local server not present and has no address",
      "Server checks (inspect, [omitted]) — Local server not present and has no address",
    ].join("\n"),
  );
});
