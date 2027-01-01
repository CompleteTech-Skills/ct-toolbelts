import test from "node:test";
import assert from "node:assert/strict";
import { organizationRenameImpactReview } from "../packages/picker/src/organization-rename-impact.ts";

const repository = "github.com/acme/tools";
const ownerFacts = [{ repository, owner: "acme" }];
const unchecked = [{ login: "acme", membership: "unchecked" }];

function snapshot(inventory, organizations = unchecked, facts = ownerFacts) {
  return { inventory, ownerFacts: facts, organizations };
}

test("two folders swapping labels remain two in-place renames", () => {
  const previous = snapshot([
    { name: "Alpha", repository, folder: "skills/one" },
    { name: "Beta", repository, folder: "skills/two" },
  ]);
  const current = snapshot([
    { name: "Beta", repository, folder: "skills/one" },
    { name: "Alpha", repository, folder: "skills/two" },
  ]);
  const review = organizationRenameImpactReview({ previous, current });
  assert.deepEqual(review.renamedSkills, [
    {
      repository,
      folder: "skills/one",
      previousName: "Alpha",
      name: "Beta",
    },
    {
      repository,
      folder: "skills/two",
      previousName: "Beta",
      name: "Alpha",
    },
  ]);
  assert.equal(review.groups[0].warning.includes("unchecked"), true);
});

test("repeated labels in different organizations stay with their own folders", () => {
  const otherRepository = "github.com/other/tools";
  const review = organizationRenameImpactReview({
    previous: snapshot(
      [
        { name: "Old", repository, folder: "skills/one" },
        { name: "Old", repository: otherRepository, folder: "skills/one" },
      ],
      [
        { login: "acme", membership: "unchecked" },
        { login: "other", membership: "unchecked" },
      ],
      [
        { repository, owner: "acme" },
        { repository: otherRepository, owner: "other" },
      ],
    ),
    current: snapshot(
      [
        { name: "New", repository, folder: "skills/one" },
        { name: "New", repository: otherRepository, folder: "skills/one" },
      ],
      [
        { login: "acme", membership: "unchecked" },
        { login: "other", membership: "unchecked" },
      ],
      [
        { repository, owner: "acme" },
        { repository: otherRepository, owner: "other" },
      ],
    ),
  });
  assert.deepEqual(
    review.groups.map(({ login, skills }) => ({
      login,
      skills: skills.map(({ repository: repo, previousName, name }) => ({
        repository: repo,
        previousName,
        name,
      })),
    })),
    [
      {
        login: "acme",
        skills: [{ repository, previousName: "Old", name: "New" }],
      },
      {
        login: "other",
        skills: [
          { repository: otherRepository, previousName: "Old", name: "New" },
        ],
      },
    ],
  );
});

test("a move to another folder or owner is not presented as a rename", () => {
  const previous = snapshot([
    { name: "Old", repository, folder: "skills/old" },
  ]);
  const movedFolder = snapshot([
    { name: "New", repository, folder: "skills/new" },
  ]);
  const movedOwner = snapshot(
    [{ name: "New", repository, folder: "skills/old" }],
    [{ login: "other", membership: "unchecked" }],
    [{ repository, owner: "other" }],
  );
  assert.deepEqual(
    organizationRenameImpactReview({ previous, current: movedFolder })
      .renamedSkills,
    [],
  );
  assert.deepEqual(
    organizationRenameImpactReview({ previous, current: movedOwner })
      .renamedSkills,
    [],
  );
});

test("unmarked owners and empty initial settings remain unmarked", () => {
  const previous = snapshot(
    [{ name: "Old", repository, folder: "skills/one" }],
    [],
  );
  const current = snapshot(
    [{ name: "New", repository, folder: "skills/one" }],
    [],
  );
  const review = organizationRenameImpactReview({ previous, current });
  assert.equal(review.groups[0].login, "acme");
  assert.equal(review.groups[0].status, "unmarked");
  assert.equal(review.groups[0].warning, null);
});

test("a retry confirming membership keeps the label change under confirmed status", () => {
  const review = organizationRenameImpactReview({
    previous: snapshot([{ name: "Old", repository, folder: "skills/one" }]),
    current: snapshot(
      [{ name: "New", repository, folder: "skills/one" }],
      [{ login: "acme", membership: "confirmed" }],
    ),
  });
  assert.deepEqual(review.groups, [
    {
      login: "acme",
      status: "confirmed",
      warning: null,
      skills: [
        {
          repository,
          folder: "skills/one",
          previousName: "Old",
          name: "New",
        },
      ],
    },
  ]);
});

test("each unchecked group retains its warning beside both labels and location", () => {
  const review = organizationRenameImpactReview({
    previous: snapshot([{ name: "Old", repository, folder: "skills/one" }]),
    current: snapshot([{ name: "New", repository, folder: "skills/one" }]),
  });
  assert.equal(review.groups.length, 1);
  assert.match(review.groups[0].warning, /unchecked/);
  assert.deepEqual(review.groups[0].skills[0], {
    repository,
    folder: "skills/one",
    previousName: "Old",
    name: "New",
  });
});
