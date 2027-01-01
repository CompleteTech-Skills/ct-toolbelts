# Contributing a belt

This guide explains how to submit a belt to this repository. Use short pull requests with one belt per change.

## 1. Before you start

You need Git, Node.js 22.19 or later, and your own fork of this repository.

Clone your fork, create a branch, and install dependencies:

```sh
npm ci --ignore-scripts
```

## 2. Write a belt

Add one file at `belts/<belt name>.yaml`. The `name` field must equal the file name without `.yaml`.

This example uses explicitly fictional values. Replace every value with real, verified details before you submit:

```yaml
format_version: 1
name: sample-belt
version: 1.0.0
description: Check a small website before release.
license: CC-BY-4.0
tasks:
  - check a website
category: testing-and-quality
items:
  - kind: skill
    name: sample-root
    repo: github.com/example-org/sample-skills
    path: .
    commit: 0123456789abcdef0123456789abcdef01234567
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: sha256:0000000000000000000000000000000000000000000000000000000000000000
```

In a skill entry, write `repo` as `github.com/owner/repo` in lower case. Give the relative folder `path`; use `.` when the skill is in the repository root. The example shows a root skill and one in a nested folder. Use the full commit object ID: 40 characters for SHA-1 or 64 for SHA-256.

In a tool server entry, give an npm package with an exact version (or an HTTPS address) and each tool's SHA-256 fingerprint.

See [docs/belt-format.md](docs/belt-format.md) for all fields and limits. See [docs/index-entry.md](docs/index-entry.md) for categories.

## 3. Rules

- Link only public repositories.
- The commit must be on the original repository's default branch.
- Do not include keys, tokens, passwords, or private addresses.
- Every tool server needs an exact package version or an HTTPS address.

## 4. Check it

Run the repository checks before you open a pull request:

```sh
npm run check
```

This runs formatting, type checking, and tests.

Automatic checks of repositories, commits, and skill names are planned (#128). Until then, reviewers check them by hand.

## 5. What the check does not cover

The check does not review what a skill tells an agent to do. A pass never means safe.

## 6. Review

Open a pull request from your fork and fill out the template. A maintainer reviews every submission. No response time is promised.

## 7. Licence

Contributed belts are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Code in this repository is licensed under the [MIT License](LICENSE). Linked skills and tools keep their own licences.

## 8. Security problems

Report security problems privately using [SECURITY.md](SECURITY.md). Never open a public issue for a security problem.
