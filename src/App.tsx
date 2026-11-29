import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Bookmark,
  Calendar,
  Filter,
  Loader2,
  LogOut,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { ArticleCard } from './components/ArticleCard';
import { DoiExtractorPanel } from './components/DoiExtractorPanel';
import { KnowledgeOrb3D } from './components/KnowledgeOrb3D';
import { LoginGate } from './components/LoginGate';
import { SourcesOverview } from './components/SourcesOverview';
import { useAuth } from './contexts/AuthContext';
import {
  ACADEMIC_SOURCES,
  Article,
  SearchResponse,
  SearchSourceId,
} from './types/research';
import { searchArticlesClient } from './services/researchClient';

type WorkspaceMode = 'deep-search' | 'doi-extractor';
type SortMode = 'relevance' | 'citations' | 'newest' | 'oldest';

const SAVED_STORAGE_KEY = 'madar_saved_articles_v1';
const PAGE_SIZE = 25;

const EXAMPLE_TOPICS = [
  'Deep learning for medical image segmentation',
  'Large language models in scientific discovery',
  'Renewable energy microgrid optimization',
  'Artificial intelligence in education',
];

const YEAR_PRESETS = [
  { label: 'كل السنوات', from: '', to: '' },
  { label: '2022–2026', from: '2022', to: '2026' },
  { label: '2020–2026', from: '2020', to: '2026' },
  { label: '2015–2026', from: '2015', to: '2026' },
];

export default function App() {
  const { status } = useAuth();

  if (status === 'loading') {
    return (
      <div
        dir="rtl"
        className="min-h-screen bg-[#070A12] text-slate-100 flex items-center justify-center p-6"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="w-7 h-7 text-cyan-400 animate-spin" />
          <p className="text-sm text-slate-300 font-medium">جاري الدخول إلى مدار البحث...</p>
        </div>
      </div>
    );
  }

  if (status !== 'authenticated') {
    return <LoginGate />;
  }

  return <ResearchWorkspace />;
}

function ResearchWorkspace() {
  const { user, logout } = useAuth();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<WorkspaceMode>('deep-search');
  const [query, setQuery] = useState('');
  const [yearFrom, setYearFrom] = useState('');
  const [yearTo, setYearTo] = useState('');
  const [selectedSources, setSelectedSources] = useState<SearchSourceId[]>(
    ACADEMIC_SOURCES.map((s) => s.id)
  );
  const [sortMode, setSortMode] = useState<SortMode>('relevance');

  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResponse, setSearchResponse] = useState<SearchResponse | null>(null);

  // Client-side post-search filters (all returned articles are already free PDFs)
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [directStreamOnly, setDirectStreamOnly] = useState(false);
  const [withinFilter, setWithinFilter] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);

  const [savedArticles, setSavedArticles] = useState<Article[]>(() => {
    try {
      const raw = window.localStorage.getItem(SAVED_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(savedArticles));
    } catch {
      // ignore storage quota error
    }
  }, [savedArticles]);

  const savedIdSet = useMemo(
    () => new Set(savedArticles.map((a) => a.id)),
    [savedArticles]
  );

  const handleToggleSave = (article: Article) => {
    setSavedArticles((prev) => {
      const exists = prev.some((item) => item.id === article.id);
      if (exists) {
        return prev.filter((item) => item.id !== article.id);
      }
      return [article, ...prev];
    });
  };

  const handleToggleSource = (id: SearchSourceId) => {
    setSelectedSources((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev;
        return prev.filter((s) => s !== id);
      }
      return [...prev, id];
    });
  };

  const handleSelectAllSources = () => {
    setSelectedSources(ACADEMIC_SOURCES.map((s) => s.id));
  };

  const runDeepSearch = async (overrideQuery?: string) => {
    const targetQuery = (overrideQuery ?? query).trim();
    if (targetQuery.length < 2) {
      setSearchError('يرجى إدخال عنوان البحث أو كلمات مفتاحية (حرفان على الأقل).');
      return;
    }

    if (yearFrom && yearTo && Number(yearFrom) > Number(yearTo)) {
      setSearchError('سنة البداية يجب أن تكون أقل من أو تساوي سنة النهاية.');
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    setSourceFilter('all');
    setDirectStreamOnly(false);
    setWithinFilter('');
    setVisibleCount(PAGE_SIZE);
    setSelectedArticleId(null);

    try {
      const data = await searchArticlesClient({
        query: targetQuery,
        yearFrom: yearFrom.trim() ? Number(yearFrom.trim()) : null,
        yearTo: yearTo.trim() ? Number(yearTo.trim()) : null,
        sources: selectedSources,
        sort: sortMode,
      });
      setSearchResponse(data);
    } catch (err: any) {
      setSearchError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر تنفيذ البحث حالياً. تحقق من الاتصال وحاول مجدداً.'
      );
      setSearchResponse(null);
    } finally {
      setIsSearching(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runDeepSearch();
  };

  const handleSelectArticleFrom3D = (article: Article) => {
    setSelectedArticleId(article.id);
    const idx = filteredArticles.findIndex((a) => a.id === article.id);
    if (idx >= visibleCount) {
      setVisibleCount(idx + 10);
    }
    window.setTimeout(() => {
      const el = document.getElementById(`article-${article.id}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const filteredArticles = useMemo(() => {
    if (!searchResponse) return [];
    const term = withinFilter.trim().toLowerCase();

    const list = searchResponse.articles.filter((art) => {
      // Strictly free downloadable PDF articles only
      if (!art.pdfUrl) return false;
      if (directStreamOnly && !art.directStreamReady) return false;
      if (sourceFilter !== 'all' && !art.foundInSources.includes(sourceFilter)) {
        return false;
      }
      if (term) {
        const hay = `${art.title} ${art.authors.join(' ')} ${art.venue || ''} ${art.doi || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortMode === 'citations') {
        return (b.citationCount ?? -1) - (a.citationCount ?? -1);
      }
      if (sortMode === 'newest') {
        return (b.year ?? 0) - (a.year ?? 0);
      }
      if (sortMode === 'oldest') {
        return (a.year ?? 9999) - (b.year ?? 9999);
      }
      const titleA = a.titleMatchedKeywords?.length ?? 0;
      const titleB = b.titleMatchedKeywords?.length ?? 0;
      const sA = a.relevanceScore + titleA * 4 + (a.directStreamReady ? 4 : 0);
      const sB = b.relevanceScore + titleB * 4 + (b.directStreamReady ? 4 : 0);
      return sB - sA;
    });
    return sorted;
  }, [searchResponse, directStreamOnly, sourceFilter, withinFilter, sortMode]);

  const displayedArticles = filteredArticles.slice(0, visibleCount);

  const focusNewSearch = () => {
    setMode('deep-search');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(() => searchInputRef.current?.focus(), 200);
  };

  return (
    <div className="min-h-screen bg-[#070A12] text-slate-100 flex flex-col">
      {/* =====================================================================
       * Top Bar — Strict 3-Zone Contract
       * =================================================================== */}
      <header className="sticky top-0 z-40 bg-[#070A12]/95 border-b border-slate-800/90">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-xl font-extrabold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            مدار البحث
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a
              href="#workspace"
              onClick={() => setMode('deep-search')}
              className="hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              البحث العميق
            </a>
            <a
              href="#workspace"
              onClick={() => setMode('doi-extractor')}
              className="hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              استخراج DOI
            </a>
            <a
              href="#sources"
              className="hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              المصادر العلمية ({ACADEMIC_SOURCES.length})
            </a>
            <a
              href="#saved"
              className="hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              المكتبة المحفوظة ({savedArticles.length})
            </a>
          </nav>

          <div className="shrink-0 flex items-center gap-2">
            <button
              type="button"
              onClick={focusNewSearch}
              className="px-3.5 py-2 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              بحث علمي جديد
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              title={user?.email ? `تسجيل الخروج (${user.email})` : 'تسجيل الخروج'}
              className="px-3 py-2 border border-slate-700/90 bg-[#0C1220] hover:border-rose-500/60 hover:text-rose-200 text-slate-300 font-medium text-xs rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>خروج</span>
            </button>
          </div>
        </div>
      </header>

      {/* =====================================================================
       * Main Content Container
       * =================================================================== */}
      <main id="top" className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6">
        <section id="workspace" className="py-8 lg:py-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Leading Column: Editorial Headline + Dual-Mode Workspace */}
            <div className="lg:col-span-7 flex flex-col justify-between bg-[#0C1220] border border-slate-800/90 rounded-xl p-6 sm:p-7">
              <div>
                <h1
                  className="font-display text-2xl sm:text-3xl lg:text-[2.05rem] font-extrabold text-slate-100 leading-tight"
                  style={{ textWrap: 'balance' }}
                >
                  بحث علمي عميق في {ACADEMIC_SOURCES.length} مصدراً للأبحاث المجانية وتحميل PDF مباشرة
                </h1>
                <p className="mt-2.5 text-sm text-slate-400 leading-relaxed max-w-2xl">
                  يُظهر النظام فقط المقالات المجانية القابلة للتحميل كملف PDF من Google Scholar وScienceDirect وIEEE Xplore وPubMed وSpringerLink وScopus وWeb of Science وWiley وarXiv وDOAJ وERIC وغيرها — مع استبعاد المقالات المدفوعة تلقائياً.
                </p>

                {/* Functional Segmented Mode Switcher */}
                <div className="mt-5 inline-flex items-center gap-1 p-1 bg-[#070B14] border border-slate-800 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setMode('deep-search')}
                    className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      mode === 'deep-search'
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    بحث شامل (مقالات مجانية PDF فقط)
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('doi-extractor')}
                    className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      mode === 'doi-extractor'
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    جلب DOI وتحميل PDF من رابط
                  </button>
                </div>

                <div className="mt-5">
                  {mode === 'deep-search' ? (
                    <form onSubmit={handleSearchSubmit} className="space-y-5">
                      {/* Primary Research Title Input */}
                      <div className="space-y-2">
                        <label
                          htmlFor="research-query-input"
                          className="block text-sm font-medium text-slate-200"
                        >
                          عنوان البحث أو موضوع الدراسة
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2.5">
                          <div className="relative flex-1">
                            <Search className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              ref={searchInputRef}
                              id="research-query-input"
                              type="text"
                              value={query}
                              onChange={(e) => setQuery(e.target.value)}
                              placeholder="مثال: Deep learning for medical image segmentation..."
                              className="w-full pr-10 pl-4 py-3 bg-[#090E1A] border border-slate-700/90 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 transition-colors"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={isSearching}
                            className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                          >
                            {isSearching ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Search className="w-4 h-4" />
                            )}
                            <span>{isSearching ? 'جاري البحث العميق...' : 'بحث عميق'}</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-400">
                          <span>جرّب موضوعاً:</span>
                          {EXAMPLE_TOPICS.map((topic) => (
                            <button
                              key={topic}
                              type="button"
                              onClick={() => {
                                setQuery(topic);
                                runDeepSearch(topic);
                              }}
                              className="px-2.5 py-1 bg-[#090E1A] hover:bg-slate-800 border border-slate-800 hover:border-slate-700 text-slate-300 rounded-md transition-colors cursor-pointer"
                            >
                              {topic}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Year Range Filter (من سنة — إلى سنة) */}
                      <div className="pt-4 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                        <div className="md:col-span-5 grid grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="year-from"
                              className="flex items-center gap-1.5 text-xs text-slate-400 mb-1.5"
                            >
                              <Calendar className="w-3.5 h-3.5 text-slate-500" />
                              <span>من سنة</span>
                            </label>
                            <input
                              id="year-from"
                              type="number"
                              min={1900}
                              max={2026}
                              value={yearFrom}
                              onChange={(e) => setYearFrom(e.target.value)}
                              placeholder="2018"
                              className="w-full px-3 py-2 bg-[#090E1A] border border-slate-700/80 rounded-lg text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="year-to"
                              className="flex items-center gap-1.5 text-xs text-slate-400 mb-1.5"
                            >
                              <Calendar className="w-3.5 h-3.5 text-slate-500" />
                              <span>إلى سنة</span>
                            </label>
                            <input
                              id="year-to"
                              type="number"
                              min={1900}
                              max={2026}
                              value={yearTo}
                              onChange={(e) => setYearTo(e.target.value)}
                              placeholder="2026"
                              className="w-full px-3 py-2 bg-[#090E1A] border border-slate-700/80 rounded-lg text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400"
                            />
                          </div>
                        </div>

                        <div className="md:col-span-7 flex flex-wrap items-center gap-1.5">
                          {YEAR_PRESETS.map((preset) => {
                            const active =
                              yearFrom === preset.from && yearTo === preset.to;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => {
                                  setYearFrom(preset.from);
                                  setYearTo(preset.to);
                                }}
                                className={`px-3 py-2 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                                  active
                                    ? 'bg-cyan-500/15 border-cyan-500/60 text-cyan-300'
                                    : 'bg-[#090E1A] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Multi-Source Interactive Toggle Grid (All 22 Sources) */}
                      <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-1.5 text-slate-300 font-medium">
                            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                            <span>
                              مصادر البحث المختارة ({selectedSources.length} من{' '}
                              {ACADEMIC_SOURCES.length})
                            </span>
                          </span>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={handleSelectAllSources}
                              className="text-cyan-400 hover:text-cyan-300 cursor-pointer"
                            >
                              تحديد الكل
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedSources(['arxiv', 'hal', 'eric', 'zenodo', 'doaj', 'openalex'])
                              }
                              className="text-slate-400 hover:text-slate-200 cursor-pointer"
                            >
                              المستودعات المباشرة فقط
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pl-1">
                          {ACADEMIC_SOURCES.map((src) => {
                            const active = selectedSources.includes(src.id);
                            return (
                              <button
                                key={src.id}
                                type="button"
                                onClick={() => handleToggleSource(src.id)}
                                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                                  active
                                    ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
                                    : 'bg-[#090E1A] border-slate-800 text-slate-500 hover:text-slate-300'
                                }`}
                              >
                                {src.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {searchError && (
                        <div className="p-3.5 rounded-lg border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                          <span>{searchError}</span>
                        </div>
                      )}
                    </form>
                  ) : (
                    <DoiExtractorPanel />
                  )}
                </div>
              </div>
            </div>

            {/* Trailing Column: Interactive 3D Academic Constellation */}
            <div className="lg:col-span-5">
              <KnowledgeOrb3D
                articles={filteredArticles}
                selectedArticleId={selectedArticleId}
                onSelectArticle={handleSelectArticleFrom3D}
                isSearching={isSearching}
              />
            </div>
          </div>
        </section>

        {/* =====================================================================
         * Full-Width Quantitative Summary Strip (Free PDF Articles Only)
         * =================================================================== */}
        {searchResponse && (
          <section className="pb-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-800/90 rounded-xl bg-[#0B101D] divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-slate-800/90">
              <div className="p-4 sm:p-5">
                <div className="text-xs text-slate-400">مقالات مجانية (PDF) فريدة</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-cyan-400">
                  {searchResponse.totalResults.toLocaleString('en-US')}
                </div>
                <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                  خلال {(searchResponse.durationMs / 1000).toFixed(2)} ثانية · 0 مدفوعة
                </div>
              </div>

              <div className="p-4 sm:p-5">
                <div className="text-xs text-slate-400">تحميل مباشر فوري من المستودع</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-emerald-400">
                  {searchResponse.directStreamCount.toLocaleString('en-US')}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  arXiv · HAL · ERIC · PLOS · مستودعات جامعية
                </div>
              </div>

              <div className="p-4 sm:p-5">
                <div className="text-xs text-slate-400">مصادر بحث نشطة استجابت</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-100">
                  {searchResponse.sourceStats.filter((s) => s.count > 0).length} /{' '}
                  {searchResponse.sourceStats.length}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  تم دمج وإزالة التكرار تلقائياً
                </div>
              </div>

              <div className="p-4 sm:p-5">
                <div className="text-xs text-slate-400">مجموع الاستشهادات المرصودة</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-100">
                  {searchResponse.totalCitations.toLocaleString('en-US')}
                </div>
                <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                  {searchResponse.yearFrom || searchResponse.yearTo
                    ? `النطاق: ${searchResponse.yearFrom || '…'} – ${searchResponse.yearTo || '…'}`
                    : 'جميع سنوات النشر'}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* =====================================================================
         * Deep Search Results List
         * =================================================================== */}
        <section className="pb-12">
          {isSearching && (
            <div className="py-16 border border-slate-800/80 rounded-xl bg-[#0B101D] flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-cyan-400 animate-spin" />
              <div className="text-base font-semibold text-slate-100">
                جاري البحث العميق عن المقالات المجانية عبر {selectedSources.length} مصدراً علمياً...
              </div>
              <p className="text-xs text-slate-400 max-w-md">
                يتم استبعاد المقالات المدفوعة تلقائياً وترتيب روابط التحميل المباشر من المستودعات المفتوحة في الصدارة.
              </p>
            </div>
          )}

          {!isSearching && searchResponse && (
            <div className="space-y-5">
              {/* Filter & Sort Toolbar */}
              <div className="p-4 rounded-xl border border-slate-800/90 bg-[#0B101D] space-y-3">
                {searchResponse.extractedKeywords && searchResponse.extractedKeywords.length > 0 && (
                  <div className="pb-3 border-b border-slate-800/80 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-slate-400 font-medium">
                      الكلمات المفتاحية المستخرجة والمطابَقة:
                    </span>
                    {searchResponse.extractedKeywords.map((kw) => {
                      const isAnchor = searchResponse.anchorKeywords?.includes(kw);
                      return (
                        <span
                          key={kw}
                          dir="auto"
                          className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                            isAnchor
                              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200 font-semibold'
                              : 'bg-[#080D18] border-slate-700/80 text-slate-300'
                          }`}
                        >
                          {kw}
                        </span>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-slate-400 ml-1">
                    <Filter className="w-3.5 h-3.5" />
                    <span>تصفية حسب المصدر:</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSourceFilter('all')}
                    className={`px-3 py-1.5 text-xs rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      sourceFilter === 'all'
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-semibold'
                        : 'bg-[#080D18] border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    الكل ({searchResponse.totalResults})
                  </button>
                  {searchResponse.sourceStats
                    .filter((st) => st.count > 0)
                    .map((st) => (
                      <button
                        key={st.source}
                        type="button"
                        onClick={() => setSourceFilter(st.label)}
                        className={`px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                          sourceFilter === st.label
                            ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-semibold'
                            : 'bg-[#080D18] border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        {st.label} ({st.count})
                      </button>
                    ))}
                </div>

                <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setDirectStreamOnly((v) => !v)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                        directStreamOnly
                          ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300'
                          : 'bg-[#080D18] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      تحميل مباشر فوري فقط ({searchResponse.directStreamCount})
                    </button>

                    <input
                      type="text"
                      value={withinFilter}
                      onChange={(e) => setWithinFilter(e.target.value)}
                      placeholder="تصفية داخل النتائج..."
                      className="px-3 py-1.5 bg-[#080D18] border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 w-48"
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" />
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as SortMode)}
                      aria-label="ترتيب النتائج"
                      className="px-3 py-1.5 bg-[#080D18] border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400 cursor-pointer"
                    >
                      <option value="relevance">الأكثر ارتباطاً وسرعة تحميل</option>
                      <option value="citations">الأكثر استشهاداً</option>
                      <option value="newest">الأحدث نشراً</option>
                      <option value="oldest">الأقدم نشراً</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-mono tabular-nums">
                  عرض {displayedArticles.length} من أصل {filteredArticles.length} مقالة مجانية متوفرة بصيغة PDF
                </span>
                <span>انقر على أي نقطة في المشهد ثلاثي الأبعاد للانتقال إلى مقالتها</span>
              </div>

              {displayedArticles.length > 0 ? (
                <div className="space-y-3.5">
                  {displayedArticles.map((article, idx) => (
                    <ArticleCard
                      key={article.id}
                      article={article}
                      index={idx}
                      isSelected={selectedArticleId === article.id}
                      isSaved={savedIdSet.has(article.id)}
                      highlightKeywords={searchResponse.extractedKeywords}
                      onSelect={() => setSelectedArticleId(article.id)}
                      onToggleSave={handleToggleSave}
                    />
                  ))}

                  {visibleCount < filteredArticles.length && (
                    <div className="pt-4 flex justify-center">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                        className="px-6 py-2.5 bg-[#0E1628] hover:bg-slate-800 border border-slate-700 text-sm font-medium text-cyan-300 rounded-lg transition-colors cursor-pointer"
                      >
                        عرض المزيد ({filteredArticles.length - visibleCount} مقالة مجانية متبقية)
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-14 text-center border border-slate-800/80 rounded-xl bg-[#0B101D] space-y-2">
                  <p className="text-sm font-medium text-slate-200">
                    لم يتم العثور على مقالات مجانية تطابق شروط التصفية الحالية.
                  </p>
                  <p className="text-xs text-slate-400">
                    جرّب توسيع نطاق السنوات أو إيقاف تصفية مصدر محدد أو استخدام كلمات بحث أوسع.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Connected Scientific Engines Directory (All 22 Sources) */}
        <SourcesOverview
          selectedSources={selectedSources}
          sourceStats={searchResponse?.sourceStats || []}
          onToggleSource={handleToggleSource}
          onSelectAll={handleSelectAllSources}
        />

        {/* Saved Research Library */}
        <section id="saved" className="py-12 border-t border-slate-800/80">
          <div className="flex items-center justify-between gap-4 mb-6">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-100 flex items-center gap-2.5">
                <Bookmark className="w-5 h-5 text-cyan-400" />
                <span>المكتبة المحفوظة ({savedArticles.length})</span>
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                المقالات المجانية التي قمت بحفظها للرجوع إليها وتحميل ملفات PDF لاحقاً.
              </p>
            </div>
            {savedArticles.length > 0 && (
              <button
                type="button"
                onClick={() => setSavedArticles([])}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs text-rose-300 border border-rose-500/30 hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>مسح القائمة</span>
              </button>
            )}
          </div>

          {savedArticles.length > 0 ? (
            <div className="space-y-3.5">
              {savedArticles.map((art, idx) => (
                <ArticleCard
                  key={`saved-${art.id}`}
                  article={art}
                  index={idx}
                  isSelected={false}
                  isSaved={true}
                  onSelect={() => setSelectedArticleId(art.id)}
                  onToggleSave={handleToggleSave}
                />
              ))}
            </div>
          ) : (
            <div className="p-8 rounded-xl border border-slate-800/80 bg-[#0B101D] text-center text-sm text-slate-400">
              لا توجد مقالات محفوظة بعد. اضغط على زر «حفظ» بجانب أي مقالة في نتائج البحث لإضافتها هنا.
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-slate-800/90 bg-[#060910] py-6 mt-auto">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div>
            مدار البحث — محرك بحث علمي عميق يربط {ACADEMIC_SOURCES.length} مصدراً أكاديمياً عالمياً للأبحاث المجانية المفتوحة.
          </div>
          <div className="whitespace-nowrap">
            جميع المقالات المعروضة مجانية ومتوفرة بصيغة PDF
          </div>
        </div>
      </footer>
    </div>
  );
}
