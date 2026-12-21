import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  NotebookPen,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Search,
  Type,
  X,
} from 'lucide-react';
import type {
  Annotation,
  Bookmark,
  Collection,
  ContentBlock,
  Footnote,
  HighlightColor,
  InDocMatch,
  LibraryDocument,
  NavigationTarget,
  PdfFitMode,
  PdfViewMode,
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
  ReaderWidth,
} from '../types';
import {
  buildSnippet,
  extractDocTextEntries,
  findInDocMatches,
  getLocationLabel,
  getSectionCount,
  getSectionId,
  getSelectionOffsets,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_META,
  makeId,
} from '../utils/text';
import { FormatBadge } from './DocumentCover';
import { HighlightedText } from './HighlightedText';
import { PdfPageView, type PdfPageRenderState } from './PdfPageView';
import { AssetImage } from './AssetImage';
import { PptxViewer } from './PptxViewer';
import { SpreadsheetView } from './SpreadsheetView';
import { ReaderInspector, type InspectorTab } from './ReaderInspector';
import { cn } from '../utils/cn';

interface SelectionState {
  blockId: string;
  start: number;
  end: number;
  text: string;
  x: number;
  y: number;
  placeBelow: boolean;
}

interface ReaderViewProps {
  doc: LibraryDocument;
  annotations: Annotation[];
  bookmarks: Bookmark[];
  collections: Collection[];
  settings: ReaderSettings;
  navTarget: NavigationTarget | null;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onSetSidebarCollapsed: (v: boolean) => void;
  onBack: () => void;
  onUpdateSettings: (patch: Partial<ReaderSettings>) => void;
  onUpdateDocument: (docId: string, patch: Partial<LibraryDocument>) => void;
  onAddAnnotation: (ann: Annotation) => void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onDeleteAnnotation: (id: string) => void;
  onToggleBookmark: (docId: string, sectionIndex: number, label: string) => void;
  onRemoveBookmark: (id: string) => void;
  onSendToNotebook: (ann: Annotation) => void;
  onPromoteDocNote: (doc: LibraryDocument) => void;
  onExportDoc: (doc: LibraryDocument) => void;
  onToast: (text: string) => void;
}

const FONT_CLASS: Record<ReaderFont, string> = {
  newsreader: 'font-serif',
  'source-serif': 'font-serif-alt',
  inter: 'font-sans',
};

const WIDTH_CLASS: Record<ReaderWidth, string> = {
  narrow: 'max-w-[580px]',
  comfortable: 'max-w-[680px]',
  wide: 'max-w-[820px]',
};

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

type PendingNavKind = 'pdf' | 'paint';

interface PendingNav {
  token: number;
  target: number;
  kind: PendingNavKind;
  title: string;
  detail: string;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  doc,
  annotations,
  bookmarks,
  collections,
  settings,
  navTarget,
  sidebarCollapsed,
  onExpandSidebar,
  onSetSidebarCollapsed,
  onBack,
  onUpdateSettings,
  onUpdateDocument,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onToggleBookmark,
  onRemoveBookmark,
  onSendToNotebook,
  onPromoteDocNote,
  onExportDoc,
  onToast,
}) => {
  const totalSections = getSectionCount(doc);
  const [sectionIndex, setSectionIndex] = useState(() =>
    Math.min(Math.max(0, doc.currentIndex), Math.max(0, totalSections - 1))
  );
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('annotations');
  const [focusMode, setFocusMode] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchAllWords, setSearchAllWords] = useState(false);
  const [searchListOpen, setSearchListOpen] = useState(false);
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 90);
  const [pdfViewMode, setPdfViewMode] = useState<PdfViewMode>(() => settings.pdfView ?? 'page');
  const [pdfRenderAspect, setPdfRenderAspect] = useState<{ key: string; ratio: number } | null>(null);
  const [stageSize, setStageSize] = useState({ w: 1200, h: 800 });
  const [pendingNav, setPendingNav] = useState<PendingNav | null>(null);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [pulsingAnnotationId, setPulsingAnnotationId] = useState<string | null>(null);
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [openFootnote, setOpenFootnote] = useState<Footnote | null>(null);
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number }>({ row: 6, col: 4 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const appearanceRef = useRef<HTMLDivElement | null>(null);

  // Refs mirror the navigation-critical state so callbacks and effects can
  // read the latest values without re-subscribing listeners.
  const sectionIndexRef = useRef(sectionIndex);
  sectionIndexRef.current = sectionIndex;
  const pdfViewModeRef = useRef<PdfViewMode>(pdfViewMode);
  pdfViewModeRef.current = pdfViewMode;
  const pendingNavRef = useRef<PendingNav | null>(pendingNav);
  pendingNavRef.current = pendingNav;
  const navTokenRef = useRef(0);

  const describeSectionLoad = useCallback(
    (index: number, mode: PdfViewMode = pdfViewModeRef.current) => {
      const clamped = Math.min(Math.max(0, index), Math.max(0, totalSections - 1));
      if (doc.format === 'pdf') {
        if (doc.sourcePath && mode === 'page') {
          return {
            kind: 'pdf' as PendingNavKind,
            title: `page ${clamped + 1} of ${totalSections}`,
            detail: 'Rendering the page image…',
          };
        }
        return {
          kind: 'paint' as PendingNavKind,
          title: `page ${clamped + 1} of ${totalSections}`,
          detail: 'Loading the page text…',
        };
      }
      if (doc.format === 'epub') {
        return {
          kind: 'paint' as PendingNavKind,
          title: `chapter ${clamped + 1} of ${totalSections}`,
          detail: 'Opening the chapter…',
        };
      }
      if (doc.format === 'pptx') {
        return {
          kind: 'paint' as PendingNavKind,
          title: `slide ${clamped + 1} of ${totalSections}`,
          detail: 'Loading the slide…',
        };
      }
      if (doc.format === 'xlsx') {
        return {
          kind: 'paint' as PendingNavKind,
          title: `sheet ${clamped + 1} of ${totalSections}`,
          detail: 'Loading the sheet…',
        };
      }
      return {
        kind: 'paint' as PendingNavKind,
        title: `section ${clamped + 1} of ${totalSections}`,
        detail: 'Opening the section…',
      };
    },
    [doc.format, doc.sourcePath, totalSections]
  );

  /** Start showing the loading state for a navigation to `target`. */
  const beginNav = useCallback(
    (target: number, mode?: PdfViewMode): PendingNav => {
      const info = describeSectionLoad(target, mode);
      const next: PendingNav = {
        token: ++navTokenRef.current,
        target: Math.min(Math.max(0, target), Math.max(0, totalSections - 1)),
        kind: info.kind,
        title: info.title,
        detail: info.detail,
      };
      pendingNavRef.current = next;
      setPendingNav(next);
      return next;
    },
    [describeSectionLoad, totalSections]
  );

  const clearNav = useCallback(() => {
    pendingNavRef.current = null;
    setPendingNav(null);
  }, []);

  const docAnnotations = useMemo(
    () => annotations.filter((a) => a.docId === doc.id),
    [annotations, doc.id]
  );
  const docBookmarks = useMemo(
    () => bookmarks.filter((b) => b.docId === doc.id),
    [bookmarks, doc.id]
  );

  const isBookmarked = docBookmarks.some((b) => b.sectionIndex === sectionIndex);

  const searchMatches = useMemo<InDocMatch[]>(
    () =>
      searchOpen && debouncedSearchQuery.trim().length >= 2
        ? findInDocMatches(doc, debouncedSearchQuery, searchAllWords)
        : [],
    [doc, searchOpen, debouncedSearchQuery, searchAllWords]
  );
  const safeMatchIdx = searchMatches.length
    ? Math.min(activeMatchIdx, searchMatches.length - 1)
    : 0;
  const activeMatch = searchMatches[safeMatchIdx];
  const searchEntryText = useMemo(() => {
    if (!searchOpen) return new Map<string, string>();
    return new Map(extractDocTextEntries(doc).map((entry) => [entry.blockId, entry.text]));
  }, [doc, searchOpen]);

  // Reset state when switching documents
  useEffect(() => {
    setSectionIndex(Math.min(Math.max(0, doc.currentIndex), Math.max(0, getSectionCount(doc) - 1)));
    setSelection(null);
    setOpenFootnote(null);
    setActiveAnnotationId(null);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchAllWords(false);
    setSearchListOpen(false);
    pendingNavRef.current = null;
    setPendingNav(null);
    setPdfViewMode(settings.pdfView ?? 'page');
    setPdfRenderAspect(null);
    setActiveMatchIdx(0);
    setSelectedCell({ row: doc.id === 'doc-battery-xlsx' ? 6 : 1, col: doc.id === 'doc-battery-xlsx' ? 4 : 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // Handle external navigation target (from Global Search, Annotations Hub, Notebook)
  useEffect(() => {
    if (!navTarget || navTarget.docId !== doc.id) return;
    const targetSection = Math.min(
      Math.max(0, navTarget.sectionIndex),
      Math.max(0, totalSections - 1)
    );
    if (targetSection !== sectionIndexRef.current) {
      beginNav(targetSection);
      setSectionIndex(targetSection);
    }
    if (navTarget.searchQuery) {
      setSearchOpen(true);
      setSearchQuery(navTarget.searchQuery);
      setSearchAllWords(Boolean(navTarget.searchAllWords));
      const matches = findInDocMatches(doc, navTarget.searchQuery, Boolean(navTarget.searchAllWords));
      const targetIdx = matches.findIndex(
        (m) =>
          (navTarget.blockId && m.blockId === navTarget.blockId) ||
          m.sectionIndex === navTarget.sectionIndex
      );
      setActiveMatchIdx(targetIdx >= 0 ? targetIdx : 0);
    }
    if (navTarget.annotationId) {
      setActiveAnnotationId(navTarget.annotationId);
      setPulsingAnnotationId(navTarget.annotationId);
      setInspectorOpen(true);
      setInspectorTab('annotations');
      setTimeout(() => {
        const el = stageRef.current?.querySelector(`[data-annotation-id="${navTarget.annotationId}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
      setTimeout(() => setPulsingAnnotationId(null), 1600);
    } else if (navTarget.blockId) {
      setTimeout(() => {
        const el = stageRef.current?.querySelector(`[data-block-id="${navTarget.blockId}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [navTarget, doc.id, totalSections, beginNav]);

  const pdfCanvasActive =
    doc.format === 'pdf' && Boolean(doc.sourcePath) && pdfViewMode === 'page';

  // A PDF page waits for PdfPageView to report completion; if no canvas is
  // actually mounted (for example the view mode changed mid-jump), settle the
  // same way as an ordinary page paint.
  useEffect(() => {
    if (!pendingNav || pendingNav.kind !== 'pdf' || pdfCanvasActive) return;
    const token = pendingNav.token;
    setPendingNav((prev) => (prev && prev.token === token ? { ...prev, kind: 'paint' } : prev));
  }, [pendingNav, pdfCanvasActive]);

  // Clear the loading state two animation frames after a regular page paints.
  // PDF page renders clear as soon as PdfPageView reports ready/error for the
  // target page; a long safety timeout only exists so a stalled render can
  // never lock navigation permanently (heavy PDFs can legitimately take a while).
  useEffect(() => {
    if (!pendingNav) return;
    const token = pendingNav.token;
    if (pendingNav.kind === 'pdf') {
      const timer = window.setTimeout(() => {
        setPendingNav((prev) => (prev && prev.token === token ? null : prev));
      }, 120000);
      return () => window.clearTimeout(timer);
    }
    if (sectionIndex !== pendingNav.target) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setPendingNav((prev) => (prev && prev.token === token ? null : prev));
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [pendingNav, sectionIndex]);

  // Navigate to section & persist reading progress
  const goToSection = useCallback(
    (nextIdx: number, scrollTop = true) => {
      const clamped = Math.min(Math.max(0, nextIdx), Math.max(0, totalSections - 1));
      if (clamped !== sectionIndexRef.current) {
        beginNav(clamped);
      }
      setSectionIndex(clamped);
      setSelection(null);
      setOpenFootnote(null);
      const computedProgress =
        totalSections <= 1
          ? Math.max(doc.progress, 50)
          : Math.round(((clamped + 1) / totalSections) * 100);
      const nextProgress = Math.max(doc.progress, Math.min(100, computedProgress));
      onUpdateDocument(doc.id, {
        currentIndex: clamped,
        progress: doc.status === 'finished' ? 100 : nextProgress,
        status: doc.status === 'unread' ? 'reading' : doc.status,
        lastOpened: new Date().toISOString(),
      });
      if (scrollTop && stageRef.current) {
        stageRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [beginNav, doc.id, doc.progress, doc.status, onUpdateDocument, totalSections]
  );

  // Jump to active search match
  useEffect(() => {
    if (!activeMatch) return;
    const targetSection = Math.min(
      Math.max(0, activeMatch.sectionIndex),
      Math.max(0, totalSections - 1)
    );
    if (targetSection !== sectionIndexRef.current) {
      // Use the regular navigation path so reading progress/currentIndex are
      // persisted for search jumps too.
      goToSection(targetSection, false);
    }
    const findAndScroll = () => {
      const root = stageRef.current;
      if (!root) return false;
      const el =
        root.querySelector(`[data-search-match-id="${activeMatch.id}"]`) ||
        root.querySelector(`[data-block-id="${activeMatch.blockId}"]`);
      if (!el) return false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      return true;
    };
    let retry = 0;
    const timer = window.setTimeout(() => {
      if (!findAndScroll()) {
        retry = window.setTimeout(findAndScroll, 220);
      }
    }, 110);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMatch?.id]);

  // Keep the active match index valid when the result list shrinks.
  useEffect(() => {
    if (searchMatches.length > 0 && activeMatchIdx >= searchMatches.length) {
      setActiveMatchIdx(0);
    }
  }, [searchMatches.length, activeMatchIdx]);

  // Close appearance popover on outside click
  useEffect(() => {
    if (!appearanceOpen) return;
    const handler = (e: MouseEvent) => {
      if (appearanceRef.current && !appearanceRef.current.contains(e.target as Node)) {
        setAppearanceOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [appearanceOpen]);

  // Dismiss floating selection popover on outside mousedown
  useEffect(() => {
    if (!selection) return;
    const handler = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('[data-selection-popover]')) {
        setSelection(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [selection]);

  // Reader keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
        return;
      }
      if (e.key === 'Escape') {
        if (selection) setSelection(null);
        else if (appearanceOpen) setAppearanceOpen(false);
        else if (searchListOpen) setSearchListOpen(false);
        else if (searchOpen) {
          setSearchOpen(false);
          setSearchQuery('');
          setSearchListOpen(false);
        } else if (openFootnote) setOpenFootnote(null);
        return;
      }
      if (isTyping) return;
      if (e.key === ']') {
        setInspectorOpen((v) => !v);
      } else if (
        // PowerPoint decks handle their own arrows, PageUp/PageDown, Space and
        // presentation keys inside PptxViewer.
        doc.format !== 'pptx' &&
        settings.keyboardPageTurn &&
        e.key === 'ArrowRight' &&
        sectionIndex < totalSections - 1
      ) {
        goToSection(sectionIndex + 1);
      } else if (
        doc.format !== 'pptx' &&
        settings.keyboardPageTurn &&
        e.key === 'ArrowLeft' &&
        sectionIndex > 0
      ) {
        goToSection(sectionIndex - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    appearanceOpen,
    doc.format,
    goToSection,
    openFootnote,
    searchListOpen,
    searchOpen,
    sectionIndex,
    selection,
    settings.keyboardPageTurn,
    totalSections,
  ]);

  // Text selection listener for highlighting
  const handleStageMouseUp = useCallback(() => {
    // Wait a tick so double-click selection settles
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl =
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as HTMLElement)
          : range.startContainer.parentElement;
      const blockEl = startEl?.closest('[data-block-id]') as HTMLElement | null;
      if (!blockEl || !stageRef.current?.contains(blockEl)) {
        setSelection(null);
        return;
      }
      const blockId = blockEl.getAttribute('data-block-id');
      if (!blockId || blockId.startsWith('cell:')) {
        setSelection(null);
        return;
      }
      const offsets = getSelectionOffsets(blockEl, range);
      if (!offsets || offsets.text.length < 2) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const x = Math.min(Math.max(rect.left + rect.width / 2, 160), window.innerWidth - 160);
      const placeBelow = rect.top < 110;
      const y = placeBelow ? rect.bottom + 10 : rect.top - 10;
      setSelection({
        blockId,
        start: offsets.start,
        end: offsets.end,
        text: offsets.text,
        x,
        y,
        placeBelow,
      });
    }, 10);
  }, []);

  const createHighlight = (color: HighlightColor, opts?: { openNote?: boolean; sendToNotebook?: boolean }) => {
    if (!selection) return;
    const isSpeakerNote = doc.slides?.[sectionIndex]?.speakerNotesBlockId === selection.blockId;
    const loc = isSpeakerNote
      ? `${getLocationLabel(doc, sectionIndex)} · Notes`
      : getLocationLabel(doc, sectionIndex);
    const now = new Date().toISOString();
    const ann: Annotation = {
      id: makeId('ann'),
      docId: doc.id,
      sectionId: getSectionId(doc, sectionIndex),
      sectionIndex,
      blockId: selection.blockId,
      locationLabel: loc,
      startOffset: selection.start,
      endOffset: selection.end,
      quote: selection.text,
      note: '',
      color,
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    onAddAnnotation(ann);
    setActiveAnnotationId(ann.id);
    window.getSelection()?.removeAllRanges();
    setSelection(null);

    if (opts?.openNote) {
      setInspectorOpen(true);
      setInspectorTab('annotations');
      setEditingAnnotationId(ann.id);
    } else if (opts?.sendToNotebook) {
      onSendToNotebook(ann);
    } else {
      onToast(`Saved ${HIGHLIGHT_META[color].meaning.toLowerCase()} highlight`);
    }
  };

  const handleAddPageNote = (note: string, color: HighlightColor) => {
    const now = new Date().toISOString();
    const ann: Annotation = {
      id: makeId('ann'),
      docId: doc.id,
      sectionId: getSectionId(doc, sectionIndex),
      sectionIndex,
      blockId: 'page-note',
      locationLabel: getLocationLabel(doc, sectionIndex),
      startOffset: -1,
      endOffset: -1,
      quote: '',
      note,
      color,
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    onAddAnnotation(ann);
    setActiveAnnotationId(ann.id);
    onToast('Margin note saved');
  };

  const handleAnnotateCell = (sheetIdx: number, rowIdx: number, colIdx: number) => {
    const sheet = doc.sheets?.[sheetIdx];
    if (!sheet) return;
    const cell = sheet.rows[rowIdx]?.[colIdx];
    if (!cell) return;
    const ref = `${sheet.columns[colIdx]}${rowIdx + 1}`;
    const blockId = `cell:${sheet.id}:${ref}`;
    const existing = docAnnotations.find((a) => a.blockId === blockId);
    if (existing) {
      setInspectorOpen(true);
      setInspectorTab('annotations');
      setActiveAnnotationId(existing.id);
      setEditingAnnotationId(existing.id);
      return;
    }
    const header = sheet.rows[0]?.[colIdx]?.value ?? '';
    const rowLabel = sheet.rows[rowIdx]?.[0]?.value ?? '';
    const now = new Date().toISOString();
    const ann: Annotation = {
      id: makeId('ann'),
      docId: doc.id,
      sectionId: sheet.id,
      sectionIndex: sheetIdx,
      blockId,
      locationLabel: `${sheet.name} · ${ref}`,
      startOffset: -1,
      endOffset: -1,
      quote: `${ref} = ${cell.value}${cell.formula ? ` (${cell.formula})` : ''}${
        rowLabel && header && rowIdx > 0 ? ` — ${rowLabel} · ${header}` : ''
      }`,
      note: '',
      color: 'sky',
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    onAddAnnotation(ann);
    setInspectorOpen(true);
    setInspectorTab('annotations');
    setActiveAnnotationId(ann.id);
    setEditingAnnotationId(ann.id);
  };

  const handleJumpToAnnotation = (ann: Annotation) => {
    setActiveAnnotationId(ann.id);
    const targetSection = Math.min(
      Math.max(0, ann.sectionIndex),
      Math.max(0, totalSections - 1)
    );
    if (targetSection !== sectionIndexRef.current) {
      beginNav(targetSection);
      setSectionIndex(targetSection);
    }
    if (ann.blockId.startsWith('cell:') && doc.sheets) {
      const ref = ann.blockId.split(':')[2];
      const sheet = doc.sheets[ann.sectionIndex];
      if (sheet && ref) {
        const colLetter = ref.match(/^[A-Z]+/)?.[0] ?? 'A';
        const rowNum = parseInt(ref.replace(/^[A-Z]+/, ''), 10) - 1;
        const colIdx = sheet.columns.indexOf(colLetter);
        if (colIdx >= 0 && rowNum >= 0) setSelectedCell({ row: rowNum, col: colIdx });
      }
    }
    setPulsingAnnotationId(ann.id);
    setTimeout(() => {
      const el =
        stageRef.current?.querySelector(`[data-annotation-id="${ann.id}"]`) ||
        stageRef.current?.querySelector(`[data-block-id="${ann.blockId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
    setTimeout(() => setPulsingAnnotationId(null), 1500);
  };

  const handleClickInlineAnnotation = (annId: string) => {
    setActiveAnnotationId(annId);
    setInspectorOpen(true);
    setInspectorTab('annotations');
  };

  /** PdfPageView reports when the visible page image is painted or failed. */
  const handlePdfRenderState = useCallback((state: PdfPageRenderState) => {
    if (state.aspectRatio && Number.isFinite(state.aspectRatio)) {
      const key = `${state.path}|${state.pageIndex}`;
      setPdfRenderAspect((prev) =>
        prev && prev.key === key && Math.abs(prev.ratio - state.aspectRatio!) < 1e-4
          ? prev
          : { key, ratio: state.aspectRatio! }
      );
    }
    if (state.status === 'loading') return;
    setPendingNav((prev) => {
      if (!prev) return prev;
      if (prev.kind !== 'pdf' || prev.target !== state.pageIndex) return prev;
      return null;
    });
  }, []);

  // Track the scrollable stage size so "fit to screen" can recompute when the
  // window, sidebar or inspector changes width/height.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc.id]);

  const handlePdfViewChange = (mode: PdfViewMode) => {
    if (mode === pdfViewMode) return;
    setPdfViewMode(mode);
    if (mode === 'page' && doc.sourcePath) {
      beginNav(sectionIndex, 'page');
    } else {
      clearNav();
    }
  };

  const PDF_BASE_WIDTH = 760;
  const pdfFitMode: PdfFitMode = settings.pdfFitMode ?? 'custom';
  const currentPdfSection = doc.format === 'pdf' ? doc.sections?.[sectionIndex] : undefined;
  const pdfPageAspect = useMemo(() => {
    if (currentPdfSection?.pageWidth && currentPdfSection?.pageHeight) {
      return currentPdfSection.pageWidth / currentPdfSection.pageHeight;
    }
    const key = `${doc.sourcePath ?? ''}|${sectionIndex}`;
    if (pdfRenderAspect && pdfRenderAspect.key === key) return pdfRenderAspect.ratio;
    return null;
  }, [
    currentPdfSection?.pageWidth,
    currentPdfSection?.pageHeight,
    pdfRenderAspect,
    doc.sourcePath,
    sectionIndex,
  ]);

  // Effective magnification for rendered PDF pages. In fit modes it is derived
  // from the available stage area, so resizing the window keeps the page fitted.
  const pdfEffectiveZoom = useMemo(() => {
    if (pdfFitMode === 'custom') return settings.pdfZoom;
    const padX = stageSize.w >= 640 ? 88 : 40;
    const availW = Math.max(240, stageSize.w - padX);
    const availH = Math.max(220, stageSize.h - 188);
    if (pdfFitMode === 'fit-width' || !pdfCanvasActive) {
      return Math.max(25, Math.min(400, Math.round((100 * availW) / PDF_BASE_WIDTH)));
    }
    const aspect = pdfPageAspect ?? 0.773;
    const byWidth = availW / PDF_BASE_WIDTH;
    const byHeight = (availH * aspect) / PDF_BASE_WIDTH;
    return Math.max(25, Math.min(400, Math.round(100 * Math.min(byWidth, byHeight))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfFitMode, settings.pdfZoom, stageSize.w, stageSize.h, pdfCanvasActive, pdfPageAspect]);

  const changePdfZoom = (nextZoom: number) => {
    const clamped = Math.max(25, Math.min(400, nextZoom));
    const patch: Partial<ReaderSettings> = {};
    if (clamped !== settings.pdfZoom) patch.pdfZoom = clamped;
    if (pdfFitMode !== 'custom') patch.pdfFitMode = 'custom';
    if (Object.keys(patch).length > 0) onUpdateSettings(patch);
    if (pdfCanvasActive && clamped !== pdfEffectiveZoom) beginNav(sectionIndex, 'page');
  };

  const togglePdfFitMode = (mode: Exclude<PdfFitMode, 'custom'>) => {
    const next: PdfFitMode = pdfFitMode === mode ? 'custom' : mode;
    if (next === 'custom') {
      // Keep the current on-screen size when leaving a fit mode.
      onUpdateSettings({ pdfFitMode: 'custom', pdfZoom: pdfEffectiveZoom });
    } else {
      onUpdateSettings({ pdfFitMode: next });
    }
  };

  const toggleFocusMode = () => {
    if (!focusMode) {
      setFocusMode(true);
      setInspectorOpen(false);
      onSetSidebarCollapsed(true);
    } else {
      setFocusMode(false);
      setInspectorOpen(true);
      onSetSidebarCollapsed(false);
    }
  };

  const currentBookmarkLabel = useMemo(() => {
    if (doc.sections?.[sectionIndex]) {
      const s = doc.sections[sectionIndex];
      return `${s.label} — ${s.title}`;
    }
    if (doc.slides?.[sectionIndex]) {
      const s = doc.slides[sectionIndex];
      return `Slide ${s.number} — ${s.title}`;
    }
    if (doc.sheets?.[sectionIndex]) {
      return `Sheet — ${doc.sheets[sectionIndex].name}`;
    }
    return getLocationLabel(doc, sectionIndex);
  }, [doc, sectionIndex]);

  const isDark = settings.theme === 'night';
  const surfaceClass = `reader-surface-${settings.theme}`;

  const renderBlock = (block: ContentBlock, footnotes?: Footnote[], compact = false) => {
    const common = {
      annotations: docAnnotations,
      searchMatches,
      activeAnnotationId,
      pulsingAnnotationId,
      activeSearchMatchId: activeMatch?.id,
      onClickAnnotation: handleClickInlineAnnotation,
    };

    if (block.type === 'heading') {
      const cls =
        block.level === 1
          ? 'text-[1.45em] font-semibold mt-7 mb-3 leading-tight'
          : block.level === 2
            ? compact
              ? 'text-[1.05em] font-semibold mt-5 mb-2 leading-snug break-after-avoid'
              : 'text-[1.22em] font-medium mt-8 mb-3 leading-snug tracking-[-0.01em]'
            : 'text-[1.05em] font-medium mt-5 mb-2';
      return (
        <h3 key={block.id} className={cls} style={{ color: 'var(--r-ink)' }}>
          <HighlightedText blockId={block.id} text={block.text} {...common} />
        </h3>
      );
    }

    if (block.type === 'paragraph') {
      const fn = block.footnoteRef ? footnotes?.find((f) => f.id === block.footnoteRef) : undefined;
      return (
        <p
          key={block.id}
          className={cn(
            compact
              ? 'mb-3 text-justify hyphens-auto'
              : cn('mb-5', settings.justifyText && 'text-justify hyphens-auto'),
            block.dropCap && settings.dropCaps && !compact && 'epub-dropcap'
          )}
          style={{ color: 'var(--r-ink)' }}
        >
          <HighlightedText blockId={block.id} text={block.text} {...common} />
          {fn && (
            <button
              onClick={() => setOpenFootnote(openFootnote?.id === fn.id ? null : fn)}
              className="ml-0.5 align-super text-[0.68em] font-mono font-semibold text-[#23423A] dark:text-[#78B5A0] hover:underline px-0.5"
              style={{ color: isDark ? '#78B5A0' : '#23423A' }}
              title="View footnote"
            >
              [{fn.marker}]
            </button>
          )}
        </p>
      );
    }

    if (block.type === 'quote') {
      return (
        <blockquote
          key={block.id}
          className="my-6 pl-5 pr-4 py-3 border-l-2 rounded-r-md italic"
          style={{
            borderColor: isDark ? '#69A892' : '#23423A',
            backgroundColor: 'var(--r-quote-bg)',
            color: 'var(--r-ink)',
          }}
        >
          <HighlightedText blockId={block.id} text={block.text} {...common} />
          {block.attribution && (
            <footer
              className="mt-2 not-italic text-[0.8em] font-sans"
              style={{ color: 'var(--r-ink-muted)' }}
            >
              — {block.attribution}
            </footer>
          )}
        </blockquote>
      );
    }

    if (block.type === 'callout') {
      return (
        <div
          key={block.id}
          className="my-6 rounded-lg border p-4 font-sans text-[0.86em] leading-relaxed"
          style={{
            backgroundColor: 'var(--r-quote-bg)',
            borderColor: 'var(--r-rule)',
            color: 'var(--r-ink)',
          }}
        >
          <div
            className="text-[10.5px] font-mono uppercase tracking-[0.1em] font-semibold mb-1.5"
            style={{ color: isDark ? '#78B5A0' : '#23423A' }}
          >
            {block.label}
          </div>
          <HighlightedText blockId={block.id} text={block.text} {...common} />
        </div>
      );
    }

    if (block.type === 'list') {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag
          key={block.id}
          className={cn(
            'my-4 pl-5 space-y-2',
            block.ordered ? 'list-decimal' : 'list-disc'
          )}
          style={{ color: 'var(--r-ink)' }}
        >
          {block.items.map((it) => (
            <li key={it.id} className="pl-1">
              <HighlightedText blockId={it.id} text={it.text} {...common} />
            </li>
          ))}
        </ListTag>
      );
    }

    if (block.type === 'image') {
      return (
        <figure key={block.id} className="my-6 break-inside-avoid">
          <AssetImage
            docId={doc.id}
            src={block.src}
            alt={block.alt ?? ''}
            loading="lazy"
            className="mx-auto block max-w-full h-auto max-h-[70vh] rounded-md ring-1 ring-black/5 shadow-[0_2px_10px_rgba(28,27,24,0.08)]"
          />
          {block.alt && (
            <figcaption
              className="mt-2 text-center text-[12px] font-sans leading-relaxed"
              style={{ color: 'var(--r-ink-muted)' }}
            >
              {block.alt}
            </figcaption>
          )}
        </figure>
      );
    }

    if (block.type === 'table') {
      return (
        <div key={block.id} className="my-6 break-inside-avoid">
          {block.data.caption && (
            <p
              className="text-[11.5px] font-sans font-medium mb-2"
              style={{ color: 'var(--r-ink-muted)' }}
            >
              {block.data.caption}
            </p>
          )}
          <div className="overflow-x-auto rounded-md border" style={{ borderColor: 'var(--r-rule)' }}>
            <table className="w-full text-left border-collapse font-sans text-[12px]">
              <thead>
                <tr style={{ backgroundColor: 'var(--r-quote-bg)', borderBottom: '1px solid var(--r-rule)' }}>
                  {block.data.headers.map((h) => (
                    <th key={h} className="py-2 px-3 font-semibold" style={{ color: 'var(--r-ink)' }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.data.rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    style={{ borderBottom: rIdx < block.data.rows.length - 1 ? '1px solid var(--r-rule)' : undefined }}
                  >
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={cn('py-2 px-3 tabular-nums', cIdx === 0 && 'font-medium')}
                        style={{ color: 'var(--r-ink)' }}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    // abstract
    return (
      <div
        key={block.id}
        className={cn(
          'mb-6 p-4 rounded-sm border-y font-sans text-[12.5px] leading-[1.6]',
          settings.justifyText && 'text-justify hyphens-auto'
        )}
        style={{
          backgroundColor: 'var(--r-quote-bg)',
          borderColor: 'var(--r-rule)',
          color: 'var(--r-ink)',
        }}
      >
        <div className="text-[10px] font-mono uppercase tracking-[0.12em] font-semibold mb-1.5" style={{ color: 'var(--r-ink-muted)' }}>
          Abstract
        </div>
        <HighlightedText blockId={block.id} text={block.text} {...common} />
        <div className="mt-2.5 text-[11px]" style={{ color: 'var(--r-ink-muted)' }}>
          <span className="font-semibold">Keywords:</span> {block.keywords.join(' · ')}
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 bg-[#FAF9F6]">
      {/* Reader Toolbar — doubles as the window drag region on desktop */}
      <header
        data-view-header
        data-tauri-drag-region="deep"
        className="h-12 px-3 sm:px-4 border-b border-[#E3DFD5] bg-[#FAF9F6] flex items-center justify-between gap-2 shrink-0 z-20"
      >
        {/* Left: back + doc title */}
        <div className="flex items-center gap-1.5 min-w-0">
          {sidebarCollapsed && !focusMode && (
            <button
              onClick={onExpandSidebar}
              title="Expand sidebar ([)"
              className="hidden lg:flex p-1.5 rounded-md text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-[12.5px] text-[#524E46] hover:text-[#1C1B18] hover:bg-black/[0.05] transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Library</span>
          </button>
          <span className="h-4 w-[1px] bg-[#E0DCD2] mx-1 hidden sm:block" />
          <FormatBadge format={doc.format} compact className="hidden sm:inline-flex shrink-0" />
          <div className="min-w-0 ml-1">
            <div className="text-[13px] font-medium text-[#1C1B18] truncate max-w-[160px] sm:max-w-[240px] xl:max-w-[320px]">
              {doc.title}
            </div>
          </div>
        </div>

        {/* Center: format-aware navigation & controls */}
        <div className="hidden md:flex items-center gap-1.5">
          {doc.format !== 'xlsx' && doc.format !== 'pptx' && (
            <div className="flex items-center gap-0.5 bg-[#F0ECE4] border border-[#E2DDD2] rounded-md p-0.5">
              <button
                disabled={sectionIndex <= 0 || Boolean(pendingNav)}
                onClick={() => goToSection(sectionIndex - 1)}
                className="p-1 rounded text-[#524E46] hover:bg-white disabled:opacity-30"
                title="Previous (←)"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 inline-flex items-center gap-1.5 text-[11.5px] font-mono text-[#3D3A34] tabular-nums whitespace-nowrap">
                {pendingNav && (
                  <Loader2
                    className="w-3 h-3 animate-spin text-[#23423A] quire-delayed-show shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {doc.format === 'epub' && doc.sections?.[sectionIndex]
                    ? `${doc.sections[sectionIndex].label} of ${totalSections} · p. ${doc.sections[sectionIndex].pageNumber}`
                    : doc.format === 'pdf' && doc.sections?.[sectionIndex]
                      ? `${sectionIndex + 1} / ${totalSections} · p. ${doc.sections[sectionIndex].pageNumber}`
                      : `Sec. ${sectionIndex + 1} of ${totalSections}`}
                </span>
              </span>
              <button
                disabled={sectionIndex >= totalSections - 1 || Boolean(pendingNav)}
                onClick={() => goToSection(sectionIndex + 1)}
                className="p-1 rounded text-[#524E46] hover:bg-white disabled:opacity-30"
                title="Next (→)"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {doc.format === 'pdf' && (
            <div className="flex items-center gap-0.5 bg-[#F0ECE4] border border-[#E2DDD2] rounded-md p-0.5">
              <button
                onClick={() => changePdfZoom(pdfEffectiveZoom - 10)}
                className="p-1 rounded text-[#524E46] hover:bg-white"
                title="Zoom out"
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                onClick={() => changePdfZoom(100)}
                className={cn(
                  'px-1.5 text-[11px] font-mono tabular-nums rounded hover:bg-white',
                  pdfFitMode === 'custom' ? 'text-[#3D3A34]' : 'text-[#23423A] font-semibold'
                )}
                title={pdfFitMode === 'custom' ? 'Reset zoom' : 'Reset to 100%'}
              >
                {pdfEffectiveZoom}%
              </button>
              <button
                onClick={() => changePdfZoom(pdfEffectiveZoom + 10)}
                className="p-1 rounded text-[#524E46] hover:bg-white"
                title="Zoom in"
              >
                <Plus className="w-3 h-3" />
              </button>
              <span className="w-px h-4 bg-[#DDD7CB] mx-0.5" />
              <button
                onClick={() => togglePdfFitMode('fit-page')}
                className={cn(
                  'px-1.5 h-5 rounded text-[11px] font-medium transition-colors',
                  pdfFitMode === 'fit-page'
                    ? 'bg-[#23423A] text-[#FAF9F6]'
                    : 'text-[#524E46] hover:bg-white'
                )}
                title="Fit whole page to screen"
              >
                Fit
              </button>
              <button
                onClick={() => togglePdfFitMode('fit-width')}
                className={cn(
                  'px-1.5 h-5 rounded text-[11px] font-medium transition-colors',
                  pdfFitMode === 'fit-width'
                    ? 'bg-[#23423A] text-[#FAF9F6]'
                    : 'text-[#524E46] hover:bg-white'
                )}
                title="Fit page width to screen"
              >
                Width
              </button>
            </div>
          )}

          {doc.format === 'docx' && (
            <button
              onClick={() => onUpdateSettings({ docxCleanMode: !settings.docxCleanMode })}
              className={cn(
                'h-7 px-2.5 rounded-md border text-[11.5px] font-medium flex items-center gap-1.5 transition-colors',
                settings.docxCleanMode
                  ? 'bg-[#E6ECE9] border-[#B8CCC2] text-[#1B342D]'
                  : 'bg-white border-[#DED9CE] text-[#524E46] hover:bg-[#F3F0EA]'
              )}
            >
              <FileText className="w-3 h-3" />
              {settings.docxCleanMode ? 'Clean view' : 'Print layout'}
            </button>
          )}

          {doc.format === 'xlsx' && (
            <span className="text-[11.5px] font-mono text-[#6E695E] bg-[#F0ECE4] border border-[#E2DDD2] rounded-md px-2.5 py-1">
              {doc.sheets?.[sectionIndex]?.name} · {doc.sheets?.length ?? 1} sheets
            </span>
          )}
        </div>

        {/* Right: tools */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => {
              setSearchOpen((v) => !v);
              setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
            title="Find in document (⌘F)"
            className={cn(
              'p-1.5 rounded-md transition-colors',
              searchOpen ? 'bg-[#E6ECE9] text-[#23423A]' : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
            )}
          >
            <Search className="w-4 h-4" />
          </button>

          {/* Appearance popover */}
          <div className="relative" ref={appearanceRef}>
            <button
              onClick={() => setAppearanceOpen((v) => !v)}
              title="Reading appearance"
              className={cn(
                'p-1.5 rounded-md transition-colors',
                appearanceOpen ? 'bg-[#E6ECE9] text-[#23423A]' : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
              )}
            >
              <Type className="w-4 h-4" />
            </button>
            {appearanceOpen && (
              <div
                data-tauri-drag-region="false"
                className="absolute right-0 top-full mt-2 w-64 rounded-xl bg-white border border-[#DED9CE] shadow-xl p-3.5 space-y-3.5 z-50 animate-pop"
              >
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[#7A7468]">
                    Surface
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 mt-1.5">
                    {(
                      [
                        { id: 'paper', label: 'Paper', bg: '#FCFBF8', fg: '#1C1B18' },
                        { id: 'sepia', label: 'Sepia', bg: '#F4ECD8', fg: '#2E251A' },
                        { id: 'night', label: 'Night', bg: '#171715', fg: '#E6E3DC' },
                      ] as { id: ReaderTheme; label: string; bg: string; fg: string }[]
                    ).map((t) => (
                      <button
                        key={t.id}
                        onClick={() => onUpdateSettings({ theme: t.id })}
                        className={cn(
                          'h-9 rounded-md border text-[11.5px] font-medium transition-all',
                          settings.theme === t.id
                            ? 'ring-2 ring-[#23423A] border-transparent'
                            : 'border-[#DDD8CE]'
                        )}
                        style={{ backgroundColor: t.bg, color: t.fg }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[#7A7468]">
                    Typeface
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 mt-1.5">
                    {(
                      [
                        { id: 'newsreader', label: 'Editorial', cls: 'font-serif' },
                        { id: 'source-serif', label: 'Classic', cls: 'font-serif-alt' },
                        { id: 'inter', label: 'Sans', cls: 'font-sans' },
                      ] as { id: ReaderFont; label: string; cls: string }[]
                    ).map((f) => (
                      <button
                        key={f.id}
                        onClick={() => onUpdateSettings({ font: f.id })}
                        className={cn(
                          'py-1.5 rounded-md border text-[12px] transition-colors',
                          f.cls,
                          settings.font === f.id
                            ? 'bg-[#E6ECE9] border-[#23423A]/40 text-[#1B342D] font-medium'
                            : 'border-[#E2DDD2] text-[#423F38] hover:bg-[#FAF8F3]'
                        )}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] text-[#524E46]">Text size</span>
                  <div className="flex items-center gap-1 bg-[#F3F0EA] rounded-md p-0.5">
                    <button
                      onClick={() => onUpdateSettings({ fontSize: Math.max(14, settings.fontSize - 1) })}
                      className="w-7 h-6 rounded hover:bg-white text-[11px] font-medium"
                    >
                      A−
                    </button>
                    <span className="w-8 text-center font-mono text-[11px] tabular-nums">
                      {settings.fontSize}
                    </span>
                    <button
                      onClick={() => onUpdateSettings({ fontSize: Math.min(23, settings.fontSize + 1) })}
                      className="w-7 h-6 rounded hover:bg-white text-[12.5px] font-medium"
                    >
                      A+
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] text-[#524E46]">Line spacing</span>
                  <div className="flex items-center gap-1 bg-[#F3F0EA] rounded-md p-0.5">
                    {[1.5, 1.72, 1.92].map((lh, i) => (
                      <button
                        key={lh}
                        onClick={() => onUpdateSettings({ lineHeight: lh })}
                        className={cn(
                          'px-2 h-6 rounded text-[11px]',
                          Math.abs(settings.lineHeight - lh) < 0.05
                            ? 'bg-white text-[#1C1B18] shadow-xs font-medium'
                            : 'text-[#6E695E]'
                        )}
                      >
                        {['Tight', 'Calm', 'Airy'][i]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] text-[#524E46]">Measure</span>
                  <div className="flex items-center gap-1 bg-[#F3F0EA] rounded-md p-0.5">
                    {(['narrow', 'comfortable', 'wide'] as ReaderWidth[]).map((w) => (
                      <button
                        key={w}
                        onClick={() => onUpdateSettings({ width: w })}
                        className={cn(
                          'px-2 h-6 rounded text-[11px] capitalize',
                          settings.width === w
                            ? 'bg-white text-[#1C1B18] shadow-xs font-medium'
                            : 'text-[#6E695E]'
                        )}
                      >
                        {w === 'comfortable' ? 'Mid' : w}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => onToggleBookmark(doc.id, sectionIndex, currentBookmarkLabel)}
            title={isBookmarked ? 'Remove bookmark' : 'Bookmark location'}
            className={cn(
              'p-1.5 rounded-md transition-colors',
              isBookmarked ? 'text-[#23423A] bg-[#E6ECE9]' : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
            )}
          >
            <BookmarkIcon className={cn('w-4 h-4', isBookmarked && 'fill-[#23423A]')} />
          </button>

          <button
            onClick={() => onExportDoc(doc)}
            title="Export highlights & notes"
            className="hidden sm:flex p-1.5 rounded-md text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]"
          >
            <Download className="w-4 h-4" />
          </button>

          <button
            onClick={toggleFocusMode}
            title={focusMode ? 'Exit focus mode' : 'Focus mode'}
            className={cn(
              'hidden lg:flex p-1.5 rounded-md transition-colors',
              focusMode ? 'bg-[#E6ECE9] text-[#23423A]' : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
            )}
          >
            {focusMode ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            onClick={() => setInspectorOpen((v) => !v)}
            title="Toggle inspector (])"
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-[12px] transition-colors',
              inspectorOpen
                ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
                : 'text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]'
            )}
          >
            <PanelRight className="w-4 h-4" />
            {docAnnotations.length > 0 && (
              <span className="font-mono text-[10.5px] tabular-nums">{docAnnotations.length}</span>
            )}
          </button>
        </div>
      </header>

      {/* Subtle reading progress hairline; shimmers while a page is loading */}
      <div className="h-[2px] w-full bg-[#EAE5DC] shrink-0 relative overflow-hidden">
        <div
          className="h-full bg-[#23423A] transition-all duration-300"
          style={{ width: `${Math.max(4, Math.round(((sectionIndex + 1) / Math.max(1, totalSections)) * 100))}%` }}
        />
        {pendingNav && (
          <div className="absolute inset-0 quire-delayed-show" aria-hidden="true">
            <div className="quire-indeterminate h-full w-1/3 rounded-full bg-[#23423A]" />
          </div>
        )}
      </div>

      {/* Body: Stage + Right Inspector */}
      <div className="flex-1 flex min-h-0 relative">
        <div className={cn('flex-1 min-w-0 relative flex flex-col', surfaceClass)}>
        {/* In-document floating search bar */}
        {searchOpen && (
          <div
            className="absolute right-4 z-40 flex flex-col items-end gap-1.5 max-w-[calc(100%-2rem)]"
            style={{ top: doc.format === 'pptx' ? 56 : 12 }}
          >
            <div className="flex flex-wrap items-center justify-end gap-1.5 bg-white border border-[#D8D3C8] rounded-lg shadow-lg px-2.5 py-1.5 animate-pop max-w-full">
              <Search className="w-3.5 h-3.5 text-[#8A857A] shrink-0" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setActiveMatchIdx(0);
                  setSearchListOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchMatches.length > 0) {
                    setActiveMatchIdx((i) =>
                      e.shiftKey
                        ? (i - 1 + searchMatches.length) % searchMatches.length
                        : (i + 1) % searchMatches.length
                    );
                  }
                }}
                placeholder="Find in document…"
                className="w-36 sm:w-48 text-[12.5px] text-[#1C1B18] focus:outline-none"
              />
              <button
                onClick={() => {
                  setSearchAllWords((v) => !v);
                  setActiveMatchIdx(0);
                }}
                title="Match each word separately (any order) instead of the exact phrase"
                className={cn(
                  'px-1.5 h-5 rounded text-[10.5px] font-medium transition-colors',
                  searchAllWords
                    ? 'bg-[#E6ECE9] text-[#23423A]'
                    : 'text-[#7A7468] hover:bg-black/[0.05] hover:text-[#1C1B18]'
                )}
              >
                All words
              </button>
              <button
                disabled={searchMatches.length === 0}
                onClick={() => setSearchListOpen((v) => !v)}
                title={searchMatches.length ? 'Show all matches' : undefined}
                className={cn(
                  'inline-flex items-center gap-0.5 text-[11px] font-mono tabular-nums min-w-[54px] justify-end rounded px-1 py-0.5',
                  searchMatches.length > 0 && 'hover:bg-black/[0.05]',
                  searchListOpen && 'bg-[#EEF3F0] text-[#23423A]'
                )}
              >
                {searchQuery.trim().length < 2
                  ? ''
                  : searchMatches.length === 0
                    ? '0 / 0'
                    : `${safeMatchIdx + 1} / ${searchMatches.length}`}
                {searchMatches.length > 0 && (
                  <ChevronDown
                    className={cn('w-3 h-3 transition-transform', searchListOpen && 'rotate-180')}
                  />
                )}
              </button>
              <button
                disabled={searchMatches.length === 0}
                onClick={() =>
                  setActiveMatchIdx((i) => (i - 1 + searchMatches.length) % searchMatches.length)
                }
                title="Previous match (Shift+Enter)"
                className="p-0.5 rounded hover:bg-black/[0.05] disabled:opacity-30"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={searchMatches.length === 0}
                onClick={() => setActiveMatchIdx((i) => (i + 1) % searchMatches.length)}
                title="Next match (Enter)"
                className="p-0.5 rounded hover:bg-black/[0.05] disabled:opacity-30"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  setSearchOpen(false);
                  setSearchQuery('');
                  setSearchListOpen(false);
                }}
                title="Close search (Esc)"
                className="p-0.5 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.05]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
              {activeMatch && pdfCanvasActive && activeMatch.sectionIndex === sectionIndex && (
                <button
                  onClick={() => handlePdfViewChange('text')}
                  title="Search highlights and text selection are shown in Text view"
                  className="h-5 px-2 rounded bg-[#23423A] hover:bg-[#1B342D] text-[#FAF9F6] text-[10.5px] font-medium"
                >
                  Show in Text view
                </button>
              )}
            </div>
            {activeMatch && (
              <div className="text-[10.5px] font-mono text-[#7A7468] bg-white/85 border border-[#E3DFD5] rounded px-2 py-0.5 max-w-full truncate">
                Match {safeMatchIdx + 1} · {activeMatch.locationLabel}
              </div>
            )}

            {searchListOpen && searchMatches.length > 0 && (
              <div className="w-[380px] max-w-full max-h-[320px] overflow-y-auto bg-white border border-[#D8D3C8] rounded-lg shadow-xl p-1.5 animate-pop">
                {searchMatches.slice(0, 80).map((m, idx) => {
                  const entryText = searchEntryText.get(m.blockId) ?? '';
                  const snippet = entryText
                    ? buildSnippet(entryText, debouncedSearchQuery, 44)
                    : '';
                  return (
                    <button
                      key={m.id}
                      onClick={() => {
                        setActiveMatchIdx(idx);
                        setSearchListOpen(false);
                      }}
                      className={cn(
                        'w-full text-left px-2.5 py-1.5 rounded-md flex items-start gap-2 transition-colors',
                        idx === safeMatchIdx ? 'bg-[#EEF3F0]' : 'hover:bg-[#FAF8F3]'
                      )}
                    >
                      <span className="shrink-0 font-mono text-[10px] text-[#8A857A] tabular-nums mt-[3px] min-w-[22px]">
                        {idx + 1}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-[10.5px] font-mono text-[#7A7468] truncate">
                          {m.locationLabel}
                        </span>
                        <span className="block text-[12px] text-[#2B2924] leading-snug line-clamp-2 font-serif">
                          {snippet || entryText}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {searchMatches.length > 80 && (
                  <div className="px-2.5 py-1.5 text-[10.5px] text-[#8A857A]">
                    Showing the first 80 of {searchMatches.length} matches — refine the search to narrow it down.
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Document Stage */}
        <main
          ref={stageRef}
          onMouseUp={handleStageMouseUp}
          onScroll={() => selection && setSelection(null)}
          className={cn('flex-1 min-w-0 overflow-y-auto transition-colors duration-200', surfaceClass)}
          style={{
            backgroundColor:
              doc.format === 'epub' || (doc.format === 'docx' && settings.docxCleanMode)
                ? 'var(--r-bg)'
                : 'var(--r-desk)',
          }}
        >
          {/* EPUB RENDERER */}
          {doc.format === 'epub' && doc.sections?.[sectionIndex] && (() => {
            const sec = doc.sections[sectionIndex];
            return (
              <article
                className={cn(
                  'mx-auto px-6 sm:px-10 py-12 sm:py-16 transition-all',
                  WIDTH_CLASS[settings.width],
                  FONT_CLASS[settings.font]
                )}
                style={{
                  fontSize: `${settings.fontSize}px`,
                  lineHeight: settings.lineHeight,
                  color: 'var(--r-ink)',
                }}
              >
                <header className="mb-10 pb-6 border-b" style={{ borderColor: 'var(--r-rule)' }}>
                  <div
                    className="font-mono text-[11px] uppercase tracking-[0.16em] mb-2"
                    style={{ color: 'var(--r-ink-muted)' }}
                  >
                    {sec.label} · Page {sec.pageNumber}
                  </div>
                  <h2 className="font-serif text-[1.95em] font-medium leading-[1.12] tracking-[-0.02em]">
                    {sec.title}
                  </h2>
                  {sec.epigraph && (
                    <div className="mt-5 pl-4 border-l" style={{ borderColor: 'var(--r-rule)' }}>
                      <p className="italic text-[0.9em] leading-relaxed" style={{ color: 'var(--r-ink-muted)' }}>
                        “{sec.epigraph.text}”
                      </p>
                      <p className="font-sans text-[11.5px] mt-1" style={{ color: 'var(--r-ink-muted)' }}>
                        — {sec.epigraph.author}
                      </p>
                    </div>
                  )}
                </header>

                {doc.isImportedStub && (
                  <div className="mb-6 rounded-lg border border-dashed p-3.5 font-sans text-[12.5px]" style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink-muted)' }}>
                    Frontend MVP preview: metadata was captured from your imported file. You can highlight and annotate the preview text below, or attach notes in the inspector.
                  </div>
                )}

                <div>{sec.blocks.map((b) => renderBlock(b, sec.footnotes))}</div>

                {/* Inline footnote card */}
                {openFootnote && (
                  <div
                    className="my-6 rounded-lg border p-3.5 font-sans text-[12.5px] leading-relaxed flex items-start justify-between gap-3 animate-pop"
                    style={{
                      backgroundColor: 'var(--r-quote-bg)',
                      borderColor: 'var(--r-rule)',
                      color: 'var(--r-ink)',
                    }}
                  >
                    <div>
                      <span className="font-mono font-semibold mr-2">[{openFootnote.marker}]</span>
                      {openFootnote.text}
                    </div>
                    <button
                      onClick={() => setOpenFootnote(null)}
                      className="p-0.5 shrink-0 opacity-60 hover:opacity-100"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Chapter pager */}
                <footer
                  className="mt-14 pt-6 border-t flex items-center justify-between gap-4 font-sans text-[12.5px]"
                  style={{ borderColor: 'var(--r-rule)' }}
                >
                  <button
                    disabled={sectionIndex <= 0 || Boolean(pendingNav)}
                    onClick={() => goToSection(sectionIndex - 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border disabled:opacity-30 hover:opacity-80 transition-opacity"
                    style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink)' }}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    {sectionIndex > 0 ? doc.sections[sectionIndex - 1].label : 'Start'}
                  </button>
                  <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--r-ink-muted)' }}>
                    {doc.title} · {sectionIndex + 1} of {totalSections}
                  </span>
                  <button
                    disabled={sectionIndex >= totalSections - 1 || Boolean(pendingNav)}
                    onClick={() => goToSection(sectionIndex + 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border disabled:opacity-30 hover:opacity-80 transition-opacity"
                    style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink)' }}
                  >
                    {sectionIndex < totalSections - 1 ? doc.sections[sectionIndex + 1].label : 'End'}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </footer>
              </article>
            );
          })()}

          {/* PDF RENDERER */}
          {doc.format === 'pdf' && doc.sections?.[sectionIndex] && (() => {
            const sec = doc.sections[sectionIndex];
            const scaleWidth = Math.round((760 * pdfEffectiveZoom) / 100);
            const abstractBlock = sec.blocks.find((b) => b.type === 'abstract');
            const bodyBlocks = sec.blocks.filter((b) => b.type !== 'abstract');
            const showPageCanvas = Boolean(doc.sourcePath) && pdfViewMode === 'page';
            return (
              <div className="py-8 px-4 sm:px-8 flex flex-col items-center">
                {doc.sourcePath && (
                  <div
                    className="w-full mb-3 flex items-center justify-between gap-3"
                    style={{ maxWidth: `${scaleWidth}px` }}
                  >
                    <div className="inline-flex items-center p-0.5 rounded-md bg-white/80 border border-[#E2DDD2]">
                      <button
                        onClick={() => handlePdfViewChange('page')}
                        title="Rendered page (actual PDF layout)"
                        className={cn(
                          'px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors',
                          pdfViewMode === 'page'
                            ? 'bg-[#23423A] text-[#FAF9F6]'
                            : 'text-[#57534A] hover:text-[#1C1B18]'
                        )}
                      >
                        Page
                      </button>
                      <button
                        onClick={() => handlePdfViewChange('text')}
                        title="Extracted text (selectable and annotatable)"
                        className={cn(
                          'px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors',
                          pdfViewMode === 'text'
                            ? 'bg-[#23423A] text-[#FAF9F6]'
                            : 'text-[#57534A] hover:text-[#1C1B18]'
                        )}
                      >
                        Text
                      </button>
                    </div>
                    <span
                      className="font-mono text-[11px] tabular-nums"
                      style={{ color: 'var(--r-ink-muted)' }}
                    >
                      {sec.label}
                    </span>
                  </div>
                )}

                {showPageCanvas ? (
                  <PdfPageView
                    path={doc.sourcePath!}
                    pageIndex={sectionIndex}
                    zoom={pdfEffectiveZoom}
                    pageCount={totalSections}
                    onRenderState={handlePdfRenderState}
                  />
                ) : (
                <article
                  className="w-full rounded-[3px] sheet-shadow px-8 sm:px-14 py-10 sm:py-12 transition-all font-serif-alt"
                  style={{
                    maxWidth: `${scaleWidth}px`,
                    backgroundColor: 'var(--r-sheet)',
                    color: 'var(--r-ink)',
                    fontSize: `${Math.round(14.5 * (pdfEffectiveZoom / 100) * 10) / 10}px`,
                    lineHeight: 1.62,
                  }}
                >
                  {/* Running header */}
                  <div
                    className="flex items-center justify-between pb-3 mb-7 border-b font-mono text-[9.5px] uppercase tracking-[0.09em]"
                    style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink-muted)' }}
                  >
                    <span className="truncate">{sec.runningHeader || doc.publisher}</span>
                    <span className="shrink-0 ml-3 tabular-nums">p. {sec.pageNumber}</span>
                  </div>

                  {/* Page 1 scholarly title header */}
                  {sectionIndex === 0 && (
                    <header className="mb-6">
                      <h2 className="font-serif text-[1.85em] font-semibold leading-[1.15] tracking-[-0.015em]">
                        {doc.title}
                      </h2>
                      {doc.subtitle && (
                        <p className="font-serif italic text-[1.1em] mt-1" style={{ color: 'var(--r-ink-muted)' }}>
                          {doc.subtitle}
                        </p>
                      )}
                      <p className="font-sans text-[12.5px] font-medium mt-3">
                        {doc.authors.join(' · ')}
                      </p>
                      <p className="font-mono text-[10.5px] mt-1" style={{ color: 'var(--r-ink-muted)' }}>
                        {doc.journal || doc.publisher} ({doc.year})
                        {doc.doi ? ` · doi:${doc.doi}` : ''}
                      </p>
                    </header>
                  )}

                  {abstractBlock && renderBlock(abstractBlock, sec.footnotes, true)}

                  <div className={cn(sec.twoColumn && 'md:columns-2 md:gap-8')}>
                    {bodyBlocks.map((b) => renderBlock(b, sec.footnotes, Boolean(sec.twoColumn)))}
                  </div>

                  {/* Page footer */}
                  <div
                    className="mt-10 pt-3 border-t flex items-center justify-between font-mono text-[10px]"
                    style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink-muted)' }}
                  >
                    <span>{doc.authors[0]}{doc.authors.length > 1 ? ' et al.' : ''} ({doc.year})</span>
                    <span className="tabular-nums">{sec.pageNumber}</span>
                  </div>
                </article>
                )}

                {/* Subtle page switcher below sheet */}
                <div className="mt-5 flex items-center gap-2 font-sans text-[12px]">
                  <button
                    disabled={sectionIndex <= 0 || Boolean(pendingNav)}
                    onClick={() => goToSection(sectionIndex - 1)}
                    className="px-3 py-1.5 rounded-md bg-white/85 border border-[#D8D3C8] text-[#2B2924] disabled:opacity-35 hover:bg-white"
                  >
                    Previous page
                  </button>
                  <span className="font-mono text-[11px] px-2 tabular-nums" style={{ color: 'var(--r-ink-muted)' }}>
                    Page {sectionIndex + 1} of {totalSections}
                  </span>
                  <button
                    disabled={sectionIndex >= totalSections - 1 || Boolean(pendingNav)}
                    onClick={() => goToSection(sectionIndex + 1)}
                    className="px-3 py-1.5 rounded-md bg-white/85 border border-[#D8D3C8] text-[#2B2924] disabled:opacity-35 hover:bg-white"
                  >
                    Next page
                  </button>
                </div>
              </div>
            );
          })()}

          {/* DOCX RENDERER */}
          {doc.format === 'docx' && doc.sections?.[sectionIndex] && (() => {
            const sec = doc.sections[sectionIndex];
            const clean = settings.docxCleanMode;
            return (
              <div className={cn(clean ? 'py-12 px-6' : 'py-8 px-4 sm:px-8 flex flex-col items-center')}>
                <article
                  className={cn(
                    'w-full transition-all',
                    clean
                      ? cn('mx-auto', WIDTH_CLASS[settings.width], FONT_CLASS[settings.font])
                      : 'max-w-[760px] rounded-[3px] sheet-shadow px-8 sm:px-14 py-10 sm:py-12 font-sans'
                  )}
                  style={{
                    backgroundColor: clean ? 'transparent' : 'var(--r-sheet)',
                    color: 'var(--r-ink)',
                    fontSize: clean ? `${settings.fontSize}px` : '14.5px',
                    lineHeight: clean ? settings.lineHeight : 1.65,
                  }}
                >
                  {!clean && (
                    <div
                      className="h-1 w-14 rounded-full mb-5"
                      style={{ backgroundColor: doc.cover.accent }}
                    />
                  )}
                  {sectionIndex === 0 && (
                    <header className="mb-6">
                      <div className="font-mono text-[10.5px] uppercase tracking-[0.1em] mb-1.5" style={{ color: 'var(--r-ink-muted)' }}>
                        {doc.publisher} · {doc.year}
                      </div>
                      <h2 className="text-[1.7em] font-semibold leading-[1.2] tracking-[-0.02em]">
                        {doc.title}
                      </h2>
                      {doc.subtitle && (
                        <p className="text-[1em] mt-1" style={{ color: 'var(--r-ink-muted)' }}>
                          {doc.subtitle}
                        </p>
                      )}
                    </header>
                  )}
                  {sectionIndex > 0 && (
                    <div className="font-mono text-[10.5px] uppercase tracking-[0.1em] mb-4 pb-2 border-b" style={{ borderColor: 'var(--r-rule)', color: 'var(--r-ink-muted)' }}>
                      {doc.title} — {sec.label}: {sec.title}
                    </div>
                  )}
                  {sec.blocks.map((b) => renderBlock(b, sec.footnotes))}
                </article>
                {totalSections > 1 && (
                  <div className="mt-5 flex items-center justify-center gap-2 text-[12px]">
                    <button
                      disabled={sectionIndex <= 0 || Boolean(pendingNav)}
                      onClick={() => goToSection(sectionIndex - 1)}
                      className="px-3 py-1.5 rounded-md bg-white/85 border border-[#D8D3C8] text-[#2B2924] disabled:opacity-35 hover:bg-white"
                    >
                      Previous section
                    </button>
                    <button
                      disabled={sectionIndex >= totalSections - 1 || Boolean(pendingNav)}
                      onClick={() => goToSection(sectionIndex + 1)}
                      className="px-3 py-1.5 rounded-md bg-white/85 border border-[#D8D3C8] text-[#2B2924] disabled:opacity-35 hover:bg-white"
                    >
                      Next section
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

          {/* PPTX RENDERER */}
          {doc.format === 'pptx' && doc.slides?.[sectionIndex] && (
            <PptxViewer
              doc={doc}
              sectionIndex={sectionIndex}
              totalSlides={totalSections}
              onNavigate={(idx, scrollTop = true) => goToSection(idx, scrollTop)}
              annotations={docAnnotations}
              searchMatches={searchMatches}
              activeAnnotationId={activeAnnotationId}
              pulsingAnnotationId={pulsingAnnotationId}
              activeMatchId={activeMatch?.id}
              onClickAnnotation={handleClickInlineAnnotation}
              showSpeakerNotes={settings.showSpeakerNotes}
              onToggleSpeakerNotes={() =>
                onUpdateSettings({ showSpeakerNotes: !settings.showSpeakerNotes })
              }
              keyboardPageTurn={settings.keyboardPageTurn}
            />
          )}

          {/* XLSX RENDERER */}
          {doc.format === 'xlsx' && doc.sheets?.[sectionIndex] && (
            <SpreadsheetView
              doc={doc}
              sectionIndex={sectionIndex}
              selectedCell={selectedCell}
              onSelectCell={setSelectedCell}
              annotations={docAnnotations}
              searchMatches={searchMatches}
              activeSearchMatchId={activeMatch?.id}
              pulsingAnnotationId={pulsingAnnotationId}
              onSelectSheet={(idx) => goToSection(idx, false)}
              onAnnotateCell={handleAnnotateCell}
              onOpenAnnotation={(ann) => {
                setActiveAnnotationId(ann.id);
                setInspectorOpen(true);
                setInspectorTab('annotations');
              }}
            />
          )}
        </main>

        {/* Stage-level loading feedback for slow page turns and renders.
            PDF page turns show PdfPageView's own dimmed-page card instead, so
            only the toolbar spinner and progress hairline cover those. */}
        {pendingNav && pendingNav.kind === 'paint' && (
          <div
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center quire-delayed-show"
            role="status"
            aria-live="polite"
          >
            <div className="absolute inset-0 quire-stage-loading" />
            <div
              className="relative flex flex-col items-center gap-3 rounded-2xl border px-6 py-5 text-center max-w-[280px] mx-4 backdrop-blur-sm"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--r-sheet, #ffffff) 94%, transparent)',
                borderColor: 'var(--r-rule, #E3DFD5)',
                color: 'var(--r-ink, #1C1B18)',
                boxShadow: '0 18px 50px -18px rgba(0, 0, 0, 0.38)',
              }}
            >
              <span className="relative flex items-center justify-center w-10 h-10">
                <span
                  className="absolute inset-0 rounded-full border-2 opacity-20"
                  style={{ borderColor: 'var(--r-accent, #23423A)' }}
                />
                <Loader2
                  className="w-6 h-6 animate-spin"
                  style={{ color: 'var(--r-accent, #23423A)' }}
                />
              </span>
              <div>
                <div className="text-[13px] font-medium leading-tight">
                  Loading {pendingNav.title}
                </div>
                <div
                  className="text-[11.5px] leading-relaxed mt-1"
                  style={{ color: 'var(--r-ink-muted, #7A7468)' }}
                >
                  {pendingNav.detail}
                </div>
              </div>
            </div>
          </div>
        )}
        </div>

        {/* Right Knowledge Inspector (desktop inline, mobile drawer) */}
        {inspectorOpen && (
          <>
            <div className="hidden lg:block h-full shrink-0">
              <ReaderInspector
                doc={doc}
                sectionIndex={sectionIndex}
                annotations={docAnnotations}
                bookmarks={docBookmarks}
                collections={collections}
                citationStyle={settings.citationStyle}
                onChangeCitationStyle={(style) => onUpdateSettings({ citationStyle: style })}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                activeAnnotationId={activeAnnotationId}
                editingAnnotationId={editingAnnotationId}
                onClearEditing={() => setEditingAnnotationId(null)}
                onJumpToSection={(idx) => goToSection(idx)}
                onJumpToAnnotation={handleJumpToAnnotation}
                onUpdateAnnotation={onUpdateAnnotation}
                onDeleteAnnotation={onDeleteAnnotation}
                onAddPageNote={handleAddPageNote}
                onSendToNotebook={onSendToNotebook}
                onRemoveBookmark={onRemoveBookmark}
                onUpdateDocument={onUpdateDocument}
                onExportDoc={() => onExportDoc(doc)}
                onPromoteDocNote={() => onPromoteDocNote(doc)}
                onToast={onToast}
                onClose={() => setInspectorOpen(false)}
              />
            </div>
            <div className="lg:hidden fixed inset-0 z-40 flex justify-end">
              <div className="fixed inset-0 bg-black/25" onClick={() => setInspectorOpen(false)} />
              <div className="relative z-10 h-full shadow-2xl">
                <ReaderInspector
                  doc={doc}
                  sectionIndex={sectionIndex}
                  annotations={docAnnotations}
                  bookmarks={docBookmarks}
                  collections={collections}
                  citationStyle={settings.citationStyle}
                  onChangeCitationStyle={(style) => onUpdateSettings({ citationStyle: style })}
                  activeTab={inspectorTab}
                  onTabChange={setInspectorTab}
                  activeAnnotationId={activeAnnotationId}
                  editingAnnotationId={editingAnnotationId}
                  onClearEditing={() => setEditingAnnotationId(null)}
                  onJumpToSection={(idx) => {
                    goToSection(idx);
                    setInspectorOpen(false);
                  }}
                  onJumpToAnnotation={(ann) => {
                    handleJumpToAnnotation(ann);
                    setInspectorOpen(false);
                  }}
                  onUpdateAnnotation={onUpdateAnnotation}
                  onDeleteAnnotation={onDeleteAnnotation}
                  onAddPageNote={handleAddPageNote}
                  onSendToNotebook={onSendToNotebook}
                  onRemoveBookmark={onRemoveBookmark}
                  onUpdateDocument={onUpdateDocument}
                  onExportDoc={() => onExportDoc(doc)}
                  onPromoteDocNote={() => onPromoteDocNote(doc)}
                  onToast={onToast}
                  onClose={() => setInspectorOpen(false)}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Floating text-selection popover */}
      {selection && (
        <div
          data-selection-popover
          onMouseDown={(e) => e.preventDefault()}
          className="fixed z-50"
          style={{
            left: selection.x,
            top: selection.y,
            transform: selection.placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
          }}
        >
          <div className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1C1B18] text-[#FAF9F6] shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/10 animate-pop">
          {HIGHLIGHT_COLORS.map((c) => {
            const m = HIGHLIGHT_META[c];
            return (
              <button
                key={c}
                onClick={() => createHighlight(c)}
                title={`Highlight: ${m.meaning}`}
                className="w-6 h-6 rounded-full flex items-center justify-center hover:scale-110 transition-transform"
              >
                <span
                  className="w-4 h-4 rounded-full ring-1 ring-white/25"
                  style={{ backgroundColor: m.swatch }}
                />
              </button>
            );
          })}
          <span className="h-4 w-[1px] bg-white/15 mx-1" />
          <button
            onClick={() => createHighlight('ochre', { openNote: true })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] font-medium hover:bg-white/10 transition-colors"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            Note
          </button>
          <button
            onClick={() => createHighlight('ochre', { sendToNotebook: true })}
            title="Highlight & link to Notebook"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] font-medium hover:bg-white/10 transition-colors"
          >
            <NotebookPen className="w-3.5 h-3.5" />
            Link
          </button>
          <button
            onClick={() => {
              const txt = `“${selection.text}” — ${doc.title} (${doc.authors[0]}, ${getLocationLabel(doc, sectionIndex)})`;
              navigator.clipboard?.writeText(txt).catch(() => {});
              window.getSelection()?.removeAllRanges();
              setSelection(null);
              onToast('Copied quote with citation');
            }}
            title="Copy quote with citation"
            className="p-1.5 rounded hover:bg-white/10 transition-colors"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          </div>
        </div>
      )}
    </div>
  );
};
