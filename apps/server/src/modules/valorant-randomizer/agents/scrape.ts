import axios from "axios"

const API_BASE = "https://valorant.fandom.com/api.php"
const CATEGORY_TITLE = "Category:Agents"
/** MediaWiki's API etiquette asks for a descriptive UA; api.php isn't Cloudflare-gated like the CDN, but this is cheap insurance against future throttling. */
const API_HEADERS = { "User-Agent": "ValorantRandomizerBot/1.0 (+https://jupi.dev)" }

export type ScrapedAgent = {
  slug: string
  name: string
  iconUrl: string | null
  fullArtUrl: string | null
}

type CategoryMembersResponse = {
  query: { categorymembers: { pageid: number; ns: number; title: string }[] }
}

type InfoboxEntry = {
  type: string
  data: unknown
}

type PagePropsResponse = {
  query: {
    pages: Record<
      string,
      {
        pageid: number
        title: string
        pageprops?: { displaytitle?: string; infoboxes?: string }
      }
    >
  }
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

type InfoboxImage = { url: string; name: string; alt?: string }

type ImageInfoResponse = {
  query: {
    pages: Record<string, { missing?: string; imageinfo?: { url: string }[] }>
  }
}

/**
 * Established agents' infoboxes follow a fixed convention (`<Name>_icon.png` in
 * the title slot, `<Name> Artwork Full.png` with alt "Artwork" in the gallery).
 * Brand-new agents' pages are often only half-filled for weeks — e.g. Hush's
 * title slot showed `Hush's_Portrait.png` and its gallery's only image was
 * `HushCosplayGuideImageartwork.png` with no alt, so strict matching found
 * nothing even though `File:Hush icon.png` already existed on the wiki. Each
 * extractor below therefore tries the convention first, then progressively
 * looser fallbacks; a later sync replaces the fallback once the page catches up.
 */

/** The "title" entry is an HTML fragment; its anchor `href` is the full-size `.../revision/latest?cb=...` file. */
function extractTitleImageUrls(titleValue: string): string[] {
  return [...titleValue.matchAll(/href="([^"]+)"/gi)]
    .map((match) => match[1].replace(/&amp;/g, "&"))
    .filter((url) => url.includes("static.wikia.nocookie.net"))
}

/** Gallery entries that are infobox decoration, not character art. */
const NON_ART_IMAGE = /background text|theme text|email id|portrait/i

function extractStrictFullArtUrl(images: InfoboxImage[]): string | null {
  const byAlt = images.find((image) => image.alt?.toLowerCase() === "artwork")
  if (byAlt) return byAlt.url
  const byName = images.find((image) => /artwork.?full/i.test(image.name))
  return byName?.url ?? null
}

function extractLooseFullArtUrl(images: InfoboxImage[]): string | null {
  const anyArtwork = images.find((image) => /artwork/i.test(image.name))
  if (anyArtwork) return anyArtwork.url
  const firstArt = images.find(
    (image) => !NON_ART_IMAGE.test(image.name) && !NON_ART_IMAGE.test(image.alt ?? ""),
  )
  return firstArt?.url ?? null
}

/** Resolves a conventional file name (e.g. `Hush icon.png`) to its URL, even when the infobox doesn't link it. */
async function lookupFileUrl(fileName: string): Promise<string | null> {
  try {
    const { data } = await axios.get<ImageInfoResponse>(API_BASE, {
      params: {
        action: "query",
        titles: `File:${fileName}`,
        prop: "imageinfo",
        iiprop: "url",
        format: "json",
      },
      headers: API_HEADERS,
      timeout: 15000,
    })
    const page = Object.values(data.query.pages)[0]
    if (!page || page.missing !== undefined) return null
    return page.imageinfo?.[0]?.url ?? null
  } catch {
    return null
  }
}

async function resolveIconUrl(pageTitle: string, titleImageUrls: string[]): Promise<string | null> {
  const conventional = titleImageUrls.find((url) => /_icon\.png/i.test(url))
  if (conventional) return conventional
  return (await lookupFileUrl(`${pageTitle} icon.png`)) ?? titleImageUrls[0] ?? null
}

async function resolveFullArtUrl(pageTitle: string, images: InfoboxImage[]): Promise<string | null> {
  return (
    extractStrictFullArtUrl(images) ??
    (await lookupFileUrl(`${pageTitle} Artwork Full.png`)) ??
    extractLooseFullArtUrl(images)
  )
}

/**
 * The rendered `/wiki/Agents` page sits behind a Cloudflare "managed" JS
 * challenge that no plain HTTP client (curl, axios, ...) can pass — confirmed
 * by hand before writing this. Fandom's `api.php` (same domain) isn't gated,
 * and its Portable Infobox data already contains exactly what we need (the
 * page's icon + full-art image URLs, pre-resolved to the real, non-thumbnail
 * `static.wikia.nocookie.net` file), so this scrapes through the API instead
 * of the rendered HTML.
 */
export async function scrapeAgentList(): Promise<ScrapedAgent[]> {
  const { data: categoryData } = await axios.get<CategoryMembersResponse>(API_BASE, {
    params: {
      action: "query",
      list: "categorymembers",
      cmtitle: CATEGORY_TITLE,
      cmlimit: 500,
      format: "json",
    },
    headers: API_HEADERS,
    timeout: 15000,
  })

  const titles = categoryData.query.categorymembers
    .filter((member) => member.ns === 0 && member.title !== "Agents")
    .map((member) => member.title)

  const agents: ScrapedAgent[] = []

  for (const title of titles) {
    try {
      const { data } = await axios.get<PagePropsResponse>(API_BASE, {
        params: {
          action: "query",
          titles: title,
          prop: "pageprops",
          format: "json",
        },
        headers: API_HEADERS,
        timeout: 15000,
      })

      const page = Object.values(data.query.pages)[0]
      const infoboxesRaw = page?.pageprops?.infoboxes
      if (!infoboxesRaw) {
        console.error(`[valorant agents] no infobox found for "${title}", skipping`)
        continue
      }

      const displayName = page.pageprops?.displaytitle ?? title
      const infoboxes = JSON.parse(infoboxesRaw) as { data: InfoboxEntry[] }[]
      const entries = infoboxes[0]?.data ?? []

      const titleEntry = entries.find((entry) => entry.type === "title")
      const imageEntry = entries.find((entry) => entry.type === "image")

      const titleImageUrls = titleEntry
        ? extractTitleImageUrls((titleEntry.data as { value: string }).value)
        : []
      const galleryImages = imageEntry ? (imageEntry.data as InfoboxImage[]) : []

      const iconUrl = await resolveIconUrl(title, titleImageUrls)
      const fullArtUrl = await resolveFullArtUrl(title, galleryImages)

      if (!iconUrl || !fullArtUrl) {
        console.warn(
          `[valorant agents] "${title}": icon=${iconUrl ? "ok" : "missing"}, fullArt=${fullArtUrl ? "ok" : "missing"} on the wiki`,
        )
      }

      agents.push({ slug: slugify(displayName), name: displayName, iconUrl, fullArtUrl })

      // Be a well-behaved scraper: a small pause between the wiki's own API calls.
      await new Promise((resolve) => setTimeout(resolve, 150))
    } catch (error) {
      console.error(`[valorant agents] failed to fetch page data for "${title}":`, error)
    }
  }

  return agents
}
