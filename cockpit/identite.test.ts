import { expect, test } from "bun:test";
import { canonUrl } from "./identite.ts";

test("preserves complete APEC references and WTTJ tenant identity", () => {
  expect(canonUrl("https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/123456789W")).toBe("apec:123456789w");
  expect(canonUrl("https://www.apec.fr/detail-offre/123456789X")).not.toBe(canonUrl("https://www.apec.fr/detail-offre/123456789W"));
  expect(canonUrl("https://www.welcometothejungle.com/fr/companies/acme/jobs/developpeur-php_paris")).not.toBe(canonUrl("https://www.welcometothejungle.com/fr/companies/acme/jobs/developpeur-php_lyon"));
  expect(canonUrl("https://www.welcometothejungle.com/fr/companies/acme/jobs/developpeur-php")).not.toBe(canonUrl("https://www.welcometothejungle.com/fr/companies/other/jobs/developpeur-php"));
});

test("preserves generic vacancy parameters while ignoring tracking parameters", () => {
  const a = "https://ats.example/apply?jobId=12&utm_source=board";
  expect(canonUrl(a)).toBe(canonUrl("https://ats.example/apply?utm_campaign=x&jobId=12"));
  expect(canonUrl(a)).not.toBe(canonUrl("https://ats.example/apply?jobId=13"));
});

test.each([
  ["https://jobs.lever.co/acme/abcd-1234", "https://jobs.lever.co/acme/abcd-1234/apply?utm_source=x", "https://jobs.lever.co/other/abcd-1234"],
  ["https://boards.greenhouse.io/acme/jobs/123456", "https://job-boards.greenhouse.io/acme/jobs/123456/apply?gh_src=123", "https://boards.greenhouse.io/other/jobs/123456"],
  ["https://acme.teamtailor.com/jobs/123456-dev-php", "https://acme.teamtailor.com/jobs/123456-dev-php/applications/new?utm_source=x", "https://other.teamtailor.com/jobs/123456-dev-php"],
  ["https://jobs.smartrecruiters.com/acme/123456-dev-php", "https://jobs.smartrecruiters.com/acme/123456-dev-php/apply?utm_source=x", "https://jobs.smartrecruiters.com/other/123456-dev-php"],
])("normalizes ATS apply variants without losing tenant scope: %s", (job, apply, other) => {
  expect(canonUrl(job)).toBe(canonUrl(apply));
  expect(canonUrl(job)).not.toBe(canonUrl(other));
});
