import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CornerDownLeft,
  FileSearch,
  Highlighter,
  Loader2,
  NotebookPen,
  Search,
  X,
} from 'lucide-react';
import type {
  Annotation,
  LibraryDocument,
  NotebookNote,
  SearchHit,
  SearchScope,
} from '../types';
import { buildSnippet, HIGHLIGHT_META, runGlobalSearch } from '../utils/text';
import { isDesktop, searchDocuments } from '../api';
import { FormatBadge } from './DocumentCover';
import { cn } from '../utils/cn';

interface GlobalSearchModalProps {
  open: boolean;
  documents: LibraryDocument[];
  annotations: Annotation[];
  notes: NotebookNote[];
  onClose: () => void;
  onSelectHit: (hit: SearchHit) => void;
}

const SCOPES: { id: SearchScope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'documents', label: 'Documents' },
  { id: 'fulltext', label: 'Inside text' },
  { id: 'annotations', label: 'Annotations' },
  { id: 'notes', label: 'Notebook' },
];

const GROUP_LABELS: Record<SearchHit['kind'], string> = {
  document: 'Documents',
  fulltext: 'Inside text',
  annotation: 'Highlights & notes',
  note: 'Notebook',
};

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  open,
  documents,
  annotations,
  notes,
  onClose,
  onSelectHit,
}) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const [activeIdx, setActiveIdx] = useState(0);
  // Full-text hits from SQLite's FTS5 index. While the request is in flight the
  // modal already shows title/annotation/note matches and a "searching" row;
  // if the backend call fails we fall back to scanning any loaded content.
  const [ftsHits, setFtsHits] = useState<SearchHit[] | null>(null);
  const [ftsStatus, setFtsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setQuery('');
      setScope('all');
      setFtsHits(null);
      setFtsStatus('idle');
    }
  }, [open]);

  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;
  const wantsFulltext = scope === 'all' || scope === 'fulltext';

  // Query SQLite FTS5 for full-text hits when running in the desktop shell.
  useEffect(() => {
    if (!open || !isDesktop || !query.trim() || !(scope === 'all' || scope === 'fulltext')) {
      setFtsHits(null);
      setFtsStatus('idle');
      return;
    }

    let cancelled = false;
    setFtsStatus('loading');
    const q = query.trim();
    const timer = window.setTimeout(async () => {
      try {
        const raw = await searchDocuments(q, 160);
        if (cancelled) return;
        const docMap = new Map(documents.map((d) => [d.id, d]));
        const perDocLimit = scope === 'fulltext' ? 8 : 3;
        const seenPerDoc = new Map<string, number>();
        const converted: SearchHit[] = [];
        for (const hit of raw) {
          const doc = docMap.get(hit.docId);
          if (!doc) continue;
          const used = seenPerDoc.get(hit.docId) ?? 0;
          if (used >= perDocLimit) continue;
          seenPerDoc.set(hit.docId, used + 1);
          converted.push({
            id: `ft_${hit.docId}_${hit.blockId}_${used}`,
            kind: 'fulltext',
            title: doc.title,
            subtitle: `${doc.authors[0] ?? ''}${doc.authors[0] ? ' · ' : ''}${hit.location}`,
            snippet: buildSnippet(hit.text, q, 90),
            matchQuery: q,
            format: doc.format,
            docId: hit.docId,
            sectionIndex: hit.sectionIndex,
            blockId: hit.blockId,
            locationLabel: hit.location,
            searchAllWords: true,
          });
          if (converted.length >= 60) break;
        }
        setFtsHits(converted);
        setFtsStatus('ready');
      } catch {
        if (!cancelled) {
          setFtsHits(null);
          setFtsStatus('error');
        }
      }
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, scope, documents]);

  const hits = useMemo(() => {
    if (!open) return [];
    if (isDesktop && hasQuery && wantsFulltext) {
      if (ftsStatus === 'ready') {
        return runGlobalSearch(query, scope, documents, annotations, notes, {
          fulltextHits: ftsHits ?? [],
        });
      }
      if (ftsStatus === 'error') {
        // Retry with the in-memory scan so the search never silently loses
        // full-text results when the backend call fails.
        return runGlobalSearch(query, scope, documents, annotations, notes, {});
      }
      // Loading: show instant local matches only, full-text arrives below.
      return runGlobalSearch(query, scope, documents, annotations, notes, {
        fulltextHits: [],
        skipFulltextFallback: true,
      });
    }
    return runGlobalSearch(query, scope, documents, annotations, notes, {});
  }, [open, query, scope, documents, annotations, notes, ftsHits, ftsStatus, hasQuery, wantsFulltext]);

  const searching = isDesktop && hasQuery && wantsFulltext && ftsStatus === 'loading';

  useEffect(() => {
    setActiveIdx(0);
  }, [query, scope, ftsHits]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (hits.length ? (i + 1) % hits.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (hits.length ? (i - 1 + hits.length) % hits.length : 0));
    } else if (e.key === 'Enter' && hits.length > 0) {
      e.preventDefault();
      onSelectHit(hits[Math.min(activeIdx, hits.length - 1)] ?? hits[0]);
      onClose();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] px-4" onKeyDown={handleKeyDown}>
      <div className="fixed inset-0 bg-[#1C1B18]/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-[640px] rounded-xl bg-white border border-[#D8D3C8] shadow-[0_24px_60px_-12px_rgba(28,27,24,0.3)] overflow-hidden flex flex-col max-h-[72vh] animate-pop">
        {/* Input */}
        <div className="flex items-center gap-3 px-4 h-13 border-b border-[#EAE6DC]">
          <Search className="w-4 h-4 text-[#7A7468] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder='Search documents, highlights, notes… use "quotes" for an exact phrase'
            className="flex-1 text-[14px] text-[#1C1B18] placeholder:text-[#9A9488] focus:outline-none"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="p-1 rounded text-[#8A857A] hover:text-[#1C1B18]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="font-mono text-[10px] text-[#8A857A] bg-[#F3F0EA] border border-[#E0DCD2] rounded px-1.5 py-0.5">
            ESC
          </kbd>
        </div>

        {/* Scope tabs */}
        <div className="flex items-center gap-1 px-3 py-2 border-b border-[#EFECE4] bg-[#FAF9F6] overflow-x-auto">
          {SCOPES.map((s) => (
            <button
              key={s.id}
              onClick={() => setScope(s.id)}
              className={cn(
                'px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap',
                scope === s.id
                  ? 'bg-[#23423A] text-white'
                  : 'text-[#5C584F] hover:bg-black/[0.05]'
              )}
            >
              {s.label}
            </button>
          ))}
          {query.trim() && (
            <span className="ml-auto text-[11px] font-mono text-[#878175] tabular-nums pr-1 inline-flex items-center gap-1.5">
              {searching && <Loader2 className="w-3 h-3 animate-spin text-[#23423A]" />}
              {hits.length >= 80 ? '80+' : hits.length} {hits.length === 1 ? 'result' : 'results'}
            </span>
          )}
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-2">
          {!query.trim() && hits.length > 0 && (
            <div className="px-2.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#8A857A]">
              Recent &amp; quick jump
            </div>
          )}
          {searching && (
            <div className="px-2.5 py-1.5 text-[11px] text-[#7A7468] flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin text-[#23423A]" />
              Searching inside documents…
            </div>
          )}
          {ftsStatus === 'error' && hasQuery && wantsFulltext && (
            <div className="mx-1 mb-1.5 px-2.5 py-1.5 rounded-md bg-[#FBF3F1] border border-[#E8D3CC] text-[11px] text-[#6B4A42]">
              Indexed full-text search is unavailable right now — showing matches from titles,
              highlights, notes and loaded documents.
            </div>
          )}
          {hits.length === 0 && !searching ? (
            <div className="py-12 text-center">
              <FileSearch className="w-6 h-6 text-[#A39D91] mx-auto mb-2" />
              {query.trim() ? (
                <>
                  <p className="text-[13px] text-[#524E46]">No matches for “{query}”</p>
                  <p className="text-[11.5px] text-[#8A857A] mt-1">
                    Every word must appear in the same passage of a document. Put
                    <span className="font-mono"> "double quotes" </span>
                    around words that must stay together as an exact phrase.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[13px] text-[#524E46]">Your library is empty</p>
                  <p className="text-[11.5px] text-[#8A857A] mt-1">
                    Add a folder or open a file, then search across titles, full text, highlights
                    and notes.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {hits.map((hit, idx) => {
                const active = Math.min(activeIdx, hits.length - 1) === idx;
                const showGroupHeader =
                  scope === 'all' && hasQuery && (idx === 0 || hits[idx - 1].kind !== hit.kind);
                return (
                  <React.Fragment key={hit.id}>
                    {showGroupHeader && (
                      <div className="px-2.5 pt-2.5 pb-1 flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#8A857A]">
                        {GROUP_LABELS[hit.kind]}
                        <span className="flex-1 h-px bg-[#EFECE4]" />
                      </div>
                    )}
                    <button
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => {
                        onSelectHit(hit);
                        onClose();
                      }}
                      className={cn(
                        'w-full text-left px-3 py-2.5 rounded-lg flex items-start gap-3 transition-colors',
                        active ? 'bg-[#EEF3F0]' : 'hover:bg-[#FAF8F3]'
                      )}
                    >
                      <div className="mt-0.5 shrink-0">
                        {hit.kind === 'document' && <BookOpen className="w-4 h-4 text-[#23423A]" />}
                        {hit.kind === 'fulltext' && <FileSearch className="w-4 h-4 text-[#5C584F]" />}
                        {hit.kind === 'annotation' && (
                          <Highlighter
                            className="w-4 h-4"
                            style={{ color: hit.color ? HIGHLIGHT_META[hit.color].border : '#C4931E' }}
                          />
                        )}
                        {hit.kind === 'note' && <NotebookPen className="w-4 h-4 text-[#356496]" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-[#1C1B18] truncate">
                            <MarkedText text={hit.title} query={hit.matchQuery} />
                          </span>
                          {hit.format && <FormatBadge format={hit.format} compact />}
                          {hit.kind === 'fulltext' && hit.locationLabel && (
                            <span className="text-[10px] font-mono text-[#7A7468] bg-[#EFECE5] px-1.5 py-[1px] rounded truncate max-w-[180px]">
                              {hit.locationLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[#7A7468] truncate mt-0.5">
                          <MarkedText text={hit.subtitle} query={hit.matchQuery} />
                        </div>
                        {hit.snippet && (
                          <p className="text-[12px] text-[#423F38] leading-snug mt-1 line-clamp-2 font-serif">
                            <MarkedText text={hit.snippet} query={hit.matchQuery} />
                          </p>
                        )}
                      </div>
                      {active && (
                        <CornerDownLeft className="w-3.5 h-3.5 text-[#23423A] shrink-0 mt-1" />
                      )}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div className="px-4 py-2 border-t border-[#EFECE4] bg-[#FAF9F6] flex items-center justify-between gap-3 text-[11px] text-[#878175]">
          <div className="flex items-center gap-3 shrink-0">
            <span><kbd className="font-mono">↑↓</kbd> navigate</span>
            <span><kbd className="font-mono">↵</kbd> open</span>
            <span className="hidden sm:inline"><kbd className="font-mono">"…"</kbd> exact phrase</span>
          </div>
          <span className="truncate">Full-text indexed across EPUB, PDF, DOCX, PPTX &amp; XLSX</span>
        </div>
      </div>
    </div>
  );
};

function MarkedText({ text, query }: { text: string; query?: string }) {
  if (!query || !query.trim()) return <>{text}</>;
  // Highlight every search term, not only an exact contiguous phrase: FTS hits
  // can match words in any order within a block.
  const tokens = Array.from(
    new Set(query.trim().toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))
  ).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return <>{text}</>;
  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
  const lookup = new Set(tokens);
  return (
    <>
      {parts.map((p, i) =>
        lookup.has(p.toLowerCase()) ? (
          <mark key={i} className="bg-[#F6E29C] text-[#1C1B18] rounded-[2px] px-0.5">
            {p}
          </mark>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        )
      )}
    </>
  );
}
