/**
 * Validates that an external link uses only http: or https: schemes.
 */
export function getSafeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export interface DirectDownloadOptions {
  pdfUrl: string;
  pdfCandidates?: string[];
  doi?: string | null;
  filenameHint: string;
}

export interface DirectDownloadResult {
  ok: boolean;
  paid?: boolean;
  browserDirectUrl?: string | null;
  blobUrl?: string | null;
  filename?: string;
  byteSize?: number;
  message: string;
}

function formatFilename(hint: string): string {
  const cleanName =
    hint
      .replace(/[^\p{L}\p{N}\s._-]/gu, '')
      .trim()
      .slice(0, 80) || 'research-paper';
  return cleanName.toLowerCase().endsWith('.pdf') ? cleanName : `${cleanName}.pdf`;
}

function triggerAnchorDownload(href: string, filename: string, openBlank = false) {
  const link = document.createElement('a');
  link.href = href;
  if (!openBlank) {
    link.download = filename;
  } else {
    link.target = '_blank';
  }
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Downloads a PDF directly through our backend multi-mirror proxy as a Blob,
 * and seamlessly falls back to direct browser PDF download when deployed on
 * static hosting such as GitHub Pages.
 */
export async function downloadPdfDirectly(
  options: DirectDownloadOptions
): Promise<DirectDownloadResult> {
  const filename = formatFilename(options.filenameHint);
  const safePrimary = getSafeExternalUrl(options.pdfUrl);

  try {
    const response = await fetch('./api/download-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pdfUrl: options.pdfUrl,
        pdfCandidates: options.pdfCandidates || [],
        doi: options.doi || null,
        filename: options.filenameHint,
      }),
    });

    const contentType = (response.headers.get('content-type') || '').toLowerCase();

    // Case 1: Backend server returned genuine PDF binary stream
    if (response.ok && (contentType.includes('pdf') || contentType.includes('octet-stream'))) {
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength >= 1024) {
        const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        triggerAnchorDownload(blobUrl, filename, false);
        const sizeMb = (arrayBuffer.byteLength / (1024 * 1024)).toFixed(2);
        return {
          ok: true,
          blobUrl,
          filename,
          byteSize: arrayBuffer.byteLength,
          message: `تم جلب وتحميل ملف PDF مباشرة (${sizeMb} MB).`,
        };
      }
    }

    // Case 2: Backend responded with structured JSON (e.g., Cloudflare browser_direct or paid)
    if (contentType.includes('application/json')) {
      const data = await response.json();
      if (data?.reason === 'browser_direct' && data?.browserDirectUrl) {
        const safeDirect = getSafeExternalUrl(data.browserDirectUrl);
        return {
          ok: false,
          paid: false,
          browserDirectUrl: safeDirect,
          message:
            data.error ||
            'خادم الناشر يطلب التحميل عبر متصفحك مباشرة — اضغط زر التحميل المباشر أدناه.',
        };
      }
      return {
        ok: false,
        paid: data?.paid !== false,
        message:
          data?.error || 'هذه المقالة غير مجانية (مدفوعة) ولا يمكن تحميلها بشكل مباشر.',
      };
    }

    // Case 3: Static hosting (e.g., GitHub Pages returned 404/405 HTML for ./api/download-pdf)
    if (safePrimary) {
      triggerAnchorDownload(safePrimary, filename, true);
      return {
        ok: false,
        paid: false,
        browserDirectUrl: safePrimary,
        message:
          'تم فتح رابط PDF المباشر في المتصفح (وضع الاستضافة الثابتة) — يمكنك أيضاً الضغط على زر التحميل أدناه.',
      };
    }
  } catch {
    if (safePrimary) {
      triggerAnchorDownload(safePrimary, filename, true);
      return {
        ok: false,
        paid: false,
        browserDirectUrl: safePrimary,
        message: 'تم توجيه التحميل مباشرة عبر المتصفح — اضغط زر التحميل أدناه إذا لم يبدأ تلقائياً.',
      };
    }
  }

  return {
    ok: false,
    paid: true,
    message: 'تعذر تحميل ملف PDF مباشرة من المصدر حالياً.',
  };
}
