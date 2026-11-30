import { decodeHTML } from "entities";

// Use the HTML parser, not <[^>]+>: Stimulus attributes contain literal >.
async function readableDescription(html: string): Promise<string> {
  let text = "";
  const clean = await new HTMLRewriter()
    .on("script, style, nav, header, footer, button, svg", { element(e) { e.remove(); } })
    .transform(new Response(html)).text();
  await new HTMLRewriter().on("*", {
    element(e) {
      if (/^(p|div|h[1-6]|li|br|section)$/.test(e.tagName)) text += "\n";
    },
  }).onDocument({ text(t) { text += t.text; } }).transform(new Response(clean)).text();
  return decodeHTML(text).replace(/[\t \u00a0\u202f]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function extractHelloworkDescription(html: string, postingUrl: string): Promise<string> {
  const scripts: string[] = [];
  let current = -1;
  await new HTMLRewriter().on("script", {
    element(e) {
      current = decodeHTML(e.getAttribute("type") || "").toLowerCase() === "application/ld+json" ? scripts.push("") - 1 : -1;
    },
    text(t) { if (current >= 0) scripts[current] += t.text; },
  }).transform(new Response(html)).text();
  const postings = (value: any): any[] => {
    if (!value || typeof value !== "object") return [];
    if (Array.isArray(value)) return value.flatMap(postings);
    const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    if (types.includes("JobPosting")) return [value];
    return Array.isArray(value["@graph"]) ? postings(value["@graph"]) : [];
  };
  for (const script of scripts) {
    try {
      for (const posting of postings(JSON.parse(script))) {
        // Search/recommendation nodes must never stand in for the requested job.
        if (typeof posting.url !== "string" || new URL(posting.url).origin !== new URL(postingUrl).origin || new URL(posting.url).pathname !== new URL(postingUrl).pathname) continue;
        if (typeof posting.description === "string") {
          const text = await readableDescription(posting.description);
          if (text.length > 120) return text;
        }
      }
    } catch { /* Not a valid job description: do not use page navigation. */ }
  }
  return "";
}
