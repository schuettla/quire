import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FolderPlus,
  Highlighter,
  LayoutGrid,
  List,
  Menu,
  MoreHorizontal,
  PanelLeftOpen,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  Annotation,
  Collection,
  DocFormat,
  LibraryDocument,
  LibraryFolder,
  ReaderSettings,
  ReadingStatus,
} from '../types';
import {
  formatCitation,
  formatRelativeDate,
  getLocationLabel,
  HIGHLIGHT_META,
  type CitationStyle,
} from '../utils/text';
import { DocumentCover, FormatBadge } from './DocumentCover';
import { isDesktop, queryLibrary, revealInExplorer } from '../api';
import { cn } from '../utils/cn';

type SortKey = 'recent' | 'title' | 'author' | 'progress' | 'annotations';

interface LibraryViewProps {
  mode: 'library' | 'reading';
  documents: LibraryDocument[];
  annotations: Annotation[];
  collections: Collection[];
  selectedCollectionId: string | null;
  selectedFolderId: string | null;
  folders: LibraryFolder[];
  selectedFormat: DocFormat | 'all';
  selectedTag: string | null;
  starredOnly: boolean;
  settings: ReaderSettings;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onUpdateSettings: (patch: Partial<ReaderSettings>) => void;
  onOpenMobileSidebar: () => void;
  onSelectFormat: (fmt: DocFormat | 'all') => void;
  onClearFilters: () => void;
  onOpenDocument: (docId: string) => void;
  onUpdateDocument: (docId: string, patch: Partial<LibraryDocument>) => void;
  onDeleteDocument: (docId: string) => void;
  onOpenImport: () => void;
  onAddFolder: () => void;
  onToast: (text: string) => void;
}

const STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: 'To Read',
  reading: 'Reading',
  finished: 'Finished',
};

export const LibraryView: React.FC<LibraryViewProps> = ({
  mode,
  documents,
  annotations,
  collections,
  selectedCollectionId,
  selectedFolderId,
  folders,
  selectedFormat,
  selectedTag,
  starredOnly,
  settings,
  sidebarCollapsed,
  onExpandSidebar,
  onUpdateSettings,
  onOpenMobileSidebar,
  onSelectFormat,
  onClearFilters,
  onOpenDocument,
  onUpdateDocument,
  onDeleteDocument,
  onOpenImport,
  onAddFolder,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | 'all'>('all');
  const PAGE_SIZE = 60;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // Desktop libraries are filtered, sorted and paged in SQLite. The local
  // filtering below remains as the immediate/first-paint and browser fallback.
  const [serverItems, setServerItems] = useState<LibraryDocument[] | null>(null);
  const [serverTotal, setServerTotal] = useState(0);
  const serverItemsRef = useRef<LibraryDocument[]>([]);
  const serverTotalRef = useRef(0);
  const serverRequestRef = useRef(0);
  const serverBusyRef = useRef(false);
  const serverQuery = useMemo(
    () => ({
      mode,
      collectionId: selectedCollectionId,
      folderId: selectedFolderId,
      format: selectedFormat,
      tag: selectedTag,
      starredOnly,
      status: statusFilter,
      search: deferredQuery.trim(),
      sort: settings.librarySort,
    }),
    [
      mode,
      selectedCollectionId,
      selectedFolderId,
      selectedFormat,
      selectedTag,
      starredOnly,
      statusFilter,
      deferredQuery,
      settings.librarySort,
    ]
  );
  const [inspectDocId, setInspectDocId] = useState<string | null>(null);
  const [newTag, setNewTag] = useState('');
  const [copiedCite, setCopiedCite] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  // Layout, sorting and citation style are real preferences persisted through
  // Settings, so a change in the header is remembered across launches.
  const sortBy: SortKey = settings.librarySort;
  const viewMode = settings.libraryLayout;
  const citeStyle = settings.citationStyle;
  const setSortBy = (value: SortKey) => onUpdateSettings({ librarySort: value });
  const setViewMode = (value: 'grid' | 'list') => onUpdateSettings({ libraryLayout: value });
  const setCiteStyle = (value: CitationStyle) => onUpdateSettings({ citationStyle: value });

  useEffect(() => {
    setConfirmingRemove(false);
  }, [inspectDocId]);

  const annCountByDoc = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of annotations) {
      map.set(a.docId, (map.get(a.docId) ?? 0) + 1);
    }
    return map;
  }, [annotations]);

  const colMap = useMemo(
    () => new Map(collections.map((c) => [c.id, c])),
    [collections]
  );

  const hasActiveFilter =
    mode === 'reading' ||
    Boolean(selectedCollectionId) ||
    Boolean(selectedFolderId) ||
    selectedFormat !== 'all' ||
    Boolean(selectedTag) ||
    starredOnly ||
    statusFilter !== 'all' ||
    query.trim().length > 0;

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return documents
      .filter((d) => {
        if (mode === 'reading' && d.status !== 'reading') return false;
        if (selectedCollectionId && d.collectionId !== selectedCollectionId) return false;
        if (selectedFolderId && d.folderId !== selectedFolderId) return false;
        if (selectedFormat !== 'all' && d.format !== selectedFormat) return false;
        if (selectedTag && !d.tags.includes(selectedTag)) return false;
        if (starredOnly && !d.starred) return false;
        if (statusFilter !== 'all' && d.status !== statusFilter) return false;
        if (q) {
          const hay = `${d.title} ${d.subtitle ?? ''} ${d.authors.join(' ')} ${d.publisher} ${d.tags.join(' ')} ${d.format}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'recent') return b.lastOpened.localeCompare(a.lastOpened);
        if (sortBy === 'title') return a.title.localeCompare(b.title);
        if (sortBy === 'author') return (a.authors[0] ?? '').localeCompare(b.authors[0] ?? '');
        if (sortBy === 'progress') return b.progress - a.progress;
        return (annCountByDoc.get(b.id) ?? 0) - (annCountByDoc.get(a.id) ?? 0);
      });
  }, [
    documents,
    mode,
    selectedCollectionId,
    selectedFolderId,
    selectedFormat,
    selectedTag,
    starredOnly,
    statusFilter,
    deferredQuery,
    sortBy,
    annCountByDoc,
  ]);

  // Render the library incrementally so hundreds of books never mount at once.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [
    mode,
    deferredQuery,
    selectedCollectionId,
    selectedFolderId,
    selectedFormat,
    selectedTag,
    starredOnly,
    statusFilter,
    sortBy,
    viewMode,
    documents.length,
  ]);

  serverItemsRef.current = serverItems ?? [];
  serverTotalRef.current = serverTotal;

  // Fetch page 0 from SQLite whenever filters or document metadata change.
  useEffect(() => {
    if (!isDesktop) return;
    const requestId = ++serverRequestRef.current;
    serverBusyRef.current = true;
    let cancelled = false;
    void queryLibrary({ ...serverQuery, limit: PAGE_SIZE, offset: 0 })
      .then((page) => {
        if (cancelled || requestId !== serverRequestRef.current) return;
        serverBusyRef.current = false;
        setServerItems(page.documents);
        setServerTotal(page.total);
      })
      .catch(() => {
        if (cancelled || requestId !== serverRequestRef.current) return;
        serverBusyRef.current = false;
        // Fall back to the in-memory list if the backend query fails.
        setServerItems(null);
        setServerTotal(0);
      });
    return () => {
      cancelled = true;
    };
  }, [serverQuery, documents]);

  const loadMoreFromServer = React.useCallback(() => {
    if (!isDesktop || serverBusyRef.current) return;
    const loaded = serverItemsRef.current;
    if (serverItems === null || loaded.length >= serverTotalRef.current) return;
    const requestId = serverRequestRef.current;
    serverBusyRef.current = true;
    void queryLibrary({ ...serverQuery, limit: PAGE_SIZE, offset: loaded.length })
      .then((page) => {
        if (requestId !== serverRequestRef.current) return;
        serverBusyRef.current = false;
        setServerItems((prev) => {
          const base = prev ?? [];
          const seen = new Set(base.map((d) => d.id));
          return [...base, ...page.documents.filter((d) => !seen.has(d.id))];
        });
        setServerTotal(page.total);
      })
      .catch(() => {
        if (requestId === serverRequestRef.current) serverBusyRef.current = false;
      });
  }, [serverQuery, serverItems]);

  const usingServer = isDesktop && serverItems !== null;
  const listItems = usingServer ? serverItems : filtered.slice(0, visibleCount);
  const totalCount = usingServer ? serverTotal : filtered.length;
  const hasMoreItems = usingServer
    ? serverItems.length < serverTotal
    : filtered.length > visibleCount;

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMoreItems) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (usingServer) {
          loadMoreFromServer();
        } else {
          setVisibleCount((count) => Math.min(filtered.length, count + PAGE_SIZE));
        }
      },
      { rootMargin: '600px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    hasMoreItems,
    usingServer,
    loadMoreFromServer,
    filtered.length,
    visibleCount,
    viewMode,
  ]);

  const continueDocs = useMemo(() => {
    if (hasActiveFilter || !settings.continueReading) return [];
    return [...documents]
      .filter((d) => d.status === 'reading')
      .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
      .slice(0, 2);
  }, [documents, hasActiveFilter, settings.continueReading]);

  const heading = useMemo(() => {
    if (mode === 'reading') return 'Reading Now';
    if (starredOnly) return 'Starred';
    if (selectedFolderId) {
      return folders.find((f) => f.id === selectedFolderId)?.name ?? 'Folder';
    }
    if (selectedCollectionId) return colMap.get(selectedCollectionId)?.name ?? 'Collection';
    if (selectedTag) return `#${selectedTag}`;
    if (selectedFormat !== 'all') return `${selectedFormat.toUpperCase()} Documents`;
    return 'Library';
  }, [
    mode,
    starredOnly,
    selectedCollectionId,
    selectedFolderId,
    folders,
    colMap,
    selectedTag,
    selectedFormat,
  ]);

  const inspectedDoc = inspectDocId ? documents.find((d) => d.id === inspectDocId) ?? null : null;

  const handleCopyCitation = (doc: LibraryDocument) => {
    const text = formatCitation(doc, citeStyle);
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedCite(true);
    onToast(`Copied ${citeStyle.toUpperCase()} citation`);
    setTimeout(() => setCopiedCite(false), 1600);
  };

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 bg-[#FAF9F6] relative">
      {/* Top header — doubles as the window drag region on desktop */}
      <header
        data-view-header
        data-tauri-drag-region="deep"
        className="h-12 px-4 sm:px-6 border-b border-[#E3DFD5] flex items-center justify-between gap-3 shrink-0 bg-[#FAF9F6]/95 backdrop-blur-sm"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onOpenMobileSidebar}
            className="lg:hidden p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
            aria-label="Open navigation"
          >
            <Menu className="w-4 h-4" />
          </button>
          {sidebarCollapsed && (
            <button
              onClick={onExpandSidebar}
              title="Expand sidebar ([)"
              className="hidden lg:flex p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}
          <h1 className="font-serif text-[20px] font-medium tracking-[-0.015em] text-[#1C1B18] truncate">
            {heading}
          </h1>
          <span className="text-[12px] text-[#878175] tabular-nums shrink-0">
            {totalCount} {totalCount === 1 ? 'item' : 'items'}
          </span>
          {(selectedCollectionId || selectedFolderId || selectedTag || starredOnly || selectedFormat !== 'all') && mode === 'library' && (
            <button
              onClick={() => {
                onClearFilters();
                setStatusFilter('all');
                setQuery('');
              }}
              className="hidden sm:inline-flex items-center gap-1 text-[11.5px] text-[#5C584F] hover:text-[#1C1B18] px-2 py-0.5 rounded-full bg-[#EFECE5] hover:bg-[#E5E0D6] transition-colors"
            >
              Clear
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Inline filter */}
          <div className="relative hidden md:block">
            <Search className="w-3.5 h-3.5 text-[#8A857A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter library…"
              className="h-8 w-44 lg:w-52 pl-8 pr-7 rounded-md bg-white border border-[#DED9CE] text-[12.5px] text-[#1C1B18] placeholder:text-[#9A9488] focus:outline-none focus:border-[#23423A]/50 focus:ring-2 focus:ring-[#23423A]/10 transition-all"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8A857A] hover:text-[#1C1B18]"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Sort */}
          <div className="relative hidden sm:flex items-center">
            <ArrowUpDown className="w-3 h-3 text-[#7A7468] absolute left-2.5 pointer-events-none" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              aria-label="Sort library"
              className="h-8 pl-7 pr-7 rounded-md bg-white border border-[#DED9CE] text-[12px] text-[#3D3A34] focus:outline-none focus:border-[#23423A]/50 appearance-none"
            >
              <option value="recent">Recent</option>
              <option value="title">Title</option>
              <option value="author">Author</option>
              <option value="progress">Progress</option>
              <option value="annotations">Most annotated</option>
            </select>
            <ChevronDown className="w-3 h-3 text-[#7A7468] absolute right-2 pointer-events-none" />
          </div>

          {/* View toggle */}
          <div className="flex items-center p-0.5 rounded-md bg-[#EFECE5] border border-[#E2DDD2]">
            <button
              onClick={() => setViewMode('grid')}
              title="Grid view"
              className={cn(
                'p-1 rounded-[4px] transition-colors',
                viewMode === 'grid' ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#7A7468] hover:text-[#1C1B18]'
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setViewMode('list')}
              title="List view"
              className={cn(
                'p-1 rounded-[4px] transition-colors',
                viewMode === 'list' ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#7A7468] hover:text-[#1C1B18]'
              )}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={onOpenImport}
            className="hidden sm:inline-flex h-8 px-2.5 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F4F1EA] text-[12px] font-medium text-[#1C1B18] items-center gap-1.5 transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-[#5C584F]" />
            Open file
          </button>
        </div>
      </header>

      {/* Main scroll area */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1220px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-7">
          {/* Continue Reading spotlight (only on unfiltered All Library) */}
          {continueDocs.length > 0 && (
            <section aria-label="Continue reading">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[#7A7468]">
                  Continue Reading
                </h2>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Primary active book */}
                {(() => {
                  const primary = continueDocs[0];
                  const latestAnn = annotations
                    .filter((a) => a.docId === primary.id && a.quote)
                    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
                  const count = annCountByDoc.get(primary.id) ?? 0;
                  return (
                    <div
                      onClick={() => onOpenDocument(primary.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => e.key === 'Enter' && onOpenDocument(primary.id)}
                      className={cn(
                        'group rounded-xl bg-white border border-[#E3DFD5] hover:border-[#CBC5B8] p-4 sm:p-5 flex gap-4 sm:gap-5 transition-all shadow-[0_1px_2px_rgba(28,27,24,0.03)] hover:shadow-[0_6px_20px_-8px_rgba(28,27,24,0.12)]',
                        continueDocs.length > 1 ? 'lg:col-span-7' : 'lg:col-span-12'
                      )}
                    >
                      <div className="w-24 sm:w-28 shrink-0 transition-transform duration-200 group-hover:-translate-y-0.5">
                        <DocumentCover doc={primary} size="sm" />
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center gap-2 mb-1.5">
                            <FormatBadge format={primary.format} compact />
                            <span className="text-[11.5px] text-[#878175] font-mono tabular-nums">
                              {getLocationLabel(primary, primary.currentIndex)}
                            </span>
                            <span className="text-[11.5px] text-[#A39D91]">·</span>
                            <span className="text-[11.5px] text-[#878175]">
                              {formatRelativeDate(primary.lastOpened)}
                            </span>
                          </div>
                          <h3 className="font-serif text-[20px] sm:text-[22px] font-medium leading-[1.18] tracking-[-0.015em] text-[#1C1B18] group-hover:text-[#23423A] transition-colors line-clamp-1">
                            {primary.title}
                          </h3>
                          <p className="text-[12.5px] text-[#666157] mt-0.5 truncate">
                            {primary.authors.join(', ')} · {primary.year}
                          </p>
                          {latestAnn && (
                            <blockquote
                              className="mt-3 pl-2.5 border-l-2 font-serif italic text-[13px] leading-[1.45] text-[#524E46] line-clamp-2"
                              style={{ borderColor: HIGHLIGHT_META[latestAnn.color].border }}
                            >
                              “{latestAnn.quote}”
                            </blockquote>
                          )}
                        </div>

                        <div className="mt-4 flex items-center justify-between gap-4">
                          <div className="flex-1 max-w-[220px]">
                            <div className="flex items-center justify-between text-[11px] text-[#7A7468] mb-1 tabular-nums">
                              <span>{primary.progress}% complete</span>
                              <span className="inline-flex items-center gap-1">
                                <Highlighter className="w-3 h-3" />
                                {count}
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-[#ECE8DF] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[#23423A] transition-all"
                                style={{ width: `${primary.progress}%` }}
                              />
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#23423A] group-hover:bg-[#1B342D] text-[#FAF9F6] text-[12px] font-medium transition-colors shrink-0">
                            Resume
                            <ArrowRight className="w-3.5 h-3.5" />
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Secondary active item */}
                {continueDocs[1] && (() => {
                  const sec = continueDocs[1];
                  const count = annCountByDoc.get(sec.id) ?? 0;
                  return (
                    <div
                      onClick={() => onOpenDocument(sec.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => e.key === 'Enter' && onOpenDocument(sec.id)}
                      className="group lg:col-span-5 rounded-xl bg-white border border-[#E3DFD5] hover:border-[#CBC5B8] p-4 sm:p-5 flex gap-4 transition-all shadow-[0_1px_2px_rgba(28,27,24,0.03)] hover:shadow-[0_6px_20px_-8px_rgba(28,27,24,0.12)]"
                    >
                      <div className="w-20 sm:w-24 shrink-0 transition-transform duration-200 group-hover:-translate-y-0.5">
                        <DocumentCover doc={sec} size="sm" />
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center gap-2 mb-1.5">
                            <FormatBadge format={sec.format} compact />
                            <span className="text-[11px] text-[#878175]">
                              {formatRelativeDate(sec.lastOpened)}
                            </span>
                          </div>
                          <h3 className="font-serif text-[17px] font-medium leading-[1.22] text-[#1C1B18] group-hover:text-[#23423A] transition-colors line-clamp-2">
                            {sec.title}
                          </h3>
                          <p className="text-[12px] text-[#666157] mt-1 truncate">
                            {sec.authors.join(', ')}
                          </p>
                          <p className="text-[12px] text-[#7A7468] mt-2 line-clamp-2 leading-relaxed">
                            {sec.summary}
                          </p>
                        </div>
                        <div className="mt-3">
                          <div className="flex items-center justify-between text-[11px] text-[#7A7468] mb-1 tabular-nums">
                            <span>{sec.progress}% · {getLocationLabel(sec, sec.currentIndex)}</span>
                            <span className="inline-flex items-center gap-1">
                              <Highlighter className="w-3 h-3" />
                              {count}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[#ECE8DF] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#23423A]/85"
                              style={{ width: `${sec.progress}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </section>
          )}

          {/* Filter strip + Library items */}
          <section>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              {/* Format pills */}
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {(['all', 'epub', 'pdf', 'docx', 'pptx', 'xlsx'] as const).map((fmt) => {
                  const active = selectedFormat === fmt;
                  return (
                    <button
                      key={fmt}
                      onClick={() => onSelectFormat(fmt)}
                      className={cn(
                        'px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors whitespace-nowrap border',
                        active
                          ? 'bg-[#1C1B18] text-[#FAF9F6] border-[#1C1B18]'
                          : 'bg-transparent text-[#5C584F] border-transparent hover:bg-[#EFECE5] hover:text-[#1C1B18]'
                      )}
                    >
                      {fmt === 'all' ? 'All formats' : fmt.toUpperCase()}
                    </button>
                  );
                })}
              </div>

              {/* Status filter */}
              {mode === 'library' && (
                <div className="flex items-center gap-1 text-[11.5px]">
                  {(['all', 'reading', 'unread', 'finished'] as const).map((st) => (
                    <button
                      key={st}
                      onClick={() => setStatusFilter(st)}
                      className={cn(
                        'px-2 py-1 rounded-md transition-colors',
                        statusFilter === st
                          ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
                          : 'text-[#7A7468] hover:text-[#1C1B18]'
                      )}
                    >
                      {st === 'all' ? 'All' : STATUS_LABELS[st]}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {documents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#D6D0C4] bg-white/70 py-16 px-6 text-center">
                <div className="mx-auto mb-4 w-12 h-12 rounded-xl bg-[#E6ECE9] text-[#23423A] flex items-center justify-center">
                  <BookOpen className="w-6 h-6" />
                </div>
                <p className="font-serif text-[22px] text-[#1C1B18]">Your library is empty</p>
                <p className="text-[13.5px] text-[#6E695E] mt-2 max-w-md mx-auto leading-relaxed">
                  Add a folder of books, papers and office files — Quire reads them where they live
                  and picks up new or edited files on rescan. Nothing is copied or moved.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    onClick={onAddFolder}
                    className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-[#FAF9F6] text-[12.5px] font-medium transition-colors"
                  >
                    <FolderPlus className="w-4 h-4" />
                    Add a folder
                  </button>
                  <button
                    onClick={onOpenImport}
                    className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12.5px] font-medium text-[#1C1B18] transition-colors"
                  >
                    <Upload className="w-4 h-4 text-[#5C584F]" />
                    Open a file
                  </button>
                </div>
                <p className="mt-5 text-[11px] font-mono uppercase tracking-[0.06em] text-[#9A9488]">
                  EPUB · PDF · DOCX · PPTX · XLSX · CSV · TXT · Markdown
                </p>
              </div>
            ) : totalCount === 0 ? (
              <div className="rounded-xl border border-dashed border-[#D6D0C4] bg-white/60 py-16 px-6 text-center">
                <BookOpen className="w-7 h-7 text-[#9A9488] mx-auto mb-3" />
                <p className="font-serif text-[18px] text-[#1C1B18]">No matching documents</p>
                <p className="text-[13px] text-[#7A7468] mt-1 max-w-sm mx-auto">
                  Try adjusting your format, status, or search filter — or open another file from disk.
                </p>
                <div className="mt-4 flex items-center justify-center gap-2">
                  <button
                    onClick={() => {
                      onClearFilters();
                      setStatusFilter('all');
                      setQuery('');
                    }}
                    className="h-8 px-3 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12.5px] font-medium text-[#1C1B18]"
                  >
                    Clear filters
                  </button>
                  <button
                    onClick={onOpenImport}
                    className="h-8 px-3 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-[#FAF9F6] text-[12.5px] font-medium"
                  >
                    Open file
                  </button>
                </div>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-7">
                {listItems.map((doc) => {
                  const annCount = annCountByDoc.get(doc.id) ?? 0;
                  return (
                    <article
                      key={doc.id}
                      className="group flex flex-col min-w-0"
                      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 340px' }}
                    >
                      <div className="relative">
                        <button
                          onClick={() => onOpenDocument(doc.id)}
                          className="block w-full text-left transition-transform duration-200 group-hover:-translate-y-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#23423A] rounded-[5px]"
                        >
                          <DocumentCover doc={doc} size="md" />
                        </button>

                        {/* Hover actions */}
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateDocument(doc.id, { starred: !doc.starred });
                            }}
                            title={doc.starred ? 'Unstar' : 'Star'}
                            className="w-7 h-7 rounded-md bg-white/92 hover:bg-white border border-black/10 shadow-xs flex items-center justify-center text-[#5C584F] hover:text-[#1C1B18] backdrop-blur-xs"
                          >
                            <Star
                              className={cn(
                                'w-3.5 h-3.5',
                                doc.starred && 'fill-[#D4A42A] text-[#D4A42A]'
                              )}
                            />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectDocId(doc.id);
                            }}
                            title="Document details & organize"
                            className="w-7 h-7 rounded-md bg-white/92 hover:bg-white border border-black/10 shadow-xs flex items-center justify-center text-[#5C584F] hover:text-[#1C1B18] backdrop-blur-xs"
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Persistent subtle star badge if starred */}
                        {doc.starred && (
                          <span className="group-hover:opacity-0 transition-opacity absolute top-2 right-2 w-5 h-5 rounded-full bg-white/90 border border-black/10 flex items-center justify-center pointer-events-none">
                            <Star className="w-2.5 h-2.5 fill-[#D4A42A] text-[#D4A42A]" />
                          </span>
                        )}
                      </div>

                      {/* Thin reading progress bar */}
                      <div className="h-[2.5px] w-full bg-[#EAE5DC] rounded-full mt-2.5 overflow-hidden">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            doc.status === 'finished' ? 'bg-[#3D7A56]' : 'bg-[#23423A]'
                          )}
                          style={{ width: `${doc.progress}%` }}
                        />
                      </div>

                      <button
                        onClick={() => onOpenDocument(doc.id)}
                        className="text-left mt-2 min-w-0"
                      >
                        <h3 className="text-[13.5px] font-medium leading-[1.3] text-[#1C1B18] group-hover:text-[#23423A] transition-colors line-clamp-2">
                          {doc.title}
                        </h3>
                        <p className="text-[12px] text-[#757065] mt-0.5 truncate">
                          {doc.authors[0]}
                          {doc.authors.length > 1 ? ' et al.' : ''} · {doc.year}
                        </p>
                      </button>

                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <FormatBadge format={doc.format} compact />
                        {doc.fileMissing && (
                          <span
                            title="The file is no longer at its original location"
                            className="inline-flex items-center gap-1 rounded-full bg-[#F5E7E4] px-1.5 py-[1px] text-[10px] font-medium text-[#9E3D2E]"
                          >
                            File missing
                          </span>
                        )}
                        <div className="flex items-center gap-2 text-[11px] text-[#878175] tabular-nums">
                          {annCount > 0 && (
                            <span className="inline-flex items-center gap-0.5" title={`${annCount} annotations`}>
                              <Highlighter className="w-3 h-3" />
                              {annCount}
                            </span>
                          )}
                          <span>{doc.progress === 0 ? 'New' : doc.progress === 100 ? 'Done' : `${doc.progress}%`}</span>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-[#E3DFD5] bg-white overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#EAE6DC] bg-[#F8F6F1] text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                        <th className="py-2.5 pl-4 pr-3">Title</th>
                        <th className="py-2.5 px-3 hidden sm:table-cell">Author</th>
                        <th className="py-2.5 px-3">Format</th>
                        <th className="py-2.5 px-3 hidden md:table-cell">Collection</th>
                        <th className="py-2.5 px-3">Progress</th>
                        <th className="py-2.5 px-3 hidden lg:table-cell text-right">Notes</th>
                        <th className="py-2.5 px-3 hidden lg:table-cell text-right">Opened</th>
                        <th className="py-2.5 pl-2 pr-3 w-16" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFECE4]">
                      {listItems.map((doc) => {
                        const col = doc.collectionId ? colMap.get(doc.collectionId) : null;
                        const annCount = annCountByDoc.get(doc.id) ?? 0;
                        return (
                          <tr
                            key={doc.id}
                            onClick={() => onOpenDocument(doc.id)}
                            className="group hover:bg-[#FAF8F3] cursor-pointer transition-colors"
                            style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 56px' }}
                          >
                            <td className="py-2.5 pl-4 pr-3">
                              <div className="flex items-center gap-3 min-w-[200px]">
                                <DocumentCover doc={doc} size="xs" />
                                <div className="min-w-0">
                                  <div className="text-[13px] font-medium text-[#1C1B18] group-hover:text-[#23423A] truncate max-w-[280px]">
                                    {doc.title}
                                  </div>
                                  <div className="text-[11.5px] text-[#878175] truncate max-w-[280px]">
                                    {doc.fileMissing ? (
                                      <span className="text-[#9E3D2E]">File missing · {doc.publisher}</span>
                                    ) : (
                                      <>
                                        {doc.publisher} · {doc.year}
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-[12.5px] text-[#524E46] hidden sm:table-cell whitespace-nowrap">
                              {doc.authors[0]}
                              {doc.authors.length > 1 ? ' et al.' : ''}
                            </td>
                            <td className="py-2.5 px-3">
                              <FormatBadge format={doc.format} compact />
                            </td>
                            <td className="py-2.5 px-3 hidden md:table-cell">
                              {col ? (
                                <span className="inline-flex items-center gap-1.5 text-[12px] text-[#524E46]">
                                  <span className="w-2 h-2 rounded-[2px]" style={{ backgroundColor: col.color }} />
                                  {col.name}
                                </span>
                              ) : (
                                <span className="text-[12px] text-[#A8A295]">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2 w-24">
                                <div className="flex-1 h-1.5 rounded-full bg-[#ECE8DF] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[#23423A]"
                                    style={{ width: `${doc.progress}%` }}
                                  />
                                </div>
                                <span className="text-[11px] text-[#7A7468] tabular-nums w-8 text-right">
                                  {doc.progress}%
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 hidden lg:table-cell text-right text-[12px] text-[#666157] tabular-nums">
                              {annCount || '—'}
                            </td>
                            <td className="py-2.5 px-3 hidden lg:table-cell text-right text-[12px] text-[#878175] whitespace-nowrap">
                              {formatRelativeDate(doc.lastOpened)}
                            </td>
                            <td className="py-2.5 pl-2 pr-3 text-right">
                              <div className="inline-flex items-center gap-0.5">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onUpdateDocument(doc.id, { starred: !doc.starred });
                                  }}
                                  className="p-1 rounded hover:bg-black/[0.06] text-[#878175]"
                                >
                                  <Star
                                    className={cn(
                                      'w-3.5 h-3.5',
                                      doc.starred && 'fill-[#D4A42A] text-[#D4A42A]'
                                    )}
                                  />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setInspectDocId(doc.id);
                                  }}
                                  className="p-1 rounded hover:bg-black/[0.06] text-[#878175] hover:text-[#1C1B18]"
                                >
                                  <MoreHorizontal className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {hasMoreItems && (
              <div
                ref={sentinelRef}
                className="flex items-center justify-center py-6 text-[12px] text-[#878175]"
              >
                Loading more… ({listItems.length} of {totalCount})
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Quick Document Inspector Slide-over */}
      {inspectedDoc && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-black/20"
            onClick={() => setInspectDocId(null)}
          />
          <aside className="relative z-10 w-full max-w-[360px] h-full bg-[#FAF9F6] border-l border-[#E3DFD5] shadow-2xl flex flex-col animate-pop">
            <div className="h-12 px-4 border-b border-[#E3DFD5] flex items-center justify-between shrink-0">
              <span className="text-[12.5px] font-semibold text-[#1C1B18]">Document Details</span>
              <button
                onClick={() => setInspectDocId(null)}
                className="p-1 rounded-md text-[#6E695E] hover:text-[#1C1B18] hover:bg-black/[0.05]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div className="flex gap-3.5">
                <div className="w-20 shrink-0">
                  <DocumentCover doc={inspectedDoc} size="sm" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <FormatBadge format={inspectedDoc.format} compact />
                    <span className="text-[11px] text-[#878175] font-mono">{inspectedDoc.fileSize}</span>
                  </div>
                  <h3 className="font-serif text-[17px] font-medium leading-snug text-[#1C1B18]">
                    {inspectedDoc.title}
                  </h3>
                  <p className="text-[12px] text-[#666157] mt-0.5">
                    {inspectedDoc.authors.join(', ')} · {inspectedDoc.year}
                  </p>
                  <button
                    onClick={() => {
                      setInspectDocId(null);
                      onOpenDocument(inspectedDoc.id);
                    }}
                    className="mt-2.5 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-[#FAF9F6] text-[12px] font-medium"
                  >
                    Open in reader
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <p className="text-[12.5px] text-[#524E46] leading-relaxed">{inspectedDoc.summary}</p>

              {/* Where this document actually lives */}
              {inspectedDoc.sourcePath && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                      File on disk
                    </span>
                    <button
                      onClick={() => {
                        revealInExplorer(inspectedDoc.sourcePath!).catch((error) =>
                          onToast(String(error))
                        );
                      }}
                      className="text-[11px] text-[#23423A] hover:underline"
                    >
                      Show in Explorer
                    </button>
                  </div>
                  <p
                    title={inspectedDoc.sourcePath}
                    className="text-[11px] font-mono text-[#57534A] break-all leading-snug"
                  >
                    {inspectedDoc.sourcePath}
                  </p>
                  {inspectedDoc.fileMissing && (
                    <p className="mt-1.5 text-[11px] text-[#9E3D2E]">
                      This file is no longer at that location. Annotations are kept; restore
                      the file and rescan to re-read it.
                    </p>
                  )}
                </div>
              )}

              {/* Status & Collection */}
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                    Status
                  </span>
                  <select
                    value={inspectedDoc.status}
                    onChange={(e) => {
                      const status = e.target.value as ReadingStatus;
                      onUpdateDocument(inspectedDoc.id, {
                        status,
                        progress: status === 'finished' ? 100 : status === 'unread' ? 0 : Math.max(inspectedDoc.progress, 5),
                      });
                    }}
                    className="mt-1 w-full h-8 px-2 rounded-md bg-white border border-[#DED9CE] text-[12.5px] text-[#1C1B18]"
                  >
                    <option value="unread">To Read</option>
                    <option value="reading">Reading</option>
                    <option value="finished">Finished</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                    Collection
                  </span>
                  <select
                    value={inspectedDoc.collectionId ?? ''}
                    onChange={(e) =>
                      onUpdateDocument(inspectedDoc.id, {
                        collectionId: e.target.value || null,
                      })
                    }
                    className="mt-1 w-full h-8 px-2 rounded-md bg-white border border-[#DED9CE] text-[12.5px] text-[#1C1B18]"
                  >
                    <option value="">None</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Tags */}
              <div>
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                  Tags
                </span>
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {inspectedDoc.tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#DDD8CE] text-[11.5px] text-[#423F38]"
                    >
                      #{t}
                      <button
                        onClick={() =>
                          onUpdateDocument(inspectedDoc.id, {
                            tags: inspectedDoc.tags.filter((x) => x !== t),
                          })
                        }
                        className="text-[#8A857A] hover:text-[#1C1B18]"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = newTag.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
                    if (!clean || inspectedDoc.tags.includes(clean)) {
                      setNewTag('');
                      return;
                    }
                    onUpdateDocument(inspectedDoc.id, { tags: [...inspectedDoc.tags, clean] });
                    setNewTag('');
                  }}
                  className="flex gap-1.5 mt-2"
                >
                  <input
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    placeholder="Add tag…"
                    className="flex-1 h-7 px-2 rounded-md bg-white border border-[#DED9CE] text-[12px] focus:outline-none focus:border-[#23423A]/50"
                  />
                  <button
                    type="submit"
                    className="h-7 px-2 rounded-md border border-[#DED9CE] bg-white hover:bg-[#F3F0EA] text-[12px] text-[#3D3A34]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>

              {/* Citation */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                    Citation
                  </span>
                  <div className="flex items-center gap-0.5 bg-[#EFECE5] rounded p-0.5">
                    {(['apa', 'mla', 'chicago', 'bibtex'] as CitationStyle[]).map((s) => (
                      <button
                        key={s}
                        onClick={() => setCiteStyle(s)}
                        className={cn(
                          'px-1.5 py-0.5 rounded text-[10px] font-mono uppercase',
                          citeStyle === s ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#7A7468]'
                        )}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative rounded-md bg-white border border-[#E2DDD2] p-2.5 text-[11.5px] text-[#3D3A34] leading-relaxed font-mono whitespace-pre-wrap break-words">
                  {formatCitation(inspectedDoc, citeStyle)}
                  <button
                    onClick={() => handleCopyCitation(inspectedDoc)}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-sans font-medium text-[#23423A] hover:underline"
                  >
                    {copiedCite ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedCite ? 'Copied' : 'Copy citation'}
                  </button>
                </div>
              </div>
            </div>

            <div className="p-3 border-t border-[#E3DFD5]">
              {confirmingRemove ? (
                <div className="rounded-lg border border-[#E0C9C2] bg-[#FBF3F1] p-3 animate-pop">
                  <p className="text-[12.5px] font-medium text-[#4F332B]">
                    Remove “{inspectedDoc.title}” from the library?
                  </p>
                  <p className="text-[11.5px] leading-relaxed text-[#6B4A42] mt-1">
                    Highlights, bookmarks and note links for this document are removed too. The
                    original file on disk is kept.
                  </p>
                  <div className="flex items-center gap-1.5 mt-2.5">
                    <button
                      onClick={() => {
                        onDeleteDocument(inspectedDoc.id);
                        setInspectDocId(null);
                      }}
                      className="px-2.5 py-1.5 rounded-md bg-[#9E3D2E] hover:bg-[#873326] text-white text-[12px] font-medium transition-colors"
                    >
                      Remove
                    </button>
                    <button
                      onClick={() => setConfirmingRemove(false)}
                      className="px-2.5 py-1.5 rounded-md border border-[#D8C3BD] bg-white hover:bg-[#FAF6F5] text-[12px] text-[#4F332B] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => {
                    if (settings.confirmRemoveDocument) {
                      setConfirmingRemove(true);
                      return;
                    }
                    onDeleteDocument(inspectedDoc.id);
                    setInspectDocId(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12px] text-[#9E3D2E] hover:bg-[#F5E7E4] transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove from library
                </button>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
