export interface QueryProfile {
  raw: string;
  phrases: string[];
  /** Display-cased main keywords extracted from the user query */
  keywords: string[];
  /** Lowercased normalized forms corresponding 1:1 to keywords */
  normalizedKeywords: string[];
  /** Mandatory anchor terms (acronyms like MRE/MRI/AI, codes like 5G/COVID-19, or single-word query) */
  anchors: string[];
  /** Compact title-focused query string built from anchors + strongest keywords */
  titleQuery: string;
  /** Clean keyword string without stopwords */
  coreQuery: string;
}

export interface ArticleMatchEvaluation {
  passedStrict: boolean;
  passedRelaxed: boolean;
  relevanceScore: number;
  titleMatched: string[];
  matchedKeywords: string[];
  allAnchorsInTitle: boolean;
  allAnchorsInArticle: boolean;
}

const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from',
  'and', 'or', 'nor', 'but', 'not', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'as', 'into', 'through', 'during', 'before', 'after', 'above',
  'below', 'between', 'among', 'under', 'over', 'about', 'against', 'within',
  'without', 'across', 'toward', 'towards', 'via', 'per', 'this', 'that',
  'these', 'those', 'its', 'their', 'our', 'your', 'can', 'may', 'will',
  'using', 'use', 'used', 'based', 'new', 'novel', 'study', 'studies',
  'analysis', 'review', 'approach', 'approaches', 'method', 'methods',
  'effect', 'effects', 'impact', 'impacts', 'role', 'application',
  'applications', 'evaluation', 'assessment', 'investigation', 'comparative',
  'comparison', 'experimental', 'theoretical', 'numerical', 'systematic',
  'case', 'paper', 'article', 'research', 'survey', 'overview', 'perspective',
  'perspectives', 'challenges', 'opportunities', 'future', 'recent',
  'advances', 'current', 'state', 'art', 'how', 'what', 'why', 'when', 'where',
]);

const ARABIC_STOPWORDS = new Set([
  'في', 'من', 'على', 'الي', 'عن', 'مع', 'حول', 'بين', 'لدي', 'نحو', 'خلال',
  'عبر', 'تحت', 'فوق', 'بعد', 'قبل', 'عند', 'حتي', 'او', 'ثم', 'بل', 'لا',
  'لم', 'لن', 'ما', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'الذين',
  'اللواتي', 'دراسه', 'تحليل', 'تاثير', 'اثر', 'دور', 'تطبيق', 'استخدام',
  'بحث', 'مراجعه', 'مقارنه', 'تقييم', 'كيفيه', 'مدي', 'علاقه', 'العلاقه',
  'واقع', 'افاق', 'تحديات', 'تطوير', 'نظام', 'طريقه', 'منهجيه', 'حاله',
]);

export function normalizeTextForMatch(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAcronymOrCode(originalToken: string): boolean {
  const clean = originalToken.trim();
  if (clean.length < 2 || clean.length > 10) return false;
  // Pure uppercase acronym (e.g., MRE, MRI, AI, EEG, CNN, LLM, IoT handled below)
  if (/^[A-Z]{2,7}$/.test(clean)) return true;
  // Mixed case technical acronym like IoT, fMRI, mRNA, qPCR, dMRI, pH
  if (/^[a-z]{1,2}[A-Z]{2,5}$/.test(clean) || /^[A-Z][a-z][A-Z]+$/.test(clean)) return true;
  // Contains a digit alongside letters (e.g., 5G, 6G, 3D, 2D, COVID-19, H2O, GPT-4, U-Net)
  if (/[A-Za-z]/.test(clean) && /\d/.test(clean)) return true;
  // Hyphenated technical abbreviation like U-Net, T-cell, X-ray, MRE-based
  if (/^[A-Za-z0-9]{1,4}-[A-Za-z0-9]{1,5}$/.test(clean)) return true;
  return false;
}

function stemEnglishToken(norm: string): string {
  if (norm.length < 5 || /[\u0600-\u06FF]/.test(norm)) return norm;
  const suffixes = ['ations', 'ation', 'ities', 'ments', 'ings', 'ing', 'ment', 'ness', 'tion', 'sion', 'ity', 'ies', 'ive', 'ous', 'al', 'ic', 'ed', 'es', 's'];
  for (const suf of suffixes) {
    if (norm.endsWith(suf) && norm.length - suf.length >= 4) {
      return norm.slice(0, norm.length - suf.length);
    }
  }
  return norm;
}

function stripArabicPrefix(norm: string): string {
  if (!/[\u0600-\u06FF]/.test(norm)) return norm;
  if (norm.startsWith('وال') && norm.length >= 6) return norm.slice(3);
  if (norm.startsWith('بال') && norm.length >= 6) return norm.slice(3);
  if (norm.startsWith('لال') && norm.length >= 6) return norm.slice(3);
  if (norm.startsWith('ال') && norm.length >= 5) return norm.slice(2);
  return norm;
}

export function extractQueryProfile(rawQuery: string): QueryProfile {
  const raw = rawQuery.trim();
  const phrases: string[] = [];
  const phraseRegex = /"([^"]{2,})"/g;
  let m: RegExpExecArray | null;
  while ((m = phraseRegex.exec(raw)) !== null) {
    const p = m[1].trim();
    if (p.length >= 2) phrases.push(p);
  }

  // Tokenize keeping hyphenated technical codes (e.g., COVID-19, U-Net, 3D-MRE) together, plus individual parts
  const strippedQuotes = raw.replace(/"/g, ' ');
  const rawTokens = strippedQuotes
    .split(/[^\p{L}\p{N}-]+/u)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 2);

  const seenNorm = new Set<string>();
  const kept: Array<{ display: string; norm: string; anchor: boolean }> = [];
  const fallbackAll: Array<{ display: string; norm: string; anchor: boolean }> = [];

  for (const tok of rawTokens) {
    const norm = normalizeTextForMatch(tok);
    if (!norm || norm.length < 2) continue;
    const arStripped = stripArabicPrefix(norm);
    const isStop =
      ENGLISH_STOPWORDS.has(norm) ||
      ARABIC_STOPWORDS.has(norm) ||
      ARABIC_STOPWORDS.has(arStripped);

    const anchor = isAcronymOrCode(tok);

    if (!seenNorm.has(norm)) {
      seenNorm.add(norm);
      fallbackAll.push({ display: tok, norm, anchor });
      if (!isStop || anchor) {
        kept.push({ display: tok, norm, anchor });
      }
    }
  }

  const finalItems = kept.length > 0 ? kept : fallbackAll;
  const keywords = finalItems.map((i) => i.display);
  const normalizedKeywords = finalItems.map((i) => i.norm);

  const anchorsSet = new Set<string>();
  for (const item of finalItems) {
    if (item.anchor) anchorsSet.add(item.display);
  }
  // If single-keyword query (e.g., "MRE", "mre", "elastography", "microgrid"), that keyword is ALWAYS a mandatory anchor
  if (finalItems.length === 1) {
    anchorsSet.add(finalItems[0].display);
  }
  const anchors = Array.from(anchorsSet);

  // Build title-focused query: prioritize anchors + first distinctive keywords (up to 4)
  const titleTermsList: string[] = [];
  for (const a of anchors) {
    if (!titleTermsList.includes(a)) titleTermsList.push(a);
  }
  for (const k of keywords) {
    if (titleTermsList.length >= 4) break;
    if (!titleTermsList.includes(k)) titleTermsList.push(k);
  }

  return {
    raw,
    phrases,
    keywords,
    normalizedKeywords,
    anchors,
    titleQuery: titleTermsList.join(' ') || raw,
    coreQuery: keywords.join(' ') || raw,
  };
}

/**
 * Whole-word & morphology-aware match so short acronyms like "MRE" or "AI"
 * NEVER falsely match substrings like "more", "imre", "brain", or "train".
 */
export function tokenMatchesNormalizedText(
  normalizedText: string,
  displayToken: string,
  isAnchor: boolean
): boolean {
  if (!normalizedText) return false;
  const norm = normalizeTextForMatch(displayToken);
  if (!norm) return false;

  const boundaryBefore = '(?:^|[^\\p{L}\\p{N}])';
  const boundaryAfter = '(?=$|[^\\p{L}\\p{N}])';

  // Arabic matching (allow optional ال / و / ب prefix)
  if (/[\u0600-\u06FF]/.test(norm)) {
    const root = stripArabicPrefix(norm);
    const re = new RegExp(
      `${boundaryBefore}(?:ال|وال|بال|كال|فال|لل|و|ب|ف|ل)?${escapeRegex(root)}(?:ه|ات|ين|ون|ان|ي)?${boundaryAfter}`,
      'u'
    );
    return re.test(normalizedText);
  }

  // Strict whole-word match for acronyms, codes, or short words (<= 4 chars)
  if (isAnchor || norm.length <= 4) {
    const pluralSuffix = norm.length >= 3 ? '(?:s)?' : '';
    const re = new RegExp(
      `${boundaryBefore}${escapeRegex(norm)}${pluralSuffix}${boundaryAfter}`,
      'u'
    );
    return re.test(normalizedText);
  }

  // Exact word or light English stem match starting at a true word boundary
  const stem = stemEnglishToken(norm);
  const reExactOrStem = new RegExp(
    `${boundaryBefore}(?:${escapeRegex(norm)}|${escapeRegex(stem)}[\\p{L}]{0,6})${boundaryAfter}`,
    'u'
  );
  return reExactOrStem.test(normalizedText);
}

/**
 * Evaluates whether an article genuinely matches the user's extracted keywords and anchor terms.
 */
export function evaluateArticleMatch(
  profile: QueryProfile,
  title: string,
  abstract: string | null | undefined
): ArticleMatchEvaluation {
  const normTitle = normalizeTextForMatch(title || '');
  const normAbs = normalizeTextForMatch(abstract || '');
  const combinedText = normAbs ? `${normTitle} ${normAbs}` : normTitle;

  const anchorSet = new Set(profile.anchors.map((a) => normalizeTextForMatch(a)));

  const titleMatched: string[] = [];
  const matchedKeywords: string[] = [];

  for (let i = 0; i < profile.keywords.length; i++) {
    const display = profile.keywords[i];
    const norm = profile.normalizedKeywords[i];
    const isAnchor = anchorSet.has(norm);

    const inTitle = tokenMatchesNormalizedText(normTitle, display, isAnchor);
    const inAbs = !inTitle && tokenMatchesNormalizedText(normAbs, display, isAnchor);

    if (inTitle) {
      titleMatched.push(display);
      matchedKeywords.push(display);
    } else if (inAbs) {
      matchedKeywords.push(display);
    }
  }

  // Check exact quoted phrases if user supplied any
  let phrasesPassed = true;
  for (const phrase of profile.phrases) {
    const normP = normalizeTextForMatch(phrase);
    if (!combinedText.includes(normP)) {
      phrasesPassed = false;
      break;
    }
  }

  const allAnchorsInTitle =
    profile.anchors.length === 0 ||
    profile.anchors.every((a) => tokenMatchesNormalizedText(normTitle, a, true));

  const allAnchorsInArticle =
    profile.anchors.length === 0 ||
    profile.anchors.every((a) => tokenMatchesNormalizedText(combinedText, a, true));

  const anyAnchorInArticle =
    profile.anchors.length === 0 ||
    profile.anchors.some((a) => tokenMatchesNormalizedText(combinedText, a, true));

  const totalK = profile.keywords.length;
  const titleHits = titleMatched.length;
  const totalHits = matchedKeywords.length;
  const titleRatio = totalK > 0 ? titleHits / totalK : 0;
  const totalRatio = totalK > 0 ? totalHits / totalK : 0;

  let passedStrict = false;
  let passedRelaxed = false;

  if (!phrasesPassed || totalK === 0) {
    passedStrict = false;
    passedRelaxed = false;
  } else if (totalK === 1) {
    // Single keyword (e.g., "MRE"): MUST be directly inside the article's TITLE
    passedStrict = titleHits === 1;
    // Fallback only if fewer than 10 title hits exist across all databases
    passedRelaxed = totalHits === 1;
  } else if (totalK === 2) {
    // 2 keywords (e.g., "MRE liver" or "deep learning"):
    // Strict: both keywords in article, at least 1 in title, and any acronym anchor MUST be in title
    passedStrict = totalHits === 2 && titleHits >= 1 && allAnchorsInTitle;
    // Relaxed: all anchors present in article + at least 1 keyword in title
    passedRelaxed = allAnchorsInArticle && titleHits >= 1 && totalHits >= 1;
  } else if (totalK === 3) {
    // 3 keywords (e.g., "MRE liver fibrosis" or "renewable energy microgrid"):
    // Strict: all anchors in article, at least 2 keywords in article, AND (2+ in title OR (allAnchorsInTitle && 1+ in title && all 3 in article))
    passedStrict =
      allAnchorsInArticle &&
      ((titleHits >= 2 && totalHits >= 2) ||
        (allAnchorsInTitle && titleHits >= 1 && totalHits === 3));
    passedRelaxed = allAnchorsInArticle && titleHits >= 1 && totalHits >= 2;
  } else if (totalK <= 5) {
    // 4-5 keywords:
    // Strict: all anchors in article + at least 2 keywords in title + at least 60% of keywords in article
    passedStrict = allAnchorsInArticle && titleHits >= 2 && totalRatio >= 0.6;
    passedRelaxed = anyAnchorInArticle && titleHits >= 2 && totalRatio >= 0.4;
  } else {
    // 6+ keywords (long full research title):
    // Strict: all anchors in article + at least 2 keywords in title + at least 50% of keywords in article
    const minTitle = Math.max(2, Math.ceil(totalK * 0.3));
    passedStrict = allAnchorsInArticle && titleHits >= minTitle && totalRatio >= 0.5;
    passedRelaxed = anyAnchorInArticle && titleHits >= 2 && totalRatio >= 0.35;
  }

  // Compute precise 0-100 relevance score heavily favoring TITLE matches & exact phrases
  const normRaw = normalizeTextForMatch(profile.raw);
  const normCore = normalizeTextForMatch(profile.coreQuery);
  let score = 0;

  if (normTitle === normRaw || normTitle === normCore) {
    score = 100;
  } else {
    const exactPhraseInTitle = normRaw.length >= 3 && normTitle.includes(normRaw);
    const corePhraseInTitle = normCore.length >= 3 && normTitle.includes(normCore);

    // Count adjacent bigrams from core keywords appearing directly in title
    let bigramBonus = 0;
    if (profile.normalizedKeywords.length >= 2) {
      let bigramHits = 0;
      for (let i = 0; i < profile.normalizedKeywords.length - 1; i++) {
        const bg = `${profile.normalizedKeywords[i]} ${profile.normalizedKeywords[i + 1]}`;
        if (normTitle.includes(bg)) bigramHits++;
      }
      bigramBonus = Math.min(12, bigramHits * 6);
    }

    const titleComponent = titleRatio * 62;
    const absOnlyHits = Math.max(0, totalHits - titleHits);
    const absComponent = totalK > 0 ? (absOnlyHits / totalK) * 20 : 0;
    const anchorBonus =
      profile.anchors.length > 0
        ? allAnchorsInTitle
          ? 16
          : allAnchorsInArticle
            ? 6
            : 0
        : 8;
    const exactBonus = exactPhraseInTitle ? 14 : corePhraseInTitle ? 10 : 0;

    score = Math.min(
      100,
      Math.max(0, Math.round(titleComponent + absComponent + anchorBonus + exactBonus + bigramBonus))
    );
  }

  return {
    passedStrict,
    passedRelaxed,
    relevanceScore: score,
    titleMatched,
    matchedKeywords,
    allAnchorsInTitle,
    allAnchorsInArticle,
  };
}

/**
 * Builds boolean title query clauses tailored for Solr/Lucene/EuropePMC/HAL/DOAJ/PLOS APIs.
 */
export function buildEngineFieldQueries(profile: QueryProfile): {
  /** e.g. TITLE:"MRE" or (TITLE:"MRE" AND TITLE:liver) */
  epmcTitleExpr: string;
  /** e.g. (TITLE:(...) OR ABSTRACT:(...)) */
  epmcTitleAbsExpr: string;
  /** HAL Solr title query */
  halTitleExpr: string;
  /** DOAJ Lucene title query */
  doajTitleExpr: string;
  /** ERIC title+description query */
  ericExpr: string;
  /** PLOS title+abstract query */
  plosExpr: string;
  /** arXiv query expression */
  arxivExpr: string;
} {
  const safeTok = (t: string) => t.replace(/["():\\]/g, '').trim();
  const topTerms = profile.titleQuery
    .split(/\s+/)
    .map(safeTok)
    .filter((t) => t.length >= 2);
  const allTerms = profile.keywords.map(safeTok).filter((t) => t.length >= 2);
  const terms = topTerms.length > 0 ? topTerms : [safeTok(profile.raw)];

  const quoteIfShort = (t: string) => (t.length <= 5 || /-/.test(t) ? `"${t}"` : t);

  // Use AND for up to 3 core terms in title, or top 3 terms for long queries so we don't over-constrain upstream APIs
  const titleCore = terms.slice(0, Math.min(terms.length, 3));
  const andClause = titleCore.map(quoteIfShort).join(' AND ');
  const wideCore = allTerms.slice(0, 5).map(quoteIfShort).join(' AND ');

  const epmcTitleExpr =
    titleCore.length === 1
      ? `TITLE:${quoteIfShort(titleCore[0])}`
      : `TITLE:(${andClause})`;

  const epmcTitleAbsExpr =
    titleCore.length === 1
      ? `(TITLE:${quoteIfShort(titleCore[0])} OR ABSTRACT:${quoteIfShort(titleCore[0])})`
      : `(TITLE:(${andClause}) OR ABSTRACT:(${wideCore}))`;

  const halTitleExpr =
    titleCore.length === 1
      ? `title_t:${quoteIfShort(titleCore[0])}`
      : `title_t:(${andClause})`;

  const doajTitleExpr =
    titleCore.length === 1
      ? `bibjson.title:${quoteIfShort(titleCore[0])}`
      : `bibjson.title:(${andClause})`;

  const ericExpr =
    titleCore.length === 1
      ? `(title:${quoteIfShort(titleCore[0])} OR description:${quoteIfShort(titleCore[0])}) AND id:ED*`
      : `(title:(${andClause}) OR description:(${andClause})) AND id:ED*`;

  const plosExpr =
    titleCore.length === 1
      ? `title:${quoteIfShort(titleCore[0])}`
      : `title:(${andClause}) OR abstract:(${andClause})`;

  const arxivExpr =
    titleCore.length === 1
      ? `ti:"${titleCore[0]}"`
      : titleCore.map((t) => `ti:"${t}"`).join(' AND ');

  return {
    epmcTitleExpr,
    epmcTitleAbsExpr,
    halTitleExpr,
    doajTitleExpr,
    ericExpr,
    plosExpr,
    arxivExpr,
  };
}
