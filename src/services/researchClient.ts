import {
  ACADEMIC_SOURCES,
  Article,
  DoiExtractResponse,
  SearchResponse,
  SearchSourceId,
  SourceStat,
} from '../types/research';

const POLITE_EMAIL = 'academic-search@madar-al-bahth.org';
const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i;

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
];

const TIER3_BOT_WALLED_HOSTS = [
  'sciencedirect.com',
  'onlinelibrary.wiley.com',
  'tandfonline.com',
  'ieeexplore.ieee.org',
  'link.springer.com',
  'nature.com',
  'mdpi.com',
  'europepmc.org',
  'pmc.ncbi.nlm.nih.gov',
  'researchgate.net',
  'academia.edu',
  'jstor.org',
];

function scorePdfUrl(url: string): number {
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

function rankPdfCandidates(rawUrls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of rawUrls) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!/^https?:\/\//i.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }
  valid.sort((a, b) => scorePdfUrl(b) - scorePdfUrl(a));
  return valid;
}

function cleanDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]}>'"\s]+$/g, '')
    .trim();
  const match = cleaned.match(DOI_REGEX);
  return match ? match[1] : null;
}

function stripHtmlTags(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || null;
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function reconstructAbstract(inv: Record<string, number[]> | null | undefined): string | null {
  if (!inv || typeof inv !== 'object') return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inv)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (pos < 200) words[pos] = word;
    }
  }
  const joined = words.filter(Boolean).join(' ').trim();
  return joined ? joined.slice(0, 500) : null;
}

function computeRelevance(query: string, title: string, abstract: string | null): number {
  const nq = normalizeTitle(query);
  const nt = normalizeTitle(title);
  if (!nt) return 0;
  if (nt === nq) return 100;
  if (nt.includes(nq)) return 94;
  const tokens = nq.split(' ').filter((w) => w.length > 2);
  if (tokens.length === 0) return 60;
  const abs = abstract ? normalizeTitle(abstract) : '';
  let hits = 0;
  for (const t of tokens) {
    if (nt.includes(t)) hits += 1;
    else if (abs.includes(t)) hits += 0.4;
  }
  return Math.min(95, Math.max(20, Math.round((hits / tokens.length) * 82 + 13)));
}

async function fetchJson(url: string, timeoutMs = 9000): Promise<any> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (idx < tasks.length) {
      const cur = idx++;
      results[cur] = await tasks[cur]();
    }
  });
  await Promise.all(workers);
  return results;
}

function mapOpenAlex(items: any[], sourceId: SearchSourceId, sourceLabel: string): Article[] {
  return items
    .map((item: any): Article | null => {
      const title = stripHtmlTags(item.display_name || item.title);
      if (!title) return null;
      const doi = cleanDoi(item.doi);
      const rawPdfs: Array<string | null | undefined> = [];
      if (Array.isArray(item.locations)) {
        for (const loc of item.locations) {
          if (loc?.pdf_url) rawPdfs.push(loc.pdf_url);
        }
      }
      if (item.best_oa_location?.pdf_url) rawPdfs.push(item.best_oa_location.pdf_url);
      if (item.primary_location?.pdf_url) rawPdfs.push(item.primary_location.pdf_url);
      if (doi && /^10\.48550\/arXiv\./i.test(doi)) {
        rawPdfs.push(`https://arxiv.org/pdf/${doi.replace(/^10\.48550\/arXiv\./i, '')}.pdf`);
      }
      if (doi && /^10\.1371\/journal\./i.test(doi)) {
        rawPdfs.push(
          `https://journals.plos.org/plosone/article/file?id=${encodeURIComponent(doi)}&type=printable`
        );
      }

      const pdfCandidates = rankPdfCandidates(rawPdfs);
      const bestPdf = pdfCandidates[0] || null;
      if (!bestPdf) return null;

      const year = typeof item.publication_year === 'number' ? item.publication_year : null;
      const authors = Array.isArray(item.authorships)
        ? item.authorships
            .slice(0, 6)
            .map((a: any) => a?.author?.display_name)
            .filter(Boolean)
        : [];

      return {
        id: `${sourceId}-${item.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: item.publication_date || (year ? `${year}` : null),
        year,
        url:
          item.primary_location?.landing_page_url ||
          (doi ? `https://doi.org/${doi}` : item.id) ||
          'https://openalex.org',
        doi,
        source: sourceId,
        sourceLabel,
        foundInSources: [sourceLabel],
        venue: item.primary_location?.source?.display_name || null,
        citationCount: typeof item.cited_by_count === 'number' ? item.cited_by_count : null,
        abstract: reconstructAbstract(item.abstract_inverted_index),
        pdfUrl: bestPdf,
        pdfCandidates,
        pdfSource: `${sourceLabel} OA`,
        directStreamReady: scorePdfUrl(bestPdf) >= 60,
        isOpenAccess: true,
        relevanceScore: 0,
      };
    })
    .filter((a: Article | null): a is Article => a !== null);
}

/**
 * Direct browser-side CORS fallback search (used automatically on static hosting like GitHub Pages).
 */
async function browserFallbackSearch(options: {
  query: string;
  yearFrom: number | null;
  yearTo: number | null;
  sources: SearchSourceId[];
  sort: 'relevance' | 'citations' | 'newest' | 'oldest';
}): Promise<SearchResponse> {
  const startTime = Date.now();
  const yFrom = options.yearFrom;
  const yTo = options.yearTo;
  const q = options.query.trim();
  const selectedSources =
    options.sources.length > 0 ? options.sources : ACADEMIC_SOURCES.map((s) => s.id);

  const openAlexQuery = async (
    id: SearchSourceId,
    label: string,
    extraFilters: string[],
    perPage = 25,
    sortParam?: string
  ): Promise<Article[]> => {
    const filters = ['open_access.is_oa:true', ...extraFilters];
    if (yFrom) filters.push(`from_publication_date:${yFrom}-01-01`);
    if (yTo) filters.push(`to_publication_date:${yTo}-12-31`);
    const params = new URLSearchParams({
      search: q,
      'per-page': String(perPage),
      filter: filters.join(','),
      mailto: POLITE_EMAIL,
    });
    if (sortParam) params.set('sort', sortParam);
    const data = await fetchJson(`https://api.openalex.org/works?${params.toString()}`);
    return mapOpenAlex(Array.isArray(data?.results) ? data.results : [], id, label);
  };

  const halQuery = async (): Promise<Article[]> => {
    const params = new URLSearchParams({
      q,
      rows: '25',
      wt: 'json',
      fl: 'docid,title_s,authFullName_s,producedDateY_i,producedDate_s,doiId_s,uri_s,fileMain_s,journalTitle_s,abstract_s',
      fq:
        yFrom || yTo
          ? `submitType_s:file AND producedDateY_i:[${yFrom || 1900} TO ${yTo || 2030}]`
          : 'submitType_s:file',
    });
    const data = await fetchJson(`https://api.archives-ouvertes.fr/search/?${params.toString()}`);
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    return docs
      .map((doc: any): Article | null => {
        const title = stripHtmlTags(Array.isArray(doc.title_s) ? doc.title_s[0] : doc.title_s);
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
  };

  const ericQuery = async (): Promise<Article[]> => {
    let searchExpr = `(${q}) AND id:ED*`;
    if (yFrom || yTo) {
      searchExpr += ` AND publicationdateyear:[${yFrom || 1966} TO ${yTo || 2026}]`;
    }
    const params = new URLSearchParams({ search: searchExpr, format: 'json', rows: '25' });
    const data = await fetchJson(`https://api.ies.ed.gov/eric/?${params.toString()}`);
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    return docs
      .map((doc: any): Article | null => {
        const id = typeof doc.id === 'string' ? doc.id.trim() : null;
        const title = stripHtmlTags(doc.title);
        if (!id || !title || !id.startsWith('ED')) return null;
        const year = doc.publicationdateyear ? Number(doc.publicationdateyear) : null;
        const pdfUrl = `https://files.eric.ed.gov/fulltext/${id}.pdf`;
        return {
          id: `eric-${id}`,
          title,
          authors: Array.isArray(doc.author) ? doc.author.slice(0, 6) : [],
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
  };

  const sourceMap: Record<SearchSourceId, () => Promise<Article[]>> = {
    hal: halQuery,
    eric: ericQuery,
    arxiv: () =>
      openAlexQuery('arxiv', 'arXiv', ['locations.source.id:S4306400194'], 25),
    google_scholar: () =>
      openAlexQuery('google_scholar', 'Google Scholar', ['open_access.any_repository_has_fulltext:true'], 28),
    sciencedirect: () =>
      openAlexQuery('sciencedirect', 'ScienceDirect', [
        'primary_location.source.host_organization:P4310320990',
        'open_access.any_repository_has_fulltext:true',
      ]),
    ieee_xplore: () =>
      openAlexQuery('ieee_xplore', 'IEEE Xplore', [
        'primary_location.source.host_organization:P4310319808',
        'open_access.any_repository_has_fulltext:true',
      ]),
    pubmed: () =>
      openAlexQuery('pubmed', 'PubMed', [
        'has_pmid:true',
        'open_access.any_repository_has_fulltext:true',
      ]),
    europe_pmc: () =>
      openAlexQuery('europe_pmc', 'Europe PMC', [
        'has_pmid:true',
        'open_access.oa_status:gold|green',
      ]),
    researchgate: () =>
      openAlexQuery('researchgate', 'ResearchGate', [
        'open_access.oa_status:green',
        'open_access.any_repository_has_fulltext:true',
      ]),
    jstor: () =>
      openAlexQuery('jstor', 'JSTOR', [
        'primary_topic.domain.id:2|4',
        'open_access.any_repository_has_fulltext:true',
      ]),
    springerlink: () =>
      openAlexQuery('springerlink', 'SpringerLink', [
        'primary_location.source.host_organization:P4310319965',
        'open_access.any_repository_has_fulltext:true',
      ]),
    scopus: () =>
      openAlexQuery('scopus', 'Scopus', [
        'primary_location.source.is_core:true',
        'open_access.any_repository_has_fulltext:true',
      ]),
    web_of_science: () =>
      openAlexQuery(
        'web_of_science',
        'Web of Science',
        ['primary_location.source.is_core:true', 'open_access.any_repository_has_fulltext:true'],
        25,
        'cited_by_count:desc'
      ),
    wiley: () =>
      openAlexQuery('wiley', 'Wiley Online Library', [
        'primary_location.source.host_organization:P4310320595',
        'open_access.any_repository_has_fulltext:true',
      ]),
    taylor_francis: () =>
      openAlexQuery('taylor_francis', 'Taylor & Francis Online', [
        'primary_location.source.host_organization:P4310320547',
        'open_access.any_repository_has_fulltext:true',
      ]),
    proquest: () =>
      openAlexQuery('proquest', 'ProQuest', [
        'type:dissertation',
        'open_access.any_repository_has_fulltext:true',
      ]),
    semantic_scholar: () =>
      openAlexQuery('semantic_scholar', 'Semantic Scholar', [
        'open_access.any_repository_has_fulltext:true',
        'type:article|preprint',
      ]),
    doaj: () =>
      openAlexQuery('doaj', 'DOAJ', [
        'indexed_in:doaj',
        'open_access.any_repository_has_fulltext:true',
      ]),
    academia: () =>
      openAlexQuery('academia', 'Academia.edu', ['open_access.oa_status:green']),
    ssrn: () => openAlexQuery('ssrn', 'SSRN', ['locations.source.id:S4210172589']),
    zenodo: () => openAlexQuery('zenodo', 'Zenodo', ['locations.source.id:S4306400562']),
    openalex: () =>
      openAlexQuery('openalex', 'OpenAlex', ['open_access.any_repository_has_fulltext:true'], 30),
  };

  const sourceStats: SourceStat[] = [];
  const batches = await runWithConcurrency(
    selectedSources.map((srcId) => async () => {
      const t0 = Date.now();
      const meta = ACADEMIC_SOURCES.find((s) => s.id === srcId);
      try {
        const items = await sourceMap[srcId]();
        sourceStats.push({
          source: srcId,
          label: meta?.name || srcId,
          count: items.length,
          status: 'ok',
          durationMs: Date.now() - t0,
        });
        return items;
      } catch {
        sourceStats.push({
          source: srcId,
          label: meta?.name || srcId,
          count: 0,
          status: 'error',
          durationMs: Date.now() - t0,
        });
        return [] as Article[];
      }
    }),
    5
  );

  const mergedMap = new Map<string, Article>();
  for (const batch of batches) {
    for (const art of batch) {
      if (!art.pdfUrl) continue;
      if (yFrom && art.year && art.year < yFrom) continue;
      if (yTo && art.year && art.year > yTo) continue;

      const key = art.doi
        ? `doi:${art.doi.toLowerCase()}`
        : `title:${normalizeTitle(art.title).slice(0, 90)}`;
      const existing = mergedMap.get(key);
      if (!existing) {
        mergedMap.set(key, {
          ...art,
          relevanceScore: computeRelevance(q, art.title, art.abstract),
        });
      } else {
        if (!existing.foundInSources.includes(art.sourceLabel)) {
          existing.foundInSources.push(art.sourceLabel);
        }
        const combined = rankPdfCandidates([
          ...existing.pdfCandidates,
          ...art.pdfCandidates,
        ]);
        existing.pdfCandidates = combined;
        if (combined[0]) {
          existing.pdfUrl = combined[0];
          existing.directStreamReady = scorePdfUrl(combined[0]) >= 60;
        }
        if (
          art.citationCount !== null &&
          (existing.citationCount === null || art.citationCount > existing.citationCount)
        ) {
          existing.citationCount = art.citationCount;
        }
      }
    }
  }

  const articles = Array.from(mergedMap.values());
  articles.sort((a, b) => {
    if (options.sort === 'citations') return (b.citationCount ?? -1) - (a.citationCount ?? -1);
    if (options.sort === 'newest') return (b.year ?? 0) - (a.year ?? 0);
    if (options.sort === 'oldest') return (a.year ?? 9999) - (b.year ?? 9999);
    return (
      b.relevanceScore +
      (b.directStreamReady ? 14 : 0) -
      (a.relevanceScore + (a.directStreamReady ? 14 : 0))
    );
  });

  return {
    query: q,
    effectiveQuery: q,
    yearFrom: yFrom,
    yearTo: yTo,
    freeOnly: true,
    totalResults: articles.length,
    openAccessCount: articles.length,
    directStreamCount: articles.filter((a) => a.directStreamReady).length,
    paidOrUnknownCount: 0,
    totalCitations: articles.reduce((sum, a) => sum + (a.citationCount ?? 0), 0),
    durationMs: Date.now() - startTime,
    sourceStats,
    articles,
  };
}

/**
 * Unified search client: uses Express backend when present, falls back to direct CORS APIs on GitHub Pages.
 */
export async function searchArticlesClient(options: {
  query: string;
  yearFrom: number | null;
  yearTo: number | null;
  sources: SearchSourceId[];
  sort: 'relevance' | 'citations' | 'newest' | 'oldest';
}): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q: options.query,
    sources: options.sources.join(','),
    sort: options.sort,
  });
  if (options.yearFrom) params.set('yearFrom', String(options.yearFrom));
  if (options.yearTo) params.set('yearTo', String(options.yearTo));

  try {
    const res = await fetch(`./api/search?${params.toString()}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && ct.includes('application/json')) {
      return (await res.json()) as SearchResponse;
    }
    // If backend returned a genuine 400 validation error JSON, surface it
    if (res.status === 400 && ct.includes('application/json')) {
      const errData = await res.json();
      throw new Error(errData?.error || 'خطأ في بيانات البحث.');
    }
  } catch (err: any) {
    if (err instanceof Error && /بيانات البحث|حرفان|سنة البداية/.test(err.message)) {
      throw err;
    }
    // Static hosting (GitHub Pages): fall through to direct browser CORS engine
  }

  return browserFallbackSearch(options);
}

/**
 * Unified DOI extraction client: uses Express backend when present, falls back to CORS OpenAlex + Unpaywall on GitHub Pages.
 */
export async function extractDoiClient(rawInput: string): Promise<DoiExtractResponse> {
  const input = rawInput.trim();
  try {
    const res = await fetch('./api/extract-doi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && ct.includes('application/json')) {
      return (await res.json()) as DoiExtractResponse;
    }
    if (res.status === 400 && ct.includes('application/json')) {
      const errData = await res.json();
      throw new Error(errData?.error || 'الرابط غير صالح.');
    }
  } catch (err: any) {
    if (err instanceof Error && /صالح|طويل/.test(err.message)) {
      throw err;
    }
  }

  // Browser static fallback for GitHub Pages
  let doi = cleanDoi(input);
  let directPdf: string | null = null;
  let extractedFrom: DoiExtractResponse['extractedFrom'] = doi ? 'url_pattern' : 'not_found';

  if (!doi) {
    const arxivMatch = input.match(
      /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7})/i
    );
    if (arxivMatch) {
      const arxivId = arxivMatch[1].replace(/\.pdf$/i, '');
      doi = `10.48550/arXiv.${arxivId.replace(/v\d+$/, '')}`;
      directPdf = `https://arxiv.org/pdf/${arxivId}.pdf`;
      extractedFrom = 'arxiv';
    }
  }

  let article: Article | null = null;
  const candidatePdfs: Array<string | null> = [directPdf];

  if (doi) {
    const [oaRes, upRes] = await Promise.allSettled([
      fetchJson(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`
      ),
      fetchJson(
        `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(POLITE_EMAIL)}`
      ),
    ]);

    const oa = oaRes.status === 'fulfilled' ? oaRes.value : null;
    const up = upRes.status === 'fulfilled' ? upRes.value : null;

    if (up?.best_oa_location?.url_for_pdf) candidatePdfs.push(up.best_oa_location.url_for_pdf);
    if (Array.isArray(up?.oa_locations)) {
      for (const loc of up.oa_locations) {
        if (loc?.url_for_pdf) candidatePdfs.push(loc.url_for_pdf);
      }
    }
    if (Array.isArray(oa?.locations)) {
      for (const loc of oa.locations) {
        if (loc?.pdf_url) candidatePdfs.push(loc.pdf_url);
      }
    }
    if (oa?.best_oa_location?.pdf_url) candidatePdfs.push(oa.best_oa_location.pdf_url);

    const ranked = rankPdfCandidates(candidatePdfs);
    article = {
      id: `doi-${doi}`,
      title: stripHtmlTags(oa?.display_name) || `مقالة علمية (${doi})`,
      authors: Array.isArray(oa?.authorships)
        ? oa.authorships
            .slice(0, 6)
            .map((a: any) => a?.author?.display_name)
            .filter(Boolean)
        : [],
      publishedDate: oa?.publication_date || (oa?.publication_year ? `${oa.publication_year}` : null),
      year: typeof oa?.publication_year === 'number' ? oa.publication_year : null,
      url: /^https?:\/\//i.test(input) ? input : `https://doi.org/${doi}`,
      doi,
      source: 'openalex',
      sourceLabel: 'OpenAlex · Unpaywall',
      foundInSources: ['OpenAlex', 'Unpaywall'],
      venue: oa?.primary_location?.source?.display_name || null,
      citationCount: typeof oa?.cited_by_count === 'number' ? oa.cited_by_count : null,
      abstract: reconstructAbstract(oa?.abstract_inverted_index),
      pdfUrl: ranked[0] || null,
      pdfCandidates: ranked,
      pdfSource: ranked[0] ? 'Unpaywall / OpenAlex OA' : null,
      directStreamReady: ranked[0] ? scorePdfUrl(ranked[0]) >= 60 : false,
      isOpenAccess: Boolean(ranked[0]),
      relevanceScore: 100,
    };
  }

  const rankedAll = rankPdfCandidates(candidatePdfs);
  const finalPdf = rankedAll[0] || null;

  return {
    input,
    doi,
    extractedFrom,
    article,
    isFreePdf: Boolean(finalPdf),
    pdfUrl: finalPdf,
    pdfCandidates: rankedAll,
    pdfSource: finalPdf ? 'Unpaywall / OpenAlex OA' : null,
    statusMessage: !doi
      ? 'تعذر استخراج DOI من هذا الرابط تلقائياً. يرجى إدخال رابط يحتوي على DOI أو لصق معرف DOI مباشرة (مثل 10.1016/...).'
      : finalPdf
        ? 'تم استخراج DOI والعثور على نسخة PDF مفتوحة المصدر جاهزة للتحميل المباشر.'
        : 'تم استخراج DOI بنجاح، لكن هذه المقالة غير مجانية (مدفوعة) ولا تتوفر لها نسخة PDF مفتوحة.',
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
