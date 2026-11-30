# Public ATS discovery

`ats_discovery_source.ts` registers **tenant-scoped** SmartRecruiters and Lever sources, not a global ATS search. Only the employers listed in `config/candidate.json` → `sources.options.ats.tenants` (exported as `VERIFIED_ATS_TENANTS`) are queried; with none, both sources are off. Add tenants only after testing their actual public listing and an individual posting. The registry's verification date refers to the public API, not an application submission test.

## Contract and bounds

- SmartRecruiters: documented `/v1/companies/{tenant}/postings`, `country=fr`, one 25-row server page per tenant; `page` advances the server offset. Full details are fetched from the fixed official API host, never an untrusted `ref` URL. Require public, active, complete detail and a French location inside the configured zone (region, city or postcode department).
- Lever: documented `/v0/postings/{tenant}`, optional exact `location` filter (`sources.options.ats.leverLocation`, e.g. `Paris`), at most two 100-row pages per tenant; keyword search and 25-card output pagination happen locally. No EU-host or other-city support is claimed. Spontaneous channels are not ordinary vacancies.
- Ordinary anonymous GET requests only. Eight-second request timeout and 30-second search budget, no retry loops or browser/WAF workarounds. Successful JSON responses are cached for five minutes, capped at 64 entries, with in-flight coalescing. Details are requested sequentially, limiting load; a slow tenant can consume the budget before later tenants are reached.
- Keep the complete description, requirements, extra sections and experience metadata. `Full-time` does not imply CDI. Unknown metadata stays absent. Lever `createdAt` is not a publication date and is deliberately omitted; SmartRecruiters `releasedDate` is an actual release/release-again date.
- Both adapters enforce local keyword presence: the SmartRecruiters `q` search can return postings that do not contain the term. They remain discovery, not fit decisions. The existing downstream French-language, contract, senior/engineer, experience, education and verified-commute rules must still run. No commute is inferred from the region alone.
- `applyUrl` is the official API-provided form URL. Hosted form pages may answer 403 to anonymous clients. These URLs do not imply browser accessibility or successful submission.

## Verification

```sh
cd cockpit && bun test ats_discovery_source.test.ts sources.test.ts
```

`ats_discovery_source_fixtures/` contains small handwritten synthetic postings (fictional employer « Exemple SA ») shaped like the public SmartRecruiters Posting API and Lever Postings API responses.

The WTTJ regression test in this test module also verifies that every unique job from the already bounded three fetched pages survives normalization; the previous 25-card break silently discarded already-fetched results. This does not increase network calls.
