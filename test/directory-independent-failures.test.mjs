import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  mapSkillsDirectoryMainApiResponse,
  mapSkillsDirectoryRegistryResponse,
} from "../packages/connectors/src/skills-directory-response.ts";

const fixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skills-directory.json", import.meta.url),
    "utf8",
  ),
);
const missingKeyExchange = fixture.exchanges.find((exchange) =>
  exchange.purpose.includes("v1 endpoint without a key"),
);
const registryExchange = fixture.exchanges.find(
  (exchange) => exchange.purpose === "search, registry endpoint",
);

const EXPECTED_BAD_RESPONSE = {
  ok: false,
  kind: "bad-response",
  message: "The source returned an invalid response.",
};
const EXPECTED_SIGN_IN_NEEDED = {
  ok: false,
  kind: "sign-in-needed",
  message: "Skills Directory was skipped because it needs a user API key.",
};

test("failure objects returned by both mappers are independent across calls and mutations", () => {
  const firstRegistryFailure = mapSkillsDirectoryRegistryResponse({
    registry: "other",
    skills: [],
  });
  assert.deepEqual(firstRegistryFailure, EXPECTED_BAD_RESPONSE);

  const missingAccessFirst = mapSkillsDirectoryMainApiResponse(
    missingKeyExchange.response,
  );
  assert.deepEqual(missingAccessFirst, EXPECTED_SIGN_IN_NEEDED);

  const validPage = mapSkillsDirectoryRegistryResponse(
    registryExchange.response.body,
  );
  assert.equal(validPage.ok, true);
  assert.equal(validPage.results.length, 3);
  for (const listing of validPage.results) {
    assert.equal("grade" in listing, false);
    assert.equal("official" in listing, false);
    assert.equal(
      listing.scores.some((score) => /grade|security/i.test(score.label)),
      false,
    );
  }

  // Mutate the first registry bad-response failure (message and kind).
  firstRegistryFailure.message = "mutated registry message";
  firstRegistryFailure.kind = "offline";

  // A subsequent main API bad-response must be independent and keep original wording/kind.
  const mainBadResponse = mapSkillsDirectoryMainApiResponse({
    status: 500,
    body: { error: { code: "MISSING_API_KEY" } },
  });
  assert.notEqual(mainBadResponse, firstRegistryFailure);
  assert.deepEqual(mainBadResponse, EXPECTED_BAD_RESPONSE);

  // Mutate the main API bad-response and verify a subsequent registry failure is unaffected.
  mainBadResponse.message = "mutated main api bad response";
  mainBadResponse.kind = "limit-reached";

  const secondRegistryFailure = mapSkillsDirectoryRegistryResponse(null);
  assert.notEqual(secondRegistryFailure, firstRegistryFailure);
  assert.notEqual(secondRegistryFailure, mainBadResponse);
  assert.deepEqual(secondRegistryFailure, EXPECTED_BAD_RESPONSE);
  assert.equal(firstRegistryFailure.message, "mutated registry message");
  assert.equal(firstRegistryFailure.kind, "offline");
  assert.equal(mainBadResponse.message, "mutated main api bad response");
  assert.equal(mainBadResponse.kind, "limit-reached");

  // Mutate the recorded missing-access response and verify subsequent calls are independent.
  missingAccessFirst.message = "mutated sign-in message";
  missingAccessFirst.kind = "bad-response";

  const missingAccessSecond = mapSkillsDirectoryMainApiResponse(
    missingKeyExchange.response,
  );
  assert.notEqual(missingAccessSecond, missingAccessFirst);
  assert.deepEqual(missingAccessSecond, EXPECTED_SIGN_IN_NEEDED);
  assert.equal(missingAccessFirst.message, "mutated sign-in message");
  assert.equal(missingAccessFirst.kind, "bad-response");

  // Verify a valid registry page still omits unavailable grades after failures and mutations.
  const pageWithGrade = structuredClone(registryExchange.response.body);
  pageWithGrade.skills[0].grade = "A";
  pageWithGrade.skills[0].securityGrade = "A";
  pageWithGrade.skills[0].securityScore = 99;
  const secondValidPage = mapSkillsDirectoryRegistryResponse(pageWithGrade);
  assert.equal(secondValidPage.ok, true);
  assert.equal(secondValidPage.results.length, 3);
  for (const listing of secondValidPage.results) {
    assert.equal("grade" in listing, false);
    assert.equal("official" in listing, false);
    assert.equal(
      listing.scores.some((score) => /grade|security/i.test(score.label)),
      false,
    );
  }
});

test("alternating invalid registry inputs, missing-access responses, and valid pages never share failure references", () => {
  const invalidRegistryInputs = [
    null,
    undefined,
    [],
    {},
    { registry: "other", skills: [] },
    { registry: "skillsdirectory", skills: {} },
  ];

  const seenFailures = [];
  for (const [index, input] of invalidRegistryInputs.entries()) {
    const badRegistry = mapSkillsDirectoryRegistryResponse(input);
    assert.deepEqual(badRegistry, EXPECTED_BAD_RESPONSE);
    for (const previous of seenFailures) {
      assert.notEqual(badRegistry, previous);
    }
    badRegistry.message = `registry-${index}`;
    seenFailures.push(badRegistry);

    const missingAccess = mapSkillsDirectoryMainApiResponse(
      missingKeyExchange.response,
    );
    assert.deepEqual(missingAccess, EXPECTED_SIGN_IN_NEEDED);
    for (const previous of seenFailures) {
      assert.notEqual(missingAccess, previous);
    }
    missingAccess.message = `missing-${index}`;
    seenFailures.push(missingAccess);

    const badMainApi = mapSkillsDirectoryMainApiResponse({
      status: 401,
      body: { error: { code: "INVALID_KEY" } },
    });
    assert.deepEqual(badMainApi, EXPECTED_BAD_RESPONSE);
    for (const previous of seenFailures) {
      assert.notEqual(badMainApi, previous);
    }
    badMainApi.message = `main-${index}`;
    seenFailures.push(badMainApi);

    const validPage = mapSkillsDirectoryRegistryResponse(
      registryExchange.response.body,
    );
    assert.equal(validPage.ok, true);
    assert.equal(validPage.dropped, 0);
    assert.equal(validPage.results.length, 3);
  }
});
