export type SearchSourceId =
  | 'google_scholar'
  | 'sciencedirect'
  | 'ieee_xplore'
  | 'pubmed'
  | 'researchgate'
  | 'jstor'
  | 'springerlink'
  | 'scopus'
  | 'web_of_science'
  | 'wiley'
  | 'taylor_francis'
  | 'proquest'
  | 'semantic_scholar'
  | 'arxiv'
  | 'doaj'
  | 'academia'
  | 'ssrn'
  | 'eric'
  | 'openalex'
  | 'hal'
  | 'zenodo'
  | 'europe_pmc';

export interface SourceInfo {
  id: SearchSourceId;
  name: string;
  arabicName: string;
  domain: string;
  specialty: string;
  openAccessFocus: boolean;
}

export const ACADEMIC_SOURCES: SourceInfo[] = [
  {
    id: 'google_scholar',
    name: 'Google Scholar',
    arabicName: 'الباحث العلمي الشامل',
    domain: 'scholar.google.com',
    specialty: 'فهرس علمي واسع للأبحاث المفتوحة عبر جميع التخصصات',
    openAccessFocus: true,
  },
  {
    id: 'sciencedirect',
    name: 'ScienceDirect',
    arabicName: 'ساينس دايركت (Elsevier)',
    domain: 'sciencedirect.com',
    specialty: 'أبحاث Elsevier المفتوحة ونسخ المستودعات المباشرة',
    openAccessFocus: true,
  },
  {
    id: 'ieee_xplore',
    name: 'IEEE Xplore',
    arabicName: 'معهد مهندسي الكهرباء',
    domain: 'ieeexplore.ieee.org',
    specialty: 'الهندسة الكهربائية وعلوم الحاسوب والذكاء الاصطناعي (مفتوح)',
    openAccessFocus: true,
  },
  {
    id: 'pubmed',
    name: 'PubMed',
    arabicName: 'ببميد للعلوم الطبية',
    domain: 'pubmed.ncbi.nlm.nih.gov',
    specialty: 'الأبحاث الطبية والسريرية المفتوحة مع نسخ PDF مباشرة',
    openAccessFocus: true,
  },
  {
    id: 'researchgate',
    name: 'ResearchGate',
    arabicName: 'ريسيرش جيت',
    domain: 'researchgate.net',
    specialty: 'الأوراق البحثية المؤرشفة والنسخ المفتوحة للباحثين',
    openAccessFocus: true,
  },
  {
    id: 'jstor',
    name: 'JSTOR',
    arabicName: 'جيه ستور الأكاديمي',
    domain: 'jstor.org',
    specialty: 'العلوم الإنسانية والاجتماعية والمحتوى الأكاديمي المفتوح',
    openAccessFocus: true,
  },
  {
    id: 'springerlink',
    name: 'SpringerLink',
    arabicName: 'سبرينجر لينك',
    domain: 'link.springer.com',
    specialty: 'أبحاث Springer Nature وSpringerOpen وBMC المفتوحة',
    openAccessFocus: true,
  },
  {
    id: 'scopus',
    name: 'Scopus',
    arabicName: 'سكوبس للمجلات المحكمة',
    domain: 'scopus.com',
    specialty: 'المجلات المحكمة الأساسية المفهرسة ذات الوصول المفتوح',
    openAccessFocus: true,
  },
  {
    id: 'web_of_science',
    name: 'Web of Science',
    arabicName: 'ويب أوف ساينس',
    domain: 'webofscience.com',
    specialty: 'الأبحاث المحكمة عالية الاستشهاد المفتوحة المصدر',
    openAccessFocus: true,
  },
  {
    id: 'wiley',
    name: 'Wiley Online Library',
    arabicName: 'مكتبة وايلي العلمية',
    domain: 'onlinelibrary.wiley.com',
    specialty: 'أبحاث Wiley المفتوحة ونسخ المستودعات الجامعية',
    openAccessFocus: true,
  },
  {
    id: 'taylor_francis',
    name: 'Taylor & Francis Online',
    arabicName: 'تايلور وفرانسيس',
    domain: 'tandfonline.com',
    specialty: 'أبحاث Taylor & Francis المفتوحة متعددة التخصصات',
    openAccessFocus: true,
  },
  {
    id: 'proquest',
    name: 'ProQuest',
    arabicName: 'بروكويست للرسائل الجامعية',
    domain: 'proquest.com',
    specialty: 'رسائل الماجستير وأطروحات الدكتوراه المفتوحة المباشرة',
    openAccessFocus: true,
  },
  {
    id: 'semantic_scholar',
    name: 'Semantic Scholar',
    arabicName: 'سيمانتك سكولار',
    domain: 'semanticscholar.org',
    specialty: 'تحليل الاستشهادات والأبحاث العلمية مع روابط PDF مفتوحة',
    openAccessFocus: true,
  },
  {
    id: 'arxiv',
    name: 'arXiv',
    arabicName: 'أركايف',
    domain: 'arxiv.org',
    specialty: 'الفيزياء والرياضيات والذكاء الاصطناعي (تحميل PDF مباشر 100%)',
    openAccessFocus: true,
  },
  {
    id: 'doaj',
    name: 'DOAJ',
    arabicName: 'دليل المجلات المفتوحة',
    domain: 'doaj.org',
    specialty: 'مجلات علمية محكمة مفتوحة الوصول بالكامل',
    openAccessFocus: true,
  },
  {
    id: 'academia',
    name: 'Academia.edu',
    arabicName: 'أكاديميا للباحثين',
    domain: 'academia.edu',
    specialty: 'المسودات العلمية والأبحاث المؤرشفة ذاتياً (Green OA)',
    openAccessFocus: true,
  },
  {
    id: 'ssrn',
    name: 'SSRN',
    arabicName: 'شبكة أبحاث العلوم الاجتماعية',
    domain: 'ssrn.com',
    specialty: 'أوراق العمل في الاقتصاد والإدارة والقانون والتقنية',
    openAccessFocus: true,
  },
  {
    id: 'eric',
    name: 'ERIC',
    arabicName: 'إيريك للأبحاث التربوية',
    domain: 'eric.ed.gov',
    specialty: 'أبحاث التعليم والتربية (تحميل PDF مباشر من خوادم ERIC)',
    openAccessFocus: true,
  },
  {
    id: 'openalex',
    name: 'OpenAlex',
    arabicName: 'أوبن أليكس',
    domain: 'openalex.org',
    specialty: 'فهرس علمي مفتوح شامل بأكثر من 250 مليون عمل بحثي',
    openAccessFocus: true,
  },
  {
    id: 'hal',
    name: 'HAL Archive',
    arabicName: 'أرشيف HAL العلمي',
    domain: 'hal.science',
    specialty: 'الأرشيف الأكاديمي الأوروبي المفتوح (تحميل PDF مباشر 100%)',
    openAccessFocus: true,
  },
  {
    id: 'zenodo',
    name: 'Zenodo',
    arabicName: 'زينودو CERN',
    domain: 'zenodo.org',
    specialty: 'مستودع الأبحاث المفتوحة والبيانات العلمية (PDF مباشر)',
    openAccessFocus: true,
  },
  {
    id: 'europe_pmc',
    name: 'Europe PMC',
    arabicName: 'يوروب بي إم سي',
    domain: 'europepmc.org',
    specialty: 'الطب وعلوم الحياة والأبحاث السريرية المفتوحة',
    openAccessFocus: true,
  },
];

export interface Article {
  id: string;
  title: string;
  authors: string[];
  publishedDate: string | null;
  year: number | null;
  url: string;
  doi: string | null;
  source: SearchSourceId;
  sourceLabel: string;
  foundInSources: string[];
  venue: string | null;
  citationCount: number | null;
  abstract: string | null;
  pdfUrl: string | null;
  pdfCandidates: string[];
  pdfSource: string | null;
  directStreamReady: boolean;
  isOpenAccess: boolean;
  relevanceScore: number;
  matchedKeywords?: string[];
  titleMatchedKeywords?: string[];
}

export interface SourceStat {
  source: SearchSourceId;
  label: string;
  count: number;
  status: 'ok' | 'timeout' | 'error';
  durationMs: number;
}

export interface SearchResponse {
  query: string;
  effectiveQuery: string;
  extractedKeywords?: string[];
  anchorKeywords?: string[];
  yearFrom: number | null;
  yearTo: number | null;
  freeOnly: boolean;
  totalResults: number;
  openAccessCount: number;
  directStreamCount: number;
  paidOrUnknownCount: number;
  totalCitations: number;
  durationMs: number;
  sourceStats: SourceStat[];
  articles: Article[];
}

export interface DoiExtractResponse {
  input: string;
  doi: string | null;
  extractedFrom: 'direct_doi' | 'url_pattern' | 'arxiv' | 'pubmed' | 'webpage_meta' | 'not_found';
  article: Article | null;
  isFreePdf: boolean;
  pdfUrl: string | null;
  pdfCandidates: string[];
  pdfSource: string | null;
  statusMessage: string;
  manualLinks: {
    doiUrl: string | null;
    googleScholarUrl: string;
    unpaywallUrl: string | null;
    openAlexUrl: string | null;
  };
}

export interface ResolvePdfResponse {
  available: boolean;
  paid: boolean;
  pdfUrl: string | null;
  pdfCandidates: string[];
  pdfSource: string | null;
  message: string;
  doiUrl: string | null;
}
