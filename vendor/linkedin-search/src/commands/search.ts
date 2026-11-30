import {
  SEARCH_URL,
  htmlFetch,
  parseJobCards,
  jobageToTPR,
  workTypeFlag,
  writeError,
  type JobCard,
} from "../helpers.js"

export interface SearchOpts {
  query?: string
  location: string
  geoId?: string // LinkedIn geoId — geo-filters far more reliably than the location text
  jobage: number
  sort?: "recent" | "relevant"
  remote?: string // "remote" | "hybrid" | "onsite"
  page: number
  start?: number // internal absolute result offset; callers normally use page
  limit?: number
  format: "json" | "table" | "plain"
}

export function buildUrl(opts: SearchOpts): string {
  const params = new URLSearchParams()
  if (opts.query) params.set("keywords", opts.query)
  if (opts.location) params.set("location", opts.location)
  if (opts.geoId) params.set("geoId", opts.geoId)
  const tpr = jobageToTPR(opts.jobage)
  if (tpr) params.set("f_TPR", tpr)
  if (opts.sort === "recent") params.set("sortBy", "DD")
  const wt = workTypeFlag(opts.remote)
  if (wt) params.set("f_WT", wt)
  params.set("start", String(opts.start ?? (opts.page - 1) * 10))
  return `${SEARCH_URL}?${params.toString()}`
}

export function requestPagesForLimit(limit?: number): number {
  return limit && limit > 0 ? Math.min(8, Math.ceil(limit / 10) + 2) : 1
}

/**
 * `page` is a caller-visible batch. One batch may need several 10-card LinkedIn
 * requests to satisfy `limit`; advance by the complete batch width so scanner
 * page 2 never refetches requests already used by page 1.
 */
export function firstRequestStart(page: number, limit?: number): number {
  const batchSize = limit && limit > 0 ? limit : 10
  return (Math.max(1, page) - 1) * batchSize
}

function renderTable(cards: JobCard[]): string {
  if (cards.length === 0) return "No results."
  const rows = cards.map((c) => {
    const title = (c.title || "").slice(0, 42).padEnd(42)
    const company = (c.company || "—").slice(0, 26).padEnd(26)
    const loc = (c.location || "—").slice(0, 24).padEnd(24)
    const date = c.date || "—"
    return `${c.id.padEnd(11)} ${title} ${company} ${loc} ${date}`
  })
  const header =
    "ID".padEnd(11) +
    " " +
    "TITLE".padEnd(42) +
    " " +
    "COMPANY".padEnd(26) +
    " " +
    "LOCATION".padEnd(24) +
    " DATE"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const target = opts.limit && opts.limit > 0 ? opts.limit : undefined
    // LinkedIn's guest endpoint returns ~10 cards/page; paginate to reach `limit`.
    const seen = new Set<string>()
    let cards: JobCard[] = []
    const firstStart = firstRequestStart(opts.page, target)
    const MAX_PAGES = requestPagesForLimit(target)
    for (let i = 0; i < MAX_PAGES; i++) {
      if (i > 0) await sleep(350) // politeness between page fetches
      const html = await htmlFetch(buildUrl({ ...opts, start: firstStart + i * 10 }))
      const batch = parseJobCards(html).filter((c) => c.id && !seen.has(c.id))
      if (batch.length === 0) break // no more results
      for (const c of batch) {
        seen.add(c.id)
        cards.push(c)
      }
      if (target === undefined || cards.length >= target) break
    }
    if (target !== undefined) cards = cards.slice(0, target)

    if (opts.format === "table") {
      process.stdout.write(renderTable(cards) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(
        cards
          .map(
            (c) =>
              `${c.title}\n  ${c.company || "—"} · ${c.location || "—"} · ${c.date || "—"}\n  id: ${c.id}\n  ${c.url}`,
          )
          .join("\n\n") + "\n",
      )
    } else {
      process.stdout.write(
        JSON.stringify(
          { meta: { count: cards.length, page: opts.page }, results: cards },
          null,
          2,
        ) + "\n",
      )
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
