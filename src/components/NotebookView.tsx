import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  Eye,
  Link2,
  Menu,
  NotebookPen,
  PanelLeftOpen,
  PenLine,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Annotation, LibraryDocument, NotebookNote } from '../types';
import { formatRelativeDate, HIGHLIGHT_META } from '../utils/text';
import { DocumentCover, FormatBadge } from './DocumentCover';
import { cn } from '../utils/cn';

interface NotebookViewProps {
  notes: NotebookNote[];
  annotations: Annotation[];
  documents: LibraryDocument[];
  activeNoteId: string | null;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenMobileSidebar: () => void;
  onSelectNote: (id: string) => void;
  onCreateNote: () => void;
  onUpdateNote: (id: string, patch: Partial<NotebookNote>) => void;
  onDeleteNote: (id: string) => void;
  onJumpToAnnotation: (ann: Annotation) => void;
  onExportNote: (note: NotebookNote) => void;
}

export const NotebookView: React.FC<NotebookViewProps> = ({
  notes,
  annotations,
  documents,
  activeNoteId,
  sidebarCollapsed,
  onExpandSidebar,
  onOpenMobileSidebar,
  onSelectNote,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onJumpToAnnotation,
  onExportNote,
}) => {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [newTag, setNewTag] = useState('');
  const [mobileListOpen, setMobileListOpen] = useState(false);

  const docMap = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const annMap = useMemo(() => new Map(annotations.map((a) => [a.id, a])), [annotations]);

  const sortedNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...notes]
      .filter((n) => {
        if (!q) return true;
        return `${n.title} ${n.body} ${n.tags.join(' ')}`.toLowerCase().includes(q);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [notes, query]);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) ?? sortedNotes[0] ?? null,
    [notes, activeNoteId, sortedNotes]
  );

  useEffect(() => {
    if (!activeNoteId && sortedNotes[0]) {
      onSelectNote(sortedNotes[0].id);
    }
  }, [activeNoteId, onSelectNote, sortedNotes]);

  const linkedAnnotations = useMemo(() => {
    if (!activeNote) return [];
    return activeNote.linkedAnnotationIds
      .map((id) => annMap.get(id))
      .filter((a): a is Annotation => Boolean(a));
  }, [activeNote, annMap]);

  const referencedDocs = useMemo(() => {
    const ids = new Set(linkedAnnotations.map((a) => a.docId));
    return Array.from(ids)
      .map((id) => docMap.get(id))
      .filter((d): d is LibraryDocument => Boolean(d));
  }, [linkedAnnotations, docMap]);

  const pickerAnnotations = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    return annotations.filter((a) => {
      if (activeNote?.linkedAnnotationIds.includes(a.id)) return false;
      if (!q) return true;
      const d = docMap.get(a.docId);
      return `${a.quote} ${a.note} ${d?.title ?? ''}`.toLowerCase().includes(q);
    });
  }, [annotations, activeNote, docMap, pickerQuery]);

  const noteList = (
    <div className="w-[268px] h-full border-r border-[#E3DFD5] bg-[#F7F5F0] flex flex-col shrink-0">
      <div className="p-3 border-b border-[#E3DFD5] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#7A7468]">
            Synthesis Notes ({notes.length})
          </span>
          <button
            onClick={() => {
              onCreateNote();
              setMode('write');
              setMobileListOpen(false);
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-white text-[11.5px] font-medium"
          >
            <Plus className="w-3 h-3" />
            New
          </button>
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#8A857A] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter notes…"
            className="w-full h-7 pl-7 pr-2 rounded-md bg-white border border-[#DED9CE] text-[12px] focus:outline-none focus:border-[#23423A]/50"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {sortedNotes.length === 0 ? (
          <p className="text-[12px] text-[#8A857A] text-center py-8 px-3">
            No notes yet. Create one to synthesize excerpts across your library.
          </p>
        ) : (
          sortedNotes.map((n) => {
            const active = activeNote?.id === n.id;
            const snippet = n.body.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim();
            return (
              <button
                key={n.id}
                onClick={() => {
                  onSelectNote(n.id);
                  setMobileListOpen(false);
                }}
                className={cn(
                  'w-full text-left p-2.5 rounded-lg border transition-colors',
                  active
                    ? 'bg-white border-[#CFC9BC] shadow-[0_1px_3px_rgba(0,0,0,0.04)]'
                    : 'border-transparent hover:bg-black/[0.03]'
                )}
              >
                <div className="text-[13px] font-medium text-[#1C1B18] leading-snug line-clamp-1">
                  {n.title || 'Untitled note'}
                </div>
                <p className="text-[11.5px] text-[#757065] line-clamp-2 mt-1 leading-relaxed">
                  {snippet || 'Empty note'}
                </p>
                <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#8A857A]">
                  <span>{formatRelativeDate(n.updatedAt)}</span>
                  <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                    <Link2 className="w-2.5 h-2.5" />
                    {n.linkedAnnotationIds.length}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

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
            Notebook
          </h1>
          <button
            onClick={() => setMobileListOpen(true)}
            className="md:hidden text-[11.5px] px-2 py-0.5 rounded bg-[#EFECE5] text-[#423F38]"
          >
            All notes ({notes.length})
          </button>
        </div>

        {activeNote && (
          <div className="flex items-center gap-1.5">
            <div className="flex items-center p-0.5 rounded-md bg-[#EFECE5] border border-[#E2DDD2]">
              <button
                onClick={() => setMode('write')}
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-1 rounded-[4px] text-[11.5px]',
                  mode === 'write' ? 'bg-white text-[#1C1B18] shadow-xs font-medium' : 'text-[#6E695E]'
                )}
              >
                <PenLine className="w-3 h-3" />
                Write
              </button>
              <button
                onClick={() => setMode('preview')}
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-1 rounded-[4px] text-[11.5px]',
                  mode === 'preview' ? 'bg-white text-[#1C1B18] shadow-xs font-medium' : 'text-[#6E695E]'
                )}
              >
                <Eye className="w-3 h-3" />
                Preview
              </button>
            </div>
            <button
              onClick={() => setPickerOpen(true)}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12px] font-medium text-[#23423A]"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Cite highlight</span>
            </button>
            <button
              onClick={() => onExportNote(activeNote)}
              title="Export Markdown"
              className="p-1.5 rounded-md text-[#5C584F] hover:text-[#1C1B18] hover:bg-black/[0.05]"
            >
              <Download className="w-4 h-4" />
            </button>
            <button
              onClick={() => onDeleteNote(activeNote.id)}
              title="Delete note"
              className="p-1.5 rounded-md text-[#5C584F] hover:text-[#9E3D2E] hover:bg-[#F5E7E4]"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}
      </header>

      <div className="flex-1 flex min-h-0">
        <div className="hidden md:block h-full">{noteList}</div>

        {mobileListOpen && (
          <div className="md:hidden fixed inset-0 z-40 flex">
            <div className="fixed inset-0 bg-black/25" onClick={() => setMobileListOpen(false)} />
            <div className="relative z-10 h-full shadow-2xl">{noteList}</div>
          </div>
        )}

        {/* Editor */}
        <div className="flex-1 min-w-0 overflow-y-auto bg-[#FCFBF8]">
          {!activeNote ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center">
              <NotebookPen className="w-8 h-8 text-[#A39D91] mb-3" />
              <p className="font-serif text-[20px] text-[#1C1B18]">Start a synthesis note</p>
              <p className="text-[13px] text-[#7A7468] mt-1 max-w-sm">
                Bring together highlights from books, papers, and office documents into a single cited argument.
              </p>
              <button
                onClick={onCreateNote}
                className="mt-4 h-8 px-3.5 rounded-md bg-[#23423A] text-white text-[12.5px] font-medium"
              >
                New note
              </button>
            </div>
          ) : (
            <div className="max-w-[740px] mx-auto px-6 sm:px-10 py-9 space-y-6">
              <div>
                <input
                  value={activeNote.title}
                  onChange={(e) =>
                    onUpdateNote(activeNote.id, {
                      title: e.target.value,
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  placeholder="Untitled synthesis note"
                  className="w-full font-serif text-[28px] sm:text-[32px] font-medium leading-tight tracking-[-0.02em] text-[#1C1B18] bg-transparent focus:outline-none placeholder:text-[#C2BCB0]"
                />
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] text-[#8A857A] mr-1">
                    Updated {formatRelativeDate(activeNote.updatedAt)}
                  </span>
                  {activeNote.tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F3F0EA] text-[11px] text-[#524E46]"
                    >
                      #{t}
                      <button
                        onClick={() =>
                          onUpdateNote(activeNote.id, {
                            tags: activeNote.tags.filter((x) => x !== t),
                          })
                        }
                        className="text-[#9A9488] hover:text-[#1C1B18]"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  ))}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = newTag.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
                      if (clean && !activeNote.tags.includes(clean)) {
                        onUpdateNote(activeNote.id, { tags: [...activeNote.tags, clean] });
                      }
                      setNewTag('');
                    }}
                  >
                    <input
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      placeholder="+ tag"
                      className="w-16 focus:w-24 transition-all text-[11px] px-2 py-0.5 rounded-full bg-transparent hover:bg-[#F3F0EA] focus:bg-white focus:border focus:border-[#D8D3C8] focus:outline-none text-[#5C584F]"
                    />
                  </form>
                </div>
              </div>

              {mode === 'write' ? (
                <textarea
                  value={activeNote.body}
                  onChange={(e) =>
                    onUpdateNote(activeNote.id, {
                      body: e.target.value,
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  rows={14}
                  placeholder="Write in plain text or Markdown (## Heading, **bold**, - list, > quote)…"
                  className="w-full min-h-[300px] bg-transparent text-[15px] leading-[1.75] text-[#22211D] placeholder:text-[#B4AEA2] focus:outline-none resize-y font-sans"
                />
              ) : (
                <div className="min-h-[260px] text-[15.5px] leading-[1.75] text-[#22211D] space-y-3">
                  <MarkdownPreview content={activeNote.body} />
                </div>
              )}

              {/* Referenced Excerpts */}
              <section className="pt-6 border-t border-[#E6E2D8] space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[#7A7468]">
                    Referenced Excerpts ({linkedAnnotations.length})
                  </h2>
                  <button
                    onClick={() => setPickerOpen(true)}
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-[#23423A] hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Link highlight
                  </button>
                </div>

                {linkedAnnotations.length === 0 ? (
                  <p className="text-[12.5px] text-[#8A857A] italic">
                    No excerpts linked yet. Click “Cite highlight” to pin passages from any EPUB, PDF, or Office file.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {linkedAnnotations.map((ann) => {
                      const doc = docMap.get(ann.docId);
                      const meta = HIGHLIGHT_META[ann.color];
                      return (
                        <div
                          key={ann.id}
                          className="group rounded-lg bg-white border border-[#E4E0D6] p-3.5"
                        >
                          {ann.quote && (
                            <blockquote
                              className="pl-3 border-l-2 font-serif text-[14.5px] leading-[1.5] text-[#1C1B18]"
                              style={{ borderColor: meta.border }}
                            >
                              “{ann.quote}”
                            </blockquote>
                          )}
                          {ann.note && (
                            <p className="text-[12.5px] text-[#524E46] mt-2">{ann.note}</p>
                          )}
                          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11.5px]">
                            <button
                              onClick={() => onJumpToAnnotation(ann)}
                              className="inline-flex items-center gap-1.5 text-[#23423A] hover:underline min-w-0"
                            >
                              {doc && <FormatBadge format={doc.format} compact />}
                              <span className="font-medium truncate">{doc?.title ?? 'Source'}</span>
                              <span className="font-mono text-[10.5px] text-[#7A7468] shrink-0">
                                · {ann.locationLabel}
                              </span>
                              <ArrowUpRight className="w-3 h-3 shrink-0" />
                            </button>
                            <button
                              onClick={() =>
                                onUpdateNote(activeNote.id, {
                                  linkedAnnotationIds: activeNote.linkedAnnotationIds.filter(
                                    (id) => id !== ann.id
                                  ),
                                  updatedAt: new Date().toISOString(),
                                })
                              }
                              className="text-[11px] text-[#8A857A] hover:text-[#9E3D2E] opacity-0 group-hover:opacity-100 transition-opacity"
                            >
                              Unlink
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Sources backlinks */}
              {referencedDocs.length > 0 && (
                <section className="pt-4 border-t border-[#ECE8DF]">
                  <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#878175] mb-2.5">
                    Sources ({referencedDocs.length})
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {referencedDocs.map((d) => (
                      <div
                        key={d.id}
                        className="inline-flex items-center gap-2 pr-3 pl-1.5 py-1 rounded-md bg-white border border-[#E4E0D6]"
                      >
                        <DocumentCover doc={d} size="xs" className="w-5 h-7" />
                        <div className="text-[11.5px] leading-tight">
                          <div className="font-medium text-[#1C1B18] max-w-[180px] truncate">{d.title}</div>
                          <div className="text-[#878175] text-[10.5px]">{d.authors[0]} · {d.year}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Highlight Picker Modal */}
      {pickerOpen && activeNote && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/30 backdrop-blur-[1px]" onClick={() => setPickerOpen(false)} />
          <div className="relative z-10 w-full max-w-lg rounded-xl bg-white border border-[#DDD8CE] shadow-2xl overflow-hidden flex flex-col max-h-[75vh] animate-pop">
            <div className="px-4 py-3 border-b border-[#E6E2D8] flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-[#1C1B18]">Link a highlight to this note</h3>
              <button onClick={() => setPickerOpen(false)} className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-[#EFECE4]">
              <input
                autoFocus
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="Search your highlights…"
                className="w-full h-8 px-3 rounded-md bg-[#FAF9F6] border border-[#DED9CE] text-[12.5px] focus:outline-none focus:border-[#23423A]/50"
              />
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {pickerAnnotations.length === 0 ? (
                <p className="text-[12.5px] text-[#8A857A] text-center py-8">
                  No additional highlights available to link.
                </p>
              ) : (
                pickerAnnotations.map((a) => {
                  const d = docMap.get(a.docId);
                  const meta = HIGHLIGHT_META[a.color];
                  return (
                    <button
                      key={a.id}
                      onClick={() => {
                        onUpdateNote(activeNote.id, {
                          linkedAnnotationIds: [...activeNote.linkedAnnotationIds, a.id],
                          updatedAt: new Date().toISOString(),
                        });
                        setPickerOpen(false);
                        setPickerQuery('');
                      }}
                      className="w-full text-left p-3 rounded-lg border border-[#E6E2D8] hover:border-[#23423A]/50 hover:bg-[#FAF9F6] transition-colors"
                    >
                      <div className="flex items-center gap-2 text-[11px] text-[#7A7468] mb-1">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta.swatch }} />
                        <span className="font-medium text-[#2B2924] truncate">{d?.title}</span>
                        <span className="font-mono">· {a.locationLabel}</span>
                      </div>
                      <p className="font-serif text-[13px] text-[#1C1B18] line-clamp-2">
                        {a.quote ? `“${a.quote}”` : a.note}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="font-semibold text-[#1C1B18]">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={i} className="italic">{part.slice(1, -1)}</em>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="font-mono text-[0.86em] px-1 py-0.5 rounded bg-[#EFECE5] text-[#23423A]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      nodes.push(
        <h2 key={i} className="font-serif text-[21px] font-medium text-[#1C1B18] pt-4 pb-0.5 tracking-[-0.01em]">
          {renderInline(line.slice(3))}
        </h2>
      );
      i++;
    } else if (line.startsWith('### ')) {
      nodes.push(
        <h3 key={i} className="font-sans text-[15px] font-semibold text-[#1C1B18] pt-3">
          {renderInline(line.slice(4))}
        </h3>
      );
      i++;
    } else if (line.startsWith('> ')) {
      nodes.push(
        <blockquote key={i} className="pl-4 border-l-2 border-[#23423A] italic font-serif text-[#3D3A34] my-2">
          {renderInline(line.slice(2))}
        </blockquote>
      );
      i++;
    } else if (/^[-*] /.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*] /.test(lines[i])) {
        items.push(lines[i].slice(2));
        i++;
      }
      nodes.push(
        <ul key={`ul-${i}`} className="list-disc pl-5 space-y-1.5">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ul>
      );
    } else if (/^\d+\. /.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\. /.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\. /, ''));
        i++;
      }
      nodes.push(
        <ol key={`ol-${i}`} className="list-decimal pl-5 space-y-1.5">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ol>
      );
    } else {
      nodes.push(<p key={i}>{renderInline(line)}</p>);
      i++;
    }
  }

  return <>{nodes}</>;
}
