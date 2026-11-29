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

/**
 * Downloads a PDF directly through our backend multi-mirror proxy as a Blob
 * without navigating away from the page.
 */
export async function downloadPdfDirectly(
  options: DirectDownloadOptions
): Promise<DirectDownloadResult> {
  try {
    const response = await fetch('/api/download-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pdfUrl: options.pdfUrl,
        pdfCandidates: options.pdfCandidates || [],
        doi: options.doi || null,
        filename: options.filenameHint,
      }),
    });

    if (!response.ok) {
      let errMsg = 'هذه المقالة غير مجانية (مدفوعة) ولا يمكن تحميلها بشكل مباشر.';
      let paid = true;
      let browserDirectUrl: string | null = null;
      try {
        const data = await response.json();
        if (data?.error) errMsg = data.error;
        if (typeof data?.paid === 'boolean') paid = data.paid;
        if (data?.reason === 'browser_direct' && data?.browserDirectUrl) {
          browserDirectUrl = getSafeExternalUrl(data.browserDirectUrl);
          paid = false;
        }
      } catch {
        // ignore JSON parse failure
      }
      return { ok: false, paid, browserDirectUrl, message: errMsg };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('pdf') && !contentType.includes('octet-stream')) {
      return {
        ok: false,
        paid: true,
        message: 'المصدر لم يُرجع ملف PDF صالح للتحميل المباشر.',
      };
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength < 1024) {
      return {
        ok: false,
        paid: true,
        message: 'الملف المستلم فارغ أو محمي ولا يمكن حفظه كملف PDF.',
      };
    }

    const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
    const filename = formatFilename(options.filenameHint);
    const blobUrl = URL.createObjectURL(blob);

    // Trigger immediate browser file download
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();

    const sizeMb = (arrayBuffer.byteLength / (1024 * 1024)).toFixed(2);
    return {
      ok: true,
      blobUrl,
      filename,
      byteSize: arrayBuffer.byteLength,
      message: `تم جلب وتحميل ملف PDF مباشرة (${sizeMb} MB).`,
    };
  } catch {
    return {
      ok: false,
      paid: false,
      browserDirectUrl: getSafeExternalUrl(options.pdfUrl),
      message: 'تعذر إكمال التحميل عبر الخادم. يمكنك التحميل المباشر من المتصفح أدناه.',
    };
  }
}
