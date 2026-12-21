import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Copy,
  Download,
  Highlighter,
  Layers,
  List,
  Menu,
  NotebookPen,
  PanelLeftOpen,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Annotation, DocFormat, HighlightColor, LibraryDocument } from '../types';
import { formatRelativeDate, HIGHLIGHT_COLORS, HIGHLIGHT_META } from '../utils/text';
import { DocumentCover, FormatBadge } from './DocumentCover';
import { cn } from '../utils/cn';

interface AnnotationsViewProps {
  documents: LibraryDocument[];
  annotations: Annotation[];
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenMobileSidebar: () => void;
  onJumpToAnnotation: (ann: Annotation) => void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onDeleteAnnotation: (id: string) => void;
  onSendToNotebook: (ann: Annotation) => void;
  onExportAll: (filtered: Annotation[]) => void;
  onToast: (text: string) => void;
}

export const AnnotationsView: React.FC<AnnotationsViewProps> = ({
  documents,
  annotations,
  sidebarCollapsed,
  onExpandSidebar,
  onOpenMobileSidebar,
  onJumpToAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onSendToNotebook,
  onExportAll,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
  const [formatFilter, setFormatFilter] = useState<DocFormat | 'all'>('all');
  const [docFilter, setDocFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [notedOnly, setNotedOnly] = useState(false);
  const [groupMode, setGroupMode] = useState<'stream' | 'source'>('stream');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const docMap = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    annotations.forEach((a) => a.tags.forEach((t) => s.add(t)));
    return Array.from(s).sort();
  }, [annotations]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return annotations
      .filter((a) => {
        const doc = docMap.get(a.docId);
        if (colorFilter !== 'all' && a.color !== colorFilter) return false;
        if (formatFilter !== 'all' && doc?.format !== formatFilter) return false;
        if (docFilter !== 'all' && a.docId !== docFilter) return false;
        if (tagFilter !== 'all' && !a.tags.includes(tagFilter)) return false;
        if (notedOnly && !a.note.trim()) return false;
        if (q) {
          const hay = `${a.quote} ${a.note} ${a.tags.join(' ')} ${doc?.title ?? ''} ${doc?.authors.join(' ') ?? ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [annotations, colorFilter, docFilter, docMap, formatFilter, notedOnly, query, tagFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, Annotation[]>();
    for (const a of filtered) {
      const list = map.get(a.docId) ?? [];
      list.push(a);
      map.set(a.docId, list);
    }
    return Array.from(map.entries()).map(([docId, items]) => ({
      doc: docMap.get(docId),
      items: items.sort((a, b) => a.sectionIndex - b.sectionIndex || a.startOffset - b.startOffset),
    }));
  }, [filtered, docMap]);

  const hasFilters =
    query.trim() ||
    colorFilter !== 'all' ||
    formatFilter !== 'all' ||
    docFilter !== 'all' ||
    tagFilter !== 'all' ||
    notedOnly;

  const renderCard = (ann: Annotation, showSource: boolean) => {
    const doc = docMap.get(ann.docId);
    const meta = HIGHLIGHT_META[ann.color];
    const isEditing = editingId === ann.id;
    return (
      <article
        key={ann.id}
        className="group rounded-xl bg-white border border-[#E3DFD5] hover:border-[#CBC5B8] p-4 sm:p-5 transition-colors"
      >
        <div className="flex items-start justify-between gap-3 mb-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium"
              style={{ backgroundColor: meta.softBg, color: meta.text }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: meta.border }} />
              {meta.meaning}
            </span>
            {showSource && doc && (
              <>
                <FormatBadge format={doc.format} compact />
                <button
                  onClick={() => onJumpToAnnotation(ann)}
                  className="text-[12.5px] font-medium text-[#2B2924] hover:text-[#23423A] truncate max-w-[260px]"
                >
                  {doc.title}
                </button>
              </>
            )}
            <span className="font-mono text-[11px] text-[#878175]">{ann.locationLabel}</span>
          </div>
          <span className="text-[11px] text-[#9A9488] shrink-0">
            {formatRelativeDate(ann.createdAt)}
          </span>
        </div>

        {ann.quote && (
          <blockquote
            className="pl-3.5 border-l-[2.5px] font-serif text-[16px] leading-[1.55] text-[#1C1B18] my-2"
            style={{ borderColor: meta.border }}
          >
            “{ann.quote}”
          </blockquote>
        )}

        {isEditing ? (
          <div className="mt-3 space-y-2">
            <textarea
              autoFocus
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  onUpdateAnnotation(ann.id, { note: draft.trim(), updatedAt: new Date().toISOString() });
                  setEditingId(null);
                }
              }}
              className="w-full p-2.5 rounded-md border border-[#23423A]/40 text-[13px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#23423A]/15 resize-none"
            />
            <div className="flex justify-end gap-1.5">
              <button
                onClick={() => setEditingId(null)}
                className="px-2.5 py-1 rounded text-[12px] text-[#6E695E] hover:bg-black/[0.04]"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  onUpdateAnnotation(ann.id, { note: draft.trim(), updatedAt: new Date().toISOString() });
                  setEditingId(null);
                }}
                className="px-2.5 py-1 rounded bg-[#23423A] text-white text-[12px] font-medium"
              >
                Save note
              </button>
            </div>
          </div>
        ) : ann.note ? (
          <p
            onClick={() => {
              setEditingId(ann.id);
              setDraft(ann.note);
            }}
            className="mt-2.5 text-[13.5px] text-[#3D3A34] leading-[1.55] cursor-text bg-[#FAF9F5] hover:bg-[#F3F0EA] rounded-md px-3 py-2 border border-[#EFECE4]"
          >
            {ann.note}
          </p>
        ) : (
          <button
            onClick={() => {
              setEditingId(ann.id);
              setDraft('');
            }}
            className="mt-2 text-[12px] text-[#8A857A] hover:text-[#23423A] italic"
          >
            + Add your reflection…
          </button>
        )}

        <div className="mt-3 pt-2.5 border-t border-[#F0ECE3] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {ann.tags.map((t) => (
              <button
                key={t}
                onClick={() => setTagFilter(tagFilter === t ? 'all' : t)}
                className="px-2 py-0.5 rounded-full bg-[#F3F0EA] hover:bg-[#E6ECE9] text-[11px] text-[#57534A]"
              >
                #{t}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => onJumpToAnnotation(ann)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium text-[#23423A] hover:bg-[#E6ECE9]"
            >
              Open in reader
              <ArrowUpRight className="w-3 h-3" />
            </button>
            <button
              onClick={() => onSendToNotebook(ann)}
              title="Link to Notebook"
              className="p-1.5 rounded-md text-[#6E695E] hover:text-[#23423A] hover:bg-[#E6ECE9]"
            >
              <NotebookPen className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                const md = `${ann.quote ? `> ${ann.quote}\n` : ''}— *${doc?.title ?? 'Source'}* (${ann.locationLabel})${ann.note ? `\n\n${ann.note}` : ''}`;
                navigator.clipboard?.writeText(md).catch(() => {});
                onToast('Copied as Markdown');
              }}
              title="Copy Markdown"
              className="p-1.5 rounded-md text-[#6E695E] hover:text-[#1C1B18] hover:bg-black/[0.05]"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onDeleteAnnotation(ann.id)}
              title="Delete"
              className="p-1.5 rounded-md text-[#6E695E] hover:text-[#9E3D2E] hover:bg-[#F5E7E4]"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 bg-[#FAF9F6]">
      <header
        data-view-header
        data-tauri-drag-region="deep"
        className="h-12 px-4 sm:px-6 border-b border-[#E3DFD5] flex items-center justify-between gap-3 shrink-0"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onOpenMobileSidebar}
            className="lg:hidden p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
          >
            <Menu className="w-4 h-4" />
          </button>
          {sidebarCollapsed && (
            <button
              onClick={onExpandSidebar}
              className="hidden lg:flex p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}
          <h1 className="font-serif text-[20px] font-medium tracking-[-0.015em] text-[#1C1B18]">
            Annotations
          </h1>
          <span className="text-[12px] text-[#878175] tabular-nums">
            {filtered.length} of {annotations.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center p-0.5 rounded-md bg-[#EFECE5] border border-[#E2DDD2]">
            <button
              onClick={() => setGroupMode('stream')}
              className={cn(
                'inline-flex items-center gap-1 px-2 py-1 rounded-[4px] text-[11.5px]',
                groupMode === 'stream' ? 'bg-white text-[#1C1B18] shadow-xs font-medium' : 'text-[#6E695E]'
              )}
            >
              <List className="w-3 h-3" />
              Stream
            </button>
            <button
              onClick={() => setGroupMode('source')}
              className={cn(
                'inline-flex items-center gap-1 px-2 py-1 rounded-[4px] text-[11.5px]',
                groupMode === 'source' ? 'bg-white text-[#1C1B18] shadow-xs font-medium' : 'text-[#6E695E]'
              )}
            >
              <Layers className="w-3 h-3" />
              By source
            </button>
          </div>
          <button
            disabled={filtered.length === 0}
            onClick={() => onExportAll(filtered)}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12px] font-medium text-[#1C1B18] disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-[#5C584F]" />
            <span className="hidden sm:inline">Export .md</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[900px] mx-auto px-4 sm:px-6 py-6 space-y-5">
          {/* Filter controls */}
          <div className="rounded-xl bg-white border border-[#E3DFD5] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-[#8A857A] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search highlights, notes, tags, or sources…"
                  className="w-full h-8 pl-8 pr-7 rounded-md bg-[#FAF9F6] border border-[#E2DDD2] text-[12.5px] focus:outline-none focus:bg-white focus:border-[#23423A]/50"
                />
                {query && (
                  <button
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8A857A]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <select
                value={docFilter}
                onChange={(e) => setDocFilter(e.target.value)}
                className="h-8 px-2.5 rounded-md bg-[#FAF9F6] border border-[#E2DDD2] text-[12px] text-[#3D3A34] max-w-[200px]"
              >
                <option value="all">All sources</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
              <select
                value={formatFilter}
                onChange={(e) => setFormatFilter(e.target.value as DocFormat | 'all')}
                className="h-8 px-2.5 rounded-md bg-[#FAF9F6] border border-[#E2DDD2] text-[12px] text-[#3D3A34]"
              >
                <option value="all">All formats</option>
                <option value="epub">EPUB</option>
                <option value="pdf">PDF</option>
                <option value="docx">DOCX</option>
                <option value="pptx">PPTX</option>
                <option value="xlsx">XLSX</option>
              </select>
              {allTags.length > 0 && (
                <select
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  className="h-8 px-2.5 rounded-md bg-[#FAF9F6] border border-[#E2DDD2] text-[12px] text-[#3D3A34]"
                >
                  <option value="all">All tags</option>
                  {allTags.map((t) => (
                    <option key={t} value={t}>
                      #{t}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => setColorFilter('all')}
                  className={cn(
                    'px-2.5 py-1 rounded-full text-[11.5px] font-medium border transition-colors',
                    colorFilter === 'all'
                      ? 'bg-[#1C1B18] text-white border-[#1C1B18]'
                      : 'border-[#E2DDD2] text-[#5C584F] hover:bg-[#F3F0EA]'
                  )}
                >
                  All intents
                </button>
                {HIGHLIGHT_COLORS.map((c) => {
                  const m = HIGHLIGHT_META[c];
                  const active = colorFilter === c;
                  return (
                    <button
                      key={c}
                      onClick={() => setColorFilter(active ? 'all' : c)}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] border transition-colors',
                        active
                          ? 'font-medium border-current'
                          : 'border-[#E2DDD2] text-[#524E46] hover:bg-[#FAF8F3]'
                      )}
                      style={active ? { backgroundColor: m.softBg, color: m.text } : undefined}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: m.swatch }} />
                      {m.meaning}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[12px] text-[#524E46] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notedOnly}
                    onChange={(e) => setNotedOnly(e.target.checked)}
                    className="rounded accent-[#23423A]"
                  />
                  With notes only
                </label>
                {hasFilters && (
                  <button
                    onClick={() => {
                      setQuery('');
                      setColorFilter('all');
                      setFormatFilter('all');
                      setDocFilter('all');
                      setTagFilter('all');
                      setNotedOnly(false);
                    }}
                    className="text-[11.5px] text-[#23423A] hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Results */}
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#D6D0C4] bg-white/60 py-16 text-center">
              <Highlighter className="w-7 h-7 text-[#9A9488] mx-auto mb-2.5" />
              <p className="font-serif text-[18px] text-[#1C1B18]">No annotations match</p>
              <p className="text-[13px] text-[#7A7468] mt-1">
                Adjust your filters or highlight passages inside any document.
              </p>
            </div>
          ) : groupMode === 'stream' ? (
            <div className="space-y-3">{filtered.map((a) => renderCard(a, true))}</div>
          ) : (
            <div className="space-y-7">
              {grouped.map(({ doc, items }) => (
                <section key={doc?.id ?? 'unknown'} className="space-y-3">
                  {doc && (
                    <div className="flex items-center gap-3 pb-2 border-b border-[#E3DFD5]">
                      <DocumentCover doc={doc} size="xs" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="font-serif text-[17px] font-medium text-[#1C1B18] truncate">
                            {doc.title}
                          </h2>
                          <FormatBadge format={doc.format} compact />
                        </div>
                        <p className="text-[12px] text-[#7A7468]">
                          {doc.authors.join(', ')} · {items.length} {items.length === 1 ? 'annotation' : 'annotations'}
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="space-y-2.5">{items.map((a) => renderCard(a, false))}</div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
