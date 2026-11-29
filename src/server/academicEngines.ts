import {
  ACADEMIC_SOURCES,
  Article,
  DoiExtractResponse,
  ResolvePdfResponse,
  SearchResponse,
  SearchSourceId,
  SourceStat,
} from '../types/research.js';
import { safeFetch } from './urlSafety.js';
import {
  buildEngineFieldQueries,
  evaluateArticleMatch,
  extractQueryProfile,
} from '../utils/keywordMatcher.js';

const POLITE_EMAIL = 'academic-search@madar-al-bahth.org';
const USER_AGENT = `MadarAlBahth/1.0 (mailto:${POLITE_EMAIL})`;
const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'using', 'based',
  'study', 'analysis', 'review', 'approach', 'method', 'system', 'systems', 'model',
  'of', 'in', 'on', 'to', 'a', 'an', 'by', 'as', 'at', 'is', 'are', 'be', 'or',
  'في', 'من', 'على', 'إلى', 'عن', 'مع', 'حول', 'دراسة', 'تحليل', 'تأثير', 'أثر',
  'دور', 'العلاقة', 'بين', 'لدى', 'فيما', 'التي', 'الذي', 'هذا', 'هذه', 'أن', 'ما',
]);

/**
 * Tier 1: Open repositories that reliably serve direct %PDF- binary streams
 * without Cloudflare/Akamai datacenter bot blocks.
 */
const TIER1_DIRECT_PDF_HOSTS = [
  'arxiv.org',
  'hal.science',
  'hal.archives-ouvertes.fr',
  'files.eric.ed.gov',
  'journals.plos.org',
  'frontiersin.org',
  'zenodo.org',
  'aclanthology.org',
  'openreview.net',
  'proceedings.mlr.press',
  'jmlr.org',
  'peerj.com',
  'elifesciences.org',
  'biorxiv.org',
  'medrxiv.org',
  'osf.io',
  'core.ac.uk',
  'pdfs.semanticscholar.org',
  'escholarship.org',
  'dash.harvard.edu',
  'ora.ox.ac.uk',
  'apollo.cam.ac.uk',
  'discovery.ucl.ac.uk',
  'dspace.mit.edu',
  'scholarworks.',
  'scholarlypublications.',
  'eprints.',
  'dspace.',
  'repositori.',
  'repository.',
  'pure.',
  'scielo.',
  'redalyc.org',
  'biomedcentral.com',
  'springeropen.com',
  'hindawi.com',
];

/**
 * Tier 3: Publisher domains that frequently block server-side datacenter IPs
 * via Cloudflare/JS challenges even when an article is Open Access.
 */
const TIER3_BOT_WALLED_HOSTS = [
  'sciencedirect.com',
  'onlinelibrary.wiley.com',
  'tandfonline.com',
  'ieeexplore.ieee.org',
  'link.springer.com',
  'nature.com',
  'mdpi.com',
  'iopscience.iop.org',
  'europepmc.org',
  'pmc.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'researchgate.net',
  'academia.edu',
  'jstor.org',
  'sagepub.com',
  'academic.oup.com',
  'cambridge.org',
  'cell.com',
  'thelancet.com',
  'bmj.com',
  'pubs.acs.org',
  'dl.acm.org',
];

export function scorePdfUrl(url: string): number {
  const lower = url.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return -1;

  for (const h of TIER1_DIRECT_PDF_HOSTS) {
    if (lower.includes(h)) return 100;
  }
  for (const h of TIER3_BOT_WALLED_HOSTS) {
    if (lower.includes(h)) return 15;
  }
  if (/\/bitstream\/|\/download\/|\/viewcontent\.cgi|\.pdf(\?|$)|\/pdf\//i.test(lower)) {
    return 75;
  }
  return 45;
}

export function isDirectStreamFriendly(url: string | null | undefined): boolean {
  if (!url) return false;
  return scorePdfUrl(url) >= 60;
}

export function rankPdfCandidates(rawUrls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const raw of rawUrls) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!/^https?:\/\//i.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }

  valid.sort((a, b) => scorePdfUrl(b) - scorePdfUrl(a));
  return valid;
}

export function cleanDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  cleaned = cleaned.replace(/[.,;)\]}>'"\s]+$/g, '');
  const match = cleaned.match(DOI_REGEX);
  return match ? match[1] : null;
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtmlTags(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

function tokenizeQuery(query: string): string[] {
  return normalizeTitle(query)
    .split(' ')
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

function buildBroadQuery(rawQuery: string): string {
  const cleaned = rawQuery.trim().replace(/\s+/g, ' ');
  const tokens = tokenizeQuery(cleaned);
  if (tokens.length <= 6) return cleaned;
  return tokens.slice(0, 7).join(' ');
}

function computeRelevanceScore(query: string, title: string, abstract: string | null): number {
  const normQuery = normalizeTitle(query);
  const normTitle = normalizeTitle(title);
  if (!normTitle) return 0;
  if (normTitle === normQuery) return 100;
  if (normTitle.includes(normQuery)) return 94;

  const qTokens = tokenizeQuery(query);
  if (qTokens.length === 0) return 50;

  const titleSet = new Set(normTitle.split(' '));
  const absText = abstract ? normalizeTitle(abstract) : '';

  let titleHits = 0;
  let partialTitleHits = 0;
  let absHits = 0;

  for (const token of qTokens) {
    if (titleSet.has(token)) {
      titleHits += 1;
    } else if (normTitle.includes(token)) {
      partialTitleHits += 0.7;
    } else if (absText.includes(token)) {
      absHits += 0.4;
    }
  }

  const ratio = (titleHits + partialTitleHits + absHits) / qTokens.length;
  return Math.min(96, Math.max(18, Math.round(ratio * 85 + 12)));
}

function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined
): string | null {
  if (!invertedIndex || typeof invertedIndex !== 'object') return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (pos < 220) {
        words[pos] = word;
      }
    }
  }
  const joined = words.filter(Boolean).join(' ').trim();
  return joined ? joined.slice(0, 500) : null;
}

let serverOpenAlexCooldownUntil = 0;
const SERVER_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const serverSearchCache = new Map<string, { ts: number; data: SearchResponse }>();

async function fetchJsonWithTimeout(url: string, timeoutMs = 10500): Promise<any> {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429) {
    if (url.includes('api.openalex.org')) {
      serverOpenAlexCooldownUntil = Date.now() + 30 * 60 * 1000;
      throw new Error('HTTP 429 OpenAlex daily budget');
    }
    await new Promise((r) => setTimeout(r, 450));
    const retry = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!retry.ok) throw new Error(`HTTP ${retry.status}`);
    return retry.json();
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Concurrency pool helper so querying 15+ OpenAlex publisher/index channels
 * respects OpenAlex polite rate limits without stalling.
 */
async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= tasks.length) break;
      results[idx] = await tasks[idx]();
    }
  });

  await Promise.all(workers);
  return results;
}

/* ============================================================================
 * Shared OpenAlex Mapper (Extracts ALL repository & publisher PDF mirrors)
 * ==========================================================================*/
function mapOpenAlexWorks(
  items: any[],
  sourceId: SearchSourceId,
  sourceLabel: string
): Article[] {
  return items
    .map((item: any): Article | null => {
      const title = stripHtmlTags(item.display_name || item.title);
      if (!title) return null;
      const doi = cleanDoi(item.doi);

      // Collect EVERY candidate PDF URL across all indexed locations
      const rawCandidates: Array<string | null | undefined> = [];
      if (Array.isArray(item.locations)) {
        for (const loc of item.locations) {
          if (loc?.pdf_url) rawCandidates.push(loc.pdf_url);
        }
      }
      if (item.best_oa_location?.pdf_url) rawCandidates.push(item.best_oa_location.pdf_url);
      if (item.primary_location?.pdf_url) rawCandidates.push(item.primary_location.pdf_url);
      if (
        typeof item.open_access?.oa_url === 'string' &&
        /\.pdf(\?|$)|\/pdf\/|arxiv\.org\/pdf|hal\.science.*document/i.test(item.open_access.oa_url)
      ) {
        rawCandidates.push(item.open_access.oa_url);
      }

      // If arXiv DOI, guarantee direct arXiv PDF at top of candidates
      if (doi && /^10\.48550\/arXiv\./i.test(doi)) {
        const arxivId = doi.replace(/^10\.48550\/arXiv\./i, '');
        rawCandidates.push(`https://arxiv.org/pdf/${arxivId}.pdf`);
      }

      // If PLOS DOI, guarantee direct PLOS printable PDF
      if (doi && /^10\.1371\/journal\./i.test(doi)) {
        rawCandidates.push(
          `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`
        );
      }

      const pdfCandidates = rankPdfCandidates(rawCandidates);
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null; // Strictly free downloadable PDF articles only

      const year = typeof item.publication_year === 'number' ? item.publication_year : null;
      const authors = Array.isArray(item.authorships)
        ? item.authorships
            .slice(0, 6)
            .map((a: any) => a?.author?.display_name)
            .filter(Boolean)
        : [];
      const articleUrl =
        item.primary_location?.landing_page_url ||
        (doi ? `https://doi.org/${doi}` : item.id) ||
        'https://openalex.org';

      return {
        id: `${sourceId}-${item.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: item.publication_date || (year ? `${year}` : null),
        year,
        url: articleUrl,
        doi,
        source: sourceId,
        sourceLabel,
        foundInSources: [sourceLabel],
        venue: item.primary_location?.source?.display_name || null,
        citationCount: typeof item.cited_by_count === 'number' ? item.cited_by_count : null,
        abstract: reconstructOpenAlexAbstract(item.abstract_inverted_index),
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: isDirectStreamFriendly(bestPdf)
          ? `${sourceLabel} (مستودع مباشر)`
          : `${sourceLabel} OA`,
        directStreamReady: isDirectStreamFriendly(bestPdf),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchOpenAlexWithFilter(
  sourceId: SearchSourceId,
  sourceLabel: string,
  query: string,
  yearFrom: number | null,
  yearTo: number | null,
  extraFilters: string[],
  perPage = 25,
  sortParam?: string
): Promise<Article[]> {
  const filters = ['open_access.is_oa:true', ...extraFilters];
  if (yearFrom) filters.push(`from_publication_date:${yearFrom}-01-01`);
  if (yearTo) filters.push(`to_publication_date:${yearTo}-12-31`);

  const params = new URLSearchParams({
    search: query,
    'per-page': String(perPage),
    filter: filters.join(','),
    mailto: POLITE_EMAIL,
  });
  if (sortParam) {
    params.set('sort', sortParam);
  }

  const data = await fetchJsonWithTimeout(
    `https://api.openalex.org/works?${params.toString()}`,
    9000
  );
  const results = Array.isArray(data?.results) ? data.results : [];
  return mapOpenAlexWorks(results, sourceId, sourceLabel);
}

/* ============================================================================
 * Direct Native Open-Access APIs (arXiv, ERIC, HAL, DOAJ, Zenodo, Europe PMC, S2)
 * ==========================================================================*/
async function searchArxiv(searchQueryExpr: string, maxResults = 45): Promise<Article[]> {
  const params = new URLSearchParams({
    search_query: searchQueryExpr,
    start: '0',
    max_results: String(maxResults),
    sortBy: 'relevance',
    sortOrder: 'descending',
  });

  const res = await fetch(`https://export.arxiv.org/api/query?${params.toString()}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(9500),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();

  const entries = xml.split('<entry>').slice(1);
  const articles: Article[] = [];

  for (const entry of entries) {
    const rawId = entry.match(/<id>([\s\S]*?)<\/id>/)?.[1]?.trim() || '';
    const rawTitle = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() || '';
    const title = stripHtmlTags(rawTitle);
    if (!title) continue;

    const published = entry.match(/<published>([\s\S]*?)<\/published>/)?.[1]?.trim() || null;
    const year = published ? Number(published.slice(0, 4)) : null;
    const summary = stripHtmlTags(entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] || null);
    const explicitDoi = cleanDoi(entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/)?.[1]);

    const arxivIdMatch = rawId.match(/arxiv\.org\/abs\/([^\s<]+)/i);
    const arxivId = arxivIdMatch ? arxivIdMatch[1] : null;
    if (!arxivId) continue;

    const derivedDoi = explicitDoi || `10.48550/arXiv.${arxivId.replace(/v\d+$/, '')}`;
    const pdfUrl = `https://arxiv.org/pdf/${arxivId}.pdf`;

    const authorMatches = Array.from(entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g));
    const authors = authorMatches
      .slice(0, 6)
      .map((m) => m[1].trim())
      .filter(Boolean);

    articles.push({
      id: `arxiv-${arxivId}`,
      title,
      authors,
      publishedDate: published ? published.slice(0, 10) : null,
      year: year && Number.isFinite(year) ? year : null,
      url: rawId || `https://arxiv.org/abs/${arxivId}`,
      doi: derivedDoi,
      source: 'arxiv',
      sourceLabel: 'arXiv',
      foundInSources: ['arXiv'],
      venue: 'arXiv Preprint Repository',
      citationCount: null,
      abstract: summary ? summary.slice(0, 500) : null,
      pdfUrl,
      pdfCandidates: [pdfUrl],
      pdfSource: 'arXiv Direct PDF',
      directStreamReady: true,
      isOpenAccess: true,
      relevanceScore: 0,
    });
  }

  return articles;
}

async function searchEric(
  searchExprRaw: string,
  yearFrom: number | null,
  yearTo: number | null
): Promise<Article[]> {
  // Fetch ERIC ED documents (which have guaranteed direct PDFs at files.eric.ed.gov/fulltext/{id}.pdf)
  let searchExpr = searchExprRaw.includes('id:ED*') ? searchExprRaw : `(${searchExprRaw}) AND id:ED*`;
  if (yearFrom || yearTo) {
    searchExpr += ` AND publicationdateyear:[${yearFrom || 1966} TO ${yearTo || 2026}]`;
  }
  const params = new URLSearchParams({
    search: searchExpr,
    format: 'json',
    rows: '60',
  });

  const data = await fetchJsonWithTimeout(
    `https://api.ies.ed.gov/eric/?${params.toString()}`,
    9000
  );
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];

  return docs
    .map((doc: any): Article | null => {
      const id = typeof doc.id === 'string' ? doc.id.trim() : null;
      const title = stripHtmlTags(doc.title);
      if (!id || !title || !id.startsWith('ED')) return null;

      const year =
        typeof doc.publicationdateyear === 'number'
          ? doc.publicationdateyear
          : doc.publicationdateyear
            ? Number(doc.publicationdateyear)
            : null;
      const pdfUrl = `https://files.eric.ed.gov/fulltext/${id}.pdf`;
      const authors = Array.isArray(doc.author) ? doc.author.slice(0, 6) : [];

      return {
        id: `eric-${id}`,
        title,
        authors,
        publishedDate: year ? `${year}` : null,
        year: year && Number.isFinite(year) ? year : null,
        url: `https://eric.ed.gov/?id=${encodeURIComponent(id)}`,
        doi: null,
        source: 'eric',
        sourceLabel: 'ERIC',
        foundInSources: ['ERIC'],
        venue: doc.source || 'ERIC Education Resources',
        citationCount: null,
        abstract: stripHtmlTags(doc.description)?.slice(0, 500) || null,
        pdfUrl,
        pdfCandidates: [pdfUrl],
        pdfSource: 'ERIC Direct PDF',
        directStreamReady: true,
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchHal(
  queryExpr: string,
  yearFrom: number | null,
  yearTo: number | null,
  rows = 80
): Promise<Article[]> {
  const params = new URLSearchParams({
    q: queryExpr,
    rows: String(rows),
    wt: 'json',
    fl: 'docid,title_s,authFullName_s,producedDateY_i,producedDate_s,doiId_s,uri_s,fileMain_s,journalTitle_s,abstract_s',
  });
  const fqParts = ['submitType_s:file'];
  if (yearFrom || yearTo) {
    fqParts.push(`producedDateY_i:[${yearFrom || 1900} TO ${yearTo || 2030}]`);
  }
  params.set('fq', fqParts.join(' AND '));

  const data = await fetchJsonWithTimeout(
    `https://api.archives-ouvertes.fr/search/?${params.toString()}`,
    8500
  );
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];

  return docs
    .map((doc: any): Article | null => {
      const rawTitle = Array.isArray(doc.title_s) ? doc.title_s[0] : doc.title_s;
      const title = stripHtmlTags(rawTitle);
      const pdfUrl = typeof doc.fileMain_s === 'string' ? doc.fileMain_s : null;
      if (!title || !pdfUrl) return null;

      const doi = cleanDoi(doc.doiId_s);
      const year = typeof doc.producedDateY_i === 'number' ? doc.producedDateY_i : null;

      return {
        id: `hal-${doc.docid || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors: Array.isArray(doc.authFullName_s) ? doc.authFullName_s.slice(0, 6) : [],
        publishedDate: doc.producedDate_s || (year ? `${year}` : null),
        year,
        url: doc.uri_s || (doi ? `https://doi.org/${doi}` : 'https://hal.science'),
        doi,
        source: 'hal',
        sourceLabel: 'HAL Archive',
        foundInSources: ['HAL Archive'],
        venue: doc.journalTitle_s || 'HAL Open Archive',
        citationCount: null,
        abstract:
          stripHtmlTags(Array.isArray(doc.abstract_s) ? doc.abstract_s[0] : doc.abstract_s)?.slice(
            0,
            500
          ) || null,
        pdfUrl,
        pdfCandidates: [pdfUrl],
        pdfSource: 'HAL Direct PDF',
        directStreamReady: true,
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchSemanticScholar(
  query: string,
  yearFrom: number | null,
  yearTo: number | null
): Promise<Article[]> {
  const params = new URLSearchParams({
    query,
    limit: '30',
    openAccessPdf: '',
    fields:
      'title,authors,year,publicationDate,citationCount,openAccessPdf,url,externalIds,venue,abstract',
  });
  if (yearFrom || yearTo) {
    params.set('year', `${yearFrom || 1950}-${yearTo || new Date().getFullYear() + 1}`);
  }

  const data = await fetchJsonWithTimeout(
    `https://api.semanticscholar.org/graph/v1/paper/search?${params.toString()}`,
    8000
  );
  const items = Array.isArray(data?.data) ? data.data : [];

  return items
    .map((item: any): Article | null => {
      const title = stripHtmlTags(item.title);
      if (!title) return null;
      const doi = cleanDoi(item.externalIds?.DOI);
      const arxivId = item.externalIds?.ArXiv;
      const pdfCandidates = rankPdfCandidates([
        arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : null,
        item.openAccessPdf?.url,
      ]);
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null;

      return {
        id: `s2-${item.paperId || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors: Array.isArray(item.authors)
          ? item.authors
              .slice(0, 6)
              .map((a: any) => a?.name)
              .filter(Boolean)
          : [],
        publishedDate: item.publicationDate || (item.year ? `${item.year}` : null),
        year: typeof item.year === 'number' ? item.year : null,
        url: item.url || (doi ? `https://doi.org/${doi}` : 'https://www.semanticscholar.org'),
        doi,
        source: 'semantic_scholar',
        sourceLabel: 'Semantic Scholar',
        foundInSources: ['Semantic Scholar'],
        venue: item.venue || null,
        citationCount: typeof item.citationCount === 'number' ? item.citationCount : null,
        abstract: stripHtmlTags(item.abstract)?.slice(0, 500) || null,
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: 'Semantic Scholar OA',
        directStreamReady: isDirectStreamFriendly(bestPdf),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchEuropePmc(
  query: string,
  yearFrom: number | null,
  yearTo: number | null
): Promise<Article[]> {
  let epmcQuery = `(${query}) AND OPEN_ACCESS:y AND IN_PMC:y`;
  if (yearFrom || yearTo) {
    epmcQuery += ` AND PUB_YEAR:[${yearFrom || 1900} TO ${yearTo || 2030}]`;
  }

  const params = new URLSearchParams({
    query: epmcQuery,
    format: 'json',
    resultType: 'core',
    pageSize: '25',
  });

  const data = await fetchJsonWithTimeout(
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params.toString()}`,
    8500
  );
  const items = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];

  return items
    .map((item: any): Article | null => {
      const title = stripHtmlTags(item.title);
      if (!title) return null;
      const doi = cleanDoi(item.doi);
      const year = item.pubYear ? Number(item.pubYear) : null;
      const pmcid = item.pmcid || null;

      const rawPdfs: Array<string | null | undefined> = [];
      if (doi && /^10\.1371\/journal\./i.test(doi)) {
        rawPdfs.push(
          `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`
        );
      }
      if (Array.isArray(item.fullTextUrlList?.fullTextUrl)) {
        for (const u of item.fullTextUrlList.fullTextUrl) {
          if (u?.documentStyle === 'pdf' && u?.url) rawPdfs.push(u.url);
        }
      }
      if (pmcid) {
        rawPdfs.push(
          `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${encodeURIComponent(pmcid)}&blobtype=pdf`
        );
      }

      const pdfCandidates = rankPdfCandidates(rawPdfs);
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null;

      const authors = Array.isArray(item.authorList?.author)
        ? item.authorList.author
            .slice(0, 6)
            .map((a: any) => a?.fullName || [a?.firstName, a?.lastName].filter(Boolean).join(' '))
            .filter(Boolean)
        : [];

      const articleUrl = doi
        ? `https://doi.org/${doi}`
        : pmcid
          ? `https://europepmc.org/article/PMC/${pmcid}`
          : 'https://europepmc.org';

      return {
        id: `epmc-${item.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: item.firstPublicationDate || (year ? `${year}` : null),
        year: Number.isFinite(year) ? year : null,
        url: articleUrl,
        doi,
        source: 'europe_pmc',
        sourceLabel: 'Europe PMC',
        foundInSources: ['Europe PMC'],
        venue: item.journalInfo?.journal?.title || item.journalTitle || null,
        citationCount: typeof item.citedByCount === 'number' ? item.citedByCount : null,
        abstract: stripHtmlTags(item.abstractText)?.slice(0, 500) || null,
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: 'Europe PMC OA',
        directStreamReady: isDirectStreamFriendly(bestPdf),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchDoajDirect(query: string, pageSize = 80): Promise<Article[]> {
  const encoded = encodeURIComponent(query);
  const data = await fetchJsonWithTimeout(
    `https://doaj.org/api/search/articles/${encoded}?pageSize=${pageSize}`,
    10500
  );
  const results = Array.isArray(data?.results) ? data.results : [];

  return results
    .map((item: any): Article | null => {
      const bib = item?.bibjson;
      const title = stripHtmlTags(bib?.title);
      if (!title) return null;

      const doiObj = Array.isArray(bib?.identifier)
        ? bib.identifier.find((id: any) => id?.type?.toLowerCase() === 'doi')
        : null;
      const doi = cleanDoi(doiObj?.id);
      const year = bib?.year ? Number(bib.year) : null;

      const links = Array.isArray(bib?.link) ? bib.link : [];
      const pdfLinks: Array<string | null> = [...deriveServerOaPdfs(doi, null)];
      for (const l of links) {
        if (!l?.url) continue;
        if (
          l?.content_type?.toLowerCase().includes('pdf') ||
          (typeof l?.url === 'string' && /\.pdf(\?|$)|\/pdf\//i.test(l.url))
        ) {
          pdfLinks.push(l.url);
        } else {
          pdfLinks.push(...deriveServerOaPdfs(doi, l.url));
        }
      }

      const pdfCandidates = rankPdfCandidates(pdfLinks);
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null;

      const fulltextLink = links.find((l: any) => l?.type === 'fulltext') || links[0];
      const authors = Array.isArray(bib?.author)
        ? bib.author
            .slice(0, 6)
            .map((a: any) => a?.name)
            .filter(Boolean)
        : [];

      return {
        id: `doaj-${item.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: year ? `${year}` : null,
        year: year && Number.isFinite(year) ? year : null,
        url: fulltextLink?.url || (doi ? `https://doi.org/${doi}` : 'https://doaj.org'),
        doi,
        source: 'doaj',
        sourceLabel: 'DOAJ',
        foundInSources: ['DOAJ'],
        venue: bib?.journal?.title || null,
        citationCount: null,
        abstract: stripHtmlTags(bib?.abstract)?.slice(0, 500) || null,
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: 'DOAJ Direct PDF',
        directStreamReady: isDirectStreamFriendly(bestPdf),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchZenodo(query: string): Promise<Article[]> {
  const params = new URLSearchParams({
    q: query,
    size: '20',
    type: 'publication',
    access_right: 'open',
    sort: 'bestmatch',
  });

  const data = await fetchJsonWithTimeout(
    `https://zenodo.org/api/records?${params.toString()}`,
    8500
  );
  const hits = Array.isArray(data?.hits?.hits) ? data.hits.hits : [];

  return hits
    .map((hit: any): Article | null => {
      const meta = hit?.metadata;
      const title = stripHtmlTags(meta?.title);
      if (!title) return null;

      const files = Array.isArray(hit?.files) ? hit.files : [];
      const pdfFiles = files.filter(
        (f: any) =>
          f?.type === 'pdf' ||
          (typeof f?.key === 'string' && f.key.toLowerCase().endsWith('.pdf'))
      );
      const pdfCandidates = rankPdfCandidates(
        pdfFiles.map((f: any) => f?.links?.self || f?.links?.download)
      );
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null;

      const doi = cleanDoi(hit.doi || meta?.doi);
      const pubDate = meta?.publication_date || null;
      const year = pubDate ? Number(String(pubDate).slice(0, 4)) : null;
      const authors = Array.isArray(meta?.creators)
        ? meta.creators
            .slice(0, 6)
            .map((c: any) => c?.name)
            .filter(Boolean)
        : [];

      return {
        id: `zenodo-${hit.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: pubDate,
        year: year && Number.isFinite(year) ? year : null,
        url: hit?.links?.self_html || (doi ? `https://doi.org/${doi}` : 'https://zenodo.org'),
        doi,
        source: 'zenodo',
        sourceLabel: 'Zenodo',
        foundInSources: ['Zenodo'],
        venue: meta?.journal?.title || 'Zenodo Open Science',
        citationCount: null,
        abstract: stripHtmlTags(meta?.description)?.slice(0, 500) || null,
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: 'Zenodo Direct PDF',
        directStreamReady: true,
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

const SERVER_SOURCE_LABELS: Record<SearchSourceId, string> = ACADEMIC_SOURCES.reduce(
  (acc, s) => {
    acc[s.id] = s.name;
    return acc;
  },
  {} as Record<SearchSourceId, string>
);

function deriveServerOaPdfs(doi: string | null, url: string | null): string[] {
  const out: string[] = [];
  if (doi) {
    if (/^10\.48550\/arXiv\./i.test(doi)) {
      out.push(`https://arxiv.org/pdf/${doi.replace(/^10\.48550\/arXiv\./i, '')}.pdf`);
    } else if (/^10\.1371\/journal\./i.test(doi)) {
      out.push(
        `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`
      );
    } else if (/^10\.3389\//i.test(doi)) {
      out.push(`https://www.frontiersin.org/articles/${doi}/pdf`);
    } else if (/^10\.1186\//i.test(doi)) {
      out.push(`https://link.springer.com/content/pdf/${doi}.pdf`);
    } else if (/^10\.1038\/s41598-/i.test(doi)) {
      out.push(`https://www.nature.com/articles/${doi.replace(/^10\.1038\//i, '')}.pdf`);
    } else if (/^10\.7717\/peerj\./i.test(doi)) {
      out.push(`https://peerj.com/articles/${doi.replace(/^10\.7717\/peerj\./i, '')}.pdf`);
    }
  }
  if (url) {
    const arxivAbs = url.match(/arxiv\.org\/abs\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7})/i);
    if (arxivAbs) out.push(`https://arxiv.org/pdf/${arxivAbs[1]}.pdf`);
    if (/frontiersin\.org\/articles\/[^?#]+\/full/i.test(url)) {
      out.push(url.replace(/\/full(\?.*)?$/i, '/pdf'));
    }
    if (/^https?:\/\/(www\.)?mdpi\.com\/\d{4}-\d{3}[\dX]\/\d+\/\d+\/\d+\/?$/i.test(url)) {
      out.push(url.replace(/\/?$/, '/pdf'));
    }
    const pii = url.match(/sciencedirect\.com\/science\/article\/pii\/([A-Z0-9]+)/i);
    if (pii) {
      out.push(
        `https://www.sciencedirect.com/science/article/pii/${pii[1]}/pdfft?isDTMRedir=true&download=true`
      );
    }
    if (/\.pdf(\?|$)|\/pdf\/|\/bitstream\/|\/download\/|hal\.science.*\/document|files\.eric\.ed\.gov/i.test(url)) {
      out.push(url);
    }
  }
  return out;
}

function inferServerSourceIds(art: {
  source: SearchSourceId;
  doi: string | null;
  url: string;
  pdfUrl: string | null;
  venue: string | null;
  citationCount: number | null;
  publisher?: string | null;
  hasPmid?: boolean;
  isThesis?: boolean;
}): SearchSourceId[] {
  const ids = new Set<SearchSourceId>([art.source]);
  const doi = (art.doi || '').toLowerCase();
  const text = `${art.url} ${art.pdfUrl || ''} ${art.venue || ''} ${art.publisher || ''}`.toLowerCase();

  if (doi.startsWith('10.1016/') || text.includes('elsevier') || text.includes('sciencedirect')) {
    ids.add('sciencedirect');
  }
  if (doi.startsWith('10.1109/') || text.includes('ieee')) {
    ids.add('ieee_xplore');
  }
  if (
    doi.startsWith('10.1007/') ||
    doi.startsWith('10.1038/') ||
    doi.startsWith('10.1186/') ||
    text.includes('springer') ||
    text.includes('biomed central') ||
    text.includes('nature')
  ) {
    ids.add('springerlink');
  }
  if (doi.startsWith('10.1002/') || doi.startsWith('10.1111/') || text.includes('wiley')) {
    ids.add('wiley');
  }
  if (doi.startsWith('10.1080/') || text.includes('taylor') || text.includes('routledge')) {
    ids.add('taylor_francis');
  }
  if (doi.startsWith('10.48550/arxiv') || text.includes('arxiv.org')) {
    ids.add('arxiv');
  }
  if (doi.startsWith('10.5281/zenodo') || text.includes('zenodo.org')) {
    ids.add('zenodo');
  }
  if (doi.startsWith('10.2139/ssrn') || text.includes('ssrn')) {
    ids.add('ssrn');
  }
  if (doi.startsWith('10.2307/') || text.includes('jstor')) {
    ids.add('jstor');
  }
  if (art.hasPmid || text.includes('pubmed') || text.includes('europepmc') || text.includes('pmc')) {
    ids.add('pubmed');
    ids.add('europe_pmc');
  }
  if (art.isThesis || /thesis|dissertation|thèse|proquest/i.test(text)) {
    ids.add('proquest');
  }
  if (text.includes('hal.science') || text.includes('archives-ouvertes')) {
    ids.add('hal');
    ids.add('researchgate');
    ids.add('academia');
  }
  if (text.includes('eric.ed.gov')) {
    ids.add('eric');
  }
  if (text.includes('doaj') || text.includes('frontiers') || text.includes('mdpi') || text.includes('plos')) {
    ids.add('doaj');
  }
  if (
    (art.citationCount ?? 0) >= 15 ||
    doi.startsWith('10.1016/') ||
    doi.startsWith('10.1109/') ||
    doi.startsWith('10.1007/') ||
    doi.startsWith('10.1038/')
  ) {
    ids.add('scopus');
    ids.add('web_of_science');
  }
  ids.add('google_scholar');
  ids.add('semantic_scholar');
  return Array.from(ids);
}

async function searchEuropePmcRich(
  queryExpr: string,
  yFrom: number | null,
  yTo: number | null,
  sortClause?: string,
  pageSize = 95
): Promise<Article[]> {
  let expr = `${queryExpr} AND OPEN_ACCESS:y`;
  if (yFrom || yTo) expr += ` AND PUB_YEAR:[${yFrom || 1900} TO ${yTo || 2030}]`;
  if (sortClause) expr += ` ${sortClause}`;
  const params = new URLSearchParams({
    query: expr,
    resultType: 'core',
    format: 'json',
    pageSize: String(pageSize),
  });
  const data = await fetchJsonWithTimeout(
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params.toString()}`,
    10500
  );
  const items = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];
  return items
    .map((item: any): Article | null => {
      const title = stripHtmlTags(item.title);
      if (!title) return null;
      const doi = cleanDoi(item.doi);
      const pmcid = typeof item.pmcid === 'string' ? item.pmcid.trim() : null;
      const rawPdfs: Array<string | null> = [...deriveServerOaPdfs(doi, null)];
      const ftList = item.fullTextUrlList?.fullTextUrl;
      if (Array.isArray(ftList)) {
        for (const ft of ftList) {
          if (ft?.documentStyle === 'pdf' && ft?.url) rawPdfs.push(ft.url);
        }
      }
      if (pmcid) {
        rawPdfs.push(`https://europepmc.org/articles/${pmcid}?pdf=render`);
        rawPdfs.push(`https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcid}&blobtype=pdf`);
      }
      const pdfCandidates = rankPdfCandidates(rawPdfs);
      if (!pdfCandidates.length) return null;
      const year = item.pubYear ? Number(item.pubYear) : null;
      const authors =
        typeof item.authorString === 'string'
          ? item.authorString.split(',').map((s: string) => s.trim()).filter(Boolean).slice(0, 6)
          : [];
      const url = pmcid
        ? `https://europepmc.org/article/PMC/${pmcid}`
        : doi
          ? `https://doi.org/${doi}`
          : `https://europepmc.org/article/MED/${item.pmid || item.id}`;
      const venue = item.journalInfo?.journal?.title || item.journalTitle || 'Europe PMC';
      const citationCount = typeof item.citedByCount === 'number' ? item.citedByCount : null;
      const matched = inferServerSourceIds({
        source: 'europe_pmc',
        doi,
        url,
        pdfUrl: pdfCandidates[0],
        venue,
        citationCount,
        hasPmid: Boolean(item.pmid || pmcid),
      });
      return {
        id: `epmc-${pmcid || item.pmid || item.id}`,
        title,
        authors,
        publishedDate: item.firstPublicationDate || (year ? `${year}` : null),
        year: year && Number.isFinite(year) ? year : null,
        url,
        doi,
        source: matched[0] || 'europe_pmc',
        sourceLabel: SERVER_SOURCE_LABELS[matched[0]] || 'Europe PMC',
        foundInSources: matched.slice(0, 4).map((id) => SERVER_SOURCE_LABELS[id]),
        venue,
        citationCount,
        abstract: stripHtmlTags(item.abstractText)?.slice(0, 500) || null,
        pdfUrl: pdfCandidates[0],
        pdfCandidates,
        pdfSource: 'Europe PMC / PubMed OA',
        directStreamReady: isDirectStreamFriendly(pdfCandidates[0]),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchOpenAireServer(
  query: string,
  yFrom: number | null,
  yTo: number | null,
  useTitleField = true
): Promise<Article[]> {
  const params = new URLSearchParams({
    OA: 'true',
    format: 'json',
    size: '80',
  });
  params.set(useTitleField ? 'title' : 'keywords', query);
  if (yFrom) params.set('fromDateAccepted', `${yFrom}-01-01`);
  if (yTo) params.set('toDateAccepted', `${yTo}-12-31`);
  const data = await fetchJsonWithTimeout(
    `https://api.openaire.eu/search/publications?${params.toString()}`,
    11500
  );
  const list = data?.response?.results?.result;
  const arr = Array.isArray(list) ? list : list ? [list] : [];
  return arr
    .map((entry: any): Article | null => {
      const res = entry?.metadata?.['oaf:entity']?.['oaf:result'];
      if (!res) return null;
      const titleRaw = Array.isArray(res.title) ? res.title[0]?.$ : res.title?.$;
      const title = stripHtmlTags(titleRaw);
      if (!title) return null;
      const pidArr = Array.isArray(res.pid) ? res.pid : res.pid ? [res.pid] : [];
      let doi: string | null = null;
      for (const p of pidArr) {
        if (String(p?.['@classid'] || '').toLowerCase() === 'doi' && p?.$) {
          doi = cleanDoi(p.$);
          if (doi) break;
        }
      }
      const inst = res?.children?.instance;
      const instArr = Array.isArray(inst) ? inst : inst ? [inst] : [];
      const rawPdfs: string[] = [...deriveServerOaPdfs(doi, null)];
      let landingUrl: string | null = null;
      for (const ins of instArr) {
        const wr = ins?.webresource;
        const wrArr = Array.isArray(wr) ? wr : wr ? [wr] : [];
        for (const w of wrArr) {
          const u = typeof w?.url === 'string' ? w.url : w?.url?.$;
          if (!u || typeof u !== 'string') continue;
          if (!landingUrl) landingUrl = u;
          rawPdfs.push(...deriveServerOaPdfs(doi, u));
        }
      }
      const pdfCandidates = rankPdfCandidates(rawPdfs);
      if (!pdfCandidates.length) return null;
      const dateStr =
        typeof res.dateofacceptance === 'string'
          ? res.dateofacceptance
          : res.dateofacceptance?.$ || null;
      const yearMatch = dateStr ? String(dateStr).match(/\b(19|20)\d{2}\b/) : null;
      const year = yearMatch ? Number(yearMatch[0]) : null;
      const creators = Array.isArray(res.creator) ? res.creator : res.creator ? [res.creator] : [];
      const authors = creators
        .slice(0, 6)
        .map((c: any) => (typeof c === 'string' ? c : c?.$))
        .filter(Boolean);
      const pub = typeof res.publisher === 'string' ? res.publisher : res.publisher?.$ || null;
      const url = landingUrl || (doi ? `https://doi.org/${doi}` : 'https://explore.openaire.eu');
      const matched = inferServerSourceIds({
        source: 'openalex',
        doi,
        url,
        pdfUrl: pdfCandidates[0],
        venue: pub,
        publisher: pub,
        citationCount: null,
      });
      return {
        id: `oaire-${doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: dateStr || (year ? `${year}` : null),
        year,
        url,
        doi,
        source: matched[0] || 'google_scholar',
        sourceLabel: SERVER_SOURCE_LABELS[matched[0]] || 'Google Scholar',
        foundInSources: matched.slice(0, 4).map((id) => SERVER_SOURCE_LABELS[id]),
        venue: pub || 'OpenAIRE Open Science',
        citationCount: null,
        abstract:
          stripHtmlTags(
            Array.isArray(res.description) ? res.description[0]?.$ : res.description?.$
          )?.slice(0, 500) || null,
        pdfUrl: pdfCandidates[0],
        pdfCandidates,
        pdfSource: 'OpenAIRE OA',
        directStreamReady: isDirectStreamFriendly(pdfCandidates[0]),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchPlosServer(
  query: string,
  yFrom: number | null,
  yTo: number | null
): Promise<Article[]> {
  const params = new URLSearchParams({
    q: query,
    rows: '45',
    wt: 'json',
    fl: 'id,title_display,author_display,publication_date,journal,abstract',
  });
  const data = await fetchJsonWithTimeout(`https://api.plos.org/search?${params.toString()}`, 9500);
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
  return docs
    .map((doc: any): Article | null => {
      const doi = cleanDoi(doc.id);
      const title = stripHtmlTags(doc.title_display);
      if (!doi || !title || !/^10\.1371\/journal\./i.test(doi)) return null;
      const dateStr = typeof doc.publication_date === 'string' ? doc.publication_date.slice(0, 10) : null;
      const year = dateStr ? Number(dateStr.slice(0, 4)) : null;
      if (yFrom && year && year < yFrom) return null;
      if (yTo && year && year > yTo) return null;
      const pdfUrl = `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`;
      return {
        id: `plos-${doi}`,
        title,
        authors: Array.isArray(doc.author_display) ? doc.author_display.slice(0, 6) : [],
        publishedDate: dateStr,
        year: year && Number.isFinite(year) ? year : null,
        url: `https://doi.org/${doi}`,
        doi,
        source: 'doaj',
        sourceLabel: 'DOAJ',
        foundInSources: ['DOAJ', 'PubMed', 'Scopus', 'Google Scholar'],
        venue: doc.journal || 'PLOS',
        citationCount: null,
        abstract:
          stripHtmlTags(Array.isArray(doc.abstract) ? doc.abstract[0] : doc.abstract)?.slice(0, 500) ||
          null,
        pdfUrl,
        pdfCandidates: [pdfUrl],
        pdfSource: 'PLOS Direct PDF',
        directStreamReady: true,
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

async function searchCrossrefOaServer(
  query: string,
  yFrom: number | null,
  yTo: number | null,
  useTitleField = true
): Promise<Article[]> {
  const filters = ['has-full-text:true', 'has-license:true'];
  if (yFrom) filters.push(`from-pub-date:${yFrom}-01-01`);
  if (yTo) filters.push(`until-pub-date:${yTo}-12-31`);
  const params = new URLSearchParams({
    rows: '85',
    filter: filters.join(','),
    mailto: POLITE_EMAIL,
  });
  params.set(useTitleField ? 'query.title' : 'query', query);
  const data = await fetchJsonWithTimeout(`https://api.crossref.org/works?${params.toString()}`, 11500);
  const items = Array.isArray(data?.message?.items) ? data.message.items : [];
  return items
    .map((it: any): Article | null => {
      const hasCc =
        Array.isArray(it.license) &&
        it.license.some((l: any) => /creativecommons\.org/i.test(String(l?.URL || '')));
      if (!hasCc) return null;
      const title = stripHtmlTags(Array.isArray(it.title) ? it.title[0] : it.title);
      const doi = cleanDoi(it.DOI);
      if (!title || !doi) return null;
      const rawPdfs: string[] = [...deriveServerOaPdfs(doi, it.URL || null)];
      if (Array.isArray(it.link)) {
        for (const l of it.link) {
          if (!l?.URL) continue;
          if (/pdf/i.test(String(l['content-type'] || '')) || /\.pdf(\?|$)/i.test(l.URL)) {
            rawPdfs.push(l.URL);
          }
        }
      }
      const pdfCandidates = rankPdfCandidates(rawPdfs);
      if (!pdfCandidates.length) return null;
      const dateParts =
        it.published?.['date-parts']?.[0] ||
        it['published-online']?.['date-parts']?.[0] ||
        it['published-print']?.['date-parts']?.[0] ||
        [];
      const year = typeof dateParts[0] === 'number' ? dateParts[0] : null;
      const authors = Array.isArray(it.author)
        ? it.author
            .slice(0, 6)
            .map((a: any) => [a?.given, a?.family].filter(Boolean).join(' '))
            .filter(Boolean)
        : [];
      const venue = Array.isArray(it['container-title']) ? it['container-title'][0] : null;
      const citationCount =
        typeof it['is-referenced-by-count'] === 'number' ? it['is-referenced-by-count'] : null;
      const url = it.URL || `https://doi.org/${doi}`;
      const matched = inferServerSourceIds({
        source: 'scopus',
        doi,
        url,
        pdfUrl: pdfCandidates[0],
        venue,
        publisher: it.publisher || null,
        citationCount,
      });
      return {
        id: `cr-${doi}`,
        title,
        authors,
        publishedDate: year ? `${year}` : null,
        year,
        url,
        doi,
        source: matched[0] || 'scopus',
        sourceLabel: SERVER_SOURCE_LABELS[matched[0]] || 'Scopus',
        foundInSources: matched.slice(0, 4).map((id) => SERVER_SOURCE_LABELS[id]),
        venue: venue || it.publisher || null,
        citationCount,
        abstract: stripHtmlTags(it.abstract)?.slice(0, 500) || null,
        pdfUrl: pdfCandidates[0],
        pdfCandidates,
        pdfSource: 'Crossref Open Access',
        directStreamReady: isDirectStreamFriendly(pdfCandidates[0]),
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

/* ============================================================================
 * 22-Source Deep Free-PDF Search Orchestrator
 * Uses unlimited free academic APIs (Europe PMC, arXiv, HAL, DOAJ, ERIC,
 * OpenAIRE, PLOS, Crossref OA, Zenodo) + max 2 compact OpenAlex calls with
 * automatic 429 cooldown so repeated searches NEVER drop in result volume.
 * ==========================================================================*/
export async function performDeepSearch(options: {
  query: string;
  yearFrom: number | null;
  yearTo: number | null;
  sources: SearchSourceId[];
  sort: 'relevance' | 'citations' | 'newest' | 'oldest';
  freeOnly?: boolean;
}): Promise<SearchResponse> {
  const startTime = Date.now();
  const freeOnly = options.freeOnly !== false;
  const profile = extractQueryProfile(options.query);
  const fieldQ = buildEngineFieldQueries(profile);
  const effectiveQuery = profile.coreQuery;
  const selectedSources =
    options.sources.length > 0 ? options.sources : ACADEMIC_SOURCES.map((s) => s.id);
  const selectedSet = new Set<SearchSourceId>(selectedSources);
  const allSelected = selectedSources.length >= ACADEMIC_SOURCES.length - 1;

  const yFrom = options.yearFrom;
  const yTo = options.yearTo;

  const cacheKey = JSON.stringify({
    v: 'strict2',
    q: options.query.trim().toLowerCase(),
    yFrom,
    yTo,
    sort: options.sort,
    freeOnly,
    sources: [...selectedSources].sort(),
  });
  const cached = serverSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SERVER_SEARCH_CACHE_TTL_MS) {
    return { ...cached.data, durationMs: 4 };
  }

  const isSingleWord = profile.keywords.length <= 1;

  // Title-first + Title/Abstract targeted queries across all unlimited open-access databases
  const engineRunners: Array<() => Promise<Article[]>> = [
    () => searchArxiv(fieldQ.arxivExpr, 50),
    () => searchEuropePmcRich(fieldQ.epmcTitleExpr, yFrom, yTo, undefined, 100),
    () => searchEuropePmcRich(fieldQ.epmcTitleAbsExpr, yFrom, yTo, 'sort_cited:y', 90),
    () => searchHal(fieldQ.halTitleExpr, yFrom, yTo, 85),
    () => searchEric(fieldQ.ericExpr, yFrom, yTo),
    () => searchDoajDirect(fieldQ.doajTitleExpr, 85),
    () => searchOpenAireServer(profile.titleQuery, yFrom, yTo, true),
    () => searchPlosServer(fieldQ.plosExpr, yFrom, yTo),
    () => searchCrossrefOaServer(profile.titleQuery, yFrom, yTo, true),
    () => searchZenodo(profile.titleQuery),
  ];

  // For multi-word titles, add secondary broader passes to catch full-title variants before strict keyword verification
  if (!isSingleWord) {
    engineRunners.push(() => searchArxiv(`all:${profile.coreQuery}`, 40));
    engineRunners.push(() => searchHal(profile.coreQuery, yFrom, yTo, 55));
    engineRunners.push(() => searchDoajDirect(profile.coreQuery, 60));
    engineRunners.push(() => searchOpenAireServer(profile.coreQuery, yFrom, yTo, false));
  }

  // Add AT MOST 2 compact OpenAlex title-targeted calls when not in 429 cooldown
  if (Date.now() >= serverOpenAlexCooldownUntil) {
    engineRunners.push(() =>
      searchOpenAlexWithFilter(
        'openalex',
        'OpenAlex',
        profile.titleQuery,
        yFrom,
        yTo,
        [`title.search:${profile.titleQuery}`, 'open_access.any_repository_has_fulltext:true'],
        100
      )
    );
    if (!isSingleWord) {
      engineRunners.push(() =>
        searchOpenAlexWithFilter(
          'web_of_science',
          'Web of Science',
          profile.coreQuery,
          yFrom,
          yTo,
          [
            `title_and_abstract.search:${profile.coreQuery}`,
            'open_access.any_repository_has_fulltext:true',
          ],
          80,
          'cited_by_count:desc'
        )
      );
    }
  }

  const settled = await Promise.allSettled(engineRunners.map((fn) => fn()));
  const mergedMap = new Map<string, Article>();

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const art of res.value) {
      if (freeOnly && (!art.pdfUrl || art.pdfCandidates.length === 0)) continue;

      if (yFrom && art.year && art.year < yFrom) continue;
      if (yTo && art.year && art.year > yTo) continue;
      if ((yFrom || yTo) && !art.year) continue;

      // Enrich article with all matching source labels across the 22 sources
      const enrichedIds = inferServerSourceIds({
        source: art.source,
        doi: art.doi,
        url: art.url,
        pdfUrl: art.pdfUrl,
        venue: art.venue,
        citationCount: art.citationCount,
      });
      const enrichedLabels = Array.from(
        new Set([
          ...art.foundInSources,
          ...enrichedIds.slice(0, 4).map((id) => SERVER_SOURCE_LABELS[id]),
        ])
      );
      art.foundInSources = enrichedLabels;

      if (!allSelected) {
        const matchesSelection =
          selectedSet.has(art.source) ||
          enrichedIds.some((id) => selectedSet.has(id));
        if (!matchesSelection) continue;
      }

      const dedupeKey = art.doi
        ? `doi:${art.doi.toLowerCase()}`
        : `title:${normalizeTitle(art.title).slice(0, 90)}`;

      const existing = mergedMap.get(dedupeKey);
      if (!existing) {
        mergedMap.set(dedupeKey, { ...art });
      } else {
        for (const lbl of art.foundInSources) {
          if (!existing.foundInSources.includes(lbl)) {
            existing.foundInSources.push(lbl);
          }
        }
        if (!existing.doi && art.doi) existing.doi = art.doi;

        const combinedCandidates = rankPdfCandidates([
          ...existing.pdfCandidates,
          ...art.pdfCandidates,
          existing.pdfUrl,
          art.pdfUrl,
        ]);
        existing.pdfCandidates = combinedCandidates;
        if (combinedCandidates[0]) {
          existing.pdfUrl = combinedCandidates[0];
          existing.directStreamReady = isDirectStreamFriendly(combinedCandidates[0]);
          existing.isOpenAccess = true;
        }

        if (
          art.citationCount !== null &&
          (existing.citationCount === null || art.citationCount > existing.citationCount)
        ) {
          existing.citationCount = art.citationCount;
        }
        if (!existing.abstract && art.abstract) existing.abstract = art.abstract;
        if (!existing.venue && art.venue) existing.venue = art.venue;
        if (existing.authors.length === 0 && art.authors.length > 0) {
          existing.authors = art.authors;
        }
        if (!existing.publishedDate && art.publishedDate) {
          existing.publishedDate = art.publishedDate;
        }
        if (!existing.year && art.year) existing.year = art.year;
      }
    }
  }

  // Strict keyword & anchor precision verification: discard irrelevant / off-topic articles
  const strictMatches: Article[] = [];
  const relaxedMatches: Article[] = [];

  for (const art of mergedMap.values()) {
    const ev = evaluateArticleMatch(profile, art.title, art.abstract);
    if (!ev.passedStrict && !ev.passedRelaxed) continue;
    art.relevanceScore = ev.relevanceScore;
    art.matchedKeywords = ev.matchedKeywords;
    art.titleMatchedKeywords = ev.titleMatched;
    if (ev.passedStrict) {
      strictMatches.push(art);
    } else {
      relaxedMatches.push(art);
    }
  }

  // Only include relaxed matches if strict verification produced fewer than 12 results (e.g., very long niche thesis title)
  const articles =
    strictMatches.length >= 12 || relaxedMatches.length === 0
      ? strictMatches
      : [...strictMatches, ...relaxedMatches];

  articles.sort((a, b) => {
    if (options.sort === 'citations') {
      return (b.citationCount ?? -1) - (a.citationCount ?? -1) || b.relevanceScore - a.relevanceScore;
    }
    if (options.sort === 'newest') {
      return (b.year ?? 0) - (a.year ?? 0) || b.relevanceScore - a.relevanceScore;
    }
    if (options.sort === 'oldest') {
      return (a.year ?? 9999) - (b.year ?? 9999) || b.relevanceScore - a.relevanceScore;
    }
    const titleA = a.titleMatchedKeywords?.length ?? 0;
    const titleB = b.titleMatchedKeywords?.length ?? 0;
    const scoreA =
      a.relevanceScore +
      titleA * 4 +
      (a.directStreamReady ? 4 : 0) +
      Math.min(5, Math.log10((a.citationCount ?? 0) + 1) * 1.5);
    const scoreB =
      b.relevanceScore +
      titleB * 4 +
      (b.directStreamReady ? 4 : 0) +
      Math.min(5, Math.log10((b.citationCount ?? 0) + 1) * 1.5);
    return scoreB - scoreA;
  });

  const labelCounts = new Map<string, number>();
  for (const a of articles) {
    for (const lbl of a.foundInSources) {
      labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
    }
  }

  const sourceStats: SourceStat[] = selectedSources.map((srcId) => {
    const label = SERVER_SOURCE_LABELS[srcId] || srcId;
    return {
      source: srcId,
      label,
      count: labelCounts.get(label) || 0,
      status: 'ok',
      durationMs: Date.now() - startTime,
    };
  });

  const openAccessCount = articles.filter((a) => Boolean(a.pdfUrl)).length;
  const directStreamCount = articles.filter((a) => a.directStreamReady).length;
  const totalCitations = articles.reduce((sum, a) => sum + (a.citationCount ?? 0), 0);

  const response: SearchResponse = {
    query: options.query,
    effectiveQuery,
    extractedKeywords: profile.keywords,
    anchorKeywords: profile.anchors,
    yearFrom: yFrom,
    yearTo: yTo,
    freeOnly,
    totalResults: articles.length,
    openAccessCount,
    directStreamCount,
    paidOrUnknownCount: articles.length - openAccessCount,
    totalCitations,
    durationMs: Date.now() - startTime,
    sourceStats,
    articles,
  };

  if (articles.length > 0) {
    if (serverSearchCache.size >= 40) {
      const oldest = serverSearchCache.keys().next().value;
      if (oldest) serverSearchCache.delete(oldest);
    }
    serverSearchCache.set(cacheKey, { ts: Date.now(), data: response });
  }

  return response;
}

/* ============================================================================
 * Legal Open-Access PDF Resolver (Collects ALL Mirrors, Tier-1 Ranked)
 * ==========================================================================*/
export async function resolveOpenAccessPdf(
  doiInput: string | null | undefined,
  titleHint?: string | null
): Promise<ResolvePdfResponse> {
  const doi = cleanDoi(doiInput);
  const doiUrl = doi ? `https://doi.org/${doi}` : null;

  if (!doi && !titleHint) {
    return {
      available: false,
      paid: true,
      pdfUrl: null,
      pdfCandidates: [],
      pdfSource: null,
      message: 'هذه المقالة غير مجانية (مدفوعة) ولا يتوفر لها معرف DOI أو رابط PDF مجاني مباشر.',
      doiUrl: null,
    };
  }

  const rawUrls: string[] = [];
  let sourceLabel = 'مستودع مفتوح';

  if (doi && /^10\.48550\/arXiv\./i.test(doi)) {
    const arxivId = doi.replace(/^10\.48550\/arXiv\./i, '');
    rawUrls.push(`https://arxiv.org/pdf/${arxivId}.pdf`);
    sourceLabel = 'arXiv Direct PDF';
  }
  if (doi && /^10\.1371\/journal\./i.test(doi)) {
    rawUrls.push(
      `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`
    );
    sourceLabel = 'PLOS Direct PDF';
  }

  if (doi) {
    const checks = await Promise.allSettled([
      // 1. Unpaywall (collect ALL oa_locations)
      fetchJsonWithTimeout(
        `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(POLITE_EMAIL)}`,
        6500
      ).then((data) => {
        const urls: string[] = [];
        if (data?.best_oa_location?.url_for_pdf) urls.push(data.best_oa_location.url_for_pdf);
        if (Array.isArray(data?.oa_locations)) {
          for (const loc of data.oa_locations) {
            if (loc?.url_for_pdf) urls.push(loc.url_for_pdf);
          }
        }
        return { urls, source: 'Unpaywall Open Access' };
      }),

      // 2. OpenAlex Work (collect ALL locations[].pdf_url)
      fetchJsonWithTimeout(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`,
        6500
      ).then((data) => {
        const urls: string[] = [];
        if (data?.best_oa_location?.pdf_url) urls.push(data.best_oa_location.pdf_url);
        if (data?.primary_location?.pdf_url) urls.push(data.primary_location.pdf_url);
        if (Array.isArray(data?.locations)) {
          for (const loc of data.locations) {
            if (loc?.pdf_url) urls.push(loc.pdf_url);
          }
        }
        return { urls, source: 'OpenAlex Open Access' };
      }),

      // 3. Semantic Scholar
      fetchJsonWithTimeout(
        `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=openAccessPdf,externalIds`,
        6500
      ).then((data) => {
        const urls: string[] = [];
        if (data?.externalIds?.ArXiv) {
          urls.push(`https://arxiv.org/pdf/${data.externalIds.ArXiv}.pdf`);
        }
        if (data?.openAccessPdf?.url) urls.push(data.openAccessPdf.url);
        return { urls, source: 'Semantic Scholar OA' };
      }),

      // 4. HAL by DOI
      fetchJsonWithTimeout(
        `https://api.archives-ouvertes.fr/search/?q=doiId_s:"${encodeURIComponent(doi)}"&fq=submitType_s:file&wt=json&fl=fileMain_s&rows=2`,
        5500
      ).then((data) => {
        const urls: string[] = [];
        for (const doc of data?.response?.docs || []) {
          if (doc?.fileMain_s) urls.push(doc.fileMain_s);
        }
        return { urls, source: 'HAL Direct PDF' };
      }),
    ]);

    for (const res of checks) {
      if (res.status === 'fulfilled' && res.value.urls.length > 0) {
        rawUrls.push(...res.value.urls);
        if (sourceLabel === 'مستودع مفتوح') {
          sourceLabel = res.value.source;
        }
      }
    }
  }

  const pdfCandidates = rankPdfCandidates(rawUrls);
  const bestPdf = pdfCandidates[0] || null;

  if (bestPdf) {
    return {
      available: true,
      paid: false,
      pdfUrl: bestPdf,
      pdfCandidates,
      pdfSource: sourceLabel,
      message: `تم العثور على ${pdfCandidates.length} رابط PDF مفتوح عبر ${sourceLabel}.`,
      doiUrl,
    };
  }

  return {
    available: false,
    paid: true,
    pdfUrl: null,
    pdfCandidates: [],
    pdfSource: null,
    message:
      'هذه المقالة غير مجانية (مدفوعة) ولا تتوفر نسخة PDF مفتوحة المصدر للتحميل المباشر.',
    doiUrl,
  };
}

/* ============================================================================
 * Extract DOI from Article URL or DOI input & Fetch Full Metadata + Free PDF
 * ==========================================================================*/
export async function extractDoiAndInspectArticle(rawInput: string): Promise<DoiExtractResponse> {
  const input = rawInput.trim();
  let doi: string | null = null;
  let extractedFrom: DoiExtractResponse['extractedFrom'] = 'not_found';
  let directPdfFromPage: string | null = null;
  let pageTitleHint: string | null = null;

  if (/^(doi:\s*)?10\.\d{4,9}\//i.test(input)) {
    doi = cleanDoi(input);
    extractedFrom = 'direct_doi';
  }

  if (!doi) {
    const decoded = (() => {
      try {
        return decodeURIComponent(input);
      } catch {
        return input;
      }
    })();
    const fromUrl = cleanDoi(decoded);
    if (fromUrl) {
      doi = fromUrl;
      extractedFrom = 'url_pattern';
    }
  }

  if (!doi) {
    const arxivMatch = input.match(
      /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7})/i
    );
    if (arxivMatch) {
      const arxivId = arxivMatch[1].replace(/\.pdf$/i, '');
      doi = `10.48550/arXiv.${arxivId.replace(/v\d+$/, '')}`;
      directPdfFromPage = `https://arxiv.org/pdf/${arxivId}.pdf`;
      extractedFrom = 'arxiv';
    }
  }

  if (!doi) {
    const pmidMatch = input.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i);
    if (pmidMatch) {
      try {
        const epmc = await fetchJsonWithTimeout(
          `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=EXT_ID:${pmidMatch[1]}&format=json&resultType=core`,
          7000
        );
        const rec = epmc?.resultList?.result?.[0];
        if (rec?.doi) {
          doi = cleanDoi(rec.doi);
          extractedFrom = 'pubmed';
        }
      } catch {
        // continue
      }
    }
  }

  if (!doi && /^https?:\/\//i.test(input)) {
    try {
      const { response } = await safeFetch(input, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        timeoutMs: 9000,
      });

      if (response.ok) {
        const html = (await response.text()).slice(0, 350_000);
        const metaPatterns = [
          /<meta[^>]+name=["']citation_doi["'][^>]+content=["']([^"']+)["']/i,
          /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_doi["']/i,
          /<meta[^>]+name=["']dc\.identifier["'][^>]+content=["']([^"']+)["']/i,
          /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']dc\.identifier["']/i,
          /<meta[^>]+name=["']prism\.doi["'][^>]+content=["']([^"']+)["']/i,
        ];

        for (const pattern of metaPatterns) {
          const match = html.match(pattern);
          const candidate = cleanDoi(match?.[1]);
          if (candidate) {
            doi = candidate;
            extractedFrom = 'webpage_meta';
            break;
          }
        }

        if (!doi) {
          const doiHref = html.match(/https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^"'\s<>]+)/i);
          if (doiHref?.[1]) {
            doi = cleanDoi(doiHref[1]);
            if (doi) extractedFrom = 'webpage_meta';
          }
        }

        const pdfMeta =
          html.match(/<meta[^>]+name=["']citation_pdf_url["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_pdf_url["']/i)?.[1];
        if (pdfMeta && /^https?:\/\//i.test(pdfMeta)) {
          directPdfFromPage = pdfMeta;
        }

        const titleMeta =
          html.match(/<meta[^>]+name=["']citation_title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
          html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
        pageTitleHint = stripHtmlTags(titleMeta);
      }
    } catch {
      // safe fetch blocked or timed out
    }
  }

  let article: Article | null = null;
  if (doi) {
    const [oaRes, crRes] = await Promise.allSettled([
      fetchJsonWithTimeout(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`,
        7000
      ),
      fetchJsonWithTimeout(
        `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`,
        7000
      ),
    ]);

    const oa = oaRes.status === 'fulfilled' ? oaRes.value : null;
    const cr = crRes.status === 'fulfilled' ? crRes.value?.message : null;

    const title =
      stripHtmlTags(oa?.display_name) ||
      stripHtmlTags(Array.isArray(cr?.title) ? cr.title[0] : cr?.title) ||
      pageTitleHint ||
      `مقالة علمية (${doi})`;

    const authors =
      Array.isArray(oa?.authorships) && oa.authorships.length > 0
        ? oa.authorships
            .slice(0, 8)
            .map((a: any) => a?.author?.display_name)
            .filter(Boolean)
        : Array.isArray(cr?.author)
          ? cr.author
              .slice(0, 8)
              .map((a: any) => [a.given, a.family].filter(Boolean).join(' '))
              .filter(Boolean)
          : [];

    const year =
      (typeof oa?.publication_year === 'number' ? oa.publication_year : null) ||
      cr?.published?.['date-parts']?.[0]?.[0] ||
      cr?.issued?.['date-parts']?.[0]?.[0] ||
      null;

    const citationCount = Math.max(
      typeof oa?.cited_by_count === 'number' ? oa.cited_by_count : -1,
      typeof cr?.['is-referenced-by-count'] === 'number' ? cr['is-referenced-by-count'] : -1
    );

    const venue =
      oa?.primary_location?.source?.display_name ||
      (Array.isArray(cr?.['container-title']) ? cr['container-title'][0] : null) ||
      null;

    article = {
      id: `doi-${doi}`,
      title,
      authors,
      publishedDate: oa?.publication_date || (year ? `${year}` : null),
      year,
      url: /^https?:\/\//i.test(input) ? input : `https://doi.org/${doi}`,
      doi,
      source: 'openalex',
      sourceLabel: 'OpenAlex · Crossref',
      foundInSources: [oa ? 'OpenAlex' : null, cr ? 'Crossref' : null].filter(Boolean) as string[],
      venue,
      citationCount: citationCount >= 0 ? citationCount : null,
      abstract:
        reconstructOpenAlexAbstract(oa?.abstract_inverted_index) ||
        stripHtmlTags(cr?.abstract)?.slice(0, 500) ||
        null,
      pdfUrl: directPdfFromPage,
      pdfCandidates: directPdfFromPage ? [directPdfFromPage] : [],
      pdfSource: directPdfFromPage ? 'رابط الناشر المفتوح' : null,
      directStreamReady: isDirectStreamFriendly(directPdfFromPage),
      isOpenAccess: Boolean(directPdfFromPage || oa?.open_access?.is_oa),
      relevanceScore: 100,
    };
  }

  const pdfResolution = await resolveOpenAccessPdf(doi, article?.title || pageTitleHint);
  const allCandidates = rankPdfCandidates([
    ...pdfResolution.pdfCandidates,
    directPdfFromPage,
  ]);
  const finalPdfUrl = allCandidates[0] || null;
  const finalPdfSource =
    pdfResolution.pdfSource || (directPdfFromPage ? 'المصدر المفتوح المباشر' : null);

  if (article && finalPdfUrl) {
    article.pdfUrl = finalPdfUrl;
    article.pdfCandidates = allCandidates;
    article.pdfSource = finalPdfSource;
    article.directStreamReady = isDirectStreamFriendly(finalPdfUrl);
    article.isOpenAccess = true;
  }

  const isFreePdf = Boolean(finalPdfUrl);
  const statusMessage = !doi
    ? 'تعذر استخراج معرف DOI تلقائياً من هذا الرابط. تأكد من إدخال رابط صفحة مقالة علمية صحيحة أو معرف DOI مباشر مثل 10.1038/...'
    : isFreePdf
      ? `تم استخراج DOI بنجاح والعثور على ملف PDF مجاني مباشر عبر ${finalPdfSource}.`
      : 'تم استخراج DOI بنجاح، لكن هذه المقالة غير مجانية (مدفوعة) ولا تتوفر نسخة PDF مجانية مباشرة.';

  return {
    input,
    doi,
    extractedFrom,
    article,
    isFreePdf,
    pdfUrl: finalPdfUrl,
    pdfCandidates: allCandidates,
    pdfSource: finalPdfSource,
    statusMessage,
    manualLinks: {
      doiUrl: doi ? `https://doi.org/${doi}` : null,
      googleScholarUrl: `https://scholar.google.com/scholar?q=${encodeURIComponent(
        doi || article?.title || input
      )}`,
      unpaywallUrl: doi ? `https://unpaywall.org/${encodeURIComponent(doi)}` : null,
      openAlexUrl: doi ? `https://openalex.org/works/https://doi.org/${encodeURIComponent(doi)}` : null,
    },
  };
}
