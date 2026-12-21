import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react';
import { renderPdfPage } from '../api';

const MAX_CACHE_ENTRIES = 28;

// Module-level LRU cache of rendered page images, shared between mounts so
// flipping back to a recently viewed page (or zoom level) is instant.
const pageCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

function renderWidthForZoom(zoom: number): number {
  // Allow sharper output for large "fit to screen" pages and smaller files for
  // zoomed-out overviews.
  return Math.max(480, Math.min(3200, Math.round(1200 * (zoom / 100))));
}

function cacheKey(path: string, pageIndex: number, width: number): string {
  return `${path}|${pageIndex}|${width}`;
}

function cacheGet(key: string): string | undefined {
  const value = pageCache.get(key);
  if (value !== undefined) {
    // Re-insert to move the entry to the most-recently-used end.
    pageCache.delete(key);
    pageCache.set(key, value);
  }
  return value;
}

function cacheSet(key: string, value: string): void {
  if (pageCache.has(key)) pageCache.delete(key);
  while (pageCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = pageCache.keys().next().value;
    if (oldest === undefined) break;
    pageCache.delete(oldest);
  }
  pageCache.set(key, value);
}

function loadPdfPage(
  path: string,
  pageIndex: number,
  width: number,
  priority = true
): Promise<string> {
  const key = cacheKey(path, pageIndex, width);
  const cached = cacheGet(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = renderPdfPage(path, pageIndex, width, priority).then(
    (url) => {
      cacheSet(key, url);
      inflight.delete(key);
      return url;
    },
    (error) => {
      inflight.delete(key);
      throw error;
    }
  );
  inflight.set(key, request);
  return request;
}

/**
 * Warm the cache for neighbouring pages so the next turn feels instant.
 * Failures are silent — a page renders its own error state if it is visited.
 */
export function prefetchPdfPages(
  path: string,
  pageIndexes: number[],
  pageCount: number | undefined,
  zoom: number
): void {
  const width = renderWidthForZoom(zoom);
  for (const pageIndex of pageIndexes) {
    if (pageIndex < 0) continue;
    if (pageCount !== undefined && pageIndex >= pageCount) continue;
    const key = cacheKey(path, pageIndex, width);
    if (pageCache.has(key) || inflight.has(key)) continue;
    void loadPdfPage(path, pageIndex, width, false).catch(() => {
      // Ignored: prefetching is a best-effort optimisation.
    });
  }
}

export type PdfPageStatus = 'loading' | 'ready' | 'error';

export interface PdfPageRenderState {
  path: string;
  pageIndex: number;
  status: PdfPageStatus;
  error?: string;
  /** Width / height of the rendered page, once its image has loaded. */
  aspectRatio?: number;
}

interface PdfPageViewProps {
  path: string;
  pageIndex: number;
  zoom: number;
  pageCount?: number;
  onRenderState?: (state: PdfPageRenderState) => void;
}

/** Renders the real PDF page canvas through the bundled pdfium engine. */
export const PdfPageView: React.FC<PdfPageViewProps> = ({
  path,
  pageIndex,
  zoom,
  pageCount,
  onRenderState,
}) => {
  const renderWidth = renderWidthForZoom(zoom);
  const key = cacheKey(path, pageIndex, renderWidth);
  const [shown, setShown] = useState<{ key: string; src: string } | null>(() => {
    const cached = cacheGet(key);
    return cached !== undefined ? { key, src: cached } : null;
  });
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shownAspect, setShownAspect] = useState<{ key: string; ratio: number } | null>(null);
  const onRenderStateRef = useRef(onRenderState);
  onRenderStateRef.current = onRenderState;

  // A cached page (for example one warmed by prefetch) is shown immediately on
  // the very first render after a page turn, with no loading flash.
  const readySrc = shown?.key === key ? shown.src : pageCache.get(key);
  const ready = readySrc !== undefined;
  const failed = !ready && error?.key === key;
  // Keep the last painted page around (dimmed) until the new one is ready.
  const previousSrc = shown && shown.key !== key ? shown.src : null;

  // Load the image for the current page.
  useEffect(() => {
    let cancelled = false;
    const cached = cacheGet(key);
    setError((prev) => (prev ? null : prev));
    if (cached !== undefined) {
      setShown((prev) => (prev && prev.key === key && prev.src === cached ? prev : { key, src: cached }));
      return;
    }
    loadPdfPage(path, pageIndex, renderWidth, true)
      .then((url) => {
        if (!cancelled) setShown({ key, src: url });
      })
      .catch((err) => {
        if (!cancelled) {
          setError({ key, message: err instanceof Error ? err.message : String(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, path, pageIndex, renderWidth, attempt]);

  // Tell the reader whether the current page is still rendering, painted, or
  // failed so it can show (and clear) its own toolbar loading state.
  useEffect(() => {
    const callback = onRenderStateRef.current;
    if (!callback) return;
    const aspectRatio = shownAspect?.key === key ? shownAspect.ratio : undefined;
    if (ready) {
      callback({ path, pageIndex, status: 'ready', aspectRatio });
    } else if (failed) {
      callback({ path, pageIndex, status: 'error', error: error?.message });
    } else {
      callback({ path, pageIndex, status: 'loading' });
    }
  }, [ready, failed, path, pageIndex, key, error?.message, shownAspect]);

  // Once the visible page is ready, quietly render its neighbours.
  useEffect(() => {
    if (!ready) return;
    prefetchPdfPages(path, [pageIndex + 1, pageIndex - 1], pageCount, zoom);
  }, [ready, path, pageIndex, pageCount, zoom]);

  const maxWidth = Math.round(760 * (zoom / 100));

  if (failed) {
    return (
      <div
        className="w-full rounded-lg border border-dashed border-[#D6D0C4] bg-white/70 px-6 py-10 text-center"
        style={{ maxWidth: `${maxWidth}px` }}
        role="alert"
      >
        <AlertTriangle className="w-5 h-5 mx-auto text-[#9E5A36]" />
        <div className="mt-2 text-[13px] font-medium text-[#3D3A34]">
          This page could not be rendered
        </div>
        <div className="mt-1 text-[12px] text-[#7A7468] break-words">{error?.message}</div>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="mt-3 inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F6F3EE] text-[12px] font-medium text-[#3D3A34] transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Try again
        </button>
      </div>
    );
  }

  if (ready && readySrc !== undefined) {
    return (
      <img
        key={key}
        src={readySrc}
        alt={`Page ${pageIndex + 1}`}
        draggable={false}
        onLoad={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) {
            setShownAspect((prev) =>
              prev && prev.key === key && Math.abs(prev.ratio - naturalWidth / naturalHeight) < 1e-4
                ? prev
                : { key, ratio: naturalWidth / naturalHeight }
            );
          }
        }}
        className="w-full h-auto rounded-[3px] sheet-shadow bg-white quire-page-enter"
        style={{ maxWidth: `${maxWidth}px` }}
      />
    );
  }

  // Loading: keep the previous page visible (dimmed) or show a paper skeleton,
  // with an explicit label so the wait never feels like a frozen app.
  return (
    <div
      className="relative w-full"
      style={{ maxWidth: `${maxWidth}px` }}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      {previousSrc ? (
        <img
          src={previousSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="w-full h-auto rounded-[3px] sheet-shadow bg-white opacity-45"
        />
      ) : (
        <div
          className="w-full rounded-[3px] sheet-shadow bg-[#EFEAE1] quire-page-skeleton"
          style={{ aspectRatio: '0.77' }}
        />
      )}
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <div className="inline-flex items-center gap-3 rounded-2xl bg-white/95 border border-[#E3DFD5] shadow-[0_18px_50px_-18px_rgba(28,27,24,0.38)] px-5 py-4 text-left">
          <span className="relative flex items-center justify-center w-9 h-9 shrink-0">
            <span className="absolute inset-0 rounded-full border-2 border-[#23423A] opacity-20" />
            <Loader2 className="w-5 h-5 animate-spin text-[#23423A]" />
          </span>
          <div>
            <div className="text-[13px] font-medium text-[#1C1B18] leading-tight">
              Rendering page {pageIndex + 1}
            </div>
            <div className="text-[11.5px] text-[#7A7468] leading-relaxed mt-0.5">
              Preparing the page image…
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
