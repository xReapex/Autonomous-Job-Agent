import { describe, expect, test } from "bun:test";
import { extractJobPostingDescription } from "./fetcher.ts";

describe("structured job description extraction", () => {
  test("prefers the JobPosting JSON-LD description over page chrome", () => {
    const html = `<html><body>Cookies and unrelated jobs<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: "Backend Node",
      description: "<p>Microservices Node.js</p><ul><li>Redis ou Kafka</li></ul>",
    })}</script></body></html>`;
    expect(extractJobPostingDescription(html)).toBe("Microservices Node.js Redis ou Kafka");
  });

  test("ignores unrelated malformed structured scripts", () => {
    const html = `<script type="application/ld+json">{broken</script><script type="application/ld+json">{"@type":"Organization","description":"not a job"}</script>`;
    expect(extractJobPostingDescription(html)).toBe("");
  });

  test("decodes French named and numeric entities in structured descriptions", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      description: "<p>D&eacute;veloppez l&rsquo;API&nbsp;: qualit&#233; et c&#x153;ur m&eacute;tier.</p>",
    })}</script>`;
    expect(extractJobPostingDescription(html)).toBe("Développez l'API : qualité et cœur métier.");
  });
});
