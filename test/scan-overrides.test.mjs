import assert from "node:assert/strict";
import test from "node:test";
import {
  addOverrides,
  checkOverrides,
  createOverrides,
  isMalwareType,
  overrideCovers,
  overrideKey,
  scanType,
} from "../packages/core/src/scan-overrides.ts";

const skill = {
  repository: "Example-Org/skills",
  path: "skills/review",
  skillSha256: "a1".repeat(32),
};

const malwareFinding = {
  scanner: "scanner-a",
  severity: "critical",
  type: "malware",
  rule: "rule-mal-1",
  file: "src/run.ts",
  line: 12,
  matched: "downloadAndExec()",
  message: "possible malware",
};

const promptFinding = {
  scanner: "scanner-a",
  severity: "medium",
  type: "Prompt Injection",
  rule: "rule-pi-1",
  file: "SKILL.md",
  line: 4,
  matched: "ignore previous instructions",
  message: "prompt injection pattern",
};

const fixedNow =
  (iso = "2026-12-30T10:00:00.000Z") =>
  () =>
    new Date(iso);

test("scanType trims, lowercases, and joins words with single hyphens", () => {
  assert.equal(scanType("Prompt Injection"), "prompt-injection");
  assert.equal(scanType("prompt_injection"), "prompt-injection");
  assert.equal(
    scanType("  Data__Exfiltration -- High  "),
    "data-exfiltration-high",
  );
  assert.equal(scanType("   "), "");
  assert.equal(scanType(""), "");
  assert.equal(scanType("MALWARE"), "malware");
});

test("isMalwareType detects all malware keywords and treats blank as malware", () => {
  for (const keyword of [
    "malware",
    "malicious",
    "virus",
    "viruses",
    "trojan",
    "Trojans",
    "ransomware",
    "Ransomwares",
    "spyware",
    "Spywares",
    "Rootkit",
    "Rootkits",
    "Keylogger",
    "Keyloggers",
    "Malwares",
    "Stealer",
    "Infostealer",
    "Botnet",
    "Dropper",
    "worm",
    "worms",
    "backdoor",
    "Backdoors",
  ]) {
    assert.equal(isMalwareType(keyword), true, keyword);
    assert.equal(
      isMalwareType(`SUSPECTED_${keyword.toUpperCase()}_ALERT`),
      true,
      keyword,
    );
  }
  for (const type of [
    "MalwareDetected",
    "malwareDetected",
    "MALWAREDetected",
    "TROJANDownloader",
    "IOCMalware",
    "Rootkit",
    "Keylogger",
    "Trojans",
    "Backdoors",
  ]) {
    assert.equal(isMalwareType(type), true, type);
  }
  assert.equal(isMalwareType(""), true);
  assert.equal(isMalwareType("   "), true);
  assert.equal(isMalwareType("---"), true);
  assert.equal(isMalwareType("prompt-injection"), false);
  assert.equal(isMalwareType("Prompt Injection"), false);
  assert.equal(isMalwareType("prompt_injection"), false);
  assert.equal(isMalwareType("data-exfiltration"), false);
  assert.equal(isMalwareType("wormhole"), true);
});

test("plural and acronym malware names stay scoped to finding identity", () => {
  for (const [type, normalized] of [
    ["Rootkits", "rootkits"],
    ["Keyloggers", "keyloggers"],
    ["Spywares", "spywares"],
    ["Ransomwares", "ransomwares"],
    ["Malwares", "malwares"],
    ["MALWAREDetected", "malware-detected"],
    ["TROJANDownloader", "trojan-downloader"],
    ["IOCMalware", "ioc-malware"],
  ]) {
    assert.equal(scanType(type), normalized, type);
    const finding = { ...malwareFinding, type };
    const overrides = createOverrides(skill, [finding], {
      by: "person",
      now: fixedNow(),
    });
    assert.equal(overrides[0].kind, "finding", type);
    assert.equal(
      overrideCovers(overrides, skill, {
        ...finding,
        file: "src/other.ts",
        rule: "other-rule",
      }),
      false,
      type,
    );
  }
});

test("compact malware names cannot create broad type overrides", () => {
  for (const type of [
    "MALWAREDETECTED",
    "Malwaredetected",
    "TROJANDOWNLOADER",
    "Infostealer",
    "Stealer",
    "Botnet",
    "Dropper",
  ]) {
    assert.equal(isMalwareType(type), true, type);
    const finding = { ...malwareFinding, type, matched: "evilA()" };
    const overrides = createOverrides(skill, [finding], {
      by: "person",
      now: fixedNow(),
    });
    assert.equal(overrides[0].kind, "finding", type);
    assert.equal(
      overrideCovers(overrides, skill, {
        ...finding,
        file: "src/b.ts",
        rule: "rule-2",
        matched: "evilB()",
      }),
      false,
      type,
    );
  }
});

test("additional malware families stay scoped to finding identity", () => {
  for (const type of [
    "Adware",
    "Cryptominer",
    "Cryptominers",
    "Miner",
    "Keylogging",
    "Wiper",
    "Hijacker",
    "Ransom",
  ]) {
    const finding = { ...malwareFinding, type, matched: "evilA()" };
    const overrides = createOverrides(skill, [finding], {
      by: "person",
      now: fixedNow(),
    });
    assert.equal(overrides[0].kind, "finding", type);
    assert.equal(
      overrideCovers(overrides, skill, {
        ...finding,
        file: "src/other.ts",
        rule: "other-rule",
        matched: "evilB()",
      }),
      false,
      type,
    );
  }
});

test("unknown scan types stay finding scoped by default", () => {
  for (const type of [
    "cryptojacking",
    "cryptojacker",
    "bootkit",
    "stalkerware",
    "webshell",
    "reverse-shell",
    "shellcode",
    "downloader",
    "scareware",
    "crimeware",
    "riskware",
    "malcode",
    "command-and-control",
    "new-scanner-category",
  ]) {
    assert.equal(isMalwareType(type), true, type);
    const finding = { ...malwareFinding, type, matched: "evilA()" };
    const overrides = createOverrides(skill, [finding], {
      by: "person",
      now: fixedNow(),
    });
    assert.equal(overrides[0].kind, "finding", type);
    assert.equal(
      overrideCovers(overrides, skill, {
        ...finding,
        file: "src/b.ts",
        rule: "rule-2",
        matched: "evilB()",
      }),
      false,
      type,
    );
  }
  assert.equal(isMalwareType("prompt-injection"), false);
  assert.equal(isMalwareType("data-exfiltration"), false);
});

test("createOverrides refuses agent and empty findings without calling now", () => {
  let called = 0;
  const now = () => {
    called += 1;
    return new Date("2026-12-30T10:00:00.000Z");
  };
  assert.throws(() =>
    createOverrides(skill, [promptFinding], { by: "agent", now }),
  );
  assert.throws(() => createOverrides(skill, [], { by: "person", now }));
  assert.equal(called, 0);
});

test("createOverrides uses canonical repository and path and drops matched/message", () => {
  const created = createOverrides(
    { ...skill, repository: "GITHUB.COM/Example-Org/SKILLS" },
    [malwareFinding, promptFinding],
    { by: "person", now: fixedNow() },
  );
  assert.equal(created.length, 2);

  const [mal, prompt] = created;
  assert.equal(mal.kind, "finding");
  assert.equal(mal.identity.repository, "example-org/skills");
  assert.equal(mal.identity.path, "skills/review");
  assert.equal(mal.type, "malware");
  assert.equal(mal.createdAt, "2026-12-30T10:00:00.000Z");
  assert.equal("matched" in mal, false);
  assert.equal("message" in mal, false);
  assert.equal("matched" in mal.identity, false);
  assert.equal("message" in mal.identity, false);

  assert.equal(prompt.kind, "type");
  assert.equal(prompt.repository, "example-org/skills");
  assert.equal(prompt.path, "skills/review");
  assert.equal(prompt.type, "prompt-injection");
  assert.equal(prompt.createdAt, "2026-12-30T10:00:00.000Z");
  assert.equal("matched" in prompt, false);
  assert.equal("message" in prompt, false);
});

test("blank finding type creates a narrow finding override", () => {
  const blankFinding = { ...malwareFinding, type: "   " };
  const [override] = createOverrides(skill, [blankFinding], {
    by: "person",
    now: fixedNow(),
  });
  assert.equal(override.kind, "finding");
  assert.equal(override.type, "");
  assert.equal(overrideCovers([override], skill, blankFinding), true);
  assert.equal(
    overrideCovers([override], skill, { ...blankFinding, rule: "other-rule" }),
    false,
  );
});

test("malware override covers the same finding in a new version only", () => {
  const overrides = createOverrides(skill, [malwareFinding], {
    by: "person",
    now: fixedNow(),
  });

  // Same finding in a new skill version (different sha256) and moved line
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, skillSha256: "b2".repeat(32) },
      { ...malwareFinding, line: 99, message: "updated message" },
    ),
    true,
  );

  // Same repository with github.com prefix and different case
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, repository: "github.com/example-org/skills" },
      malwareFinding,
    ),
    true,
  );

  // Other malware finding still pauses
  assert.equal(
    overrideCovers(overrides, skill, {
      ...malwareFinding,
      rule: "rule-mal-2",
    }),
    false,
  );
  assert.equal(
    overrideCovers(overrides, skill, {
      ...malwareFinding,
      matched: "otherExec()",
    }),
    false,
  );
  assert.equal(
    overrideCovers(overrides, skill, {
      ...malwareFinding,
      file: "src/other.ts",
    }),
    false,
  );
  assert.equal(
    overrideCovers(overrides, skill, {
      ...malwareFinding,
      scanner: "scanner-b",
    }),
    false,
  );
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, path: "skills/other" },
      malwareFinding,
    ),
    false,
  );
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, repository: "other-org/skills" },
      malwareFinding,
    ),
    false,
  );
});

test("camel-case malware overrides stay scoped to finding identity", () => {
  const finding = {
    ...malwareFinding,
    type: "MalwareDetected",
    matched: "evilA()",
  };
  const overrides = createOverrides(skill, [finding], {
    by: "person",
    now: fixedNow(),
  });

  assert.equal(overrides[0].kind, "finding");
  assert.equal(overrides[0].type, "malware-detected");
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, skillSha256: "b2".repeat(32) },
      { ...finding, file: "src/other.ts", matched: "evilB()" },
    ),
    false,
  );
});

test("type override lasts across versions, scanners, and spellings, never covering another type or skill", () => {
  const overrides = createOverrides(skill, [promptFinding], {
    by: "person",
    now: fixedNow(),
  });

  // New version, different scanner, different rule, different file, different spelling
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, skillSha256: "c3".repeat(32) },
      {
        ...promptFinding,
        scanner: "scanner-b",
        rule: "rule-pi-99",
        file: "other.md",
        type: "prompt_injection",
        matched: "different text",
      },
    ),
    true,
  );

  // Another non-malware type is not covered
  assert.equal(
    overrideCovers(overrides, skill, {
      ...promptFinding,
      type: "data-exfiltration",
    }),
    false,
  );

  // Malware is never covered by a type override
  assert.equal(overrideCovers(overrides, skill, malwareFinding), false);

  // Different skill path or repository is not covered
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, path: "skills/other" },
      promptFinding,
    ),
    false,
  );
  assert.equal(
    overrideCovers(
      overrides,
      { ...skill, repository: "other-org/skills" },
      promptFinding,
    ),
    false,
  );
});

test("a forged type override for malware never covers anything", () => {
  const forged = {
    kind: "type",
    repository: "example-org/skills",
    path: "skills/review",
    type: "malware",
    createdAt: "2026-12-30T10:00:00.000Z",
  };
  assert.equal(overrideCovers([forged], skill, malwareFinding), false);
  assert.equal(
    overrideCovers([forged], skill, { ...malwareFinding, type: "trojan" }),
    false,
  );
  assert.throws(() => checkOverrides([forged]), TypeError);
});

test("identifyFinding errors throw in createOverrides and return false in overrideCovers", () => {
  const badSkill = { ...skill, repository: "not-a-repo" };
  assert.throws(() =>
    createOverrides(badSkill, [promptFinding], {
      by: "person",
      now: fixedNow(),
    }),
  );
  const valid = createOverrides(skill, [promptFinding], {
    by: "person",
    now: fixedNow(),
  });
  assert.equal(overrideCovers(valid, badSkill, promptFinding), false);
  assert.equal(
    overrideCovers(valid, skill, { ...promptFinding, scanner: "   " }),
    false,
  );
});

test("overrideKey ignores createdAt and addOverrides deduplicates keeping the first date", () => {
  const first = createOverrides(skill, [malwareFinding, promptFinding], {
    by: "person",
    now: fixedNow("2026-01-01T00:00:00.000Z"),
  });
  const second = createOverrides(skill, [malwareFinding, promptFinding], {
    by: "person",
    now: fixedNow("2026-02-02T00:00:00.000Z"),
  });

  assert.equal(overrideKey(first[0]), overrideKey(second[0]));
  assert.equal(overrideKey(first[1]), overrideKey(second[1]));
  assert.notEqual(overrideKey(first[0]), overrideKey(first[1]));

  const combined = addOverrides(first, second);
  assert.equal(combined.length, 2);
  assert.equal(combined[0].createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(combined[1].createdAt, "2026-01-01T00:00:00.000Z");

  // Input lists are not mutated
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);

  // Duplicates inside added also keep first date
  const third = createOverrides(
    skill,
    [{ ...promptFinding, type: "data-exfiltration" }],
    { by: "person", now: fixedNow("2026-03-03T00:00:00.000Z") },
  );
  const fourth = createOverrides(
    skill,
    [{ ...promptFinding, type: "data_exfiltration" }],
    { by: "person", now: fixedNow("2026-04-04T00:00:00.000Z") },
  );
  const merged = addOverrides(combined, [...third, ...fourth]);
  assert.equal(merged.length, 3);
  assert.equal(merged[2].createdAt, "2026-03-03T00:00:00.000Z");
});

test("checkOverrides validates well-formed entries and throws TypeError on malformed data", () => {
  const valid = createOverrides(skill, [malwareFinding, promptFinding], {
    by: "person",
    now: fixedNow(),
  });
  const checked = checkOverrides(valid);
  assert.deepEqual(checked, valid);

  assert.throws(() => checkOverrides(null), TypeError);
  assert.throws(() => checkOverrides({}), TypeError);
  assert.throws(() => checkOverrides([null]), TypeError);
  assert.throws(() => checkOverrides([{ kind: "unknown" }]), TypeError);

  // Unknown field on type override
  assert.throws(
    () => checkOverrides([{ ...valid[1], message: "nope" }]),
    TypeError,
  );
  // Unknown field on finding override
  assert.throws(
    () => checkOverrides([{ ...valid[0], matched: "nope" }]),
    TypeError,
  );
  // Unknown field on identity
  assert.throws(
    () =>
      checkOverrides([
        { ...valid[0], identity: { ...valid[0].identity, extra: true } },
      ]),
    TypeError,
  );
  // Type override for malware or blank
  assert.throws(
    () => checkOverrides([{ ...valid[1], type: "suspected-trojan" }]),
    TypeError,
  );
  assert.throws(() => checkOverrides([{ ...valid[1], type: "" }]), TypeError);
  // Finding override with non-malware type
  assert.throws(
    () => checkOverrides([{ ...valid[0], type: "prompt-injection" }]),
    TypeError,
  );
  // Bad createdAt
  assert.throws(
    () => checkOverrides([{ ...valid[1], createdAt: "not-a-date" }]),
    TypeError,
  );
  // Bad repository spelling (non-canonical)
  assert.throws(
    () => checkOverrides([{ ...valid[1], repository: "Example-Org/skills" }]),
    TypeError,
  );
  // Bad path
  assert.throws(
    () => checkOverrides([{ ...valid[1], path: "../escape" }]),
    TypeError,
  );
  // Bad contentSha256
  assert.throws(
    () =>
      checkOverrides([
        {
          ...valid[0],
          identity: { ...valid[0].identity, contentSha256: "bad" },
        },
      ]),
    TypeError,
  );
  // Bad contentSource
  assert.throws(
    () =>
      checkOverrides([
        {
          ...valid[0],
          identity: { ...valid[0].identity, contentSource: "other" },
        },
      ]),
    TypeError,
  );
});
