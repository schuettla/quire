import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  ListTree,
  Minus,
  NotebookText,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Presentation,
  StickyNote,
  X,
} from 'lucide-react';
import type { Annotation, InDocMatch, LibraryDocument } from '../types';
import { HighlightedText } from './HighlightedText';
import { AutoWidthSlide, SlideCanvas, slideAspect } from './PptxSlide';
import { cn } from '../utils/cn';

type PptxView = 'normal' | 'sorter' | 'outline' | 'notes';

interface PptxViewerProps {
  doc: LibraryDocument;
  sectionIndex: number;
  totalSlides: number;
  onNavigate: (idx: number, scrollTop?: boolean) => void;
  annotations: Annotation[];
  searchMatches: InDocMatch[];
  activeAnnotationId?: string | null;
  pulsingAnnotationId?: string | null;
  activeMatchId?: string;
  onClickAnnotation: (annotationId: string) => void;
  showSpeakerNotes: boolean;
  onToggleSpeakerNotes: () => void;
  keyboardPageTurn: boolean;
}

const MIN_ZOOM = 50;
const MAX_ZOOM = 250;

const VIEW_TABS: { id: PptxView; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'normal', label: 'Normal', icon: Presentation },
  { id: 'sorter', label: 'Sorter', icon: LayoutGrid },
  { id: 'outline', label: 'Outline', icon: ListTree },
  { id: 'notes', label: 'Notes', icon: NotebookText },
];

/**
 * PowerPoint-style deck reader with four views (Normal, Slide Sorter, Outline,
 * Speaker Notes), a zoomable slide canvas, vertical slide thumbnails and a
 * full-window presentation mode.
 */
export const PptxViewer: React.FC<PptxViewerProps> = ({
  doc,
  sectionIndex,
  totalSlides,
  onNavigate,
  annotations,
  searchMatches,
  activeAnnotationId,
  pulsingAnnotationId,
  activeMatchId,
  onClickAnnotation,
  showSpeakerNotes,
  onToggleSpeakerNotes,
  keyboardPageTurn,
}) => {
  const slides = doc.slides ?? [];
  const slide = slides[Math.min(sectionIndex, slides.length - 1)];
  const [view, setView] = useState<PptxView>('normal');
  const [zoom, setZoom] = useState(100);
  const [thumbsOpen, setThumbsOpen] = useState(true);
  const [presenting, setPresenting] = useState(false);
  const [areaWidth, setAreaWidth] = useState(900);
  const [gridCols, setGridCols] = useState(3);
  const [windowSize, setWindowSize] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  const [toolbarCompact, setToolbarCompact] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const canvasAreaRef = useRef<HTMLDivElement | null>(null);
  const sorterRef = useRef<HTMLDivElement | null>(null);
  const thumbRailRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const common = {
    annotations,
    searchMatches,
    activeAnnotationId,
    pulsingAnnotationId,
    activeSearchMatchId: activeMatchId,
    onClickAnnotation,
  };

  // Reset per-deck UI state when another presentation is opened.
  useEffect(() => {
    setView('normal');
    setZoom(100);
    setThumbsOpen(true);
    setPresenting(false);
  }, [doc.id]);

  // Collapse the view-tab labels to icons when the stage column is narrow
  // (for example with both the sidebar and inspector open).
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const update = () => setToolbarCompact(el.clientWidth < 880);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A new search match needs the slide canvas (Normal view) to be visible.
  const prevMatchRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevMatchRef.current;
    prevMatchRef.current = activeMatchId;
    if (activeMatchId && activeMatchId !== prev) {
      setView((v) => (v === 'sorter' || v === 'outline' ? 'normal' : v));
    }
  }, [activeMatchId]);

  // Measure the slide area (Normal) and the sorter grid so zoom/fit and arrow
  // navigation adapt to the available width.
  useEffect(() => {
    // Measure the content box (excluding padding) so the fitted slide never
    // triggers a horizontal scrollbar in the canvas area.
    const contentWidth = (el: HTMLElement) => {
      const cs = getComputedStyle(el);
      return Math.max(
        0,
        el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
      );
    };
    const update = () => {
      if (view === 'normal' && canvasAreaRef.current) {
        setAreaWidth(contentWidth(canvasAreaRef.current));
      }
      if (view === 'sorter' && sorterRef.current) {
        const w = contentWidth(sorterRef.current);
        setGridCols(w >= 1500 ? 5 : w >= 1150 ? 4 : w >= 820 ? 3 : w >= 520 ? 2 : 1);
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    if (canvasAreaRef.current) ro.observe(canvasAreaRef.current);
    if (sorterRef.current) ro.observe(sorterRef.current);
    return () => ro.disconnect();
  }, [view, thumbsOpen, doc.id]);

  // Ctrl / ⌘ + mouse wheel zooms the slide canvas.
  useEffect(() => {
    const el = canvasAreaRef.current;
    if (!el || view !== 'normal') return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z + (e.deltaY < 0 ? 10 : -10))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view, thumbsOpen, doc.id]);

  // Keep the active thumbnail visible in the vertical rail.
  useEffect(() => {
    if (view !== 'normal') return;
    const rail = thumbRailRef.current;
    const el = rail?.querySelector(`[data-slide-thumb="${sectionIndex}"]`) as HTMLElement | null;
    if (!rail || !el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < rail.scrollTop + 4) {
      rail.scrollTo({ top: Math.max(0, top - 10), behavior: 'smooth' });
    } else if (bottom > rail.scrollTop + rail.clientHeight - 4) {
      rail.scrollTo({ top: bottom - rail.clientHeight + 10, behavior: 'smooth' });
    }
  }, [sectionIndex, view, thumbsOpen]);

  // Track window size for the presentation overlay.
  useEffect(() => {
    if (!presenting) return;
    const onResize = () => setWindowSize({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [presenting]);

  // Request real fullscreen while presenting; leaving fullscreen ends the show.
  useEffect(() => {
    if (!presenting) return;
    const overlay = overlayRef.current;
    try {
      void overlay?.requestFullscreen?.().catch(() => {});
    } catch {
      // Fullscreen can be unavailable (for example inside an iframe).
    }
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) setPresenting(false);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, [presenting]);

  const stopPresenting = useCallback(() => {
    setPresenting(false);
  }, []);

  const startPresenting = useCallback(
    (startIndex: number) => {
      if (startIndex !== sectionIndex) onNavigate(startIndex, false);
      setPresenting(true);
    },
    [onNavigate, sectionIndex]
  );

  // Deck keyboard shortcuts: arrows, PageUp/PageDown, Space, Home/End, F5,
  // Shift+F5 and Esc. Presentation mode always handles them; other views
  // honour the "turn pages with arrow keys" setting for ←/→.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );
      if (isTyping) {
        if (e.key === 'Escape') target?.blur();
        return;
      }
      const key = e.key;
      const goNext = () => {
        if (sectionIndex < totalSlides - 1) onNavigate(sectionIndex + 1, view !== 'sorter');
      };
      const goPrev = () => {
        if (sectionIndex > 0) onNavigate(sectionIndex - 1, view !== 'sorter');
      };

      if (presenting) {
        if (key === 'Escape') {
          e.preventDefault();
          stopPresenting();
        } else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key)) {
          e.preventDefault();
          goNext();
        } else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) {
          e.preventDefault();
          goPrev();
        } else if (key === 'Home') {
          e.preventDefault();
          onNavigate(0, false);
        } else if (key === 'End') {
          e.preventDefault();
          onNavigate(totalSlides - 1, false);
        }
        return;
      }

      if (key === 'F5') {
        e.preventDefault();
        startPresenting(e.shiftKey ? sectionIndex : 0);
        return;
      }

      if (view === 'sorter') {
        const cols = gridCols;
        let next = sectionIndex;
        if (key === 'ArrowRight') next = Math.min(totalSlides - 1, sectionIndex + 1);
        else if (key === 'ArrowLeft') next = Math.max(0, sectionIndex - 1);
        else if (key === 'ArrowDown') next = Math.min(totalSlides - 1, sectionIndex + cols);
        else if (key === 'ArrowUp') next = Math.max(0, sectionIndex - cols);
        else if (key === 'Enter') {
          e.preventDefault();
          setView('normal');
          return;
        } else if (key === 'Home') next = 0;
        else if (key === 'End') next = totalSlides - 1;
        else if (key === 'Escape') {
          setView('normal');
          return;
        } else return;
        e.preventDefault();
        if (next !== sectionIndex) onNavigate(next, false);
        return;
      }

      if (key === 'Home') {
        e.preventDefault();
        onNavigate(0, true);
        return;
      }
      if (key === 'End') {
        e.preventDefault();
        onNavigate(totalSlides - 1, true);
        return;
      }
      if (key === 'PageDown') {
        e.preventDefault();
        goNext();
        return;
      }
      if (key === 'PageUp') {
        e.preventDefault();
        goPrev();
        return;
      }
      if (key === ' ' && !(target && target.closest('button, a, [role="button"]'))) {
        e.preventDefault();
        goNext();
        return;
      }
      if (keyboardPageTurn && key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (keyboardPageTurn && key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (key === 'Escape' && view !== 'normal') {
        setView('normal');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    presenting,
    view,
    gridCols,
    sectionIndex,
    totalSlides,
    keyboardPageTurn,
    onNavigate,
    startPresenting,
    stopPresenting,
  ]);

  const annotationCountBySlide = useMemo(() => {
    const counts = new Map<number, number>();
    for (const ann of annotations) {
      counts.set(ann.sectionIndex, (counts.get(ann.sectionIndex) ?? 0) + 1);
    }
    return counts;
  }, [annotations]);

  const outline = useMemo(
    () =>
      slides.map((s) => {
        if (s.shapes && s.shapes.length > 0) {
          const paras = s.shapes
            .flatMap((sh) => sh.paragraphs ?? [])
            .filter((p) => p.text.trim().length > 0);
          const lines = paras
            .filter((p) => p.text.trim() !== s.title.trim())
            .map((p) => ({ text: p.text, level: p.level ?? 0, bullet: Boolean(p.bullet) }));
          return { title: s.title, lines };
        }
        return {
          title: s.title,
          lines: (s.bullets ?? []).map((b) => ({
            text: b.lead ? `${b.lead}: ${b.text}` : b.text,
            level: 0,
            bullet: true,
          })),
        };
      }),
    [slides]
  );

  const fitWidth = Math.max(240, Math.floor(areaWidth));
  const slideWidth = Math.max(200, Math.round((fitWidth * zoom) / 100));

  // Letterbox the current slide for the presentation overlay.
  const presentAspect = slide ? slideAspect(slide) : 16 / 9;
  const pad = windowSize.w >= 640 ? 56 : 0;
  const presentWidth = Math.max(
    200,
    Math.floor(
      Math.min(windowSize.w - pad, (windowSize.h - pad) * presentAspect)
    )
  );

  if (!slide) return null;

  return (
    <>
      {/* PPTX workspace toolbar */}
      <div
        ref={toolbarRef}
        className="sticky top-0 z-30 flex flex-nowrap items-center gap-x-2 lg:gap-x-3 px-2.5 sm:px-3 py-2 overflow-x-auto bg-[#F5F2EC]/95 backdrop-blur border-b border-[#E3DFD5] text-[#3D3A34] quire-no-scrollbar"
      >
        <div
          className="flex items-center gap-0.5 rounded-md bg-white/75 border border-[#E2DDD2] p-0.5 shrink-0"
          role="tablist"
          aria-label="Slide views"
        >
          {VIEW_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                onClick={() => setView(tab.id)}
                title={`${tab.label} view`}
                className={cn(
                  'inline-flex items-center gap-1 px-2 h-6 rounded text-[11.5px] font-medium transition-colors',
                  active
                    ? 'bg-[#23423A] text-[#FAF9F6] shadow-xs'
                    : 'text-[#57534A] hover:bg-black/[0.05] hover:text-[#1C1B18]'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                {!toolbarCompact && <span>{tab.label}</span>}
              </button>
            );
          })}
        </div>

        {/* Slide navigation + jump-to-slide */}
        <div className="flex items-center gap-0.5 bg-[#F0ECE4] border border-[#E2DDD2] rounded-md p-0.5 shrink-0">
          <button
            disabled={sectionIndex <= 0}
            onClick={() => onNavigate(sectionIndex - 1, view !== 'sorter')}
            className="p-1 rounded text-[#524E46] hover:bg-white disabled:opacity-30"
            title="Previous slide (← / PageUp)"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="px-1 inline-flex items-center gap-1 text-[11.5px] font-mono text-[#3D3A34] whitespace-nowrap">
            <input
              type="number"
              min={1}
              max={totalSlides}
              value={sectionIndex + 1}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (Number.isFinite(next) && next >= 1 && next <= totalSlides) {
                  onNavigate(next - 1, view !== 'sorter');
                }
              }}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Slide number"
              className="w-9 h-5 text-center bg-transparent rounded hover:bg-white/70 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#23423A]/40 tabular-nums"
            />
            <span>of {totalSlides}</span>
          </span>
          <button
            disabled={sectionIndex >= totalSlides - 1}
            onClick={() => onNavigate(sectionIndex + 1, view !== 'sorter')}
            className="p-1 rounded text-[#524E46] hover:bg-white disabled:opacity-30"
            title="Next slide (→ / PageDown / Space)"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          {view === 'normal' && (
            <>
              <button
                onClick={() => setThumbsOpen((v) => !v)}
                title={thumbsOpen ? 'Hide slide thumbnails' : 'Show slide thumbnails'}
                className={cn(
                  'p-1.5 rounded-md transition-colors',
                  thumbsOpen
                    ? 'bg-[#E6ECE9] text-[#23423A]'
                    : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
                )}
              >
                {thumbsOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
              </button>

              <button
                onClick={onToggleSpeakerNotes}
                title={showSpeakerNotes ? 'Hide speaker notes' : 'Show speaker notes'}
                aria-label="Toggle speaker notes"
                className={cn(
                  'inline-flex items-center justify-center h-7 w-7 rounded-md border transition-colors',
                  showSpeakerNotes
                    ? 'bg-[#E6ECE9] border-[#B8CCC2] text-[#1B342D]'
                    : 'bg-white border-[#DED9CE] text-[#524E46] hover:bg-[#F3F0EA]'
                )}
              >
                <StickyNote className="w-3.5 h-3.5" />
              </button>

              <div className="flex items-center gap-0.5 bg-[#F0ECE4] border border-[#E2DDD2] rounded-md p-0.5">
                <button
                  onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 10))}
                  className="p-1 rounded text-[#524E46] hover:bg-white"
                  title="Zoom out (Ctrl + wheel)"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  onClick={() => setZoom(100)}
                  className={cn(
                    'px-1.5 min-w-[38px] text-[11px] font-mono tabular-nums rounded',
                    zoom === 100 ? 'text-[#23423A] font-semibold' : 'text-[#3D3A34]'
                  )}
                  title="Fit slide to width (100%)"
                >
                  {zoom === 100 ? 'Fit' : `${zoom}%`}
                </button>
                <button
                  onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 10))}
                  className="p-1 rounded text-[#524E46] hover:bg-white"
                  title="Zoom in (Ctrl + wheel)"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </>
          )}

          <button
            onClick={() => startPresenting(sectionIndex)}
            title="Start slideshow from current slide (Shift+F5) · F5 from beginning · Esc to exit"
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-[#FAF9F6] text-[11.5px] font-medium transition-colors"
          >
            <Play className="w-3 h-3 fill-current" />
            {!toolbarCompact && <span>Present</span>}
          </button>
        </div>
      </div>

      {/* NORMAL VIEW: thumbnail rail + slide canvas + speaker notes */}
      {view === 'normal' && (
        <div className="flex min-h-[calc(100vh-152px)]">
          {thumbsOpen && (
            <aside className="w-[172px] shrink-0 border-r border-[#E0DBD0] bg-[#EFEBE3]/70">
              <div
                ref={thumbRailRef}
                className="relative sticky top-[44px] max-h-[calc(100vh-152px)] overflow-y-auto p-2.5 space-y-2.5"
              >
                {slides.map((sl, idx) => {
                  const active = idx === sectionIndex;
                  const annCount = annotationCountBySlide.get(idx) ?? 0;
                  return (
                    <button
                      key={sl.id}
                      data-slide-thumb={idx}
                      onClick={() => onNavigate(idx, true)}
                      className={cn(
                        'group block w-full text-left rounded-md p-1 border transition-all',
                        active
                          ? 'border-[#23423A] bg-white ring-2 ring-[#23423A]/15'
                          : 'border-transparent hover:bg-white/70'
                      )}
                    >
                      <div className="flex items-center justify-between px-0.5 pb-1">
                        <span
                          className={cn(
                            'font-mono text-[10px] tabular-nums',
                            active ? 'text-[#23423A] font-semibold' : 'text-[#7A7468]'
                          )}
                        >
                          {idx + 1}
                        </span>
                        <span className="flex items-center gap-1">
                          {sl.speakerNotes.trim() && (
                            <StickyNote className="w-2.5 h-2.5 text-[#9A9488]" aria-label="Has speaker notes" />
                          )}
                          {annCount > 0 && (
                            <span
                              className="font-mono text-[9.5px] text-[#B05D24] tabular-nums"
                              title={`${annCount} annotation${annCount === 1 ? '' : 's'}`}
                            >
                              {annCount}
                            </span>
                          )}
                        </span>
                      </div>
                      <AutoWidthSlide
                        doc={doc}
                        slide={sl}
                        docId={doc.id}
                        interactive={false}
                        className="pointer-events-none"
                      />
                    </button>
                  );
                })}
              </div>
            </aside>
          )}

          <div ref={canvasAreaRef} className="flex-1 min-w-0 overflow-auto p-4 sm:p-6">
            <div className="mx-auto" style={{ width: slideWidth }}>
              <SlideCanvas
                doc={doc}
                slide={slide}
                width={slideWidth}
                docId={doc.id}
                interactive
                {...common}
              />

              {showSpeakerNotes && (
                <div className="mt-4 rounded-lg border border-[#DDD8CE] bg-[#FCFBF8]/90 p-4 text-[#2B2924]">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[10.5px] font-mono uppercase tracking-[0.1em] text-[#7A7468]">
                      Speaker notes · Slide {slide.number}
                    </span>
                    <span className="text-[10.5px] text-[#9A9488] hidden sm:inline">
                      Select text to highlight
                    </span>
                  </div>
                  {slide.speakerNotes.trim() ? (
                    <p className="text-[13px] leading-[1.65] whitespace-pre-wrap">
                      <HighlightedText
                        blockId={slide.speakerNotesBlockId}
                        text={slide.speakerNotes}
                        {...common}
                      />
                    </p>
                  ) : (
                    <p className="text-[12.5px] italic text-[#8A857A]">
                      No speaker notes for this slide.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SORTER VIEW: grid of slide thumbnails */}
      {view === 'sorter' && (
        <div className="p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3 text-[11.5px] text-[#7A7468]">
            <span>
              Click to select · double-click or Enter to open a slide · arrow keys move · F5 presents
            </span>
            <span className="font-mono tabular-nums">{slides.length} slides</span>
          </div>
          <div
            ref={sorterRef}
            className="grid gap-4 sm:gap-5"
            style={{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }}
          >
            {slides.map((sl, idx) => {
              const active = idx === sectionIndex;
              const annCount = annotationCountBySlide.get(idx) ?? 0;
              return (
                <button
                  key={sl.id}
                  data-slide-card={idx}
                  onClick={() => onNavigate(idx, false)}
                  onDoubleClick={() => {
                    onNavigate(idx, false);
                    setView('normal');
                  }}
                  className={cn(
                    'group block text-left rounded-lg p-2 border transition-all',
                    active
                      ? 'bg-white border-[#23423A] ring-2 ring-[#23423A]/15 shadow-md'
                      : 'bg-white/60 border-[#DDD8CE] hover:bg-white hover:shadow-sm'
                  )}
                >
                  <AutoWidthSlide
                    doc={doc}
                    slide={sl}
                    docId={doc.id}
                    interactive={false}
                    className="pointer-events-none"
                  />
                  <div className="flex items-start gap-2 px-1 pt-2">
                    <span
                      className={cn(
                        'shrink-0 font-mono text-[11px] tabular-nums mt-[1px]',
                        active ? 'text-[#23423A] font-semibold' : 'text-[#7A7468]'
                      )}
                    >
                      {idx + 1}
                    </span>
                    <span className="flex-1 min-w-0 text-[12px] font-medium text-[#1C1B18] leading-snug line-clamp-2">
                      {sl.title}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 px-1 pt-1.5 min-h-[18px]">
                    {sl.speakerNotes.trim() && (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-[0.06em] text-[#7A7468]"
                        title="Has speaker notes"
                      >
                        <StickyNote className="w-3 h-3" />
                        Notes
                      </span>
                    )}
                    {annCount > 0 && (
                      <span className="text-[10px] font-mono text-[#B05D24] tabular-nums ml-auto">
                        {annCount} annotation{annCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* OUTLINE VIEW: slide titles and their body lines */}
      {view === 'outline' && (
        <div className="max-w-[900px] mx-auto px-4 sm:px-8 py-7">
          <div className="mb-4 text-[11.5px] text-[#7A7468]">
            Outline of the deck. Select any line to open that slide in Normal view.
          </div>
          <div className="space-y-1.5">
            {outline.map((entry, idx) => {
              const active = idx === sectionIndex;
              return (
                <div
                  key={slides[idx].id}
                  className={cn(
                    'rounded-lg border px-4 py-3 transition-colors',
                    active
                      ? 'border-[#23423A]/40 bg-[#EEF3F0]'
                      : 'border-transparent hover:border-[#E0DBD0] hover:bg-white/60'
                  )}
                >
                  <button
                    onClick={() => {
                      onNavigate(idx, true);
                      setView('normal');
                    }}
                    className="flex items-start gap-3 w-full text-left group"
                  >
                    <span className="shrink-0 w-6 font-mono text-[11px] text-[#8A857A] tabular-nums pt-1.5">
                      {idx + 1}
                    </span>
                    <span className="font-serif text-[19px] font-medium leading-snug text-[#1C1B18] group-hover:text-[#23423A]">
                      {entry.title || `Slide ${idx + 1}`}
                    </span>
                  </button>
                  {entry.lines.length > 0 && (
                    <div className="mt-1.5 pl-9 space-y-1">
                      {entry.lines.map((line, li) => (
                        <button
                          key={li}
                          onClick={() => {
                            onNavigate(idx, true);
                            setView('normal');
                          }}
                          className="flex items-start gap-2 w-full text-left text-[13px] leading-relaxed text-[#4C4941] hover:text-[#1C1B18] rounded px-1 -mx-1 hover:bg-black/[0.03]"
                          style={{ paddingLeft: `${line.level * 18 + 4}px` }}
                        >
                          {line.bullet && (
                            <span className="mt-[7px] w-1.5 h-1.5 rounded-full bg-[#D98245] shrink-0" />
                          )}
                          <span>{line.text}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* NOTES VIEW: slide + large speaker-notes page */}
      {view === 'notes' && (
        <div className="max-w-[920px] mx-auto px-4 sm:px-8 py-7 space-y-5">
          <AutoWidthSlide
            doc={doc}
            slide={slide}
            docId={doc.id}
            interactive
            {...common}
          />
          <div className="rounded-lg border border-[#D8D3C8] bg-[#FFFDF9] shadow-xs px-5 sm:px-7 py-5 min-h-[220px]">
            <div className="flex items-center justify-between gap-2 pb-2 mb-3 border-b border-[#EAE6DC]">
              <span className="text-[10.5px] font-mono uppercase tracking-[0.1em] text-[#7A7468]">
                Notes page · Slide {slide.number} of {slides.length}
              </span>
              <span className="text-[11px] text-[#9A9488] hidden sm:inline">
                Select text to highlight
              </span>
            </div>
            <div className="font-serif-alt text-[15px] leading-[1.75] text-[#241F19]">
              {slide.speakerNotes.trim() ? (
                <p className="whitespace-pre-wrap">
                  <HighlightedText
                    blockId={slide.speakerNotesBlockId}
                    text={slide.speakerNotes}
                    {...common}
                  />
                </p>
              ) : (
                <p className="italic text-[#8A857A]">No speaker notes for this slide.</p>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <button
              disabled={sectionIndex <= 0}
              onClick={() => onNavigate(sectionIndex - 1, true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#D8D3C8] bg-white/85 text-[12px] text-[#2B2924] disabled:opacity-35 hover:bg-white"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Previous slide
            </button>
            <span className="font-mono text-[11px] text-[#7A7468] tabular-nums">
              {sectionIndex + 1} / {slides.length}
            </span>
            <button
              disabled={sectionIndex >= slides.length - 1}
              onClick={() => onNavigate(sectionIndex + 1, true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#D8D3C8] bg-white/85 text-[12px] text-[#2B2924] disabled:opacity-35 hover:bg-white"
            >
              Next slide
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* PRESENTATION MODE */}
      {presenting && (
        <div
          ref={overlayRef}
          className="fixed inset-0 z-[100] bg-black flex items-center justify-center group select-none"
          role="dialog"
          aria-label="Slide presentation"
        >
          <div
            className="w-full h-full flex items-center justify-center"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
              if (relX < 0.28) {
                if (sectionIndex > 0) onNavigate(sectionIndex - 1, false);
              } else if (sectionIndex < slides.length - 1) {
                onNavigate(sectionIndex + 1, false);
              }
            }}
          >
            <SlideCanvas
              doc={doc}
              slide={slide}
              width={presentWidth}
              docId={doc.id}
              interactive={false}
            />
          </div>

          <div className="absolute top-3 left-5 text-[12px] font-mono text-white/45 pointer-events-none">
            {doc.title} · Slide {sectionIndex + 1} / {slides.length}
          </div>
          <button
            onClick={stopPresenting}
            title="Exit slideshow (Esc)"
            className="absolute top-3 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white/85 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
            aria-label="Exit slideshow"
          >
            <X className="w-4 h-4" />
          </button>

          <div
            className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full bg-black/65 backdrop-blur px-2.5 py-1.5 text-white/90 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              disabled={sectionIndex <= 0}
              onClick={() => onNavigate(sectionIndex - 1, false)}
              className="p-1.5 rounded-full hover:bg-white/15 disabled:opacity-30"
              title="Previous slide"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-[11.5px] tabular-nums px-1">
              {sectionIndex + 1} / {slides.length}
            </span>
            <button
              disabled={sectionIndex >= slides.length - 1}
              onClick={() => onNavigate(sectionIndex + 1, false)}
              className="p-1.5 rounded-full hover:bg-white/15 disabled:opacity-30"
              title="Next slide"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <span className="w-px h-4 bg-white/20 mx-1" />
            <button
              onClick={stopPresenting}
              className="px-2.5 py-1 rounded-full text-[11.5px] hover:bg-white/15"
              title="Exit slideshow (Esc)"
            >
              Esc
            </button>
          </div>
        </div>
      )}
    </>
  );
};
