import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { Article } from '../types/research';
import { downloadPdfDirectly, getSafeExternalUrl } from '../utils/safeUrl';

interface ArticleCardProps {
  article: Article;
  index: number;
  isSelected: boolean;
  isSaved: boolean;
  highlightKeywords?: string[];
  onSelect: () => void;
  onToggleSave: (article: Article) => void;
}

function renderHighlightedTitle(title: string, keywords?: string[]): React.ReactNode {
  if (!keywords || keywords.length === 0) return title;
  const escaped = keywords
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return title;

  try {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?:s)?(?![\\p{L}\\p{N}])`, 'giu');
    const parts: React.ReactNode[] = [];
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(title)) !== null) {
      if (match.index > lastIdx) {
        parts.push(title.slice(lastIdx, match.index));
      }
      parts.push(
        <mark
          key={`${match.index}-${match[0]}`}
          className="bg-cyan-500/20 text-cyan-200 rounded px-0.5 font-bold"
        >
          {match[0]}
        </mark>
      );
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < title.length) parts.push(title.slice(lastIdx));
    return parts.length > 0 ? parts : title;
  } catch {
    return title;
  }
}

type DownloadStatus =
  | { state: 'idle' }
  | { state: 'downloading'; text: string }
  | { state: 'success'; text: string; blobUrl: string; filename: string }
  | { state: 'browser_direct'; text: string; directUrl: string }
  | { state: 'paid'; text: string };

export const ArticleCard: React.FC<ArticleCardProps> = ({
  article,
  index,
  isSelected,
  isSaved,
  highlightKeywords,
  onSelect,
  onToggleSave,
}) => {
  const [downloadStatus, setDownloadStatus] = useState<DownloadStatus>({ state: 'idle' });
  const [showAbstract, setShowAbstract] = useState(false);
  const [copiedDoi, setCopiedDoi] = useState(false);

  // Clean up any generated object URL when unmounting or replacing
  useEffect(() => {
    const urlToClean = downloadStatus.state === 'success' ? downloadStatus.blobUrl : null;
    return () => {
      if (urlToClean) URL.revokeObjectURL(urlToClean);
    };
  }, [downloadStatus]);

  const safeArticleUrl = getSafeExternalUrl(article.url);
  const safeDoiUrl = article.doi ? getSafeExternalUrl(`https://doi.org/${article.doi}`) : null;
  const googleScholarUrl = `https://scholar.google.com/scholar?q=${encodeURIComponent(
    article.doi || article.title
  )}`;

  const handleCopyDoi = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!article.doi) return;
    try {
      await navigator.clipboard.writeText(article.doi);
      setCopiedDoi(true);
      window.setTimeout(() => setCopiedDoi(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleDirectDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (downloadStatus.state === 'downloading') return;
    if (!article.pdfUrl) {
      setDownloadStatus({
        state: 'paid',
        text: 'لا يتوفر رابط PDF مجاني مباشر لهذه المقالة.',
      });
      return;
    }

    setDownloadStatus({
      state: 'downloading',
      text: 'جاري جلب ملف PDF مباشرة من المستودع المفتوح...',
    });

    const dl = await downloadPdfDirectly({
      pdfUrl: article.pdfUrl,
      pdfCandidates: article.pdfCandidates || [article.pdfUrl],
      doi: article.doi,
      filenameHint: article.title,
    });

    if (dl.ok && dl.blobUrl && dl.filename) {
      setDownloadStatus({
        state: 'success',
        text: dl.message,
        blobUrl: dl.blobUrl,
        filename: dl.filename,
      });
      return;
    }

    if (dl.browserDirectUrl) {
      setDownloadStatus({
        state: 'browser_direct',
        text: dl.message,
        directUrl: dl.browserDirectUrl,
      });
      return;
    }

    setDownloadStatus({
      state: 'paid',
      text:
        dl.message ||
        'هذه المقالة غير مجانية (مدفوعة) ولا يمكن تحميلها بشكل مباشر.',
    });
  };

  return (
    <article
      id={`article-${article.id}`}
      onClick={onSelect}
      className={`group rounded-xl border p-5 transition-colors duration-150 ${
        isSelected
          ? 'bg-[#101A2E] border-cyan-500/70'
          : 'bg-[#0C1220] border-slate-800/90 hover:border-slate-700'
      }`}
    >
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
        {/* Main Editorial Content */}
        <div className="flex-1 min-w-0">
          {/* Quiet unboxed metadata line with typographic separators (zero pills) */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
            <span className="font-mono tabular-nums text-slate-500">
              {String(index + 1).padStart(2, '0')}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-cyan-400 font-medium">
              {article.foundInSources.join(' / ')}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              تاريخ النشر: {article.publishedDate || article.year || 'غير محدد'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              الاستشهادات:{' '}
              {article.citationCount !== null
                ? article.citationCount.toLocaleString('en-US')
                : '—'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                article.directStreamReady
                  ? 'text-emerald-400 font-medium'
                  : 'text-cyan-300/90 font-medium'
              }
            >
              {article.directStreamReady ? 'مجانية · تحميل PDF مباشر' : 'مجانية · PDF مفتوح'}
            </span>
            {article.relevanceScore > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-cyan-300 font-medium">
                  تطابق {article.relevanceScore}%
                </span>
              </>
            )}
          </div>

          {/* Article Title */}
          <h3 className="mt-2.5 text-base sm:text-lg font-bold text-slate-100 leading-snug">
            {safeArticleUrl ? (
              <a
                href={safeArticleUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="hover:text-cyan-300 transition-colors"
              >
                {renderHighlightedTitle(article.title, highlightKeywords)}
              </a>
            ) : (
              renderHighlightedTitle(article.title, highlightKeywords)
            )}
          </h3>

          {/* Authors & Journal Venue */}
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 leading-relaxed">
            {article.authors.length > 0 && (
              <span className="text-slate-300">
                {article.authors.slice(0, 4).join('، ')}
                {article.authors.length > 4 ? ' وآخرون' : ''}
              </span>
            )}
            {article.authors.length > 0 && article.venue && (
              <span aria-hidden="true" className="text-slate-600">
                /
              </span>
            )}
            {article.venue && <span className="text-slate-400">{article.venue}</span>}
          </div>

          {/* DOI + Article Link + Abstract Toggle */}
          <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            {article.doi && (
              <div className="flex items-center gap-1.5 text-slate-400 font-mono">
                <span className="text-slate-500">DOI:</span>
                <span className="text-slate-300 select-all" dir="ltr">
                  {article.doi}
                </span>
                <button
                  type="button"
                  onClick={handleCopyDoi}
                  className="p-1 text-slate-400 hover:text-cyan-300 transition-colors"
                  title="نسخ معرف DOI"
                >
                  {copiedDoi ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            )}

            {safeArticleUrl && (
              <a
                href={safeArticleUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 hover:underline whitespace-nowrap"
              >
                <span>رابط المقالة</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            {article.abstract && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowAbstract((s) => !s);
                }}
                className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap"
              >
                <span>{showAbstract ? 'إخفاء الملخص' : 'عرض الملخص'}</span>
                {showAbstract ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>

          {showAbstract && article.abstract && (
            <p className="mt-3 pt-3 border-t border-slate-800/80 text-xs sm:text-sm text-slate-300 leading-relaxed">
              {article.abstract}
            </p>
          )}
        </div>

        {/* Action Column: Direct PDF Download & Save */}
        <div className="flex flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleDirectDownload}
            disabled={downloadStatus.state === 'downloading'}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 bg-cyan-500 text-slate-950 hover:bg-cyan-400"
          >
            {downloadStatus.state === 'downloading' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>
              {downloadStatus.state === 'downloading'
                ? 'جاري تحميل PDF...'
                : 'تحميل PDF مباشرة'}
            </span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSave(article);
            }}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isSaved
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-800 bg-[#0A0F1C] text-slate-400 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            {isSaved ? (
              <BookmarkCheck className="w-3.5 h-3.5" />
            ) : (
              <Bookmark className="w-3.5 h-3.5" />
            )}
            <span>{isSaved ? 'محفوظة' : 'حفظ'}</span>
          </button>
        </div>
      </div>

      {/* Download Feedback Banner */}
      {downloadStatus.state !== 'idle' && (
        <div
          className={`mt-4 pt-3 border-t text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            downloadStatus.state === 'paid'
              ? 'border-amber-500/30 text-amber-300'
              : downloadStatus.state === 'success'
                ? 'border-emerald-500/30 text-emerald-300'
                : 'border-cyan-500/30 text-cyan-200'
          }`}
        >
          <div className="flex items-start gap-2 leading-relaxed">
            {downloadStatus.state === 'paid' && (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            )}
            {downloadStatus.state === 'success' && (
              <Check className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
            )}
            {downloadStatus.state === 'downloading' && (
              <Loader2 className="w-4 h-4 shrink-0 mt-0.5 animate-spin text-cyan-400" />
            )}
            <span>{downloadStatus.text}</span>
          </div>

          {downloadStatus.state === 'success' && (
            <a
              href={downloadStatus.blobUrl}
              download={downloadStatus.filename}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>حفظ الملف مرة أخرى</span>
            </a>
          )}

          {downloadStatus.state === 'browser_direct' && (
            <a
              href={downloadStatus.directUrl}
              target="_blank"
              rel="noopener noreferrer"
              download
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-md font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تحميل PDF مباشرة من المتصفح</span>
            </a>
          )}

          {downloadStatus.state === 'paid' && (
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {safeDoiUrl && (
                <a
                  href={safeDoiUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 text-slate-200 hover:text-cyan-300 underline underline-offset-4 whitespace-nowrap"
                >
                  <span>صفحة الناشر (DOI)</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <a
                href={googleScholarUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 text-slate-200 hover:text-cyan-300 underline underline-offset-4 whitespace-nowrap"
              >
                <span>فحص في الباحث العلمي</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>
      )}
    </article>
  );
};
