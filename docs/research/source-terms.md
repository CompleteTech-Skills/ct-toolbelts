# Do the Sources' Terms Allow Our Planned Uses?

Checked on December 29, 2026, for [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) and as groundwork for [#202](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/202).

This is an engineer's reading of public pages. It is not legal advice.

## Summary

| Source | Search from users' machines | Save results locally | Show scores and grades | Store and republish in a hosted catalog |
|---|---|---|---|---|
| [SkillsMP](#skillsmp) | Allowed with conditions | Unclear, ask the site | Allowed with conditions (stars only, no grade found) | Not allowed |
| [skills.sh](#skillssh) | Allowed with conditions | Allowed with conditions (our reading of a clause about its public API) | Allowed with conditions (install counts; search output has no audit results) | Unclear, ask the site |
| [Skills Directory](#skills-directory) | Allowed with conditions | Unclear, ask the site | Allowed with conditions (Pro key for the API grade; public badge unclear) | Not allowed |
| [LobeHub](#lobehub) | Allowed with conditions | Unclear, ask the site | Allowed with conditions (stars and installs) | Not allowed |
| [agentskill.sh](#agentskillsh) | Allowed with conditions | Unclear, ask the site | Allowed with conditions | Unclear, ask the site |

What this means:

- **No source has to be dropped from the first release.** Each one offers an official API or command-line tool for search. None of them allows us to read its web pages in bulk instead.
- **Only skills.sh says in writing that results may be saved, and it says so about its public API.** We read that as also covering results from its command-line tool. Vercel has not confirmed this. For the other four, keep results in memory for the session until the site answers.
- **Searching skills.sh gives install counts, not audit results.** Link to the listing for those.
- **A free Skills Directory key does not return the grade field.** The site also documents a public grade badge for each skill. Ask whether our tool may use it before changing any plans.
- **No source is cleared for the hosted catalog.** Nothing should be collected for it yet.
- **LobeHub's terms change on January 1, 2027.** The new text forbids extracting data by "unauthorized automated means".

### What the labels mean

| Label | Meaning |
|---|---|
| Allowed | The site's own text permits this use. |
| Allowed with conditions | The site offers this use, within limits we must follow. |
| Not allowed | A clause forbids it unless the site agrees in writing. |
| Unclear, ask the site | We found no clause that settles it. Treat it as "no" until the site answers. |

## How This Was Checked

- **Tested here:** the terms, privacy, `robots.txt` and agent help pages were downloaded and read, except where noted below. The search and audit code in `skills` 1.13.1 was read, but not run. For `@lobehub/market-cli` 0.4.6, only the package details and the site's guide were read.
- **Not tested:** no search was run against any source, no key was created, no account was opened and no Skills Directory badge was requested. Limits and response fields come from each site's documentation. Live searches belong to [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47).
- **SkillsMP pages:** the terms, privacy, pricing and API docs pages were read through an AI agent's web fetch tool, which returns excerpts. A plain script got HTTP 403 from all four. **Check the exact wording of the SkillsMP quotes in a browser before relying on them.**
- **SkillsMP exports page:** <https://skillsmp.com/exports> returned HTTP 403 to the fetch tool. We did not try to get around it.
- **agentskill.sh:** the site returned HTTP 503 several times that day. Later requests worked.

`robots.txt` is written for crawlers. A search that a user starts through a documented API is a different thing, so a blocked `/api/` path does not by itself forbid it. It does show that the site does not want that path crawled. A crawler for the hosted catalog would have to follow it.

## SkillsMP

Pages: [terms](https://skillsmp.com/terms) (last updated November 5, 2026), [privacy](https://skillsmp.com/privacy) (November 18, 2026), [API docs](https://skillsmp.com/docs/api), [agent guide](https://skillsmp.com/agents.md), [robots.txt](https://skillsmp.com/robots.txt).

| Use | Reading | Clause |
|---|---|---|
| Search | Allowed with conditions | "For programmatic searches, use our official API or MCP interface." ([terms, section 2](https://skillsmp.com/terms)) |
| Save locally | Unclear, ask the site | The terms and API docs do not mention caching or saving API results. |
| Show scores | Allowed with conditions | "Present results with skill name, description, star count, and install command" ([agent guide](https://skillsmp.com/agents.md)) |
| Hosted catalog | Not allowed | "You may not scrape or systematically download large portions of the website" ([terms, section 2](https://skillsmp.com/terms)) |

Conditions and notes:

- Use the REST API or MCP only. The terms also forbid automated tools that "simulate user actions in the website's search interface" without authorization.
- Without a key, the API allows 50 requests a day and 10 a minute per IP address. MCP needs an account. Wait as long as `Retry-After` says ([agent guide](https://skillsmp.com/agents.md)).
- `robots.txt` blocks `/api/` for crawlers. It also ends with `ai-input=no`, so do not feed SkillsMP web pages to an agent. The API and MCP are offered to agents.
- We found no quality or security grade in the API docs. The stars are GitHub stars.
- SkillsMP sells metadata exports. The [pricing page](https://skillsmp.com/pricing) says you can use the data yourself for "statistics or analysis". It does not mention republishing.

**Proposed changes**

- **Save locally:** keep results in memory for the session. Ask whether a 24-hour cache on the user's machine is fine. This matters most here, because of the 50-a-day limit.
- **Hosted catalog:** leave SkillsMP out unless it agrees in writing. Ask whether an export may be republished.

## skills.sh

Pages: [terms](https://www.skills.sh/terms) (no date shown), [privacy](https://www.skills.sh/privacy) (no date shown), [API docs](https://www.skills.sh/docs/api), [robots.txt](https://www.skills.sh/robots.txt). Vercel runs the site.

| Use | Reading | Clause |
|---|---|---|
| Search | Allowed with conditions | "Programmatic abuse, scraping that bypasses the rate limit, or use that materially degrades service for others may result in IP-level blocks." ([terms](https://www.skills.sh/terms)) |
| Save locally | Allowed with conditions | "Reasonable use, including caching results on your own infrastructure, is encouraged and not restricted." ([terms, "Public API"](https://www.skills.sh/terms)) Using this for the command-line tool's results is our reading. |
| Show scores | Allowed with conditions | "Skill listings, install counts, and security audit results displayed on this site are public." ([privacy](https://www.skills.sh/privacy)) Search output has install counts only. |
| Hosted catalog | Unclear, ask the site | "We do not own, host, or relicense skill content." ([terms](https://www.skills.sh/terms)) The terms encourage caching but do not mention republishing. |

Conditions and notes:

- The documented API needs a token tied to a Vercel project ([API docs](https://www.skills.sh/docs/api)). Most users will not have one, so use the official `skills` command-line tool.
- That tool calls `/api/search`, which the API docs do not describe (read in the code of `skills` 1.13.1). Run the tool. Do not call that address directly.
- **Saving results rests on two readings of ours.** The caching clause is in the "Public API" section of the terms, which does not mention the command-line tool or `/api/search`. We read it as covering the tool's results too, because they are the same kind of public listing data. We also read "your own infrastructure" to include the user's own machine.
- The API docs say search responses are cached for 30 to 60 seconds, and "Respect these when polling" ([API docs](https://www.skills.sh/docs/api)). We read that as a limit on how often to ask again, not on how long to keep a result.
- `skills find <query>` prints the install name, the install count and a link. It does not fetch or print audit results (read in the code of `skills` 1.13.1).
- There are two routes to audit results. The documented audit API needs the Vercel token ([API docs](https://www.skills.sh/docs/api)). The tool also checks audits in its `add`, `use` and `update` commands, but its output leaves out the audit date (read in the same code).
- Audit results come from partners such as Socket and Snyk. If we ever show them, name the partner, and show the audit date when the route gives one. The partners' own terms were not checked.
- `robots.txt` blocks `/api/` and `/search` for crawlers.
- Turning off the tool's telemetry also turns off its security audit requests ([`skills` 1.13.1 docs](https://github.com/vercel-labs/skills/blob/main/docs/troubleshooting.md)).

**Proposed changes**

- **Save locally:** ask Vercel to confirm that the caching clause covers results from `skills find`. If it says no, keep results in memory for the session, as for the other four.
- **Show scores:** show the install count in search results. For audit results, link to the listing.
- **Hosted catalog:** ask Vercel whether a public, free catalog may republish listing data and audit results. Leave skills.sh out until it answers.

## Skills Directory

Pages: [terms](https://www.skillsdirectory.com/terms) (last updated October 14, 2026), [privacy](https://www.skillsdirectory.com/privacy) (September 29, 2026), [API docs](https://www.skillsdirectory.com/api-docs), [Registry API docs](https://www.skillsdirectory.com/docs/registry-api), [badge page](https://www.skillsdirectory.com/security/badges), [agent help page](https://www.skillsdirectory.com/llms.txt), [robots.txt](https://www.skillsdirectory.com/robots.txt).

| Use | Reading | Clause |
|---|---|---|
| Search | Allowed with conditions | "All API requests require an API key." ([API docs](https://www.skillsdirectory.com/api-docs)) |
| Save locally | Unclear, ask the site | The terms do not mention caching. The [Registry API docs](https://www.skillsdirectory.com/docs/registry-api) only say that their responses are cached for 60 seconds. |
| Show scores | Allowed with conditions | "Browsing, search, and security grades are free." ([terms](https://www.skillsdirectory.com/terms)) The [API docs](https://www.skillsdirectory.com/api-docs) give "Security grade & score" to Pro and Enterprise keys only. |
| Show the grade badge | Unclear, ask the site | "Live security-grade badge (SVG)", listed under "API for agents" ([agent help page](https://www.skillsdirectory.com/llms.txt)). The [badge page](https://www.skillsdirectory.com/security/badges) offers it to skill authors: "you can add a badge to your README". |
| Hosted catalog | Not allowed | "Don't scrape the site in bulk, resell downloads, share your Pro access, or try to get around rate limits or access controls." ([terms](https://www.skillsdirectory.com/terms)) |

Conditions and notes:

- Each user brings their own key. Never ship a shared key. A free key gives 100 requests a day, and Pro gives 1,000 ([API docs](https://www.skillsdirectory.com/api-docs)).
- Search returns only grade A skills unless the request says `securityGrade=all` ([API docs](https://www.skillsdirectory.com/api-docs)). The tool should say so when it uses the default.
- The badge is an image at `https://www.skillsdirectory.com/api/skills/<slug>/badge`. The site's pages show it without a key. They do not say whether another tool may show it in search results. `robots.txt` blocks `/api/` for crawlers.
- The grade filter is offered to free keys. The [agent help page](https://www.skillsdirectory.com/llms.txt) gives `securityGrade=A` as its example, and the API docs do not limit the filter to Pro. So a filtered search says something about the grade, even though the grade field is missing. Ask whether we may show that.
- Until the site answers, do not repeat filtered searches to work out each skill's grade. That could count as getting around an access control.
- The badge, the filter and the key limits are from the site's documentation. None of them was tested.
- The terms say a grade is "not a guarantee that a skill is safe". Show the grade with the site's name and that warning.
- The Registry API is documented as needing no key and having no enforced limit. Its page looks old and still has a placeholder link. Ask before using it.

**Proposed changes**

- **Save locally:** keep results in memory for the session. Ask whether a 24-hour cache on the user's machine is fine.
- **Show scores:** with a Pro key, show the grade. With a free key, ask whether the tool may show the badge, or say that results passed the grade filter. Leave [#79](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/79) and [#113](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/113) as they are until the site answers. If it says no, or if we ship first, show "See the grade on Skills Directory" with a link to the listing.
- **Hosted catalog:** leave it out unless the site agrees in writing.

## LobeHub

Pages: [current terms](https://lobehub.com/terms) (last updated March 1, 2024), [terms from January 1, 2027](https://lobehub.com/terms/2027-01-01), [privacy](https://lobehub.com/privacy) (March 5, 2026), [skill search guide](https://lobehub.com/skills/skill.md), [robots.txt](https://lobehub.com/robots.txt), [marketplace robots.txt](https://market.lobehub.com/robots.txt).

| Use | Reading | Clause |
|---|---|---|
| Search | Allowed with conditions | "Run this registration command before any search, view, or install command." ([skill search guide](https://lobehub.com/skills/skill.md)) |
| Save locally | Unclear, ask the site | "You are not permitted to copy, modify, adapt, translate, create derivative works, reverse engineer, disassemble, or decompile the Services or any part thereof." ([current terms](https://lobehub.com/terms#intellectual-property-rights)) It is not clear whether a saved search result counts as a copy. |
| Show scores | Allowed with conditions | "Columns shown: IDENTIFIER, NAME, DESCRIPTION (truncated to 40 chars), STARS, INSTALLS." ([skill search guide](https://lobehub.com/skills/skill.md)) |
| Hosted catalog | Not allowed | The copying clause above. From January 1, 2027, you must not "scrape, harvest, or extract data or content from the Services using unauthorized automated means" unless authorized in writing. ([new terms, section 2](https://lobehub.com/terms/2027-01-01#2-eligibility-and-account-responsibilities)) |

Conditions and notes:

- Use only the official tool, `@lobehub/market-cli` (0.4.6 when checked). LobeHub publishes instructions for agents to search with it. We read that as authorization for this use, but the new terms make a written answer worth having.
- The tool registers the device and saves a credential for it. Ask the user before doing this. Never register silently, and never share one registration between users.
- Registration is limited to 5 attempts in 30 minutes per IP address ([skill search guide](https://lobehub.com/skills/skill.md)).
- Both versions of the terms require users to be 18 or older.
- `market.lobehub.com` blocks all crawlers with `Disallow: /`.
- The guide's sample response includes the GitHub repo address and an `isValidated` field. The spec says listings hide the repo, so [#80](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/80) may be easier than planned. This was not tested. The guide does not explain `isValidated`, so do not show it as a safety mark.

**Proposed changes**

- **Search:** make LobeHub opt-in. Explain the registration and link the terms before the first search. Read the terms again after January 1, 2027.
- **Save locally:** keep results in memory for the session, and ask the site.
- **Hosted catalog:** leave it out unless LobeHub agrees in writing.

## agentskill.sh

Pages: [terms](https://agentskill.sh/terms) (last updated February 9, 2026), [privacy](https://agentskill.sh/privacy) (February 9, 2026), [API summary](https://agentskill.sh/llms.txt), [API reference](https://agentskill.sh/llms-full.txt), [robots.txt](https://agentskill.sh/robots.txt).

| Use | Reading | Clause |
|---|---|---|
| Search | Allowed with conditions | "Search skills from an agent context. Rate limited to 60 requests per minute." ([API reference](https://agentskill.sh/llms-full.txt)) |
| Save locally | Unclear, ask the site | "All content on the website, including text, graphics, logos, and software, is the property of agentskill.sh and is protected by copyright laws." ([terms, 7.1](https://agentskill.sh/terms)) Caching is not mentioned. |
| Show scores | Allowed with conditions | "`name`, `description`, `securityScore`: Metadata for display." ([API summary](https://agentskill.sh/llms.txt)) |
| Hosted catalog | Unclear, ask the site | Clause 7.1 above, and "Listed skills remain the property of their respective owners and are governed by their own licenses." ([terms, 7.2](https://agentskill.sh/terms)) Republishing is not mentioned. |

Conditions and notes:

- The spec says no public API is mentioned. There is one, documented in the API reference, and reading needs no key. This was not tested.
- The terms forbid using the service to "overburden or damage the platform" (5.6). For its general API, the reference says "no strict limit, but be reasonable".
- `robots.txt` blocks `/api/` and `/q/` for crawlers.
- Use search only. The site's `/learn` skill makes the agent rate skills by itself after use ([README](https://github.com/agentskill-sh/ags)). Tool Belts must not send ratings that the user did not choose to give.
- The terms promise nothing about the quality or safety of a listed skill. Show the score with the site's name, and do not present it as our result.

**Proposed changes**

- **Save locally:** keep results in memory for the session, and ask the site.
- **Hosted catalog:** leave it out until the site answers.

## Rules to Build In

These follow from the readings above. They are proposals until the maintainer agrees.

1. Search only when a user or their agent asks. No background or bulk searches.
2. Use the official API or command-line tool. Never read a site's web pages for search results.
3. Follow each site's limits and `Retry-After`. Never switch keys, accounts or addresses to get more.
4. Add a setting to each source for whether results may be saved. Set it to "yes" for skills.sh, based on [our reading of its terms](#skillssh), and "no" for the other four. The [updatable source list](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/73) can then change it without a release.
5. When a user loads or saves a skill, build its index entry from the GitHub repo, not from the listing. The [local index](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/184) then still fills up while saving is off.
6. Show whose score it is, link to the listing, and never convert it to another scale.
7. Make each source easy to turn off from the source list, in case a site objects or changes its terms.

Rule 5 changes one planned behaviour. The [index decision](../decisions.md#skill-index) says the index covers "search results already seen". Until another site says yes, that would hold only for skills.sh, and only if our reading is right.

## Hosted Catalog

No source is cleared, so collect nothing from them yet.

Reading public GitHub repos directly is the better route, but it has limits too:

- GitHub does not count API collection as scraping ([acceptable use, section 7](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#7-information-usage-restrictions)). That same section lists only research and archiving as reasons to use its information. **Whether a public skill catalog fits is unclear, so ask GitHub.**
- "Abuse or excessively frequent requests" can lead to suspension ([terms, section H](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms)).
- A public repo is not automatically free to copy. Check each skill's license, and store only facts and a link when there is none. SkillsMP gives the same warning: "public visibility does not establish permission" ([llms.txt](https://skillsmp.com/llms.txt)).
- Author names are personal information. GitHub expects prompt answers to removal requests ([section 8](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#8-privacy)).

A third route is to let authors submit their own skills.

## Questions to Send

Nothing has been sent. The maintainer decides whether to send these.

| Site | Contact | Ask about |
|---|---|---|
| SkillsMP | support@skillsmp.com ([terms](https://skillsmp.com/terms)) | 1, 2 |
| skills.sh | [Vercel contact form](https://vercel.com/contact), and mention skills.sh ([contact page](https://www.skills.sh/contact)) | 2, 3 |
| Skills Directory | support@skillsdirectory.com ([terms](https://www.skillsdirectory.com/terms)) | 1, 2, 4 |
| LobeHub | support@lobehub.com ([terms](https://lobehub.com/terms)) | 1, 2, 5 |
| agentskill.sh | Address on the [privacy page](https://agentskill.sh/privacy) | 1, 2 |

> We are building Tool Belts, a free, open-source tool that searches skill sites from the user's own machine, with no server in between. We would show your site's name and a link on every result.

1. May the tool save search results on the user's machine for 24 hours? May it keep them longer in a local index?
2. May a free public catalog store and republish your listing data, with credit and a link? Does the answer change if it leaves out your scores?
3. Is it fine for our tool to run `npx skills find` for the user and read its output? Does the caching permission in the "Public API" section of your terms also cover those results, saved on the user's machine?
4. May a user with a free key see the grade in our tool? May the tool show your public grade badge beside each search result, or say that results passed your grade filter? May we use the Registry API?
5. Does your search guide for agents count as authorization under section 2 of the new terms, for one user's own searches?

## Check Again

Terms change. Read them again before the first release, after January 1, 2027 for LobeHub, and whenever a site changes its API. Record the new date on this page.
