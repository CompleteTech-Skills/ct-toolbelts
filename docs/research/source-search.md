# How each source can be searched

Checked on December 29, 2026 for [issue #47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47). The results feed the connector contract in [issue #71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71).

## Result

Three of the five sources can be searched today with one plain web request and no sign-in. skills.sh and LobeHub were not searched here.

| Source | Search without sign-in | Limit without sign-in | Official marker | Fixture |
|---|---|---|---|---|
| SkillsMP | Yes, tested | 50 a day and 10 a minute per IP address | None | [Response shape](../../test/fixtures/sources/skillsmp.json) |
| skills.sh | Through its own package only, not tested | Per IP address, number not published | Yes, but not in search results | [Refusal only](../../test/fixtures/sources/skills-sh.json) |
| Skills Directory | Yes, tested, through the registry endpoint | None enforced, says the vendor | None. `verified` has no published meaning | [Response shape](../../test/fixtures/sources/skills-directory.json) |
| LobeHub | No. A client must be registered first | Not published | `isOfficial` in the vendor's package types, not seen in a response | None |
| agentskill.sh | Yes, tested | No strict limit, says the vendor | None | [Response shape](../../test/fixtures/sources/agentskill-sh.json) |

No search result gave a commit. Tool Belts must find the commit on GitHub for every source.

### What differs from the spec

| The spec says | Found |
|---|---|
| Skills Directory needs the user's own key | The main API does. A separate registry endpoint does not. |
| LobeHub listings don't show the GitHub repo | The public listing checked here does show it. |
| agentskill.sh has no public API mentioned | It has one, with search, and it is documented. |
| SkillsMP can be reached by API or MCP | True, but MCP needs an account. Only the API works without one. |

## How to read this page

- **Tested** means a real request was made on December 29, 2026.
- **Documented** means the vendor's page says so.
- **From the code** means it was read in the vendor's published package. The package was not run.
- **Not confirmed** means neither.

The fixtures keep the status, headers, field names and value types of real responses from that date. The listings inside them are made up, because [three of the five sites do not allow republishing them](source-terms.md) and the other two have not said. Each file lists the query, date, address and what was cut. The skills.sh file holds only a refusal, and LobeHub has no file, because no search was made there.

Every site's `robots.txt` was read first. All five sites close `/api/` to crawlers, with small exceptions. Requests were made only to addresses that the vendor's own docs tell programs or agents to call. Whether the terms allow the planned use is [issue #48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48).

## SkillsMP

**Endpoint (tested):** `GET https://skillsmp.com/api/v1/skills/search?q=pdf&limit=5`

- **Sign-in:** none for this endpoint. A free key is optional. The MCP server needs an account or a key ([documented](https://skillsmp.com/agents.md)).
- **Limits:** 50 requests a day and 10 a minute per IP address. The response headers showed both numbers (tested). The day resets at 00:00 UTC. A free key also gives 50 a day, but 30 attempts a minute ([documented](https://skillsmp.com/api/llms.txt)).
- **Paging:** `limit` is 1 to 50. At most 1,000 results can be reached (documented). Follow `pagination.hasNext`. The `total` was 6 for a page of 5, with `totalIsExact: false`, so do not show it as a count (tested).
- **Filter by GitHub login:** `creator=anthropics` worked together with `q=pdf` (tested). The match is exact.
- **Other filters:** `category`, `occupation` and `language` ([documented](https://skillsmp.com/openapi.json)).
- **Order:** by GitHub stars. The other choice is `recent` (documented). There is no order by relevance, so the best match can be far down.
- **Errors:** `RATE_LIMITED` and `DAILY_QUOTA_EXCEEDED` come with a `Retry-After` header (documented, not triggered).

| Needed | Field |
|---|---|
| Name, description | `name`, `description` |
| Provider | `author`, a GitHub login |
| Repo and path | Both inside `githubUrl`, for example `.../tree/main/skills/pdf` |
| Commit or version | None. The address names a branch. |
| Scores | `stars` only |
| Tags or categories | None in the response, although search can filter by category |
| Official marker | None |
| Also given | `license`, `licenseSource`, `contentLanguage`, `updatedAt`, `skillUrl` |

**Missing for the connector:**

- The commit, tags and category.
- A dependable date. One result said May 17, 2026, but GitHub's newest commit to that folder was from December 3, 2026 (tested).
- A branch name can contain a slash, so splitting `githubUrl` into branch and path needs a check against GitHub.

The human pages `/docs/api` and `/pricing` answered 403 to curl. No other way in was tried. The text files and the OpenAPI file opened normally and hold the same subject matter.

## skills.sh

**Documented API:** `GET https://skills.sh/api/v1/skills/search?q=pdf&limit=5`

Without a token it answered 401, `authentication_required` (tested). It takes a token issued to a Vercel project, valid for about 12 hours, with 600 requests a minute per project ([documented](https://www.skills.sh/docs/api)). Tool Belts runs on users' machines, so this API does not fit.

**Package:** [`skills`](https://www.npmjs.com/package/skills) 1.13.1, MIT, published by the site's owner. It offers two routes, and neither needs a sign-in (from the code):

- `npx skills find pdf` prints coloured text. It has no JSON option, so a program should not read it.
- `searchSkills('pdf', { owner, limit })` is a function in the same package. It returns structured data and is [documented in the package](https://github.com/vercel-labs/skills). This is the better route.

Neither route was run here, so its output is not confirmed. Known from the code:

- Both call `https://skills.sh/api/search`. That address is not in the API docs, so it could change without notice. It was not called directly.
- The function needs Node.js 22.20 or later. The project's minimum is 22.19.
- A query of two to six words with fewer than 10 exact matches sends one more request per word.
- The function returns 10 results unless `limit` is set. A request stops after 10 seconds.
- `skills find` sends the query text to the vendor's telemetry. `DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` stops that. `searchSkills` has no telemetry call.

**Limits:** the terms say the public API is limited per IP address and encourage saving results ([documented](https://www.skills.sh/terms)). No number is given.

| Needed | Field from `searchSkills` (from the code) | Field in the documented API |
|---|---|---|
| Name | `name` | `name`, `slug` |
| Description | None | None |
| Provider and repo | `source`, as `owner/repo@skill` | `source`, as `owner/repo` or a domain |
| Path | None | None |
| Commit or version | None | None in search. The detail call gives a `hash` of the files. |
| Scores | `installs` | `installs`. A separate audit call gives results from security partners. |
| Tags or categories | None | None |
| Official marker | None | None in search. `/api/v1/skills/curated` returns the official set. |

**Official marker:** the page [skills.sh/official](https://www.skills.sh/official) lists official owners and their repos, and opens without a sign-in (tested). A connector could match results to that list. The API that returns the same list needs the Vercel token.

**Missing for the connector:** a description, the path, the commit, tags, a published limit and a real search response. Some results come from a domain instead of GitHub, so the contract must allow a result with no repo.

## Skills Directory

There are two APIs.

**Registry endpoint (tested):** `GET https://www.skillsdirectory.com/api/registry?q=pdf&limit=5`

- **Sign-in:** none.
- **Limits:** "Currently no rate limiting is enforced", with a request to be respectful ([documented](https://www.skillsdirectory.com/docs/registry-api)). No limit headers were sent (tested). `limit` is at most 100.
- **Detail (tested):** `GET /api/registry/{slug}` adds forks, license, `worksWith` and `requiresTools`.

**Main API:** `GET https://www.skillsdirectory.com/api/v1/skills?q=pdf`

- **Sign-in:** a key is required. Without one it answered 401, `MISSING_API_KEY` (tested).
- **Limits:** 100 requests a day on a free key and 1,000 on Pro. The day resets at 00:00 UTC ([documented](https://www.skillsdirectory.com/api-docs)).
- **Default filter:** only grade A results, unless `securityGrade=all` is sent. The docs call this setting a maximum grade. The connector must send `all`, or lower grades vanish without a word (documented).
- **Search by meaning** needs Pro (documented).

**Security grades:** the site shows every skill's grade for free, with no account ([documented](https://www.skillsdirectory.com/llms.txt)). The public page [skills/georgi45-pdf-design](https://www.skillsdirectory.com/skills/georgi45-pdf-design) showed grade A without a sign-in (tested). Only the grade field in the API needs a paid key, from $9 a month. The registry endpoint gives the `slug` used in the page address, so a result can link to its grade without a key.

The [terms](https://www.skillsdirectory.com/terms) forbid bulk scraping and getting around rate limits or access controls. So link to the page, and do not collect grades from it. Issue #48 covers what else is allowed.

| Needed | Registry endpoint (tested) | Main API (documented) |
|---|---|---|
| Name, description | `name`, `description`, which can be cut short | Yes |
| Provider | `author`, a GitHub login | Yes |
| Repo | `repository`, as `owner/repo` | Not confirmed |
| Path | None | Not confirmed |
| Commit or version | None | None. Content hashes are for Enterprise keys. |
| Scores | `stars` | Stars. The fields for the security grade A to F and its score of 0 to 100 need a Pro or Enterprise key. |
| Tags or categories | `tags`, `category` | Tags |
| Official marker | None | None documented |

`verified` was `false` in all five results. The docs say only "whether the skill is verified", so do not show it as official.

**Missing for the connector:** the path, the commit, and a grade field without a paid key. A link to the public page can stand in for the grade.

## LobeHub

**Command (documented, not run):**

```bash
npx -y @lobehub/market-cli skills search --q "pdf" --output json
```

- **Sign-in:** the device must first be registered as a client, which saves an id and a secret in `~/.lobehub-market/credentials.json` ([documented](https://lobehub.com/skills/skill.md)). No person's account or email is asked for. Registration was not done, because this check allowed no new accounts or keys.
- **What registration sends (from the code, 0.4.6):** a name, the Node.js version, the processor type and a device id. The device id is a hash of the host name and network card address. `--device-id` accepts another value, and a random one would be better for users.
- **Limits:** five registrations per 30 minutes per IP address (documented). No search limit was found. `--page-size` is 1 to 100.
- **robots.txt:** `market.lobehub.com`, which the command calls, closes the whole host to crawlers. It was not called.
- **Package:** `@lobehub/market-cli` 0.4.6, MIT, Node.js 22 or later. It is not `@lobehub/cli`, which runs the main product.

**What a listing shows (tested):** the public page for `anthropics-skills-pdf` shows the identifier, version 1.0.7, author, category, installs, rating, license and GitHub repo. It does not show the path or the commit. The page also carries user comments, so its text should never be passed to an agent as part of a result.

| Needed | Field in search results |
|---|---|
| Name, description | `name`, `description` (documented) |
| Provider | `author` (documented) |
| Repo | `github.url` (documented) |
| Path | None |
| Commit or version | `version`, LobeHub's own number and not a commit (documented) |
| Scores | `installCount`, `ratingCount`, `github.stars` (documented) |
| Tags or categories | `tags`, `category` (documented) |
| Official marker | `isOfficial` is in the types of `@lobehub/market-sdk` 0.57.0. The documented example shows only `isFeatured` and `isValidated`. |

**Missing for the connector:** a real search response, the path, the commit, a published search limit and the meaning of `isOfficial`. The package types mark `github` as optional, so some results may have no repo. The detail call has a SHA-256 for each file (from the code), which could help match those.

## agentskill.sh

There are two search endpoints. Use the first one.

**Main endpoint (tested):** `GET https://agentskill.sh/api/skills?q=pdf&limit=5`

- **Sign-in:** none for reading (tested).
- **Limits:** "no strict limit, but be reasonable" ([documented](https://agentskill.sh/llms-full.txt)). No limit headers were sent (tested).
- **Repo and path:** given for every result, in the same response. All 50 results of a request with `limit=50` had both (tested).
- **Paging:** use `page`, not `offset`. The docs list `offset`, but `offset=1` and `offset=5` both returned the first page again. `page=2` returned the next five results (tested). `page` is not in the docs, so it could change. The connector should stop if a page repeats.
- **Page size:** `limit=50` worked (tested). No maximum is documented.
- **Do not send `fields`.** The docs offer it to choose fields. When asked for the repo, path and branch, it left out all three without an error (tested).
- **Response size:** about 4 KB for each result (tested).

**Agent endpoint (tested):** `GET https://agentskill.sh/api/agent/search?q=pdf&limit=5`

- It gives no repo or path, returns at most 10 results and allows 60 requests a minute. No way to get a next page is documented.
- The vendor's command, `npx @agentskill.sh/cli search pdf --json`, calls this endpoint (from the code, 2.0.2). The connector should skip the package. Its install command also reports each install to the site.

**Reliability:** in the first round of tests, four of ten requests to the site failed. Three got no answer in 40 seconds and one got a 503. In a second round the same day, six of six requests to the main endpoint worked, each in under a second. The connector needs a short time limit.

| Needed | Main endpoint (tested) | Agent endpoint (tested) |
|---|---|---|
| Name, description | `name`, `description`, which can be cut short | The same |
| Provider | `githubOwner`, `owner` | `owner` |
| Repo and path | `githubRepo`, `githubBranch`, `githubPath`, `repositoryUrl` | None |
| Commit or version | `githubSha`, a file id and not a commit. `contentSha`, absent in 28 of 50 results | `contentSha`, empty in four of five results |
| Scores | `securityScore` 0 to 100, `securityIssues`, `contentQualityScore`, `score`, `githubStars`, `installCount` | The same, without `securityIssues` |
| Tags or categories | `category`, `jobCategories`, `jobRoles`, `skillTypes`, `platforms`, `tools`, `tags` | `category`, `jobCategories`, `skillTypes`, `platforms` |
| Official marker | None. `isVerified` and `claimed` have no published meaning. | None |

`GET /api/skills/{slug}` returns one skill (tested). It adds the text of `SKILL.md` and the other files, so search does not need it.

**`githubSha` is not a commit.** For the three skills checked, GitHub has no commit with that id. It is the git id of the `SKILL.md` file itself (tested). `contentSha` is the first seven characters of that file's SHA-256 (tested on one skill). Both can prove that `SKILL.md` is unchanged. Neither covers the other files in the skill.

**Missing for the connector:**

- The commit.
- Up-to-date paths. Three of the five results were checked on GitHub. One path no longer exists on the branch given (tested).
- An exact count. `total` was 6, 11 and 51 for the same query, always one more than the results reached so far, with `totalExact: false` (tested).
- One steady category. The two endpoints gave a different `category` for the same skill (tested). The docs call it a legacy field, so `jobCategories` may be safer.

## What the connector contract needs

These are suggestions for issue #71.

1. **Make most fields optional.** Only `name`, the source and the listing address can be filled for all five. The repo, path and description can each be missing.
2. **Never take a commit from a source.** Keep the source's own version or file hash in a separate field.
3. **Mark counts as exact or not.** Totals were lower bounds on SkillsMP, agentskill.sh and, it seems, Skills Directory.
4. **Keep each site's scores apart.** They measure different things and can't be compared.
5. **Record what "official" was based on.** Of the five, only skills.sh was found to publish an official list. Leave the field empty instead of `false` when a source has no marker.
6. **Treat listing text as untrusted.** Several sites' files for agents also contain promotion or setup steps.
7. **Replay failures too.** The fixtures include two real refusals for the "sign-in needed" case. "Limit reached" was not triggered on purpose, so its test data has to be written from the docs.

## What is left for the owner

| Source | Step |
|---|---|
| skills.sh | Allow the `skills` 1.13.1 package to run in a temporary folder with `DISABLE_TELEMETRY=1`. Call `searchSkills('pdf')` once and save the shape of the result. No account is needed. |
| LobeHub | Decide whether Tool Belts may register a client on each user's machine. If so, run `register` with a neutral name and a random `--device-id`, then run the search command above and save the result. Keep the id and secret out of the repo. |
| Skills Directory | Optional. Create a free account, make a key on its developer page, and save one response from `/api/v1/skills?q=pdf&securityGrade=all`. This shows what a free key adds over the registry endpoint. A paid key is not needed to show grades: a result can link to the skill's public page, which shows the grade free. Pro costs $9 a month and adds the grade as an API field. |
| Issue #48 | Decide how to treat the closed `/api/` paths in `robots.txt` where the vendor's docs invite programs to use them. |
