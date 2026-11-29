import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createServer as createViteServer } from 'vite';
import {
  extractDoiAndInspectArticle,
  performDeepSearch,
  rankPdfCandidates,
  resolveOpenAccessPdf,
} from './src/server/academicEngines.js';
import { safeFetch, sanitizePdfFilename } from './src/server/urlSafety.js';
import { ACADEMIC_SOURCES, SearchSourceId } from './src/types/research.js';

const PORT = 3000;
const VALID_SOURCE_IDS = new Set<string>(ACADEMIC_SOURCES.map((s) => s.id));
const MAX_PDF_BYTES = 35 * 1024 * 1024; // 35 MB cap

interface StreamAttemptResult {
  ok: true;
  firstChunk: Uint8Array;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  resolvedUrl: string;
}

interface StreamAttemptFailure {
  ok: false;
  discoveredPdfUrl?: string;
}

/**
 * Attempts to fetch a candidate URL and verify genuine %PDF magic bytes.
 * If the page is an HTML splash page containing citation_pdf_url, returns it so caller can follow it.
 */
async function tryOpenPdfStream(
  candidateUrl: string
): Promise<StreamAttemptResult | StreamAttemptFailure> {
  try {
    const { response, finalUrl } = await safeFetch(candidateUrl, {
      headers: {
        Accept: 'application/pdf,application/octet-stream;q=0.9,text/html;q=0.4,*/*;q=0.2',
      },
      timeoutMs: 14000,
      maxRedirects: 6,
    });

    if (!response.ok || !response.body) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      return { ok: false };
    }

    const contentLength = Number(response.headers.get('content-length') || '0');
    if (contentLength > MAX_PDF_BYTES) {
      try {
        await response.body.cancel();
      } catch {
        // ignore
      }
      return { ok: false };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const reader = response.body.getReader();
    const firstRead = await reader.read();

    if (firstRead.done || !firstRead.value || firstRead.value.length < 4) {
      return { ok: false };
    }

    const headerProbe = Buffer.from(firstRead.value.slice(0, 24)).toString('ascii');
    if (headerProbe.includes('%PDF')) {
      return {
        ok: true,
        firstChunk: firstRead.value,
        reader,
        resolvedUrl: finalUrl,
      };
    }

    // If an OA repository returned an HTML landing page, check <meta name="citation_pdf_url">
    if (contentType.includes('text/html')) {
      const chunks: Uint8Array[] = [firstRead.value];
      let collected = firstRead.value.length;
      while (collected < 64_000) {
        const next = await reader.read();
        if (next.done || !next.value) break;
        chunks.push(next.value);
        collected += next.value.length;
      }
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      const html = Buffer.concat(chunks).toString('utf8');
      const metaPdf =
        html.match(/<meta[^>]+name=["']citation_pdf_url["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_pdf_url["']/i)?.[1];
      if (metaPdf) {
        try {
          const abs = new URL(metaPdf, finalUrl).toString();
          if (abs !== candidateUrl && /^https?:\/\//i.test(abs)) {
            return { ok: false, discoveredPdfUrl: abs };
          }
        } catch {
          // ignore malformed relative url
        }
      }
      return { ok: false };
    }

    // Non-PDF stream
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

async function handlePdfDownloadRequest(
  req: express.Request,
  res: express.Response,
  params: {
    pdfUrl: string;
    pdfCandidates: string[];
    doi: string | null;
    filename: string;
  }
) {
  try {
    const queue = rankPdfCandidates([params.pdfUrl, ...params.pdfCandidates]);
    const tried = new Set<string>();

    const tryQueue = async (urls: string[]): Promise<StreamAttemptResult | null> => {
      for (const u of urls) {
        if (tried.has(u)) continue;
        tried.add(u);
        const attempt = await tryOpenPdfStream(u);
        if (attempt.ok) return attempt;
        if (attempt.discoveredPdfUrl && !tried.has(attempt.discoveredPdfUrl)) {
          tried.add(attempt.discoveredPdfUrl);
          const second = await tryOpenPdfStream(attempt.discoveredPdfUrl);
          if (second.ok) return second;
        }
      }
      return null;
    };

    // Pass 1: Try all provided PDF mirrors (Tier 1 direct repositories first!)
    let streamResult = await tryQueue(queue);

    // Pass 2: If blocked/failed and DOI exists, query Unpaywall + OpenAlex + HAL + S2 live for alternative mirrors
    let discoveredExtra: string[] = [];
    if (!streamResult && params.doi) {
      const resolved = await resolveOpenAccessPdf(params.doi, params.filename);
      if (resolved.pdfCandidates.length > 0) {
        discoveredExtra = resolved.pdfCandidates;
        streamResult = await tryQueue(resolved.pdfCandidates);
      }
    }

    if (streamResult) {
      const { asciiName, utf8Name } = sanitizePdfFilename(params.filename);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');

      let firstChunkPending = true;
      let totalBytes = streamResult.firstChunk.length;
      const { reader, firstChunk } = streamResult;

      const nodeStream = new Readable({
        async read() {
          try {
            if (firstChunkPending) {
              firstChunkPending = false;
              this.push(Buffer.from(firstChunk));
              return;
            }
            const { done, value } = await reader.read();
            if (done) {
              this.push(null);
              return;
            }
            totalBytes += value.length;
            if (totalBytes > MAX_PDF_BYTES) {
              await reader.cancel();
              this.destroy(new Error('PDF size limit exceeded'));
              return;
            }
            this.push(Buffer.from(value));
          } catch (streamErr) {
            this.destroy(streamErr as Error);
          }
        },
      });

      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });

      nodeStream.pipe(res);
      return;
    }

    // Pass 3: If every server-side mirror was Cloudflare-blocked on an Open Access PDF URL,
    // return the best verified direct OA PDF URL so the user's own browser can download it directly.
    const allKnown = rankPdfCandidates([...queue, ...discoveredExtra]);
    const browserDirectUrl = allKnown[0] || null;

    if (browserDirectUrl) {
      return res.status(422).json({
        paid: false,
        reason: 'browser_direct',
        browserDirectUrl,
        error:
          'خادم الناشر يطلب التحميل عبر متصفحك مباشرة (حماية Cloudflare) — اضغط زر التحميل المباشر من المتصفح أدناه.',
      });
    }

    return res.status(422).json({
      paid: true,
      error:
        'هذه المقالة غير مجانية (مدفوعة) ولا يتوفر لها رابط ملف PDF مجاني مباشر.',
    });
  } catch (err: any) {
    console.error('Download PDF proxy error:', err?.message || err);
    return res.status(422).json({
      paid: true,
      error: 'تعذر تحميل ملف PDF مباشرة من المصدر حالياً.',
    });
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', sources: ACADEMIC_SOURCES.length });
  });

  // Deep multi-engine scientific article search (Free Open-Access PDFs only by default)
  app.get('/api/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q || q.length < 2) {
        return res
          .status(400)
          .json({ error: 'يرجى إدخال عنوان بحث أو كلمات مفتاحية (حرفان على الأقل).' });
      }
      if (q.length > 350) {
        return res.status(400).json({ error: 'نص البحث طويل جداً (الحد الأقصى 350 حرفاً).' });
      }

      const rawFrom = typeof req.query.yearFrom === 'string' ? req.query.yearFrom.trim() : '';
      const rawTo = typeof req.query.yearTo === 'string' ? req.query.yearTo.trim() : '';
      const yearFrom = rawFrom && /^\d{4}$/.test(rawFrom) ? Number(rawFrom) : null;
      const yearTo = rawTo && /^\d{4}$/.test(rawTo) ? Number(rawTo) : null;

      if (yearFrom && yearTo && yearFrom > yearTo) {
        return res
          .status(400)
          .json({ error: 'سنة البداية يجب أن تكون أقل من أو تساوي سنة النهاية.' });
      }

      const rawSources = typeof req.query.sources === 'string' ? req.query.sources : '';
      const sources = rawSources
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is SearchSourceId => VALID_SOURCE_IDS.has(s));

      const rawSort = typeof req.query.sort === 'string' ? req.query.sort : 'relevance';
      const sort =
        rawSort === 'citations' || rawSort === 'newest' || rawSort === 'oldest'
          ? rawSort
          : 'relevance';

      const result = await performDeepSearch({
        query: q,
        yearFrom,
        yearTo,
        sources,
        sort,
        freeOnly: true,
      });

      return res.json(result);
    } catch (err) {
      console.error('Search route error:', err);
      return res.status(500).json({ error: 'حدث خطأ أثناء تنفيذ البحث العميق. حاول مجدداً.' });
    }
  });

  // Extract DOI from URL or raw DOI & check direct open-access PDF
  app.post('/api/extract-doi', async (req, res) => {
    try {
      const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
      if (!input || input.length < 5) {
        return res.status(400).json({ error: 'يرجى إدخال رابط المقالة أو معرف DOI صالح.' });
      }
      if (input.length > 1200) {
        return res.status(400).json({ error: 'الرابط المُدخل طويل جداً.' });
      }

      const result = await extractDoiAndInspectArticle(input);
      return res.json(result);
    } catch (err) {
      console.error('Extract DOI error:', err);
      return res.status(500).json({ error: 'تعذر تحليل رابط المقالة حالياً.' });
    }
  });

  // Resolve legal open-access PDF URLs for any article on demand
  app.post('/api/resolve-pdf', async (req, res) => {
    try {
      const doi = typeof req.body?.doi === 'string' ? req.body.doi.trim() : null;
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : null;
      const result = await resolveOpenAccessPdf(doi, title);
      return res.json(result);
    } catch (err) {
      console.error('Resolve PDF error:', err);
      return res.status(500).json({
        available: false,
        paid: true,
        pdfUrl: null,
        pdfCandidates: [],
        pdfSource: null,
        message: 'تعذر التحقق من توفر ملف PDF لهذه المقالة حالياً.',
        doiUrl: null,
      });
    }
  });

  // POST Direct PDF binary download proxy (supports full candidate fallback list + DOI live resolution)
  app.post('/api/download-pdf', async (req, res) => {
    const pdfUrl = typeof req.body?.pdfUrl === 'string' ? req.body.pdfUrl.trim() : '';
    const pdfCandidates = Array.isArray(req.body?.pdfCandidates)
      ? req.body.pdfCandidates.filter((u: unknown): u is string => typeof u === 'string').slice(0, 12)
      : [];
    const doi = typeof req.body?.doi === 'string' ? req.body.doi.trim() : null;
    const filename = typeof req.body?.filename === 'string' ? req.body.filename : 'article';

    if (!pdfUrl && pdfCandidates.length === 0 && !doi) {
      return res.status(400).json({ error: 'رابط ملف PDF مفقود.' });
    }

    return handlePdfDownloadRequest(req, res, { pdfUrl, pdfCandidates, doi, filename });
  });

  // GET Direct PDF binary download proxy (allows direct <a href="/api/download-pdf?..."> download)
  app.get('/api/download-pdf', async (req, res) => {
    const pdfUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const doi = typeof req.query.doi === 'string' ? req.query.doi.trim() : null;
    const filename = typeof req.query.filename === 'string' ? req.query.filename : 'article';

    if (!pdfUrl && !doi) {
      return res.status(400).json({ error: 'رابط ملف PDF مفقود.' });
    }

    return handlePdfDownloadRequest(req, res, {
      pdfUrl,
      pdfCandidates: [],
      doi,
      filename,
    });
  });

  const isProd =
    process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve('dist/index.html'));
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Madar Al-Bahth server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
