import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Search,
} from 'lucide-react';
import { DoiExtractResponse } from '../types/research';
import { downloadPdfDirectly, getSafeExternalUrl } from '../utils/safeUrl';

const SAMPLE_LINKS = [
  {
    label: 'ورقة مفتوحة (arXiv Attention)',
    value: 'https://arxiv.org/abs/1706.03762',
  },
  {
    label: 'مقالة PLOS مجانية (PDF مباشر)',
    value: '10.1371/journal.pone.0245836',
  },
  {
    label: 'مقالة Elsevier لها نسخة مفتوحة',
    value: '10.1016/j.compag.2018.02.016',
  },
];

export const DoiExtractorPanel: React.FC = () => {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DoiExtractResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadFeedback, setDownloadFeedback] = useState<{
    ok: boolean;
    message: string;
    blobUrl?: string | null;
    filename?: string;
    browserDirectUrl?: string | null;
  } | null>(null);

  useEffect(() => {
    const urlToRevoke = downloadFeedback?.blobUrl;
    return () => {
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [downloadFeedback]);

  const runExtraction = async (rawValue?: string) => {
    const target = (rawValue ?? input).trim();
    if (!target) {
      setError('يرجى لصق رابط المقالة أو إدخال معرف DOI أولاً.');
      return;
    }

    setLoading(true);
    setError(null);
    setDownloadFeedback(null);

    try {
      const res = await fetch('/api/extract-doi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: target }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'تعذر تحليل الرابط المدخل.');
        setResult(null);
      } else {
        setResult(data as DoiExtractResponse);
      }
    } catch {
      setError('حدث خطأ في الاتصال بالخادم أثناء استخراج معرف DOI.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runExtraction();
  };

  const handleCopyDoi = async () => {
    if (!result?.doi) return;
    try {
      await navigator.clipboard.writeText(result.doi);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleDirectDownload = async () => {
    if (!result?.pdfUrl || downloading) return;
    setDownloading(true);
    setDownloadFeedback(null);

    const dl = await downloadPdfDirectly({
      pdfUrl: result.pdfUrl,
      pdfCandidates: result.pdfCandidates || [result.pdfUrl],
      doi: result.doi,
      filenameHint: result.article?.title || result.doi || 'article',
    });

    setDownloadFeedback({
      ok: dl.ok,
      message: dl.message,
      blobUrl: dl.blobUrl,
      filename: dl.filename,
      browserDirectUrl: dl.browserDirectUrl,
    });
    setDownloading(false);
  };

  const safeDoiUrl = getSafeExternalUrl(result?.manualLinks?.doiUrl);
  const safeScholarUrl = getSafeExternalUrl(result?.manualLinks?.googleScholarUrl);
  const safeUnpaywallUrl = getSafeExternalUrl(result?.manualLinks?.unpaywallUrl);

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="space-y-3">
        <label htmlFor="doi-url-input" className="block text-sm font-medium text-slate-200">
          أدخل رابط المقالة العلمية أو معرف DOI مباشرة
        </label>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Link2 className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="doi-url-input"
              type="text"
              dir="ltr"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="https://www.nature.com/articles/... أو 10.1016/..."
              className="w-full pr-10 pl-4 py-3 bg-[#090E1A] border border-slate-700/90 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-5 py-3 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            <span>{loading ? 'جاري الجلب...' : 'استخراج DOI وفحص PDF'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-400">
          <span>أمثلة سريعة:</span>
          {SAMPLE_LINKS.map((sample) => (
            <button
              key={sample.value}
              type="button"
              onClick={() => {
                setInput(sample.value);
                runExtraction(sample.value);
              }}
              className="px-2.5 py-1 bg-[#0F172A] hover:bg-slate-800 border border-slate-800 hover:border-slate-700 text-slate-300 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              {sample.label}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-slate-800 bg-[#0B1120] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-800/80">
            <div className="space-y-1">
              <div className="text-xs text-slate-400">معرف المقالة المُستخرج (DOI)</div>
              {result.doi ? (
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono text-sm font-semibold text-cyan-300 select-all"
                    dir="ltr"
                  >
                    {result.doi}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyDoi}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>نسخ</span>
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <div className="text-sm text-amber-300">لم يتم العثور على DOI داخل الرابط</div>
              )}
            </div>

            {result.isFreePdf && result.pdfUrl ? (
              <button
                type="button"
                onClick={handleDirectDownload}
                disabled={downloading}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {downloading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>{downloading ? 'جاري التحميل المباشر...' : 'تحميل ملف PDF مباشرة'}</span>
              </button>
            ) : (
              <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>المقالة غير مجانية (مدفوعة)</span>
              </div>
            )}
          </div>

          {result.article && (
            <div className="space-y-2">
              <h4 className="text-base font-bold text-slate-100 leading-snug">
                {result.article.title}
              </h4>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                <span>
                  تاريخ النشر: {result.article.publishedDate || result.article.year || '—'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  الاستشهادات:{' '}
                  {result.article.citationCount !== null
                    ? result.article.citationCount.toLocaleString('en-US')
                    : '—'}
                </span>
                {result.article.venue && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-sans text-slate-300">{result.article.venue}</span>
                  </>
                )}
              </div>
              {result.article.authors.length > 0 && (
                <p className="text-xs text-slate-400">
                  الباحثون: {result.article.authors.join('، ')}
                </p>
              )}
            </div>
          )}

          <div
            className={`text-xs leading-relaxed pt-3 border-t ${
              result.isFreePdf
                ? 'border-emerald-500/20 text-emerald-300'
                : 'border-amber-500/25 text-amber-200/90'
            }`}
          >
            <p>{result.statusMessage}</p>

            {downloadFeedback && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <span
                  className={
                    downloadFeedback.ok ? 'text-emerald-300 font-medium' : 'text-cyan-200'
                  }
                >
                  {downloadFeedback.message}
                </span>
                {downloadFeedback.ok && downloadFeedback.blobUrl && downloadFeedback.filename && (
                  <a
                    href={downloadFeedback.blobUrl}
                    download={downloadFeedback.filename}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 rounded-md font-medium whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>حفظ الملف مرة أخرى</span>
                  </a>
                )}
                {!downloadFeedback.ok && downloadFeedback.browserDirectUrl && (
                  <a
                    href={downloadFeedback.browserDirectUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    download
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-md font-semibold whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تحميل PDF مباشرة من المتصفح</span>
                  </a>
                )}
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-4 text-slate-300">
              {safeDoiUrl && (
                <a
                  href={safeDoiUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-cyan-300 underline underline-offset-4"
                >
                  <span>فتح رابط DOI الرسمي</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {safeUnpaywallUrl && (
                <a
                  href={safeUnpaywallUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-cyan-300 underline underline-offset-4"
                >
                  <span>فحص النسخ المفتوحة (Unpaywall)</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {safeScholarUrl && (
                <a
                  href={safeScholarUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-cyan-300 underline underline-offset-4"
                >
                  <span>البحث اليدوي في Google Scholar</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
