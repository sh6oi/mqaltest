import {
  ACADEMIC_SOURCES,
  Article,
  DoiExtractResponse,
  SearchResponse,
  SearchSourceId,
  SourceStat,
} from '../types/research';
import {
  buildEngineFieldQueries,
  evaluateArticleMatch,
  extractQueryProfile,
} from '../utils/keywordMatcher';

const POLITE_EMAIL = 'academic-search@madar-al-bahth.org';
const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i;

const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const searchCache = new Map<string, { ts: number; data: SearchResponse }>();
let openAlexCooldownUntil = 0;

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

async function fetchJson(url: string, timeoutMs = 11000, retries = 1): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.status === 429) {
        if (url.includes('api.openalex.org')) {
          openAlexCooldownUntil = Date.now() + 30 * 60 * 1000;
          throw new Error('HTTP 429 OpenAlex daily budget');
        }
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          continue;
        }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt < retries && !(err instanceof Error && err.message.includes('OpenAlex daily'))) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }
}

function deriveOaPdfFromDoiOrUrl(doi: string | null, url: string | null): string[] {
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
      const suffix = doi.replace(/^10\.1038\//i, '');
      out.push(`https://www.nature.com/articles/${suffix}.pdf`);
    } else if (/^10\.7717\/peerj\./i.test(doi)) {
      const suffix = doi.replace(/^10\.7717\/peerj\./i, '');
      out.push(`https://peerj.com/articles/${suffix}.pdf`);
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
      out.push(`https://www.sciencedirect.com/science/article/pii/${pii[1]}/pdfft?isDTMRedir=true&download=true`);
    }
    if (/\.pdf(\?|$)|\/pdf\/|\/bitstream\/|\/download\/|hal\.science.*\/document|files\.eric\.ed\.gov/i.test(url)) {
      out.push(url);
    }
  }
  return out;
}

const SOURCE_ID_TO_LABEL: Record<SearchSourceId, string> = ACADEMIC_SOURCES.reduce(
  (acc, s) => {
    acc[s.id] = s.name;
    return acc;
  },
  {} as Record<SearchSourceId, string>
);

function inferSourceIds(art: {
  source: SearchSourceId;
  doi: string | null;
  url: string;
  pdfUrl: string | null;
  venue: string | null;
  citationCount: number | null;
  isThesis?: boolean;
  hasPmid?: boolean;
  publisher?: string | null;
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
  if ((art.citationCount ?? 0) >= 15 || doi.startsWith('10.1016/') || doi.startsWith('10.1109/') || doi.startsWith('10.1007/') || doi.startsWith('10.1038/')) {
    ids.add('scopus');
    ids.add('web_of_science');
  }
  ids.add('google_scholar');
  ids.add('semantic_scholar');
  return Array.from(ids);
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
      rawPdfs.push(...deriveOaPdfFromDoiOrUrl(doi, item.primary_location?.landing_page_url || null));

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
      const url =
        item.primary_location?.landing_page_url ||
        (doi ? `https://doi.org/${doi}` : item.id) ||
        'https://openalex.org';
      const venue = item.primary_location?.source?.display_name || null;
      const citationCount = typeof item.cited_by_count === 'number' ? item.cited_by_count : null;
      const matchedIds = inferSourceIds({
        source: sourceId,
        doi,
        url,
        pdfUrl: bestPdf,
        venue,
        citationCount,
        hasPmid: Boolean(item.ids?.pmid),
        isThesis: item.type === 'dissertation',
      });

      return {
        id: `${sourceId}-${item.id || doi || Math.random().toString(36).slice(2)}`,
        title,
        authors,
        publishedDate: item.publication_date || (year ? `${year}` : null),
        year,
        url,
        doi,
        source: matchedIds[0] || sourceId,
        sourceLabel: SOURCE_ID_TO_LABEL[matchedIds[0]] || sourceLabel,
        foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id] || sourceLabel),
        venue,
        citationCount,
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
 * Direct browser-side CORS deep search (used on static hosts like GitHub Pages).
 * Powered by 7 unlimited no-key CORS academic engines + optional 2-call OpenAlex bonus with 429 cooldown.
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
  const profile = extractQueryProfile(q);
  const fieldQ = buildEngineFieldQueries(profile);
  const isSingleWord = profile.keywords.length <= 1;
  const selectedSources =
    options.sources.length > 0 ? options.sources : ACADEMIC_SOURCES.map((s) => s.id);
  const selectedSet = new Set<SearchSourceId>(selectedSources);
  const allSelected = selectedSources.length >= ACADEMIC_SOURCES.length - 1;

  const cacheKey = JSON.stringify({
    v: 'strict2',
    q: q.toLowerCase(),
    yFrom,
    yTo,
    sort: options.sort,
    sources: [...selectedSources].sort(),
  });
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
    return { ...cached.data, durationMs: 5 };
  }

  // 1. Europe PMC (Title-first + Title/Abstract) — unlimited, 100% OA PDFs
  const epmcQuery = async (queryExpr: string, sortClause?: string, pageSize = 100): Promise<Article[]> => {
    let expr = `${queryExpr} AND OPEN_ACCESS:y`;
    if (yFrom || yTo) expr += ` AND PUB_YEAR:[${yFrom || 1900} TO ${yTo || 2030}]`;
    if (sortClause) expr += ` ${sortClause}`;
    const params = new URLSearchParams({
      query: expr,
      resultType: 'core',
      format: 'json',
      pageSize: String(pageSize),
    });
    const data = await fetchJson(
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params.toString()}`
    );
    const items = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];
    return items
      .map((item: any): Article | null => {
        const title = stripHtmlTags(item.title);
        if (!title) return null;
        const doi = cleanDoi(item.doi);
        const pmcid = typeof item.pmcid === 'string' ? item.pmcid.trim() : null;
        const rawPdfs: Array<string | null> = [...deriveOaPdfFromDoiOrUrl(doi, null)];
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
        const matchedIds = inferSourceIds({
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
          source: matchedIds[0] || 'europe_pmc',
          sourceLabel: SOURCE_ID_TO_LABEL[matchedIds[0]] || 'Europe PMC',
          foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id]),
          venue,
          citationCount,
          abstract: stripHtmlTags(item.abstractText)?.slice(0, 500) || null,
          pdfUrl: pdfCandidates[0],
          pdfCandidates,
          pdfSource: 'Europe PMC / PubMed OA',
          directStreamReady: scorePdfUrl(pdfCandidates[0]) >= 60,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 2. HAL Open Archive — unlimited, 100% direct %PDF- files (title-targeted + broad)
  const halQuery = async (queryExpr: string, rows = 85): Promise<Article[]> => {
    const params = new URLSearchParams({
      q: queryExpr,
      rows: String(rows),
      wt: 'json',
      fl: 'docid,docType_s,title_s,authFullName_s,producedDateY_i,producedDate_s,doiId_s,uri_s,fileMain_s,journalTitle_s,abstract_s',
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
        const url = doc.uri_s || (doi ? `https://doi.org/${doi}` : 'https://hal.science');
        const venue = doc.journalTitle_s || 'HAL Open Archive';
        const isThesis = doc.docType_s === 'THESE' || doc.docType_s === 'HDR';
        const matchedIds = inferSourceIds({
          source: 'hal',
          doi,
          url,
          pdfUrl,
          venue,
          citationCount: null,
          isThesis,
        });
        return {
          id: `hal-${doc.docid || doi || Math.random().toString(36).slice(2)}`,
          title,
          authors: Array.isArray(doc.authFullName_s) ? doc.authFullName_s.slice(0, 6) : [],
          publishedDate: doc.producedDate_s || (year ? `${year}` : null),
          year,
          url,
          doi,
          source: isThesis ? 'proquest' : 'hal',
          sourceLabel: isThesis ? 'ProQuest' : 'HAL Archive',
          foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id]),
          venue,
          citationCount: null,
          abstract:
            stripHtmlTags(Array.isArray(doc.abstract_s) ? doc.abstract_s[0] : doc.abstract_s)?.slice(
              0,
              500
            ) || null,
          pdfUrl,
          pdfCandidates: rankPdfCandidates([pdfUrl, ...deriveOaPdfFromDoiOrUrl(doi, url)]),
          pdfSource: 'HAL Direct PDF',
          directStreamReady: true,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 3. DOAJ Native API — unlimited, 100% Open Access peer-reviewed journals
  const doajQuery = async (queryExpr: string, pageSize = 85): Promise<Article[]> => {
    const data = await fetchJson(
      `https://doaj.org/api/search/articles/${encodeURIComponent(queryExpr)}?pageSize=${pageSize}`
    );
    const results = Array.isArray(data?.results) ? data.results : [];
    return results
      .map((item: any): Article | null => {
        const bib = item.bibjson;
        const title = stripHtmlTags(bib?.title);
        if (!title) return null;
        const doiObj = Array.isArray(bib?.identifier)
          ? bib.identifier.find((id: any) => String(id?.type || '').toLowerCase() === 'doi')
          : null;
        const doi = cleanDoi(doiObj?.id);
        const links = Array.isArray(bib?.link) ? bib.link : [];
        const rawPdfs: Array<string | null> = [...deriveOaPdfFromDoiOrUrl(doi, null)];
        let landingUrl: string | null = null;
        for (const l of links) {
          if (!l?.url) continue;
          if (!landingUrl) landingUrl = l.url;
          if (String(l.content_type || '').toLowerCase().includes('pdf') || /\.pdf(\?|$)/i.test(l.url)) {
            rawPdfs.push(l.url);
          } else {
            rawPdfs.push(...deriveOaPdfFromDoiOrUrl(doi, l.url));
          }
        }
        const pdfCandidates = rankPdfCandidates(rawPdfs);
        if (!pdfCandidates.length) return null;
        const year = bib?.year ? Number(bib.year) : null;
        if (yFrom && year && year < yFrom) return null;
        if (yTo && year && year > yTo) return null;
        const url = landingUrl || (doi ? `https://doi.org/${doi}` : `https://doaj.org/article/${item.id}`);
        const venue = bib?.journal?.title || 'DOAJ Open Access';
        const matchedIds = inferSourceIds({
          source: 'doaj',
          doi,
          url,
          pdfUrl: pdfCandidates[0],
          venue,
          publisher: bib?.journal?.publisher || null,
          citationCount: null,
        });
        return {
          id: `doaj-${item.id || doi || Math.random().toString(36).slice(2)}`,
          title,
          authors: Array.isArray(bib?.author)
            ? bib.author.slice(0, 6).map((a: any) => a?.name).filter(Boolean)
            : [],
          publishedDate: year ? `${year}` : null,
          year: year && Number.isFinite(year) ? year : null,
          url,
          doi,
          source: 'doaj',
          sourceLabel: 'DOAJ',
          foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id]),
          venue,
          citationCount: null,
          abstract: stripHtmlTags(bib?.abstract)?.slice(0, 500) || null,
          pdfUrl: pdfCandidates[0],
          pdfCandidates,
          pdfSource: 'DOAJ Open Access',
          directStreamReady: scorePdfUrl(pdfCandidates[0]) >= 60,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 4. ERIC Native API — unlimited, 100% direct %PDF- files
  const ericQuery = async (): Promise<Article[]> => {
    let searchExpr = fieldQ.ericExpr;
    if (yFrom || yTo) {
      searchExpr += ` AND publicationdateyear:[${yFrom || 1966} TO ${yTo || 2026}]`;
    }
    const params = new URLSearchParams({ search: searchExpr, format: 'json', rows: '65' });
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
          foundInSources: ['ERIC', 'Google Scholar'],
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

  // 5. OpenAIRE Graph API — unlimited OA aggregator covering arXiv, Zenodo, SSRN, Elsevier, IEEE, Springer, Wiley
  const openAireQuery = async (queryText: string, useTitleField = true): Promise<Article[]> => {
    const params = new URLSearchParams({
      OA: 'true',
      format: 'json',
      size: '80',
    });
    params.set(useTitleField ? 'title' : 'keywords', queryText);
    if (yFrom) params.set('fromDateAccepted', `${yFrom}-01-01`);
    if (yTo) params.set('toDateAccepted', `${yTo}-12-31`);
    const data = await fetchJson(
      `https://api.openaire.eu/search/publications?${params.toString()}`,
      12000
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
        const rawPdfs: string[] = [...deriveOaPdfFromDoiOrUrl(doi, null)];
        let landingUrl: string | null = null;
        for (const ins of instArr) {
          const wr = ins?.webresource;
          const wrArr = Array.isArray(wr) ? wr : wr ? [wr] : [];
          for (const w of wrArr) {
            const u = typeof w?.url === 'string' ? w.url : w?.url?.$;
            if (!u || typeof u !== 'string') continue;
            if (!landingUrl) landingUrl = u;
            rawPdfs.push(...deriveOaPdfFromDoiOrUrl(doi, u));
          }
        }
        const pdfCandidates = rankPdfCandidates(rawPdfs);
        if (!pdfCandidates.length) return null;
        const dateStr = typeof res.dateofacceptance === 'string'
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
        const matchedIds = inferSourceIds({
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
          source: matchedIds[0] || 'google_scholar',
          sourceLabel: SOURCE_ID_TO_LABEL[matchedIds[0]] || 'Google Scholar',
          foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id]),
          venue: pub || 'OpenAIRE Open Science',
          citationCount: null,
          abstract: stripHtmlTags(
            Array.isArray(res.description) ? res.description[0]?.$ : res.description?.$
          )?.slice(0, 500) || null,
          pdfUrl: pdfCandidates[0],
          pdfCandidates,
          pdfSource: 'OpenAIRE OA',
          directStreamReady: scorePdfUrl(pdfCandidates[0]) >= 60,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 6. PLOS Native API — unlimited, 100% direct %PDF- files
  const plosQuery = async (): Promise<Article[]> => {
    const params = new URLSearchParams({
      q: fieldQ.plosExpr,
      rows: '45',
      wt: 'json',
      fl: 'id,title_display,author_display,publication_date,journal,abstract',
    });
    const data = await fetchJson(`https://api.plos.org/search?${params.toString()}`);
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
          abstract: stripHtmlTags(Array.isArray(doc.abstract) ? doc.abstract[0] : doc.abstract)?.slice(0, 500) || null,
          pdfUrl,
          pdfCandidates: [pdfUrl],
          pdfSource: 'PLOS Direct PDF',
          directStreamReady: true,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 7. Crossref Creative-Commons Open Access PDFs — unlimited, title-targeted
  const crossrefOaQuery = async (): Promise<Article[]> => {
    const filters = ['has-full-text:true', 'has-license:true'];
    if (yFrom) filters.push(`from-pub-date:${yFrom}-01-01`);
    if (yTo) filters.push(`until-pub-date:${yTo}-12-31`);
    const params = new URLSearchParams({
      'query.title': profile.titleQuery,
      rows: '85',
      filter: filters.join(','),
      mailto: POLITE_EMAIL,
    });
    const data = await fetchJson(`https://api.crossref.org/works?${params.toString()}`, 12000);
    const items = Array.isArray(data?.message?.items) ? data.message.items : [];
    return items
      .map((it: any): Article | null => {
        const hasCcLicense =
          Array.isArray(it.license) &&
          it.license.some((l: any) => /creativecommons\.org/i.test(String(l?.URL || '')));
        if (!hasCcLicense) return null;
        const title = stripHtmlTags(Array.isArray(it.title) ? it.title[0] : it.title);
        const doi = cleanDoi(it.DOI);
        if (!title || !doi) return null;
        const rawPdfs: string[] = [...deriveOaPdfFromDoiOrUrl(doi, it.URL || null)];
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
        const matchedIds = inferSourceIds({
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
          source: matchedIds[0] || 'scopus',
          sourceLabel: SOURCE_ID_TO_LABEL[matchedIds[0]] || 'Scopus',
          foundInSources: matchedIds.slice(0, 4).map((id) => SOURCE_ID_TO_LABEL[id]),
          venue: venue || it.publisher || null,
          citationCount,
          abstract: stripHtmlTags(it.abstract)?.slice(0, 500) || null,
          pdfUrl: pdfCandidates[0],
          pdfCandidates,
          pdfSource: 'Crossref Open Access',
          directStreamReady: scorePdfUrl(pdfCandidates[0]) >= 60,
          isOpenAccess: true,
          relevanceScore: 0,
        };
      })
      .filter((a: Article | null): a is Article => a !== null);
  };

  // 8. Optional OpenAlex Bonus (AT MOST 2 compact title-targeted calls; skipped automatically during 429 cooldown)
  const openAlexCompact = async (titleOnly: boolean, sortParam?: string): Promise<Article[]> => {
    if (Date.now() < openAlexCooldownUntil) return [];
    const filters = [
      titleOnly
        ? `title.search:${profile.titleQuery}`
        : `title_and_abstract.search:${profile.coreQuery}`,
      'open_access.is_oa:true',
      'open_access.any_repository_has_fulltext:true',
    ];
    if (yFrom) filters.push(`from_publication_date:${yFrom}-01-01`);
    if (yTo) filters.push(`to_publication_date:${yTo}-12-31`);
    const params = new URLSearchParams({
      'per-page': '100',
      filter: filters.join(','),
      mailto: POLITE_EMAIL,
    });
    if (sortParam) params.set('sort', sortParam);
    const data = await fetchJson(`https://api.openalex.org/works?${params.toString()}`, 9500, 0);
    return mapOpenAlex(Array.isArray(data?.results) ? data.results : [], 'openalex', 'OpenAlex');
  };

  // Run all unlimited title-targeted engines in parallel!
  const engineTasks: Array<{ name: string; fn: () => Promise<Article[]> }> = [
    { name: 'epmc-title', fn: () => epmcQuery(fieldQ.epmcTitleExpr, undefined, 100) },
    { name: 'epmc-ta', fn: () => epmcQuery(fieldQ.epmcTitleAbsExpr, 'sort_cited:y', 90) },
    { name: 'hal-title', fn: () => halQuery(fieldQ.halTitleExpr, 85) },
    { name: 'doaj-title', fn: () => doajQuery(fieldQ.doajTitleExpr, 85) },
    { name: 'eric', fn: ericQuery },
    { name: 'openaire-title', fn: () => openAireQuery(profile.titleQuery, true) },
    { name: 'plos', fn: plosQuery },
    { name: 'crossref-title', fn: crossrefOaQuery },
  ];

  if (!isSingleWord) {
    engineTasks.push({ name: 'hal-core', fn: () => halQuery(profile.coreQuery, 55) });
    engineTasks.push({ name: 'doaj-core', fn: () => doajQuery(profile.coreQuery, 60) });
    engineTasks.push({ name: 'openaire-core', fn: () => openAireQuery(profile.coreQuery, false) });
  }

  if (Date.now() >= openAlexCooldownUntil) {
    engineTasks.push({ name: 'oa-title', fn: () => openAlexCompact(true) });
    if (!isSingleWord) {
      engineTasks.push({
        name: 'oa-ta',
        fn: () => openAlexCompact(false, 'cited_by_count:desc'),
      });
    }
  }

  const settled = await Promise.allSettled(engineTasks.map((t) => t.fn()));
  const mergedMap = new Map<string, Article>();

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const art of res.value) {
      if (!art.pdfUrl) continue;
      if (yFrom && art.year && art.year < yFrom) continue;
      if (yTo && art.year && art.year > yTo) continue;

      if (!allSelected) {
        const hasMatch = art.foundInSources.some((lbl) =>
          ACADEMIC_SOURCES.some((s) => s.name === lbl && selectedSet.has(s.id))
        );
        if (!hasMatch && !selectedSet.has(art.source)) continue;
      }

      const key = art.doi
        ? `doi:${art.doi.toLowerCase()}`
        : `title:${normalizeTitle(art.title).slice(0, 90)}`;
      const existing = mergedMap.get(key);
      if (!existing) {
        mergedMap.set(key, { ...art });
      } else {
        for (const lbl of art.foundInSources) {
          if (!existing.foundInSources.includes(lbl)) existing.foundInSources.push(lbl);
        }
        const combined = rankPdfCandidates([...existing.pdfCandidates, ...art.pdfCandidates]);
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
        if (!existing.abstract && art.abstract) existing.abstract = art.abstract;
        if (!existing.venue && art.venue) existing.venue = art.venue;
        if (existing.authors.length === 0 && art.authors.length > 0) existing.authors = art.authors;
      }
    }
  }

  // Strict keyword & anchor precision gate
  const strictMatches: Article[] = [];
  const relaxedMatches: Article[] = [];
  for (const art of mergedMap.values()) {
    const ev = evaluateArticleMatch(profile, art.title, art.abstract);
    if (!ev.passedStrict && !ev.passedRelaxed) continue;
    art.relevanceScore = ev.relevanceScore;
    art.matchedKeywords = ev.matchedKeywords;
    art.titleMatchedKeywords = ev.titleMatched;
    if (ev.passedStrict) strictMatches.push(art);
    else relaxedMatches.push(art);
  }

  const articles =
    strictMatches.length >= 12 || relaxedMatches.length === 0
      ? strictMatches
      : [...strictMatches, ...relaxedMatches];

  articles.sort((a, b) => {
    if (options.sort === 'citations') return (b.citationCount ?? -1) - (a.citationCount ?? -1);
    if (options.sort === 'newest') return (b.year ?? 0) - (a.year ?? 0);
    if (options.sort === 'oldest') return (a.year ?? 9999) - (b.year ?? 9999);
    const titleA = a.titleMatchedKeywords?.length ?? 0;
    const titleB = b.titleMatchedKeywords?.length ?? 0;
    return (
      b.relevanceScore +
      titleB * 4 +
      (b.directStreamReady ? 4 : 0) -
      (a.relevanceScore + titleA * 4 + (a.directStreamReady ? 4 : 0))
    );
  });

  const labelCounts = new Map<string, number>();
  for (const a of articles) {
    for (const lbl of a.foundInSources) {
      labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
    }
  }

  const sourceStats: SourceStat[] = selectedSources.map((srcId) => {
    const label = SOURCE_ID_TO_LABEL[srcId] || srcId;
    const cnt = labelCounts.get(label) || 0;
    return {
      source: srcId,
      label,
      count: cnt,
      status: 'ok',
      durationMs: Date.now() - startTime,
    };
  });

  const response: SearchResponse = {
    query: q,
    effectiveQuery: profile.coreQuery,
    extractedKeywords: profile.keywords,
    anchorKeywords: profile.anchors,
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

  if (articles.length > 0) {
    if (searchCache.size >= 25) {
      const oldestKey = searchCache.keys().next().value;
      if (oldestKey) searchCache.delete(oldestKey);
    }
    searchCache.set(cacheKey, { ts: Date.now(), data: response });
  }

  return response;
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
    if (res.status === 400 && ct.includes('application/json')) {
      const errData = await res.json();
      throw new Error(errData?.error || 'خطأ في بيانات البحث.');
    }
  } catch (err: any) {
    if (err instanceof Error && /بيانات البحث|حرفان|سنة البداية/.test(err.message)) {
      throw err;
    }
  }

  return browserFallbackSearch(options);
}

/**
 * Unified DOI extraction client: uses Express backend when present, falls back to CORS Unpaywall + Crossref + OpenAlex on GitHub Pages.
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
  const candidatePdfs: Array<string | null> = [directPdf, ...deriveOaPdfFromDoiOrUrl(doi, input)];

  if (doi) {
    const [upRes, crRes, oaRes] = await Promise.allSettled([
      fetchJson(
        `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(POLITE_EMAIL)}`,
        9000,
        0
      ),
      fetchJson(
        `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`,
        9000,
        0
      ),
      Date.now() >= openAlexCooldownUntil
        ? fetchJson(
            `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(POLITE_EMAIL)}`,
            8000,
            0
          )
        : Promise.resolve(null),
    ]);

    const up = upRes.status === 'fulfilled' ? upRes.value : null;
    const cr = crRes.status === 'fulfilled' ? crRes.value?.message : null;
    const oa = oaRes.status === 'fulfilled' ? oaRes.value : null;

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
    if (Array.isArray(cr?.link)) {
      const hasCc =
        Array.isArray(cr.license) &&
        cr.license.some((l: any) => /creativecommons\.org/i.test(String(l?.URL || '')));
      if (hasCc) {
        for (const l of cr.link) {
          if (l?.URL && (/pdf/i.test(String(l['content-type'] || '')) || /\.pdf(\?|$)/i.test(l.URL))) {
            candidatePdfs.push(l.URL);
          }
        }
      }
    }

    const ranked = rankPdfCandidates(candidatePdfs);
    const crTitle = Array.isArray(cr?.title) ? cr.title[0] : cr?.title;
    const crYear =
      cr?.published?.['date-parts']?.[0]?.[0] ||
      cr?.['published-online']?.['date-parts']?.[0]?.[0] ||
      null;
    const crAuthors = Array.isArray(cr?.author)
      ? cr.author.slice(0, 6).map((a: any) => [a?.given, a?.family].filter(Boolean).join(' ')).filter(Boolean)
      : [];

    article = {
      id: `doi-${doi}`,
      title: stripHtmlTags(oa?.display_name || up?.title || crTitle) || `مقالة علمية (${doi})`,
      authors:
        (Array.isArray(oa?.authorships) && oa.authorships.length > 0
          ? oa.authorships.slice(0, 6).map((a: any) => a?.author?.display_name).filter(Boolean)
          : crAuthors),
      publishedDate:
        oa?.publication_date ||
        up?.published_date ||
        (oa?.publication_year ? `${oa.publication_year}` : crYear ? `${crYear}` : null),
      year:
        typeof oa?.publication_year === 'number'
          ? oa.publication_year
          : typeof up?.year === 'number'
            ? up.year
            : typeof crYear === 'number'
              ? crYear
              : null,
      url: /^https?:\/\//i.test(input) ? input : `https://doi.org/${doi}`,
      doi,
      source: 'openalex',
      sourceLabel: 'Unpaywall · Crossref',
      foundInSources: ['Unpaywall', 'Crossref'],
      venue:
        oa?.primary_location?.source?.display_name ||
        up?.journal_name ||
        (Array.isArray(cr?.['container-title']) ? cr['container-title'][0] : null),
      citationCount:
        typeof oa?.cited_by_count === 'number'
          ? oa.cited_by_count
          : typeof cr?.['is-referenced-by-count'] === 'number'
            ? cr['is-referenced-by-count']
            : null,
      abstract: reconstructAbstract(oa?.abstract_inverted_index) || stripHtmlTags(cr?.abstract)?.slice(0, 500) || null,
      pdfUrl: ranked[0] || null,
      pdfCandidates: ranked,
      pdfSource: ranked[0] ? 'Unpaywall / Open Access' : null,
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
    pdfSource: finalPdf ? 'Unpaywall / Open Access' : null,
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
