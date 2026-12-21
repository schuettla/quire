import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark as BookmarkIcon,
  Check,
  Copy,
  Download,
  FileText,
  Highlighter,
  Info,
  ListTree,
  MessageSquarePlus,
  NotebookPen,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Annotation,
  Bookmark,
  Collection,
  HighlightColor,
  LibraryDocument,
  ReadingStatus,
} from '../types';
import {
  formatCitation,
  formatRelativeDate,
  getLocationLabel,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_META,
  type CitationStyle,
} from '../utils/text';
import { FormatBadge } from './DocumentCover';
import { cn } from '../utils/cn';

export type InspectorTab = 'annotations' | 'outline' | 'docnote' | 'info';

interface ReaderInspectorProps {
  doc: LibraryDocument;
  sectionIndex: number;
  annotations: Annotation[];
  bookmarks: Bookmark[];
  collections: Collection[];
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  activeAnnotationId: string | null;
  editingAnnotationId: string | null;
  onClearEditing: () => void;
  onJumpToSection: (idx: number) => void;
  onJumpToAnnotation: (ann: Annotation) => void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onDeleteAnnotation: (id: string) => void;
  onAddPageNote: (note: string, color: HighlightColor) => void;
  onSendToNotebook: (ann: Annotation) => void;
  onRemoveBookmark: (id: string) => void;
  onUpdateDocument: (docId: string, patch: Partial<LibraryDocument>) => void;
  onExportDoc: () => void;
  onPromoteDocNote: () => void;
  onToast: (text: string) => void;
  onClose: () => void;
  /** Global citation style from Settings; falls back to local state when omitted. */
  citationStyle?: CitationStyle;
  onChangeCitationStyle?: (style: CitationStyle) => void;
}

export const ReaderInspector: React.FC<ReaderInspectorProps> = ({
  doc,
  sectionIndex,
  annotations,
  bookmarks,
  collections,
  activeTab,
  onTabChange,
  activeAnnotationId,
  editingAnnotationId,
  onClearEditing,
  onJumpToSection,
  onJumpToAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onAddPageNote,
  onSendToNotebook,
  onRemoveBookmark,
  onUpdateDocument,
  onExportDoc,
  onPromoteDocNote,
  onToast,
  onClose,
  citationStyle,
  onChangeCitationStyle,
}) => {
  const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
  const [notedOnly, setNotedOnly] = useState(false);
  const [composingPageNote, setComposingPageNote] = useState(false);
  const [pageNoteText, setPageNoteText] = useState('');
  const [pageNoteColor, setPageNoteColor] = useState<HighlightColor>('ochre');
  const [newDocTag, setNewDocTag] = useState('');
  const [localCiteStyle, setLocalCiteStyle] = useState<CitationStyle>('apa');
  const citeStyle = citationStyle ?? localCiteStyle;
  const setCiteStyle = onChangeCitationStyle ?? setLocalCiteStyle;
  const [copiedCite, setCopiedCite] = useState(false);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (activeAnnotationId && activeTab === 'annotations') {
      const el = cardRefs.current[activeAnnotationId];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }, [activeAnnotationId, activeTab]);

  const sortedAnnotations = useMemo(() => {
    return [...annotations]
      .filter((a) => {
        if (colorFilter !== 'all' && a.color !== colorFilter) return false;
        if (notedOnly && !a.note.trim()) return false;
        return true;
      })
      .sort((a, b) => a.sectionIndex - b.sectionIndex || a.startOffset - b.startOffset);
  }, [annotations, colorFilter, notedOnly]);

  const outlineItems = useMemo(() => {
    if (doc.sections) {
      return doc.sections.map((s, idx) => ({
        idx,
        label: s.label,
        title: s.title,
        meta: `p. ${s.pageNumber}`,
      }));
    }
    if (doc.slides) {
      return doc.slides.map((s, idx) => ({
        idx,
        label: `${s.number}`,
        title: s.title,
        meta: `Slide ${s.number}`,
      }));
    }
    if (doc.sheets) {
      return doc.sheets.map((s, idx) => ({
        idx,
        label: `S${idx + 1}`,
        title: s.name,
        meta: `${s.rows.length} rows`,
      }));
    }
    return [];
  }, [doc]);

  const tabs: { id: InspectorTab; label: string; icon: React.FC<{ className?: string }>; badge?: number }[] = [
    { id: 'annotations', label: 'Notes', icon: Highlighter, badge: annotations.length },
    { id: 'outline', label: 'Outline', icon: ListTree },
    { id: 'docnote', label: 'Scratchpad', icon: FileText },
    { id: 'info', label: 'Info', icon: Info },
  ];

  return (
    <aside className="w-[332px] max-w-full h-full bg-[#F7F5F0] border-l border-[#E3DFD5] flex flex-col shrink-0">
      {/* Tab bar */}
      <div className="h-11 px-2 border-b border-[#E3DFD5] flex items-center justify-between gap-1 shrink-0 bg-[#F3F0EA]">
        <div className="flex items-center gap-0.5 flex-1 min-w-0">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => onTabChange(t.id)}
                className={cn(
                  'flex items-center gap-1 px-2 py-1.5 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap',
                  active
                    ? 'bg-white text-[#1C1B18] shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
                    : 'text-[#6E695E] hover:text-[#1C1B18] hover:bg-black/[0.04]'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {typeof t.badge === 'number' && t.badge > 0 && (
                  <span className="text-[10px] font-mono text-[#7A7468] tabular-nums">
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <button
          onClick={onClose}
          title="Close inspector (])"
          className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.05] lg:hidden"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* ANNOTATIONS TAB */}
      {activeTab === 'annotations' && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Filter + add bar */}
          <div className="px-3 py-2.5 border-b border-[#E6E2D8] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1">
              <button
                onClick={() => setColorFilter('all')}
                className={cn(
                  'px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors',
                  colorFilter === 'all'
                    ? 'bg-[#1C1B18] text-white'
                    : 'text-[#6E695E] hover:bg-black/[0.05]'
                )}
              >
                All
              </button>
              {HIGHLIGHT_COLORS.map((c) => {
                const m = HIGHLIGHT_META[c];
                const active = colorFilter === c;
                return (
                  <button
                    key={c}
                    onClick={() => setColorFilter(active ? 'all' : c)}
                    title={`${m.meaning} (${m.label})`}
                    className={cn(
                      'w-5 h-5 rounded-full flex items-center justify-center transition-transform',
                      active && 'ring-2 ring-offset-1 ring-[#1C1B18]/60 scale-105'
                    )}
                  >
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: m.swatch }} />
                  </button>
                );
              })}
              <button
                onClick={() => setNotedOnly((v) => !v)}
                className={cn(
                  'ml-1 px-1.5 py-0.5 rounded text-[10.5px] border transition-colors',
                  notedOnly
                    ? 'bg-[#E6ECE9] border-[#B8CCC2] text-[#1B342D] font-medium'
                    : 'border-transparent text-[#7A7468] hover:text-[#1C1B18]'
                )}
              >
                Noted
              </button>
            </div>
            <button
              onClick={() => setComposingPageNote((v) => !v)}
              title="Add margin note for current location"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[#23423A] hover:bg-[#E6ECE9] transition-colors"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              Note
            </button>
          </div>

          {/* Page note composer */}
          {composingPageNote && (
            <div className="p-3 border-b border-[#E3DFD5] bg-white space-y-2 animate-pop">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-mono text-[#7A7468]">
                  Margin note · {getLocationLabel(doc, sectionIndex)}
                </span>
                <div className="flex items-center gap-1">
                  {HIGHLIGHT_COLORS.map((c) => (
                    <button
                      key={c}
                      onClick={() => setPageNoteColor(c)}
                      className={cn(
                        'w-4 h-4 rounded-full',
                        pageNoteColor === c && 'ring-2 ring-offset-1 ring-[#1C1B18]/60'
                      )}
                      style={{ backgroundColor: HIGHLIGHT_META[c].swatch }}
                    />
                  ))}
                </div>
              </div>
              <textarea
                autoFocus
                rows={3}
                value={pageNoteText}
                onChange={(e) => setPageNoteText(e.target.value)}
                placeholder="Write a thought, question, or takeaway…"
                className="w-full p-2 rounded-md border border-[#DED9CE] text-[12.5px] leading-relaxed focus:outline-none focus:border-[#23423A]/50 resize-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  onClick={() => {
                    setComposingPageNote(false);
                    setPageNoteText('');
                  }}
                  className="px-2.5 py-1 rounded text-[11.5px] text-[#6E695E] hover:bg-black/[0.04]"
                >
                  Cancel
                </button>
                <button
                  disabled={!pageNoteText.trim()}
                  onClick={() => {
                    onAddPageNote(pageNoteText.trim(), pageNoteColor);
                    setPageNoteText('');
                    setComposingPageNote(false);
                  }}
                  className="px-2.5 py-1 rounded bg-[#23423A] text-white text-[11.5px] font-medium disabled:opacity-40"
                >
                  Save note
                </button>
              </div>
            </div>
          )}

          {/* Annotation list */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {sortedAnnotations.length === 0 ? (
              <div className="py-12 px-4 text-center">
                <Highlighter className="w-6 h-6 text-[#A39D91] mx-auto mb-2.5" />
                <p className="text-[13px] font-medium text-[#3D3A34]">
                  {annotations.length === 0 ? 'No annotations yet' : 'No matching annotations'}
                </p>
                <p className="text-[12px] text-[#878175] mt-1 leading-relaxed">
                  {doc.format === 'xlsx'
                    ? 'Click any cell in the sheet and choose “Annotate cell”, or add a margin note above.'
                    : 'Select any passage in the document to highlight it, attach a note, or send it to your Notebook.'}
                </p>
              </div>
            ) : (
              sortedAnnotations.map((ann) => (
                <AnnotationCard
                  key={ann.id}
                  ref={(el) => {
                    cardRefs.current[ann.id] = el;
                  }}
                  annotation={ann}
                  docTitle={doc.title}
                  isActive={ann.id === activeAnnotationId}
                  autoEdit={ann.id === editingAnnotationId}
                  onClearAutoEdit={onClearEditing}
                  onJump={() => onJumpToAnnotation(ann)}
                  onUpdate={(patch) => onUpdateAnnotation(ann.id, patch)}
                  onDelete={() => onDeleteAnnotation(ann.id)}
                  onSendToNotebook={() => onSendToNotebook(ann)}
                  onToast={onToast}
                />
              ))
            )}
          </div>

          {/* Export footer */}
          {annotations.length > 0 && (
            <div className="px-3 py-2 border-t border-[#E3DFD5] flex items-center justify-between text-[11.5px] bg-[#F3F0EA]/70 shrink-0">
              <span className="text-[#7A7468] tabular-nums">
                {annotations.length} {annotations.length === 1 ? 'entry' : 'entries'}
              </span>
              <button
                onClick={onExportDoc}
                className="inline-flex items-center gap-1 font-medium text-[#23423A] hover:underline"
              >
                <Download className="w-3 h-3" />
                Export Markdown
              </button>
            </div>
          )}
        </div>
      )}

      {/* OUTLINE TAB */}
      {activeTab === 'outline' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-5">
          <div>
            <h3 className="px-2 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468]">
              {doc.format === 'pptx' ? 'Slides' : doc.format === 'xlsx' ? 'Sheets' : 'Contents'}
            </h3>
            <div className="space-y-0.5">
              {outlineItems.map((item) => {
                const active = item.idx === sectionIndex;
                const count = annotations.filter((a) => a.sectionIndex === item.idx).length;
                return (
                  <button
                    key={item.idx}
                    onClick={() => onJumpToSection(item.idx)}
                    className={cn(
                      'w-full text-left px-2.5 py-2 rounded-md flex items-start justify-between gap-2 transition-colors',
                      active
                        ? 'bg-[#E6ECE9] text-[#1B342D]'
                        : 'text-[#3D3A34] hover:bg-black/[0.04]'
                    )}
                  >
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-mono text-[#7A7468]">{item.label}</div>
                      <div className={cn('text-[12.5px] leading-snug mt-0.5', active && 'font-medium')}>
                        {item.title}
                      </div>
                    </div>
                    <div className="flex flex-col items-end shrink-0 gap-1 pt-0.5">
                      <span className="text-[10.5px] font-mono text-[#878175] tabular-nums">
                        {item.meta}
                      </span>
                      {count > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-[#5C584F] bg-white/80 border border-[#DFDBD1] rounded-full px-1.5">
                          <Highlighter className="w-2.5 h-2.5" />
                          {count}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <h3 className="px-2 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468]">
              Bookmarks ({bookmarks.length})
            </h3>
            {bookmarks.length === 0 ? (
              <p className="px-2 text-[12px] text-[#8A857A]">
                Click the bookmark icon in the toolbar to save your place.
              </p>
            ) : (
              <div className="space-y-1">
                {bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    className="group flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-white border border-[#E6E2D8] hover:border-[#CFC9BC]"
                  >
                    <button
                      onClick={() => onJumpToSection(bm.sectionIndex)}
                      className="flex items-start gap-2 text-left min-w-0 flex-1"
                    >
                      <BookmarkIcon className="w-3.5 h-3.5 text-[#23423A] fill-[#23423A] shrink-0 mt-0.5" />
                      <span className="text-[12px] text-[#2B2924] leading-snug line-clamp-2">
                        {bm.label}
                      </span>
                    </button>
                    <button
                      onClick={() => onRemoveBookmark(bm.id)}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded text-[#8A857A] hover:text-[#9E3D2E]"
                      title="Remove bookmark"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* DOC NOTE / SCRATCHPAD TAB */}
      {activeTab === 'docnote' && (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2.5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[12px] font-semibold text-[#1C1B18]">Literature Note</h3>
              <p className="text-[11px] text-[#878175]">Auto-saved scratchpad for this source</p>
            </div>
            <button
              onClick={onPromoteDocNote}
              title="Copy into a new synthesis note in Notebook"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#DCD7CC] bg-white hover:bg-[#F3F0EA] text-[11px] font-medium text-[#23423A]"
            >
              <NotebookPen className="w-3 h-3" />
              To Notebook
            </button>
          </div>
          <textarea
            value={doc.docNote}
            onChange={(e) => onUpdateDocument(doc.id, { docNote: e.target.value })}
            placeholder={`Summarize "${doc.title}" in your own words…\n\n• Core thesis:\n• Strongest evidence:\n• Questions / links to other sources:`}
            className="flex-1 w-full p-3 rounded-lg bg-white border border-[#E2DDD2] text-[13px] leading-[1.6] text-[#1C1B18] placeholder:text-[#A39D91] focus:outline-none focus:border-[#23423A]/45 resize-none font-sans"
          />
          <div className="flex items-center justify-between text-[10.5px] text-[#8A857A] font-mono tabular-nums">
            <span>
              {doc.docNote.trim() ? doc.docNote.trim().split(/\s+/).length : 0} words
            </span>
            <span>Saved locally</span>
          </div>
        </div>
      )}

      {/* INFO TAB */}
      {activeTab === 'info' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <FormatBadge format={doc.format} />
              <span className="text-[11px] font-mono text-[#878175]">{doc.fileSize}</span>
            </div>
            <h3 className="font-serif text-[17px] font-medium leading-snug text-[#1C1B18]">
              {doc.title}
            </h3>
            {doc.subtitle && (
              <p className="text-[12px] text-[#6E695E] mt-0.5">{doc.subtitle}</p>
            )}
            <p className="text-[12px] text-[#524E46] mt-2 leading-relaxed">{doc.summary}</p>
          </div>

          <dl className="grid grid-cols-3 gap-y-2 text-[12px] border-y border-[#E3DFD5] py-3">
            <dt className="text-[#878175]">Author</dt>
            <dd className="col-span-2 text-[#1C1B18]">{doc.authors.join(', ')}</dd>
            <dt className="text-[#878175]">Year</dt>
            <dd className="col-span-2 text-[#1C1B18] tabular-nums">{doc.year}</dd>
            <dt className="text-[#878175]">Source</dt>
            <dd className="col-span-2 text-[#1C1B18]">{doc.journal || doc.publisher}</dd>
            {doc.doi && (
              <>
                <dt className="text-[#878175]">DOI</dt>
                <dd className="col-span-2 font-mono text-[11px] text-[#3D3A34] break-all">{doc.doi}</dd>
              </>
            )}
            {doc.isbn && (
              <>
                <dt className="text-[#878175]">ISBN</dt>
                <dd className="col-span-2 font-mono text-[11px] text-[#3D3A34]">{doc.isbn}</dd>
              </>
            )}
          </dl>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Status
              </span>
              <select
                value={doc.status}
                onChange={(e) => {
                  const status = e.target.value as ReadingStatus;
                  onUpdateDocument(doc.id, {
                    status,
                    progress: status === 'finished' ? 100 : status === 'unread' ? 0 : Math.max(doc.progress, 5),
                  });
                }}
                className="mt-1 w-full h-8 px-2 rounded-md bg-white border border-[#DED9CE] text-[12px]"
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
                value={doc.collectionId ?? ''}
                onChange={(e) => onUpdateDocument(doc.id, { collectionId: e.target.value || null })}
                className="mt-1 w-full h-8 px-2 rounded-md bg-white border border-[#DED9CE] text-[12px]"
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

          <div>
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
              Tags
            </span>
            <div className="flex flex-wrap gap-1 mt-1.5">
              {doc.tags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#DDD8CE] text-[11px] text-[#423F38]"
                >
                  #{t}
                  <button
                    onClick={() =>
                      onUpdateDocument(doc.id, { tags: doc.tags.filter((x) => x !== t) })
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
                const clean = newDocTag.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
                if (clean && !doc.tags.includes(clean)) {
                  onUpdateDocument(doc.id, { tags: [...doc.tags, clean] });
                }
                setNewDocTag('');
              }}
              className="flex gap-1.5 mt-2"
            >
              <input
                value={newDocTag}
                onChange={(e) => setNewDocTag(e.target.value)}
                placeholder="Add tag…"
                className="flex-1 h-7 px-2 rounded bg-white border border-[#DED9CE] text-[12px] focus:outline-none focus:border-[#23423A]/50"
              />
              <button
                type="submit"
                className="h-7 px-2 rounded border border-[#DED9CE] bg-white hover:bg-[#F3F0EA]"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>

          {/* Citation */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Cite
              </span>
              <div className="flex items-center gap-0.5 bg-[#ECE8DF] rounded p-0.5">
                {(['apa', 'mla', 'chicago', 'bibtex'] as CitationStyle[]).map((s) => (
                  <button
                    key={s}
                    onClick={() => setCiteStyle(s)}
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[9.5px] font-mono uppercase',
                      citeStyle === s ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#7A7468]'
                    )}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="rounded-md bg-white border border-[#E2DDD2] p-2.5 text-[11px] font-mono text-[#3D3A34] leading-relaxed whitespace-pre-wrap break-words">
              {formatCitation(doc, citeStyle)}
            </div>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(formatCitation(doc, citeStyle)).catch(() => {});
                setCopiedCite(true);
                onToast(`Copied ${citeStyle.toUpperCase()} citation`);
                setTimeout(() => setCopiedCite(false), 1500);
              }}
              className="mt-1.5 inline-flex items-center gap-1 text-[11.5px] font-medium text-[#23423A] hover:underline"
            >
              {copiedCite ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedCite ? 'Copied' : `Copy ${citeStyle.toUpperCase()}`}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};

interface AnnotationCardProps {
  annotation: Annotation;
  docTitle: string;
  isActive: boolean;
  autoEdit: boolean;
  onClearAutoEdit: () => void;
  onJump: () => void;
  onUpdate: (patch: Partial<Annotation>) => void;
  onDelete: () => void;
  onSendToNotebook: () => void;
  onToast: (text: string) => void;
}

const AnnotationCard = React.forwardRef<HTMLDivElement, AnnotationCardProps>(
  (
    {
      annotation,
      docTitle,
      isActive,
      autoEdit,
      onClearAutoEdit,
      onJump,
      onUpdate,
      onDelete,
      onSendToNotebook,
      onToast,
    },
    ref
  ) => {
    const [editing, setEditing] = useState(autoEdit);
    const [draft, setDraft] = useState(annotation.note);
    const [addingTag, setAddingTag] = useState(false);
    const [tagInput, setTagInput] = useState('');
    const meta = HIGHLIGHT_META[annotation.color];

    useEffect(() => {
      if (autoEdit) {
        setEditing(true);
        setDraft(annotation.note);
        onClearAutoEdit();
      }
    }, [autoEdit, annotation.note, onClearAutoEdit]);

    const saveNote = () => {
      onUpdate({ note: draft.trim(), updatedAt: new Date().toISOString() });
      setEditing(false);
    };

    return (
      <div
        ref={ref}
        className={cn(
          'group rounded-lg bg-white border p-3 transition-all',
          isActive
            ? 'border-[#23423A]/60 shadow-[0_2px_10px_-2px_rgba(35,66,58,0.16)]'
            : 'border-[#E4E0D6] hover:border-[#CFC9BC]'
        )}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <button
            onClick={onJump}
            className="inline-flex items-center gap-1.5 text-[10.5px] font-mono text-[#6E695E] hover:text-[#23423A]"
          >
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta.swatch }} />
            <span>{annotation.locationLabel}</span>
            <span className="text-[#A39D91]">· {meta.meaning}</span>
          </button>
          <span className="text-[10px] text-[#9A9488]">{formatRelativeDate(annotation.createdAt)}</span>
        </div>

        {annotation.quote && (
          <button
            onClick={onJump}
            className="block w-full text-left pl-2.5 border-l-2 font-serif text-[13px] leading-[1.45] text-[#2B2924] hover:text-[#1C1B18] mb-2"
            style={{ borderColor: meta.border }}
          >
            “{annotation.quote}”
          </button>
        )}

        {editing ? (
          <div className="space-y-1.5">
            <textarea
              autoFocus
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') saveNote();
                if (e.key === 'Escape') {
                  setDraft(annotation.note);
                  setEditing(false);
                }
              }}
              placeholder="Add your note… (⌘↵ to save)"
              className="w-full p-2 rounded border border-[#23423A]/40 text-[12px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#23423A]/15 resize-none"
            />
            <div className="flex items-center justify-end gap-1">
              <button
                onClick={() => {
                  setDraft(annotation.note);
                  setEditing(false);
                }}
                className="px-2 py-0.5 rounded text-[11px] text-[#6E695E] hover:bg-black/[0.04]"
              >
                Cancel
              </button>
              <button
                onClick={saveNote}
                className="px-2 py-0.5 rounded bg-[#23423A] text-white text-[11px] font-medium"
              >
                Save
              </button>
            </div>
          </div>
        ) : annotation.note ? (
          <p
            onClick={() => {
              setDraft(annotation.note);
              setEditing(true);
            }}
            className="text-[12px] text-[#423F38] leading-[1.5] cursor-text hover:bg-[#FAF8F3] rounded px-1 -mx-1 py-0.5"
            title="Click to edit note"
          >
            {annotation.note}
          </p>
        ) : (
          <button
            onClick={() => {
              setDraft('');
              setEditing(true);
            }}
            className="text-[11.5px] text-[#8A857A] hover:text-[#23423A] italic"
          >
            + Add a note…
          </button>
        )}

        {/* Tags */}
        {(annotation.tags.length > 0 || addingTag) && (
          <div className="flex flex-wrap items-center gap-1 mt-2">
            {annotation.tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-[#F3F0EA] text-[10.5px] text-[#5C584F]"
              >
                #{t}
                <button
                  onClick={() => onUpdate({ tags: annotation.tags.filter((x) => x !== t) })}
                  className="text-[#9A9488] hover:text-[#1C1B18]"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
            {addingTag && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = tagInput.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
                  if (clean && !annotation.tags.includes(clean)) {
                    onUpdate({ tags: [...annotation.tags, clean] });
                  }
                  setTagInput('');
                  setAddingTag(false);
                }}
              >
                <input
                  autoFocus
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onBlur={() => setAddingTag(false)}
                  placeholder="tag"
                  className="w-20 h-5 px-1.5 rounded border border-[#CFC9BC] text-[10.5px] focus:outline-none"
                />
              </form>
            )}
          </div>
        )}

        {/* Hover action bar */}
        <div className="mt-2 pt-1.5 border-t border-[#F0ECE3] flex items-center justify-between opacity-75 group-hover:opacity-100 transition-opacity">
          <div className="flex items-center gap-1">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c}
                onClick={() => onUpdate({ color: c })}
                title={HIGHLIGHT_META[c].meaning}
                className={cn(
                  'w-3.5 h-3.5 rounded-full transition-transform hover:scale-110',
                  annotation.color === c && 'ring-1 ring-offset-1 ring-[#1C1B18]/60'
                )}
                style={{ backgroundColor: HIGHLIGHT_META[c].swatch }}
              />
            ))}
          </div>
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => setAddingTag(true)}
              title="Add tag"
              className="px-1.5 py-0.5 rounded text-[10.5px] text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.04]"
            >
              #tag
            </button>
            <button
              onClick={() => {
                const txt = annotation.quote
                  ? `“${annotation.quote}” — ${docTitle} (${annotation.locationLabel})`
                  : annotation.note;
                navigator.clipboard?.writeText(txt).catch(() => {});
                onToast('Copied quote with citation');
              }}
              title="Copy quote"
              className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.04]"
            >
              <Copy className="w-3 h-3" />
            </button>
            <button
              onClick={onSendToNotebook}
              title="Link to Notebook note"
              className="p-1 rounded text-[#7A7468] hover:text-[#23423A] hover:bg-[#E6ECE9]"
            >
              <NotebookPen className="w-3 h-3" />
            </button>
            <button
              onClick={onDelete}
              title="Delete annotation"
              className="p-1 rounded text-[#7A7468] hover:text-[#9E3D2E] hover:bg-[#F5E7E4]"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    );
  }
);
AnnotationCard.displayName = 'AnnotationCard';
