import React, { useEffect, useState } from 'react';
import type { DocFormat, LibraryDocument } from '../types';
import { FORMAT_META } from '../utils/text';
import { cn } from '../utils/cn';
import { getCoverImage } from '../api';

// Thumbnails are small (≈10–30 KB) and cached per session so scrolling back to
// a card never refetches its cover.
const coverThumbCache = new Map<string, string | null>();
const coverThumbInflight = new Map<string, Promise<string | null>>();

function loadCoverThumbnail(docId: string): Promise<string | null> {
  const cached = coverThumbCache.get(docId);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = coverThumbInflight.get(docId);
  if (pending) return pending;
  const request = getCoverImage(docId)
    .then((url) => {
      coverThumbCache.set(docId, url);
      coverThumbInflight.delete(docId);
      return url;
    })
    .catch(() => {
      coverThumbCache.set(docId, null);
      coverThumbInflight.delete(docId);
      return null;
    });
  coverThumbInflight.set(docId, request);
  return request;
}

function useCoverThumbnail(docId: string | null): string | undefined {
  const [src, setSrc] = useState<string | null | undefined>(() =>
    docId ? coverThumbCache.get(docId) : undefined
  );
  useEffect(() => {
    if (!docId) {
      setSrc(undefined);
      return;
    }
    if (coverThumbCache.has(docId)) {
      setSrc(coverThumbCache.get(docId));
      return;
    }
    let cancelled = false;
    setSrc(undefined);
    void loadCoverThumbnail(docId).then((url) => {
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [docId]);
  return src ?? undefined;
}

export function QuireLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      className={cn('w-6 h-6 shrink-0', className)}
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6.5" fill="#23423A" />
      <path
        d="M7.5 8.6C7.5 7.99 7.99 7.5 8.6 7.5H12.3C13.24 7.5 14 8.26 14 9.2V20.5C14 19.67 13.33 19 12.5 19H8.6C7.99 19 7.5 18.51 7.5 17.9V8.6Z"
        stroke="#FAF9F6"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M20.5 8.6C20.5 7.99 20.01 7.5 19.4 7.5H15.7C14.76 7.5 14 8.26 14 9.2V20.5C14 19.67 14.67 19 15.5 19H19.4C20.01 19 20.5 18.51 20.5 17.9V8.6Z"
        stroke="#FAF9F6"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M17.5 7.5V12L18.8 11L20 12" stroke="#D6B66C" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function FormatBadge({
  format,
  compact = false,
  className,
}: {
  format: DocFormat;
  compact?: boolean;
  className?: string;
}) {
  const m = FORMAT_META[format];
  return (
    <span
      className={cn(
        'inline-flex items-center font-mono uppercase tracking-[0.04em] border rounded-[4px] font-medium leading-none select-none',
        compact ? 'text-[9.5px] px-1.5 py-[3px]' : 'text-[10px] px-1.5 py-[3.5px]',
        m.bg,
        m.text,
        m.border,
        className
      )}
    >
      {m.label}
    </span>
  );
}

interface CoverProps {
  doc: LibraryDocument;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const DocumentCoverInner: React.FC<CoverProps> = ({ doc, size = 'md', className }) => {
  const { cover } = doc;
  const isTiny = size === 'xs' || size === 'sm';
  // Embedded cover art is fetched lazily as a small cached thumbnail.
  const lazyImage = useCoverThumbnail(cover.hasImage && !cover.image ? doc.id : null);
  const coverImage = cover.image ?? lazyImage;

  if (coverImage) {
    if (size === 'xs') {
      return (
        <div
          className={cn(
            'relative w-8 h-10 rounded-[3px] overflow-hidden shrink-0 border border-black/10 bg-[#EAE5DC]',
            className
          )}
        >
          <img
            src={coverImage}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
            draggable={false}
          />
        </div>
      );
    }
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none bg-[#EAE5DC] shadow-[0_2px_8px_rgba(28,27,24,0.12),0_1px_2px_rgba(28,27,24,0.08)] ring-1 ring-black/10',
          className
        )}
      >
        <img
          src={coverImage}
          alt={`${doc.title} cover`}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover"
          draggable={false}
        />
      </div>
    );
  }

  if (size === 'xs') {
    // Crisp miniature thumb for list view / search / backlinks
    return (
      <div
        className={cn(
          'relative w-8 h-10 rounded-[3px] overflow-hidden shrink-0 border border-black/10 flex flex-col justify-between p-1',
          className
        )}
        style={{ backgroundColor: cover.bg, color: cover.fg }}
      >
        <div className="h-[2px] w-full rounded-full" style={{ backgroundColor: cover.accent }} />
        {doc.format === 'xlsx' ? (
          <div className="grid grid-cols-3 gap-[1.5px] opacity-45">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="h-[3px] bg-current rounded-[0.5px]" />
            ))}
          </div>
        ) : doc.format === 'pptx' ? (
          <div className="space-y-[2px]">
            <div className="h-[3px] w-4/5 bg-current opacity-80 rounded-[0.5px]" />
            <div className="h-[2px] w-3/5 bg-current opacity-40 rounded-[0.5px]" />
          </div>
        ) : (
          <div className="space-y-[2px] opacity-55">
            <div className="h-[2px] w-full bg-current" />
            <div className="h-[2px] w-4/5 bg-current" />
            <div className="h-[2px] w-3/5 bg-current" />
          </div>
        )}
        <span className="font-mono text-[5.5px] uppercase tracking-wider opacity-75 leading-none">
          {doc.format}
        </span>
      </div>
    );
  }

  // EPUB: Cloth-bound literary/scholarly press (Fitzcarraldo / NYRB inspired)
  if (cover.variant === 'cloth') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none shadow-[0_2px_8px_rgba(28,27,24,0.12),0_1px_2px_rgba(28,27,24,0.08)] ring-1 ring-black/10 flex flex-col justify-between',
          isTiny ? 'p-2.5' : 'p-4',
          className
        )}
        style={{ backgroundColor: cover.bg, color: cover.fg }}
      >
        <div className="absolute inset-0 cover-grain pointer-events-none" />
        <div className="absolute inset-0 cover-spine pointer-events-none" />
        <div className="relative z-10 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span
              className={cn(
                'font-mono uppercase tracking-[0.16em] opacity-80',
                isTiny ? 'text-[6px]' : 'text-[8.5px]'
              )}
              style={{ color: cover.accent }}
            >
              {cover.imprint}
            </span>
            <span className="w-2 h-[1px]" style={{ backgroundColor: cover.accent }} />
          </div>
          <div className="h-[1px] w-full opacity-30" style={{ backgroundColor: cover.accent }} />
          <p
            className={cn(
              'font-sans uppercase tracking-[0.12em] opacity-85',
              isTiny ? 'text-[6.5px] mt-0.5' : 'text-[9.5px] mt-1'
            )}
          >
            {doc.authors[0]}
          </p>
        </div>

        <div className="relative z-10 my-auto py-2">
          <h4
            className={cn(
              'font-serif font-medium leading-[1.08] tracking-[-0.015em]',
              isTiny ? 'text-[11px]' : size === 'lg' ? 'text-[22px]' : 'text-[18px]'
            )}
          >
            {doc.title}
          </h4>
          {!isTiny && doc.subtitle && (
            <p className="font-serif italic text-[10.5px] leading-[1.3] opacity-75 mt-2 line-clamp-2">
              {doc.subtitle}
            </p>
          )}
        </div>

        <div className="relative z-10 flex items-end justify-between">
          <svg
            viewBox="0 0 64 20"
            className={cn(isTiny ? 'w-7 h-2.5' : 'w-12 h-4', 'opacity-80')}
            fill="none"
          >
            <circle cx="10" cy="10" r="7" stroke={cover.accent} strokeWidth="1.2" />
            <circle cx="24" cy="10" r="7" stroke={cover.accent} strokeWidth="1.2" strokeOpacity="0.65" />
            <line x1="36" y1="10" x2="62" y2="10" stroke={cover.accent} strokeWidth="1" strokeOpacity="0.5" />
          </svg>
          <span className={cn('font-mono opacity-60', isTiny ? 'text-[6px]' : 'text-[8px]')}>
            {doc.year}
          </span>
        </div>
      </div>
    );
  }

  // EPUB: Swiss modernist color-block (MIT Press / Verso inspired)
  if (cover.variant === 'swiss') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none shadow-[0_2px_8px_rgba(28,27,24,0.12)] ring-1 ring-black/10 flex flex-col',
          className
        )}
        style={{ backgroundColor: cover.bg, color: cover.fg }}
      >
        <div className="absolute inset-0 cover-spine pointer-events-none z-20" />
        <div className={cn('relative z-10 flex-1 flex flex-col justify-between', isTiny ? 'p-2.5' : 'p-4')}>
          <div>
            <p className={cn('font-sans font-semibold uppercase tracking-[0.08em]', isTiny ? 'text-[6px]' : 'text-[9px]')}>
              {doc.authors[0]}
            </p>
            <div className="h-[2px] w-8 mt-1.5" style={{ backgroundColor: cover.accent }} />
          </div>
          <h4
            className={cn(
              'font-sans font-bold leading-[1.02] tracking-[-0.03em]',
              isTiny ? 'text-[11px]' : 'text-[19px]'
            )}
          >
            {doc.title}
          </h4>
        </div>
        <div
          className={cn('relative z-10 flex items-center justify-between', isTiny ? 'h-1/3 px-2.5' : 'h-[36%] px-4 py-3')}
          style={{ backgroundColor: cover.accent }}
        >
          <svg viewBox="0 0 80 48" className="h-full w-auto opacity-90" fill="none">
            <rect x="2" y="6" width="22" height="36" fill={cover.fg} fillOpacity="0.92" />
            <circle cx="46" cy="24" r="16" stroke={cover.bg} strokeWidth="5" />
            <rect x="68" y="6" width="8" height="36" fill={cover.fg} fillOpacity="0.35" />
          </svg>
          <span className={cn('font-mono uppercase tracking-[0.14em] opacity-75 self-end', isTiny ? 'text-[5.5px]' : 'text-[7.5px]')}>
            {cover.imprint}
          </span>
        </div>
      </div>
    );
  }

  // EPUB: Architectural minimalist linen cover
  if (cover.variant === 'architectural' || cover.variant === 'editorial') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none shadow-[0_2px_8px_rgba(28,27,24,0.1)] ring-1 ring-black/10 flex flex-col justify-between',
          isTiny ? 'p-2.5' : 'p-4',
          className
        )}
        style={{ backgroundColor: cover.bg, color: cover.fg }}
      >
        <div className="absolute inset-0 cover-spine pointer-events-none" />
        <div className="relative z-10">
          <p className={cn('font-mono uppercase tracking-[0.16em] opacity-60', isTiny ? 'text-[5.5px]' : 'text-[8px]')}>
            {cover.imprint || doc.publisher}
          </p>
          <h4
            className={cn(
              'font-serif font-medium leading-[1.08] tracking-[-0.015em] mt-2',
              isTiny ? 'text-[10.5px]' : 'text-[17px]'
            )}
          >
            {doc.title}
          </h4>
          {!isTiny && (
            <p className="font-sans text-[9.5px] opacity-65 mt-1.5">{doc.authors.join(', ')}</p>
          )}
        </div>
        <div className="relative z-10 mt-auto">
          <svg viewBox="0 0 120 72" className="w-full h-auto" fill="none">
            <path
              d="M10 68V30C10 16.7 20.7 6 34 6C47.3 6 58 16.7 58 30V68"
              stroke={cover.accent}
              strokeWidth="1.6"
            />
            <path
              d="M62 68V30C62 16.7 72.7 6 86 6C99.3 6 110 16.7 110 30V68"
              stroke={cover.accent}
              strokeWidth="1.6"
              strokeOpacity="0.55"
            />
            <line x1="2" y1="68" x2="118" y2="68" stroke={cover.fg} strokeWidth="1.2" strokeOpacity="0.5" />
            <rect x="22" y="34" width="24" height="34" fill={cover.accent} fillOpacity="0.14" />
          </svg>
        </div>
      </div>
    );
  }

  // PDF: Crisp academic paper first-page preview
  if (cover.variant === 'paper') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none bg-white shadow-[0_2px_8px_rgba(28,27,24,0.09)] ring-1 ring-[#DDD8CE] flex flex-col',
          isTiny ? 'p-2.5' : 'p-3.5',
          className
        )}
      >
        <div
          className="h-[3px] w-full rounded-full mb-2.5 shrink-0"
          style={{ backgroundColor: cover.accent }}
        />
        <div className="flex items-center justify-between gap-1 mb-2">
          <span
            className={cn(
              'font-mono uppercase tracking-[0.08em] text-[#6E695E] truncate',
              isTiny ? 'text-[5px]' : 'text-[6.5px]'
            )}
          >
            {cover.imprint}
          </span>
          <span className={cn('font-mono text-[#9A9488] shrink-0', isTiny ? 'text-[5px]' : 'text-[6.5px]')}>
            PDF
          </span>
        </div>
        <h4
          className={cn(
            'font-serif font-semibold text-[#1C1B18] leading-[1.15] tracking-[-0.01em] line-clamp-3',
            isTiny ? 'text-[8.5px]' : 'text-[12px]'
          )}
        >
          {doc.title}
        </h4>
        <p
          className={cn(
            'font-sans text-[#6B665C] mt-1 truncate',
            isTiny ? 'text-[5.5px]' : 'text-[7.5px]'
          )}
        >
          {doc.authors.join(', ')}
        </p>

        {/* Abstract box miniature */}
        <div className={cn('bg-[#F5F3EE] border-l-2 rounded-r-[2px] mt-2.5', isTiny ? 'p-1.5 space-y-1' : 'p-2 space-y-1.5')} style={{ borderColor: cover.accent }}>
          <div className="h-[2.5px] w-full bg-[#B9B3A6] rounded-full" />
          <div className="h-[2.5px] w-[92%] bg-[#C8C3B8] rounded-full" />
          <div className="h-[2.5px] w-[78%] bg-[#C8C3B8] rounded-full" />
        </div>

        {/* Two-column body miniature */}
        <div className="grid grid-cols-2 gap-2 mt-2.5 flex-1 content-start">
          <div className="space-y-[4px]">
            {[100, 94, 98, 86, 95, 70, 96, 88].map((w, i) => (
              <div key={i} className="h-[2.2px] bg-[#DCD7CC] rounded-full" style={{ width: `${w}%` }} />
            ))}
          </div>
          <div className="space-y-[4px]">
            {[95, 100, 82, 92, 98, 90, 64].map((w, i) => (
              <div key={i} className="h-[2.2px] bg-[#DCD7CC] rounded-full" style={{ width: `${w}%` }} />
            ))}
            <div className="h-5 mt-1 rounded-[2px] border border-[#E2DDD2] bg-[#FAF9F5] flex items-end gap-[2px] px-1 pb-0.5">
              <div className="flex-1 h-2 rounded-t-[1px]" style={{ backgroundColor: cover.accent, opacity: 0.4 }} />
              <div className="flex-1 h-3 rounded-t-[1px]" style={{ backgroundColor: cover.accent, opacity: 0.65 }} />
              <div className="flex-1 h-4 rounded-t-[1px]" style={{ backgroundColor: cover.accent, opacity: 0.9 }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // DOCX: Structured office memo/document preview
  if (cover.variant === 'memo') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none bg-white shadow-[0_2px_8px_rgba(28,27,24,0.09)] ring-1 ring-[#DDD8CE] flex flex-col',
          isTiny ? 'p-2.5' : 'p-3.5',
          className
        )}
      >
        <div className="flex items-center justify-between pb-2 border-b border-[#E7E3DA]">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-[2px]" style={{ backgroundColor: cover.accent }} />
            <span className={cn('font-mono uppercase tracking-[0.06em] text-[#5C6672]', isTiny ? 'text-[5px]' : 'text-[6.5px]')}>
              {cover.imprint}
            </span>
          </div>
          <span className={cn('font-mono text-[#9A9488]', isTiny ? 'text-[5px]' : 'text-[6.5px]')}>DOCX</span>
        </div>

        <h4
          className={cn(
            'font-sans font-semibold text-[#1C2430] leading-[1.2] tracking-[-0.015em] mt-2.5 line-clamp-3',
            isTiny ? 'text-[8.5px]' : 'text-[11.5px]'
          )}
        >
          {doc.title}
        </h4>
        <p className={cn('text-[#6C7582] mt-1 truncate', isTiny ? 'text-[5.5px]' : 'text-[7.5px]')}>
          {doc.authors[0]} · {doc.year}
        </p>

        {/* Memo metadata strip */}
        <div className="grid grid-cols-2 gap-1 mt-2.5 p-1.5 rounded-[2px] bg-[#F3F6FA] border border-[#E1E7F0]">
          <div className="h-[2.5px] w-3/4 bg-[#9FB2C9] rounded-full" />
          <div className="h-[2.5px] w-2/3 bg-[#B8C6D8] rounded-full" />
          <div className="h-[2.5px] w-1/2 bg-[#B8C6D8] rounded-full" />
          <div className="h-[2.5px] w-4/5 bg-[#9FB2C9] rounded-full" />
        </div>

        <div className="space-y-[4.5px] mt-3">
          <div className="h-[3px] w-2/5 rounded-full" style={{ backgroundColor: cover.accent, opacity: 0.75 }} />
          {[100, 96, 92, 74].map((w, i) => (
            <div key={i} className="h-[2.3px] bg-[#DBD7CE] rounded-full" style={{ width: `${w}%` }} />
          ))}
          <div className="pt-1 space-y-[3.5px] pl-2">
            {[85, 78, 82].map((w, i) => (
              <div key={i} className="flex items-center gap-1">
                <span className="w-[3px] h-[3px] rounded-full shrink-0" style={{ backgroundColor: cover.accent }} />
                <div className="h-[2.2px] bg-[#D6D2C9] rounded-full" style={{ width: `${w}%` }} />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // PPTX: Framed 16:9 slide deck stacked harmoniously inside 3:4 card
  if (cover.variant === 'deck') {
    return (
      <div
        className={cn(
          'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none bg-[#EFECE5] shadow-[0_2px_8px_rgba(28,27,24,0.09)] ring-1 ring-[#DDD8CE] flex flex-col justify-between',
          isTiny ? 'p-2' : 'p-3',
          className
        )}
      >
        <div className="flex items-center justify-between">
          <span className={cn('font-mono uppercase tracking-[0.08em] text-[#7A7366]', isTiny ? 'text-[5px]' : 'text-[6.5px]')}>
            {cover.imprint}
          </span>
          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: cover.accent }} />
        </div>

        {/* Stacked 16:9 slides */}
        <div className="relative my-auto">
          <div className="absolute -top-1.5 inset-x-2 h-full rounded-[3px] bg-white/70 border border-black/10" />
          <div
            className={cn(
              'relative aspect-[16/10] w-full rounded-[3px] overflow-hidden shadow-sm border border-black/15 flex flex-col justify-between',
              isTiny ? 'p-2' : 'p-2.5'
            )}
            style={{ backgroundColor: cover.bg, color: cover.fg }}
          >
            <div className="h-[2px] w-6 rounded-full" style={{ backgroundColor: cover.accent }} />
            <div>
              <h4
                className={cn(
                  'font-serif font-medium leading-[1.12] line-clamp-2',
                  isTiny ? 'text-[7.5px]' : 'text-[10.5px]'
                )}
              >
                {doc.title}
              </h4>
              {!isTiny && (
                <p className="text-[6.5px] opacity-65 mt-1 truncate">{doc.authors[0]}</p>
              )}
            </div>
          </div>
          {/* Mini slide strip underneath */}
          {!isTiny && (
            <div className="grid grid-cols-3 gap-1.5 mt-2">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="aspect-[16/10] rounded-[2px] bg-white border border-[#D8D3C8] p-1 flex flex-col justify-between"
                >
                  <div className="h-[1.5px] w-2/3 bg-[#B5AFA2]" />
                  {i === 0 ? (
                    <div className="flex items-end gap-[2px] h-3">
                      <div className="flex-1 h-1.5 bg-[#D98245]/50" />
                      <div className="flex-1 h-2.5 bg-[#D98245]/80" />
                      <div className="flex-1 h-2 bg-[#23423A]/70" />
                    </div>
                  ) : i === 1 ? (
                    <div className="grid grid-cols-3 gap-[2px] h-2.5">
                      <div className="bg-[#23423A]/25 rounded-[1px]" />
                      <div className="bg-[#23423A]/25 rounded-[1px]" />
                      <div className="bg-[#23423A]/25 rounded-[1px]" />
                    </div>
                  ) : (
                    <div className="space-y-[2px]">
                      <div className="h-[1.5px] w-full bg-[#DDD8CE]" />
                      <div className="h-[1.5px] w-4/5 bg-[#DDD8CE]" />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <p className={cn('font-sans text-[#5F5A4F] truncate font-medium', isTiny ? 'text-[6px]' : 'text-[8px]')}>
          {doc.publisher}
        </p>
      </div>
    );
  }

  // XLSX: Crisp spreadsheet preview
  return (
    <div
      className={cn(
        'relative aspect-[3/4] w-full rounded-[5px] overflow-hidden select-none bg-white shadow-[0_2px_8px_rgba(28,27,24,0.09)] ring-1 ring-[#DDD8CE] flex flex-col',
        isTiny ? 'p-2.5' : 'p-3.5',
        className
      )}
    >
      <div className="flex items-center justify-between mb-2">
        <span
          className={cn('font-mono uppercase tracking-[0.06em] font-medium', isTiny ? 'text-[5px]' : 'text-[6.5px]')}
          style={{ color: cover.accent }}
        >
          {cover.imprint}
        </span>
        <span className="w-2 h-2 rounded-[2px]" style={{ backgroundColor: cover.accent, opacity: 0.85 }} />
      </div>
      <h4
        className={cn(
          'font-sans font-semibold text-[#1C1B18] leading-[1.18] line-clamp-2',
          isTiny ? 'text-[8px]' : 'text-[11px]'
        )}
      >
        {doc.title}
      </h4>
      <p className={cn('text-[#757065] mt-0.5 truncate', isTiny ? 'text-[5.5px]' : 'text-[7px]')}>
        {doc.authors[0]} · {doc.year}
      </p>

      {/* Mini spreadsheet grid */}
      <div className="mt-2.5 border border-[#DCE2DC] rounded-[2px] overflow-hidden">
        <div className="grid grid-cols-4 bg-[#E6F0E9] border-b border-[#CFE0D4]">
          {['A', 'B', 'C', 'D'].map((c) => (
            <div key={c} className="text-[5.5px] font-mono text-[#2B6E46] text-center py-[2px] border-r last:border-r-0 border-[#CFE0D4]">
              {c}
            </div>
          ))}
        </div>
        {[0, 1, 2, 3, 4, 5].map((r) => (
          <div key={r} className={cn('grid grid-cols-4 border-b last:border-b-0 border-[#ECEFEA]', r === 5 && 'bg-[#F4F7F4]')}>
            {[0, 1, 2, 3].map((c) => (
              <div
                key={c}
                className={cn(
                  'h-[9px] px-1 flex items-center border-r last:border-r-0 border-[#ECEFEA]',
                  c > 0 && 'justify-end',
                  r === 4 && c === 3 && 'bg-[#E3F1E7]'
                )}
              >
                <div
                  className="h-[2px] rounded-full"
                  style={{
                    width: c === 0 ? '70%' : '55%',
                    backgroundColor: r === 4 && c === 3 ? cover.accent : '#C8CEC9',
                  }}
                />
              </div>
            ))}
          </div>
        ))}
      </div>

      {/* Mini spark bars */}
      {!isTiny && (
        <div className="mt-auto pt-2 flex items-end gap-1 h-8">
          {[95, 84, 86, 68, 53, 44, 39].map((h, i) => (
            <div
              key={i}
              className="flex-1 rounded-t-[1.5px]"
              style={{
                height: `${h}%`,
                backgroundColor: cover.accent,
                opacity: i === 5 ? 0.9 : 0.32 + i * 0.06,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const DocumentCover = React.memo(DocumentCoverInner);
