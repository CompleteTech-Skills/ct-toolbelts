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

### Updating an existing belt

Change `version` when its contents or intent change; keep `format_version` at `1` unless the file format changes. See the [worked belt update](docs/belt-update-example.md) for a changed tool and an unchanged skill.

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

### Fixing duplicate entry errors

These synthetic JSON examples are complete public belt files (JSON is accepted as YAML) with `"license":"CC-BY-4.0"` and matching filenames. Verify the intended pin before removing a duplicate; never guess. Real repositories, commits, package origins, fingerprints, and skill contents still need separate verification.

Same skill `repo` and `path` at two commits in `belts/dup-skill.yaml` (rejected at `items[1]`):

```json
{"format_version":1,"name":"dup-skill","version":"1.0.0","license":"CC-BY-4.0","items":[
  {"kind":"skill","name":"check-old","repo":"github.com/example-org/sample-skills","path":"skills/site-check","commit":"0123456789abcdef0123456789abcdef01234567"},
  {"kind":"skill","name":"check-new","repo":"github.com/example-org/sample-skills","path":"skills/site-check","commit":"89abcdef0123456789abcdef0123456789abcdef"}]}
```

Keep one entry in `belts/dup-skill.yaml`; verify which commit is the intended pin:
```json
{"format_version":1,"name":"dup-skill","version":"1.0.0","license":"CC-BY-4.0","items":[{"kind":"skill","name":"site-check","repo":"github.com/example-org/sample-skills","path":"skills/site-check","commit":"89abcdef0123456789abcdef0123456789abcdef"}]}
```

Repeated `server` name and repeated tool `name` in `belts/dup-tool.yaml` (rejected at `items[1].server` and `items[0].tools[1].name`):
```json
{"format_version":1,"name":"dup-tool","version":"1.0.0","license":"CC-BY-4.0","items":[
  {"kind":"tool","server":"site-tools","package":"npm:@example-org/site-tools@1.2.3","tools":[{"name":"check_links","fingerprint":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{"name":"check_links","fingerprint":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}]},
  {"kind":"tool","server":"site-tools","package":"npm:@example-org/site-tools@1.2.3","tools":[{"name":"check_images","fingerprint":"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}]}]}
```

Group distinct tools under one `server` with one entry per tool `name` in `belts/dup-tool.yaml`; verify which server origin (package version or URL) and tool fingerprint are the intended pins:
```json
{"format_version":1,"name":"dup-tool","version":"1.0.0","license":"CC-BY-4.0","items":[{"kind":"tool","server":"site-tools","package":"npm:@example-org/site-tools@1.2.3","tools":[{"name":"check_links","fingerprint":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},{"name":"check_images","fingerprint":"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}]}]}
```

Two different servers may share the same tool `name` in `belts/shared-tool-name.yaml` (valid):
```json
{"format_version":1,"name":"shared-tool-name","version":"1.0.0","license":"CC-BY-4.0","items":[
  {"kind":"tool","server":"site-tools","package":"npm:@example-org/site-tools@1.2.3","tools":[{"name":"check_links","fingerprint":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]},
  {"kind":"tool","server":"docs-tools","package":"npm:@example-org/docs-tools@2.0.0","tools":[{"name":"check_links","fingerprint":"sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"}]}]}
```

## 5. What the check does not cover

The check does not review what a skill tells an agent to do. A pass never means safe.

## 6. Review

Open a pull request from your fork and fill out the template. A maintainer reviews every submission. No response time is promised.

## 7. Licence

Contributed belts are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Code in this repository is licensed under the [MIT License](LICENSE). Linked skills and tools keep their own licences.

## 8. Security problems

Report security problems privately using [SECURITY.md](SECURITY.md). Never open a public issue for a security problem.
