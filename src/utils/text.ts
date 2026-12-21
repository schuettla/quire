import type {
  Annotation,
  CitationStyle,
  DocFormat,
  HighlightColor,
  InDocMatch,
  LibraryDocument,
  NotebookNote,
  SearchHit,
  SearchScope,
} from '../types';

export const HIGHLIGHT_META: Record<
  HighlightColor,
  { label: string; meaning: string; swatch: string; border: string; softBg: string; text: string }
> = {
  ochre: {
    label: 'Ochre',
    meaning: 'Key idea',
    swatch: '#E5BE4B',
    border: '#C4931E',
    softBg: '#FBF3D7',
    text: '#7A5908',
  },
  sage: {
    label: 'Sage',
    meaning: 'Evidence',
    swatch: '#6FB082',
    border: '#3D7A56',
    softBg: '#E6F2E9',
    text: '#245236',
  },
  sky: {
    label: 'Sky',
    meaning: 'Concept',
    swatch: '#6B9FD1',
    border: '#356496',
    softBg: '#E6EFF8',
    text: '#21446A',
  },
  rose: {
    label: 'Rose',
    meaning: 'Question',
    swatch: '#DB826E',
    border: '#B5523B',
    softBg: '#F9E8E4',
    text: '#7C3221',
  },
};

export const HIGHLIGHT_COLORS: HighlightColor[] = ['ochre', 'sage', 'sky', 'rose'];

export const FORMAT_META: Record<
  DocFormat,
  { label: string; group: string; bg: string; text: string; border: string; dot: string }
> = {
  epub: {
    label: 'EPUB',
    group: 'Ebook',
    bg: 'bg-[#E6EEEA]',
    text: 'text-[#23423A]',
    border: 'border-[#C8D9D1]',
    dot: '#23423A',
  },
  pdf: {
    label: 'PDF',
    group: 'Document',
    bg: 'bg-[#F5E7E4]',
    text: 'text-[#8E3528]',
    border: 'border-[#E6C9C3]',
    dot: '#9E3D2E',
  },
  docx: {
    label: 'DOCX',
    group: 'Office',
    bg: 'bg-[#E5ECF5]',
    text: 'text-[#284B7A]',
    border: 'border-[#C8D6E8]',
    dot: '#2E5B94',
  },
  pptx: {
    label: 'PPTX',
    group: 'Office',
    bg: 'bg-[#F6ECE1]',
    text: 'text-[#924D1D]',
    border: 'border-[#E8D2BC]',
    dot: '#B05D24',
  },
  xlsx: {
    label: 'XLSX',
    group: 'Office',
    bg: 'bg-[#E4F0E8]',
    text: 'text-[#235C3A]',
    border: 'border-[#C4DEC9]',
    dot: '#2B6E46',
  },
};

export function makeId(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
}

export function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getSectionCount(doc: LibraryDocument): number {
  if (doc.sections) return doc.sections.length;
  if (doc.slides) return doc.slides.length;
  if (doc.sheets) return doc.sheets.length;
  return 1;
}

export function getLocationLabel(doc: LibraryDocument, sectionIndex: number): string {
  if (doc.sections && doc.sections[sectionIndex]) {
    const s = doc.sections[sectionIndex];
    if (doc.format === 'epub') return `${s.label} · p. ${s.pageNumber}`;
    if (doc.format === 'pdf') return `p. ${s.pageNumber}`;
    return `${s.label} · p. ${s.pageNumber}`;
  }
  if (doc.slides && doc.slides[sectionIndex]) {
    return `Slide ${doc.slides[sectionIndex].number}`;
  }
  if (doc.sheets && doc.sheets[sectionIndex]) {
    return `Sheet: ${doc.sheets[sectionIndex].name}`;
  }
  // Metadata-only library documents have no parsed sections loaded; derive a
  // sensible label from the stored position.
  if (doc.format === 'pdf') return `p. ${sectionIndex + 1}`;
  if (doc.format === 'pptx') return `Slide ${sectionIndex + 1}`;
  if (doc.format === 'xlsx') return `Sheet ${sectionIndex + 1}`;
  return `Section ${sectionIndex + 1}`;
}

export function getSectionId(doc: LibraryDocument, sectionIndex: number): string {
  if (doc.sections && doc.sections[sectionIndex]) return doc.sections[sectionIndex].id;
  if (doc.slides && doc.slides[sectionIndex]) return doc.slides[sectionIndex].id;
  if (doc.sheets && doc.sheets[sectionIndex]) return doc.sheets[sectionIndex].id;
  return 'sec-0';
}

/** Compute exact [start, end] character offsets inside a data-block-id element. */
export function getSelectionOffsets(
  container: HTMLElement,
  range: Range
): { start: number; end: number; text: string } | null {
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let charCount = 0;
  let start = -1;
  let end = -1;
  let node: Node | null = walker.nextNode();

  while (node) {
    const len = node.textContent?.length ?? 0;
    if (node === range.startContainer) {
      start = charCount + range.startOffset;
    }
    if (node === range.endContainer) {
      end = charCount + range.endOffset;
      break;
    }
    charCount += len;
    node = walker.nextNode();
  }

  if (start === -1 || end === -1 || end <= start) return null;
  const fullText = container.textContent ?? '';
  const raw = fullText.slice(start, end);
  // Trim leading/trailing whitespace while keeping accurate offsets
  const leading = raw.length - raw.trimStart().length;
  const trailing = raw.length - raw.trimEnd().length;
  const adjStart = start + leading;
  const adjEnd = end - trailing;
  if (adjEnd <= adjStart) return null;
  return { start: adjStart, end: adjEnd, text: fullText.slice(adjStart, adjEnd) };
}

export interface TextSegment {
  text: string;
  start: number;
  end: number;
  annotation?: Annotation;
  searchMatchId?: string;
  isActiveSearch?: boolean;
}

/** Split plain text into non-overlapping segments carrying highlight & search-match metadata. */
export function computeTextSegments(
  text: string,
  annotations: Annotation[],
  searchMatches: InDocMatch[],
  activeMatchId?: string
): TextSegment[] {
  if (!text) return [];
  const validAnns = annotations.filter(
    (a) => a.startOffset >= 0 && a.endOffset > a.startOffset && a.startOffset < text.length
  );
  if (validAnns.length === 0 && searchMatches.length === 0) {
    return [{ text, start: 0, end: text.length }];
  }

  const points = new Set<number>([0, text.length]);
  for (const a of validAnns) {
    points.add(Math.max(0, a.startOffset));
    points.add(Math.min(text.length, a.endOffset));
  }
  for (const m of searchMatches) {
    points.add(Math.max(0, m.start));
    points.add(Math.min(text.length, m.end));
  }
  const sorted = Array.from(points).sort((a, b) => a - b);
  const segments: TextSegment[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const s = sorted[i];
    const e = sorted[i + 1];
    if (e <= s) continue;
    // Prefer latest/noted annotation if overlapping
    const coveringAnns = validAnns.filter((a) => a.startOffset <= s && a.endOffset >= e);
    const annotation =
      coveringAnns.length > 0 ? coveringAnns[coveringAnns.length - 1] : undefined;
    const match = searchMatches.find((m) => m.start <= s && m.end >= e);
    segments.push({
      text: text.slice(s, e),
      start: s,
      end: e,
      annotation,
      searchMatchId: match?.id,
      isActiveSearch: Boolean(match && match.id === activeMatchId),
    });
  }
  return segments;
}

export interface TextEntry {
  sectionIndex: number;
  blockId: string;
  locationLabel: string;
  text: string;
}

export function extractDocTextEntries(doc: LibraryDocument): TextEntry[] {
  const entries: TextEntry[] = [];
  if (doc.sections) {
    doc.sections.forEach((sec, idx) => {
      const loc = getLocationLabel(doc, idx);
      for (const b of sec.blocks) {
        if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'quote' || b.type === 'callout' || b.type === 'abstract') {
          entries.push({ sectionIndex: idx, blockId: b.id, locationLabel: loc, text: b.text });
        } else if (b.type === 'list') {
          for (const item of b.items) {
            entries.push({ sectionIndex: idx, blockId: item.id, locationLabel: loc, text: item.text });
          }
        } else if (b.type === 'table') {
          const flat = [b.data.headers.join(' · '), ...b.data.rows.map((r) => r.join(' · '))].join(' | ');
          entries.push({ sectionIndex: idx, blockId: b.id, locationLabel: loc, text: flat });
        }
      }
    });
  }
  if (doc.slides) {
    doc.slides.forEach((slide, idx) => {
      const loc = `Slide ${slide.number}`;
      if (slide.shapes && slide.shapes.length > 0) {
        // Geometry slides render every text box as its own searchable block.
        for (const shape of slide.shapes) {
          for (const para of shape.paragraphs ?? []) {
            if (para.text) {
              entries.push({
                sectionIndex: idx,
                blockId: para.id,
                locationLabel: loc,
                text: para.text,
              });
            }
          }
        }
      } else {
        entries.push({
          sectionIndex: idx,
          blockId: `${slide.id}-title`,
          locationLabel: loc,
          text: slide.title,
        });
        if (slide.subtitle) {
          entries.push({
            sectionIndex: idx,
            blockId: `${slide.id}-subtitle`,
            locationLabel: loc,
            text: slide.subtitle,
          });
        }
        if (slide.bullets) {
          for (const bl of slide.bullets) {
            const text = bl.lead ? `${bl.lead}: ${bl.text}` : bl.text;
            entries.push({ sectionIndex: idx, blockId: bl.id, locationLabel: loc, text });
          }
        }
      }
      if (slide.table) {
        const flat = [slide.table.headers.join(' · '), ...slide.table.rows.map((r) => r.join(' · '))].join(' | ');
        entries.push({ sectionIndex: idx, blockId: `${slide.id}-table`, locationLabel: loc, text: flat });
      }
      if (slide.speakerNotes) {
        entries.push({
          sectionIndex: idx,
          blockId: slide.speakerNotesBlockId,
          locationLabel: `${loc} · Notes`,
          text: slide.speakerNotes,
        });
      }
    });
  }
  if (doc.sheets) {
    doc.sheets.forEach((sheet, idx) => {
      sheet.rows.forEach((row, rIdx) => {
        row.forEach((cell, cIdx) => {
          if (cell.value) {
            const ref = `${sheet.columns[cIdx] ?? cIdx + 1}${rIdx + 1}`;
            entries.push({
              sectionIndex: idx,
              blockId: `cell:${sheet.id}:${ref}`,
              locationLabel: `${sheet.name} · ${ref}`,
              text: cell.formula ? `${cell.value} (${cell.formula})` : cell.value,
            });
          }
        });
      });
    });
  }
  return entries;
}

export function findInDocMatches(
  doc: LibraryDocument,
  rawQuery: string,
  allWords = false
): InDocMatch[] {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 2) return [];
  const entries = extractDocTextEntries(doc);
  const matches: InDocMatch[] = [];
  let counter = 0;

  if (allWords) {
    // Full-text (FTS) hits match every word anywhere in a block, so highlight
    // each word separately rather than requiring the exact phrase.
    const tokens = Array.from(
      new Set(q.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0))
    );
    if (tokens.length === 0) return [];
    for (const entry of entries) {
      const lower = entry.text.toLowerCase();
      const spans: { start: number; end: number }[] = [];
      for (const token of tokens) {
        let pos = 0;
        while (pos < lower.length) {
          const idx = lower.indexOf(token, pos);
          if (idx === -1) break;
          spans.push({ start: idx, end: idx + token.length });
          pos = idx + token.length;
        }
      }
      spans.sort((a, b) => a.start - b.start || a.end - b.end);
      let lastEnd = -1;
      for (const span of spans) {
        if (span.start < lastEnd) continue;
        matches.push({
          id: `m_${counter++}`,
          sectionIndex: entry.sectionIndex,
          blockId: entry.blockId,
          start: span.start,
          end: span.end,
          locationLabel: entry.locationLabel,
        });
        lastEnd = span.end;
        if (matches.length >= 120) return matches;
      }
    }
    return matches;
  }

  for (const entry of entries) {
    const lower = entry.text.toLowerCase();
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(q, pos);
      if (idx === -1) break;
      matches.push({
        id: `m_${counter++}`,
        sectionIndex: entry.sectionIndex,
        blockId: entry.blockId,
        start: idx,
        end: idx + q.length,
        locationLabel: entry.locationLabel,
      });
      pos = idx + q.length;
      if (matches.length >= 120) return matches;
    }
  }
  return matches;
}

export function buildSnippet(text: string, query: string, radius = 72): string {
  const lower = text.toLowerCase();
  const raw = query.trim().toLowerCase();
  // Quoted text in a query is an exact phrase; strip the quote marks so it can
  // be located directly (unquoted multi-word queries fall back to any word).
  const q = raw.replace(/"/g, '').replace(/\s+/g, ' ').trim();
  let matchLen = q.length;
  let idx = q ? lower.indexOf(q) : -1;
  if (idx === -1 && q) {
    // Multi-word queries match words in any order; centre the snippet on the
    // earliest word that actually appears.
    let best = -1;
    let bestLen = q.length;
    for (const token of q.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
      const at = lower.indexOf(token);
      if (at !== -1 && (best === -1 || at < best)) {
        best = at;
        bestLen = token.length;
      }
    }
    if (best !== -1) {
      idx = best;
      matchLen = bestLen;
    }
  }
  if (idx === -1) {
    return text.length > radius * 2 ? `${text.slice(0, radius * 2).trim()}…` : text;
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + matchLen + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

/**
 * Case-insensitive query matcher shared by library metadata, highlights and
 * notes: quoted text must appear as an exact phrase, unquoted words may appear
 * anywhere in any order, and every term must be present.
 */
export function matchesSearchQuery(haystack: string, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return false;
  const terms: string[] = [];
  let word = '';
  let quoted = '';
  let inQuotes = false;
  const flushWord = () => {
    const token = word.trim();
    if (token) terms.push(token);
    word = '';
  };
  const normalizePhrase = (raw: string) =>
    raw
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .join(' ');
  for (const ch of query) {
    if (ch === '"') {
      if (inQuotes) {
        const phrase = normalizePhrase(quoted);
        if (phrase) terms.push(phrase);
        quoted = '';
        inQuotes = false;
      } else {
        flushWord();
        inQuotes = true;
      }
    } else if (inQuotes) {
      quoted += ch;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      word += ch;
    } else {
      flushWord();
    }
  }
  if (inQuotes) {
    const phrase = normalizePhrase(quoted);
    if (phrase) terms.push(phrase);
  }
  flushWord();
  if (terms.length === 0) return false;
  const hay = haystack.toLowerCase();
  return terms.every((term) => hay.includes(term));
}

export function runGlobalSearch(
  rawQuery: string,
  scope: SearchScope,
  docs: LibraryDocument[],
  annotations: Annotation[],
  notes: NotebookNote[],
  opts?: { fulltextHits?: SearchHit[]; skipFulltextFallback?: boolean }
): SearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  const docMap = new Map(docs.map((d) => [d.id, d]));

  if (!q) {
    // Return recent documents and recent annotations as quick-jump items
    const recentDocs: SearchHit[] = [...docs]
      .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
      .slice(0, 5)
      .map((d) => ({
        id: `doc_${d.id}`,
        kind: 'document',
        title: d.title,
        subtitle: `${d.authors.join(', ')} · ${d.year}`,
        format: d.format,
        docId: d.id,
        sectionIndex: d.currentIndex,
        locationLabel: `${d.progress}% read`,
      }));
    const recentNotes: SearchHit[] = [...notes]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 3)
      .map((n) => ({
        id: `note_${n.id}`,
        kind: 'note',
        title: n.title,
        subtitle: `${n.linkedAnnotationIds.length} linked excerpts · ${formatRelativeDate(n.updatedAt)}`,
        noteId: n.id,
      }));
    if (scope === 'documents') return recentDocs;
    if (scope === 'notes') return recentNotes;
    if (scope === 'annotations') {
      return annotations.slice(0, 6).map((a) => {
        const d = docMap.get(a.docId);
        return {
          id: `ann_${a.id}`,
          kind: 'annotation',
          title: a.quote || a.note,
          subtitle: `${d?.title ?? 'Unknown'} · ${a.locationLabel}`,
          snippet: a.note || undefined,
          color: a.color,
          format: d?.format,
          docId: a.docId,
          sectionIndex: a.sectionIndex,
          annotationId: a.id,
          locationLabel: a.locationLabel,
        };
      });
    }
    return [...recentDocs, ...recentNotes];
  }

  const hits: SearchHit[] = [];

  if (scope === 'all' || scope === 'documents') {
    for (const d of docs) {
      const hay = [
        d.title,
        d.subtitle ?? '',
        d.authors.join(' '),
        d.publisher,
        d.format,
        d.tags.join(' '),
        d.summary,
        d.docNote,
      ].join(' ');
      if (matchesSearchQuery(hay, rawQuery)) {
        const summaryHit = matchesSearchQuery(d.summary, rawQuery);
        const noteHit = matchesSearchQuery(d.docNote, rawQuery);
        hits.push({
          id: `doc_${d.id}`,
          kind: 'document',
          title: d.title,
          subtitle: `${d.authors.join(', ') || 'Unknown author'} · ${d.year} · ${d.publisher}`,
          snippet: summaryHit
            ? buildSnippet(d.summary, q)
            : noteHit
              ? buildSnippet(d.docNote, q)
              : undefined,
          matchQuery: rawQuery.trim(),
          format: d.format,
          docId: d.id,
          sectionIndex: d.currentIndex,
          locationLabel: `${d.progress}%`,
        });
      }
    }
  }

  if (scope === 'all' || scope === 'annotations') {
    for (const a of annotations) {
      const hay = `${a.quote} ${a.note} ${a.tags.join(' ')}`;
      if (matchesSearchQuery(hay, rawQuery)) {
        const d = docMap.get(a.docId);
        hits.push({
          id: `ann_${a.id}`,
          kind: 'annotation',
          title: a.quote ? buildSnippet(a.quote, q, 60) : 'Margin note',
          subtitle: `${d?.title ?? 'Document'} · ${a.locationLabel}`,
          snippet: a.note ? buildSnippet(a.note, q, 68) : undefined,
          matchQuery: rawQuery.trim(),
          color: a.color,
          format: d?.format,
          docId: a.docId,
          sectionIndex: a.sectionIndex,
          annotationId: a.id,
          locationLabel: a.locationLabel,
        });
      }
    }
  }

  if (scope === 'all' || scope === 'notes') {
    for (const n of notes) {
      const hay = `${n.title} ${n.body} ${n.tags.join(' ')}`;
      if (matchesSearchQuery(hay, rawQuery)) {
        hits.push({
          id: `note_${n.id}`,
          kind: 'note',
          title: n.title,
          subtitle: `Notebook · ${n.linkedAnnotationIds.length} citations`,
          snippet: buildSnippet(n.body, q, 70),
          matchQuery: rawQuery.trim(),
          noteId: n.id,
        });
      }
    }
  }

  if (scope === 'all' || scope === 'fulltext') {
    if (opts?.fulltextHits) {
      // Full-text results come from SQLite's FTS5 index in the desktop shell.
      hits.push(...opts.fulltextHits);
    } else if (!opts?.skipFulltextFallback) {
      // Browser fallback (and desktop retry when the FTS call fails): scan
      // document content that is already loaded in memory.
      const limitPerDoc = scope === 'fulltext' ? 8 : 4;
      for (const d of docs) {
        let found = 0;
        const entries = extractDocTextEntries(d);
        for (const entry of entries) {
          if (matchesSearchQuery(entry.text, rawQuery)) {
            hits.push({
              id: `ft_${d.id}_${entry.blockId}_${found}`,
              kind: 'fulltext',
              title: d.title,
              subtitle: `${d.authors[0] ?? ''} · ${entry.locationLabel}`,
              snippet: buildSnippet(entry.text, q, 74),
              matchQuery: rawQuery.trim(),
              format: d.format,
              docId: d.id,
              sectionIndex: entry.sectionIndex,
              blockId: entry.blockId,
              locationLabel: entry.locationLabel,
            });
            found++;
            if (found >= limitPerDoc) break;
          }
        }
      }
    }
  }

  return hits.slice(0, 80);
}

export type { CitationStyle } from '../types';

export function formatCitation(doc: LibraryDocument, style: CitationStyle): string {
  const authors = doc.authors.length > 0 ? doc.authors : ['Unknown Author'];
  const firstLast = authors[0].split(' ').slice(-1)[0];
  const key = `${firstLast.toLowerCase().replace(/[^a-z]/g, '')}${doc.year}`;
  const fullTitle = doc.subtitle ? `${doc.title}: ${doc.subtitle}` : doc.title;

  const formatAuthorAPA = (name: string) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0];
    const last = parts[parts.length - 1];
    const initials = parts
      .slice(0, -1)
      .map((p) => (p.endsWith('.') ? p : `${p[0]}.`))
      .join(' ');
    return `${last}, ${initials}`;
  };

  if (style === 'apa') {
    const authorStr =
      authors.length === 1
        ? formatAuthorAPA(authors[0])
        : `${authors.slice(0, -1).map(formatAuthorAPA).join(', ')}, & ${formatAuthorAPA(authors[authors.length - 1])}`;
    if (doc.journal) {
      return `${authorStr} (${doc.year}). ${fullTitle}. ${doc.journal}.${doc.doi ? ` https://doi.org/${doc.doi}` : ''}`;
    }
    return `${authorStr} (${doc.year}). ${fullTitle}. ${doc.publisher}.`;
  }

  if (style === 'mla') {
    const authorStr = authors.length > 2 ? `${authors[0]}, et al.` : authors.join(', and ');
    if (doc.journal) {
      return `${authorStr}. "${fullTitle}." ${doc.journal}, ${doc.year}.`;
    }
    return `${authorStr}. ${fullTitle}. ${doc.publisher}, ${doc.year}.`;
  }

  if (style === 'chicago') {
    const authorStr = authors.join(', ');
    if (doc.journal) {
      return `${authorStr}. ${doc.year}. "${fullTitle}." ${doc.journal}.${doc.doi ? ` doi:${doc.doi}.` : ''}`;
    }
    return `${authorStr}. ${fullTitle}. ${doc.publisher}, ${doc.year}.`;
  }

  // BibTeX
  const entryType = doc.journal ? 'article' : doc.format === 'epub' ? 'book' : 'misc';
  const lines = [
    `@${entryType}{${key},`,
    `  title = {${fullTitle}},`,
    `  author = {${authors.join(' and ')}},`,
    `  year = {${doc.year}},`,
    doc.journal ? `  journal = {${doc.journal}},` : `  publisher = {${doc.publisher}},`,
    doc.doi ? `  doi = {${doc.doi}},` : null,
    doc.isbn ? `  isbn = {${doc.isbn}},` : null,
    `}`,
  ].filter(Boolean);
  return lines.join('\n');
}

export function exportDocAnnotationsMarkdown(
  doc: LibraryDocument,
  annotations: Annotation[]
): string {
  const sorted = [...annotations].sort(
    (a, b) => a.sectionIndex - b.sectionIndex || a.startOffset - b.startOffset
  );
  const lines: string[] = [
    `# ${doc.title}`,
    doc.subtitle ? `*${doc.subtitle}*` : '',
    '',
    `- **Author(s):** ${doc.authors.join(', ')}`,
    `- **Year:** ${doc.year}`,
    `- **Source:** ${doc.journal || doc.publisher}`,
    `- **Format:** ${doc.format.toUpperCase()}`,
    doc.tags.length ? `- **Tags:** ${doc.tags.map((t) => `#${t}`).join(' ')}` : '',
    '',
  ].filter((l) => l !== undefined);

  if (doc.docNote.trim()) {
    lines.push('## Literature Note', '', doc.docNote.trim(), '');
  }

  lines.push(`## Highlights & Annotations (${sorted.length})`, '');
  for (const a of sorted) {
    const meta = HIGHLIGHT_META[a.color];
    lines.push(`### ${a.locationLabel} · ${meta.meaning}`);
    if (a.quote) {
      lines.push(`> ${a.quote.replace(/\n/g, '\n> ')}`);
    }
    if (a.note) {
      lines.push('', `**Note:** ${a.note}`);
    }
    if (a.tags.length) {
      lines.push('', a.tags.map((t) => `#${t}`).join(' '));
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function exportAllAnnotationsMarkdown(
  docs: LibraryDocument[],
  annotations: Annotation[]
): string {
  const header = [
    '# Quire — Annotations Export',
    `Exported ${formatShortDate(new Date().toISOString())} · ${annotations.length} annotations across ${new Set(annotations.map((a) => a.docId)).size} sources`,
    '',
    '---',
    '',
  ].join('\n');

  const byDoc = new Map<string, Annotation[]>();
  for (const a of annotations) {
    const arr = byDoc.get(a.docId) ?? [];
    arr.push(a);
    byDoc.set(a.docId, arr);
  }

  const sections: string[] = [];
  for (const doc of docs) {
    const list = byDoc.get(doc.id);
    if (list && list.length > 0) {
      sections.push(exportDocAnnotationsMarkdown(doc, list));
    }
  }
  return header + sections.join('\n---\n\n');
}

export function exportNotebookNoteMarkdown(
  note: NotebookNote,
  annotations: Annotation[],
  docs: LibraryDocument[]
): string {
  const docMap = new Map(docs.map((d) => [d.id, d]));
  const linked = note.linkedAnnotationIds
    .map((id) => annotations.find((a) => a.id === id))
    .filter((a): a is Annotation => Boolean(a));

  const lines = [
    `# ${note.title}`,
    note.tags.length ? note.tags.map((t) => `#${t}`).join(' ') : '',
    '',
    note.body.trim(),
    '',
  ];

  if (linked.length > 0) {
    lines.push('## Referenced Excerpts', '');
    for (const a of linked) {
      const d = docMap.get(a.docId);
      if (a.quote) lines.push(`> ${a.quote}`);
      lines.push(`— *${d?.title ?? 'Source'}* (${d?.authors[0] ?? ''}, ${a.locationLabel})`);
      if (a.note) lines.push(`  - Note: ${a.note}`);
      lines.push('');
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'export';
}
