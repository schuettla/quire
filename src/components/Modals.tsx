import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileUp,
  NotebookPen,
  Plus,
  X,
} from 'lucide-react';
import type {
  Annotation,
  Collection,
  CoverStyle,
  DocFormat,
  LibraryDocument,
  NotebookNote,
  ToastMessage,
} from '../types';
import { downloadTextFile, formatFileSize, HIGHLIGHT_META, makeId } from '../utils/text';
import { cn } from '../utils/cn';
import {
  copyText,
  importDocument,
  importText,
  isDesktop,
  listenForFileDrop,
  pickImportFile,
  probeImportFile,
  saveExport,
} from '../api';

/* ---------------- IMPORT MODAL ---------------- */

interface ImportModalProps {
  open: boolean;
  collections: Collection[];
  onClose: () => void;
  onImport: (doc: LibraryDocument) => void;
}

function detectFormat(filename: string): DocFormat {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx' || ext === 'doc') return 'docx';
  if (ext === 'pptx' || ext === 'ppt') return 'pptx';
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') return 'xlsx';
  return 'epub';
}

function coverForFormat(format: DocFormat): CoverStyle {
  if (format === 'epub') {
    const palettes = [
      { bg: '#2C3E50', fg: '#F5F1E8', accent: '#D6B66C', variant: 'cloth' as const },
      { bg: '#5C3A2E', fg: '#FAF4EA', accent: '#E5BE4B', variant: 'cloth' as const },
      { bg: '#E6E1D6', fg: '#1C1B18', accent: '#356496', variant: 'architectural' as const },
    ];
    const p = palettes[Math.floor(Math.random() * palettes.length)];
    return { ...p, imprint: 'IMPORTED' };
  }
  if (format === 'pdf') return { variant: 'paper', bg: '#FFFFFF', fg: '#1C1B18', accent: '#9E3D2E', imprint: 'IMPORTED PDF' };
  if (format === 'docx') return { variant: 'memo', bg: '#FFFFFF', fg: '#1E293B', accent: '#2E5B94', imprint: 'IMPORTED DOC' };
  if (format === 'pptx') return { variant: 'deck', bg: '#232B30', fg: '#F7F4EE', accent: '#D98245', imprint: 'IMPORTED DECK' };
  return { variant: 'sheet', bg: '#FFFFFF', fg: '#1C1B18', accent: '#2B6E46', imprint: 'IMPORTED XLSX' };
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  collections,
  onClose,
  onImport,
}) => {
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState('');
  const [filePath, setFilePath] = useState('');
  const [format, setFormat] = useState<DocFormat>('epub');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [collectionId, setCollectionId] = useState<string>('');
  const [tagsText, setTagsText] = useState('');
  const [rawText, setRawText] = useState('');
  const [isBinaryStub, setIsBinaryStub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reset = () => {
    setFileName('');
    setFileSize('');
    setFilePath('');
    setTitle('');
    setAuthor('');
    setCollectionId('');
    setTagsText('');
    setRawText('');
    setIsBinaryStub(false);
    setError('');
    setBusy(false);
    setFormat('epub');
  };

  const applyProbe = (probe: {
    path: string;
    fileName: string;
    fileSize: string;
    format: string;
    title: string;
    author: string;
  }) => {
    const stem = probe.fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
    setFilePath(probe.path);
    setFileName(probe.fileName);
    setFileSize(probe.fileSize);
    setFormat((probe.format as DocFormat) || 'epub');
    // A file-stem fallback would override richer metadata discovered during the
    // real import (for example a PDF's embedded title), so leave it blank.
    setTitle(probe.title && probe.title !== stem ? probe.title : '');
    setAuthor(probe.author === 'Unknown Author' ? '' : probe.author);
    setRawText('');
    setIsBinaryStub(false);
    setError('');
  };

  const probePath = async (path: string) => {
    setBusy(true);
    setError('');
    try {
      applyProbe(await probeImportFile(path));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const browseNative = async () => {
    try {
      const path = await pickImportFile();
      if (path) await probePath(path);
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    if (!open || !isDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      const stop = await listenForFileDrop((paths) => {
        if (paths[0]) void probePath(paths[0]);
      });
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleFile = (file: File) => {
    const fmt = detectFormat(file.name);
    const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
    setFilePath('');
    setFileName(file.name);
    setFileSize(formatFileSize(file.size));
    setFormat(fmt);
    setTitle(cleanTitle);
    setError('');
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
      setIsBinaryStub(false);
      const reader = new FileReader();
      reader.onload = () => {
        setRawText(String(reader.result ?? ''));
      };
      reader.readAsText(file);
    } else {
      setIsBinaryStub(true);
      setRawText('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const tags = tagsText
      .split(/[,\s]+/)
      .map((t) => t.trim().toLowerCase().replace(/^#/, ''))
      .filter(Boolean);

    if (isDesktop) {
      setBusy(true);
      try {
        let doc: LibraryDocument;
        if (tab === 'paste') {
          if (!rawText.trim()) {
            setError('Paste some text before importing.');
            return;
          }
          doc = await importText({
            title: title.trim() || undefined,
            author: author.trim() || undefined,
            format,
            text: rawText,
            collectionId: collectionId || undefined,
            tags,
          });
        } else {
          if (!filePath) {
            setError('Choose a file to import first.');
            return;
          }
          doc = await importDocument({
            path: filePath,
            title: title.trim() || undefined,
            author: author.trim() || undefined,
            collectionId: collectionId || undefined,
            tags,
          });
        }
        onImport(doc);
        reset();
        onClose();
      } catch (err) {
        setError(String(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    // Browser fallback: keep the original local preview import so the web build works.
    const finalTitle = title.trim() || 'Untitled Document';
    const finalAuthor = author.trim() || 'Unknown Author';
    const now = new Date().toISOString();
    const id = makeId('doc');

    const paragraphs = (rawText.trim()
      ? rawText.trim().split(/\n\s*\n/)
      : [
          `This is a preview entry for “${finalTitle}” (${fileName || format.toUpperCase()}). Open Quire in its desktop window to parse the complete ${format.toUpperCase()} file and annotate the real text.`,
          'Select any phrase in this paragraph to try the four semantic highlight colors, attach a margin note, or link the excerpt directly into a synthesis note inside your Notebook.',
          'To read and annotate your own full prose right away, import a .txt or .md file, or switch to the “Paste text” tab in the Import dialog.',
        ]
    ).filter((p) => p.trim().length > 0);

    const base: LibraryDocument = {
      id,
      title: finalTitle,
      authors: [finalAuthor],
      year: new Date().getFullYear(),
      publisher: tab === 'paste' ? 'Pasted Reading' : fileName || 'Local Import',
      format,
      fileSize: fileSize || `${Math.max(1, Math.round(rawText.length / 1024))} KB`,
      totalPages: 1,
      currentIndex: 0,
      progress: 0,
      status: 'unread',
      starred: false,
      collectionId: collectionId || null,
      tags,
      lastOpened: now,
      addedAt: now,
      summary: paragraphs[0].slice(0, 180) + (paragraphs[0].length > 180 ? '…' : ''),
      docNote: '',
      cover: coverForFormat(format),
      isImportedStub: isBinaryStub && !rawText.trim(),
    };

    if (format === 'pptx') {
      base.slides = [
        {
          id: `${id}-sl1`,
          number: 1,
          kicker: 'IMPORTED PRESENTATION',
          title: finalTitle,
          subtitle: `By ${finalAuthor} · ${fileName || 'PPTX'}`,
          layout: 'title',
          speakerNotesBlockId: `${id}-sl1-notes`,
          speakerNotes: paragraphs.join(' '),
        },
      ];
    } else if (format === 'xlsx') {
      base.sheets = [
        {
          id: `${id}-sh1`,
          name: 'Sheet1',
          columns: ['A', 'B', 'C'],
          note: 'Imported workbook preview — open the desktop window for cell-accurate data.',
          rows: [
            [
              { value: 'Field', bold: true, highlight: 'header' },
              { value: 'Value', bold: true, highlight: 'header' },
              { value: 'Notes', bold: true, highlight: 'header' },
            ],
            [{ value: 'File' }, { value: fileName || finalTitle }, { value: 'Imported locally' }],
            [{ value: 'Size' }, { value: base.fileSize, align: 'right' }, { value: 'Click any cell to annotate' }],
          ],
        },
      ];
    } else {
      base.sections = [
        {
          id: `${id}-s1`,
          label: format === 'epub' ? 'Ch. 1' : format === 'pdf' ? 'Page 1' : 'Section 1',
          title: finalTitle,
          pageNumber: 1,
          blocks: paragraphs.map((p, i) => {
            const trimmed = p.trim();
            if (trimmed.startsWith('# ')) {
              return { id: `${id}-b${i}`, type: 'heading', level: 1, text: trimmed.slice(2) };
            }
            if (trimmed.startsWith('## ')) {
              return { id: `${id}-b${i}`, type: 'heading', level: 2, text: trimmed.slice(3) };
            }
            return {
              id: `${id}-b${i}`,
              type: 'paragraph',
              dropCap: format === 'epub' && i === 0,
              text: trimmed,
            };
          }),
        },
      ];
    }

    onImport(base);
    reset();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#1C1B18]/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-xl bg-white border border-[#D8D3C8] shadow-2xl overflow-hidden animate-pop">
        <div className="px-5 py-3.5 border-b border-[#E6E2D8] flex items-center justify-between">
          <h2 className="font-serif text-[19px] font-medium text-[#1C1B18]">Open a file</h2>
          <button onClick={onClose} className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 flex gap-1 border-b border-[#EFECE4] bg-[#FAF9F6]">
          {(
            [
              { id: 'file', label: 'From disk' },
              { id: 'paste', label: 'Paste text / article' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'px-3 py-2 text-[12.5px] font-medium border-b-2 -mb-[1px] transition-colors',
                tab === t.id
                  ? 'border-[#23423A] text-[#1C1B18]'
                  : 'border-transparent text-[#7A7468] hover:text-[#1C1B18]'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
          {tab === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) handleFile(f);
              }}
              onClick={() => {
                if (isDesktop) {
                  void browseNative();
                } else {
                  fileInputRef.current?.click();
                }
              }}
              className={cn(
                'rounded-lg border-2 border-dashed p-6 text-center cursor-pointer transition-colors',
                dragging
                  ? 'border-[#23423A] bg-[#EEF3F0]'
                  : 'border-[#D8D3C8] bg-[#FAF9F6] hover:border-[#B8B2A6]',
                busy && 'opacity-70 pointer-events-none'
              )}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".epub,.pdf,.docx,.doc,.pptx,.ppt,.xlsx,.xls,.csv,.txt,.md"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
              />
              <FileUp className="w-6 h-6 text-[#23423A] mx-auto mb-2" />
              {fileName ? (
                <div>
                  <p className="text-[13px] font-medium text-[#1C1B18]">{fileName}</p>
                  <p className="text-[11.5px] text-[#7A7468] mt-0.5 font-mono">
                    {format.toUpperCase()} · {fileSize}
                    {isDesktop
                      ? busy
                        ? ' · reading file…'
                        : ' · read from disk'
                      : isBinaryStub
                        ? ' · metadata preview'
                        : ' · text loaded'}
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-[13px] font-medium text-[#1C1B18]">
                    {busy ? 'Reading file…' : 'Drop a file here, or click to browse'}
                  </p>
                  <p className="text-[11.5px] text-[#7A7468] mt-1">
                    EPUB, PDF, DOCX, PPTX, XLSX, CSV, TXT, or Markdown
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468] mb-1">
                Content (paragraphs separated by blank lines)
              </label>
              <textarea
                rows={6}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setIsBinaryStub(false);
                }}
                placeholder="Paste an essay, article, or Markdown document to read and annotate immediately…"
                className="w-full p-2.5 rounded-md border border-[#DED9CE] text-[13px] leading-relaxed focus:outline-none focus:border-[#23423A]/50 resize-y"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block sm:col-span-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Title
              </span>
              <input
                required={!isDesktop}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Document title (blank uses file metadata)"
                className="mt-1 w-full h-8 px-2.5 rounded-md border border-[#DED9CE] text-[13px] focus:outline-none focus:border-[#23423A]/50"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Author
              </span>
              <input
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="e.g., Ada Lovelace"
                className="mt-1 w-full h-8 px-2.5 rounded-md border border-[#DED9CE] text-[13px] focus:outline-none focus:border-[#23423A]/50"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Format
              </span>
              <select
                value={format}
                disabled={isDesktop && tab === 'file'}
                title={isDesktop && tab === 'file' ? 'Detected from the file extension' : undefined}
                onChange={(e) => setFormat(e.target.value as DocFormat)}
                className="mt-1 w-full h-8 px-2 rounded-md border border-[#DED9CE] text-[13px] bg-white disabled:bg-[#F3F0EA] disabled:text-[#7A7468]"
              >
                <option value="epub">EPUB (Reflowable)</option>
                <option value="pdf">PDF (Page layout)</option>
                <option value="docx">DOCX (Document)</option>
                <option value="pptx">PPTX (Slides)</option>
                <option value="xlsx">XLSX (Spreadsheet)</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Collection
              </span>
              <select
                value={collectionId}
                onChange={(e) => setCollectionId(e.target.value)}
                className="mt-1 w-full h-8 px-2 rounded-md border border-[#DED9CE] text-[13px] bg-white"
              >
                <option value="">None</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#7A7468]">
                Tags
              </span>
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="memory, to-cite"
                className="mt-1 w-full h-8 px-2.5 rounded-md border border-[#DED9CE] text-[13px] focus:outline-none focus:border-[#23423A]/50"
              />
            </label>
          </div>

          {error && (
            <div className="rounded-md border border-[#E8C9C2] bg-[#FBEFEC] px-3 py-2 text-[11.5px] leading-relaxed text-[#8C3A2C]">
              {error}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                reset();
                onClose();
              }}
              className="h-8 px-3 rounded-md text-[12.5px] text-[#5C584F] hover:bg-black/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-8 px-4 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-white text-[12.5px] font-medium disabled:opacity-50"
            >
              {busy ? 'Opening…' : 'Add to library'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* ---------------- EXPORT MODAL ---------------- */

export interface ExportPayload {
  title: string;
  filename: string;
  markdown: string;
  json: string;
}

export const ExportModal: React.FC<{
  payload: ExportPayload | null;
  onClose: () => void;
  onToast: (t: string) => void;
}> = ({ payload, onClose, onToast }) => {
  const [fmt, setFmt] = useState<'md' | 'json'>('md');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!payload) return null;
  const content = fmt === 'md' ? payload.markdown : payload.json;
  const ext = fmt === 'md' ? 'md' : 'json';

  const handleCopy = async () => {
    try {
      await copyText(content);
      setCopied(true);
      onToast(`Copied ${fmt.toUpperCase()} to clipboard`);
      setTimeout(() => setCopied(false), 1600);
    } catch (err) {
      onToast(`Could not copy: ${String(err)}`);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      if (isDesktop) {
        const path = await saveExport(`${payload.filename}.${ext}`, content, ext);
        if (path) onToast(`Saved ${ext.toUpperCase()} to ${path}`);
      } else {
        downloadTextFile(
          `${payload.filename}.${ext}`,
          content,
          fmt === 'md' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8'
        );
        onToast(`Downloaded ${payload.filename}.${ext}`);
      }
    } catch (err) {
      onToast(`Could not save export: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#1C1B18]/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl rounded-xl bg-white border border-[#D8D3C8] shadow-2xl overflow-hidden flex flex-col max-h-[80vh] animate-pop">
        <div className="px-5 py-3.5 border-b border-[#E6E2D8] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-[#1C1B18] truncate">{payload.title}</h2>
            <p className="text-[11.5px] text-[#7A7468] font-mono">
              {payload.filename}.{ext}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex p-0.5 rounded-md bg-[#EFECE5] border border-[#E2DDD2]">
              <button
                onClick={() => setFmt('md')}
                className={cn(
                  'px-2 py-0.5 rounded text-[11px] font-mono',
                  fmt === 'md' ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#6E695E]'
                )}
              >
                Markdown
              </button>
              <button
                onClick={() => setFmt('json')}
                className={cn(
                  'px-2 py-0.5 rounded text-[11px] font-mono',
                  fmt === 'json' ? 'bg-white text-[#1C1B18] shadow-xs' : 'text-[#6E695E]'
                )}
              >
                JSON
              </button>
            </div>
            <button onClick={onClose} className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18]">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <pre className="flex-1 overflow-auto p-5 bg-[#FAF9F6] text-[12px] leading-relaxed font-mono text-[#2B2924] whitespace-pre-wrap">
          {content}
        </pre>

        <div className="px-5 py-3 border-t border-[#E6E2D8] flex items-center justify-end gap-2 bg-white">
          <button
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12.5px] font-medium text-[#1C1B18]"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            onClick={handleSave}
            disabled={busy}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-md bg-[#23423A] hover:bg-[#1B342D] text-white text-[12.5px] font-medium disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            {busy ? 'Saving…' : isDesktop ? `Save .${ext}` : `Download .${ext}`}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- SEND TO NOTEBOOK MODAL ---------------- */

export const SendToNotebookModal: React.FC<{
  annotation: Annotation | null;
  notes: NotebookNote[];
  onClose: () => void;
  onAttach: (noteId: string, annotationId: string) => void;
  onCreateAndAttach: (title: string, annotationId: string) => void;
}> = ({ annotation, notes, onClose, onAttach, onCreateAndAttach }) => {
  const [newTitle, setNewTitle] = useState('');

  if (!annotation) return null;
  const meta = HIGHLIGHT_META[annotation.color];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#1C1B18]/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md rounded-xl bg-white border border-[#D8D3C8] shadow-2xl overflow-hidden animate-pop">
        <div className="px-4 py-3 border-b border-[#E6E2D8] flex items-center justify-between">
          <h3 className="text-[13.5px] font-semibold text-[#1C1B18] flex items-center gap-2">
            <NotebookPen className="w-4 h-4 text-[#23423A]" />
            Link excerpt to Notebook
          </h3>
          <button onClick={onClose} className="p-1 rounded text-[#7A7468] hover:text-[#1C1B18]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <blockquote
            className="pl-2.5 border-l-2 font-serif text-[12.5px] text-[#423F38] line-clamp-3 bg-[#FAF9F6] py-2 pr-2 rounded-r"
            style={{ borderColor: meta.border }}
          >
            {annotation.quote ? `“${annotation.quote}”` : annotation.note}
          </blockquote>

          <div className="space-y-1 max-h-52 overflow-y-auto">
            {notes.map((n) => {
              const already = n.linkedAnnotationIds.includes(annotation.id);
              return (
                <button
                  key={n.id}
                  disabled={already}
                  onClick={() => {
                    onAttach(n.id, annotation.id);
                    onClose();
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg border border-[#E6E2D8] hover:border-[#23423A]/50 hover:bg-[#FAF9F6] disabled:opacity-55 flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="text-[13px] font-medium text-[#1C1B18] truncate">{n.title}</span>
                  <span className="text-[11px] font-mono text-[#7A7468] shrink-0">
                    {already ? 'Linked' : `${n.linkedAnnotationIds.length} refs`}
                  </span>
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const t = newTitle.trim();
              if (!t) return;
              onCreateAndAttach(t, annotation.id);
              setNewTitle('');
              onClose();
            }}
            className="pt-2 border-t border-[#EFECE4] flex gap-1.5"
          >
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Or create a new synthesis note…"
              className="flex-1 h-8 px-2.5 rounded-md border border-[#DED9CE] text-[12.5px] focus:outline-none focus:border-[#23423A]/50"
            />
            <button
              type="submit"
              disabled={!newTitle.trim()}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-[#23423A] text-white text-[12px] font-medium disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" />
              Create
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

/* ---------------- TOASTS ---------------- */

export const ToastContainer: React.FC<{ toasts: ToastMessage[] }> = ({ toasts }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] flex flex-col items-center gap-2 pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="px-3.5 py-2 rounded-lg bg-[#1C1B18] text-[#FAF9F6] text-[12.5px] font-medium shadow-lg border border-white/10 animate-pop"
        >
          {t.text}
        </div>
      ))}
    </div>
  );
};
