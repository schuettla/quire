export type DocFormat = 'epub' | 'pdf' | 'docx' | 'pptx' | 'xlsx';

export type ReadingStatus = 'unread' | 'reading' | 'finished';

export type HighlightColor = 'ochre' | 'sage' | 'sky' | 'rose';

export type ReaderTheme = 'paper' | 'sepia' | 'night';

export type ReaderFont = 'newsreader' | 'source-serif' | 'inter';

export type ReaderWidth = 'narrow' | 'comfortable' | 'wide';

export type PdfViewMode = 'page' | 'text';

/** How a rendered PDF page is scaled: manual zoom, fit whole page, or fit width. */
export type PdfFitMode = 'custom' | 'fit-page' | 'fit-width';

export type LibraryLayout = 'grid' | 'list';

export type LibrarySort = 'recent' | 'title' | 'author' | 'progress' | 'annotations';

export type CitationStyle = 'apa' | 'mla' | 'chicago' | 'bibtex';

export type ActiveView = 'library' | 'reading' | 'annotations' | 'notebook' | 'reader' | 'settings';

export interface Footnote {
  id: string;
  marker: string;
  text: string;
}

export interface TableData {
  headers: string[];
  rows: string[][];
  caption?: string;
  /** Relative column widths (0..1, summing to 1) when the source defines them. */
  colWidths?: number[];
}

export type ContentBlock =
  | {
      id: string;
      type: 'heading';
      level: 1 | 2 | 3;
      text: string;
    }
  | {
      id: string;
      type: 'paragraph';
      text: string;
      dropCap?: boolean;
      footnoteRef?: string;
    }
  | {
      id: string;
      type: 'quote';
      text: string;
      attribution?: string;
    }
  | {
      id: string;
      type: 'callout';
      label: string;
      text: string;
      tone?: 'neutral' | 'accent' | 'warn';
    }
  | {
      id: string;
      type: 'list';
      ordered?: boolean;
      items: { id: string; text: string }[];
    }
  | {
      id: string;
      type: 'image';
      src: string;
      alt?: string;
    }
  | {
      id: string;
      type: 'table';
      data: TableData;
    }
  | {
      id: string;
      type: 'abstract';
      text: string;
      keywords: string[];
    };

export interface DocSection {
  id: string;
  label: string; // e.g., "Chapter 1", "Page 1", "Section 1"
  title: string;
  pageNumber: number;
  epigraph?: { text: string; author: string };
  twoColumn?: boolean; // for scholarly PDF pages
  runningHeader?: string;
  blocks: ContentBlock[];
  footnotes?: Footnote[];
  /** Physical page size in points (PDF only), used for fit-to-screen zoom. */
  pageWidth?: number;
  pageHeight?: number;
}

/** A styled paragraph of text inside a positioned PowerPoint text box. */
export interface SlideParagraph {
  id: string;
  text: string;
  /** Font size in points. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right' | 'justify';
  level?: number;
  bullet?: boolean;
  numbered?: boolean;
}

/**
 * One absolutely positioned object on a slide. `x`, `y`, `w`, `h` and
 * `rotation` are in EMU / 1/60000 degree units straight from the PPTX.
 */
export interface SlideShape {
  kind: 'text' | 'rect' | 'image' | 'table';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  fill?: string;
  valign?: 'top' | 'middle' | 'bottom';
  paragraphs?: SlideParagraph[];
  imageIndex?: number;
  table?: TableData;
}

export interface SlideData {
  id: string;
  number: number;
  kicker?: string;
  title: string;
  subtitle?: string;
  layout: 'title' | 'bullets' | 'table';
  bullets?: { id: string; lead: string; text: string }[];
  images?: { src: string; alt?: string }[];
  table?: TableData;
  accent?: string;
  speakerNotes: string;
  speakerNotesBlockId: string;
  /** Slide canvas size in EMU, present together with positioned `shapes`. */
  widthEmu?: number;
  heightEmu?: number;
  /** CSS background (colour or gradient) from the slide/layout/master. */
  background?: string;
  /** Real shape geometry; absent on slides rendered with the fallback template. */
  shapes?: SlideShape[];
}

export interface SheetCell {
  value: string;
  formula?: string;
  align?: 'left' | 'right' | 'center';
  bold?: boolean;
  muted?: boolean;
  highlight?: 'header' | 'total' | 'accent';
}

export interface SpreadsheetSheet {
  id: string;
  name: string;
  columns: string[]; // e.g., ['A','B','C','D','E']
  rows: SheetCell[][];
  note?: string;
}

export interface CoverStyle {
  variant: 'cloth' | 'swiss' | 'editorial' | 'architectural' | 'paper' | 'memo' | 'deck' | 'sheet';
  bg: string;
  fg: string;
  accent: string;
  imprint?: string;
  /** Data URL of a cover image extracted from the file (EPUB), when available. */
  image?: string;
  /** True when the backend stored an embedded cover; fetched lazily as a thumbnail. */
  hasImage?: boolean;
}

/** Parsed reading content fetched lazily when a document is opened. */
export interface DocumentContent {
  sections?: DocSection[];
  slides?: SlideData[];
  sheets?: SpreadsheetSheet[];
}

export interface LibraryDocument {
  id: string;
  title: string;
  subtitle?: string;
  authors: string[];
  year: number;
  publisher: string;
  format: DocFormat;
  fileSize: string;
  totalPages: number;
  currentIndex: number; // section/page/slide/sheet index
  progress: number; // 0..100
  status: ReadingStatus;
  starred: boolean;
  collectionId: string | null;
  tags: string[];
  lastOpened: string; // ISO date
  addedAt: string; // ISO date
  doi?: string;
  isbn?: string;
  journal?: string;
  summary: string;
  docNote: string; // persistent literature/scratchpad note
  cover: CoverStyle;
  isImportedStub?: boolean;
  // Content (one populated based on format)
  sections?: DocSection[];
  slides?: SlideData[];
  sheets?: SpreadsheetSheet[];
  /** Absolute path of the user's own file. Quire never copies or deletes it. */
  sourcePath?: string;
  /** Library folder this file was discovered in. */
  folderId?: string;
  /** True when the source file is gone from disk. */
  fileMissing?: boolean;
}

/** Server-side filter/sort/page request for large libraries. */
export interface LibraryQuery {
  mode?: 'library' | 'reading';
  collectionId?: string | null;
  folderId?: string | null;
  format?: DocFormat | 'all';
  tag?: string | null;
  starredOnly?: boolean;
  status?: ReadingStatus | 'all';
  search?: string;
  sort?: LibrarySort;
  limit?: number;
  offset?: number;
}

export interface LibraryPage {
  documents: LibraryDocument[];
  total: number;
}

/** A directory on disk that Quire indexes in place. */
export interface LibraryFolder {
  id: string;
  path: string;
  name: string;
  addedAt: string;
  lastScan: string;
  docCount: number;
  missingCount: number;
}

export interface ScanReport {
  folders: LibraryFolder[];
  added: number;
  updated: number;
  missing: number;
  unchanged: number;
  skipped: string[];
  documents: LibraryDocument[];
}

export interface ScanProgress {
  folder: string;
  done: number;
  total: number;
  file: string;
}

export interface DropResult {
  openDocumentId?: string;
  folders: LibraryFolder[];
  added: number;
  skipped: string[];
}

export interface LibraryChanged {
  added: number;
  updated: number;
  missing: number;
}

export interface Annotation {
  id: string;
  docId: string;
  sectionId: string; // section.id, slide.id, or sheet.id
  sectionIndex: number;
  blockId: string; // content block id, 'page-note', or cell ref like 'cell:C5'
  locationLabel: string; // e.g., "Ch. 1 · p. 12", "p. 2", "Slide 3", "Summary · C5"
  startOffset: number; // -1 for page/cell notes without substring
  endOffset: number;
  quote: string;
  note: string;
  color: HighlightColor;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Bookmark {
  id: string;
  docId: string;
  sectionIndex: number;
  label: string;
  createdAt: string;
}

export interface Collection {
  id: string;
  name: string;
  color: string;
}

export interface NotebookNote {
  id: string;
  title: string;
  body: string;
  tags: string[];
  linkedAnnotationIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReaderSettings {
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number; // px, 14..23
  lineHeight: number; // 1.45..1.95
  width: ReaderWidth;
  pdfZoom: number; // 75..140
  /** Sticky zoom mode for rendered PDF pages; 'custom' uses `pdfZoom`. */
  pdfFitMode?: PdfFitMode;
  docxCleanMode: boolean;
  showSpeakerNotes: boolean;
  /** Align body text to both margins in reflowable views. */
  justifyText: boolean;
  /** Decorative drop cap on the first paragraph of a chapter. */
  dropCaps: boolean;
  /** ← / → move between chapters, pages and slides in the reader. */
  keyboardPageTurn: boolean;
  /** Default PDF presentation when a PDF is opened. */
  pdfView: PdfViewMode;
  /** Default layout of the library grid/list toggle. */
  libraryLayout: LibraryLayout;
  /** Default ordering of documents in the library. */
  librarySort: LibrarySort;
  /** Show the "Continue Reading" spotlight on the unfiltered library. */
  continueReading: boolean;
  /** Ask before removing a document from the library. */
  confirmRemoveDocument: boolean;
  /** Citation style used for "Copy citation" in the library and inspector. */
  citationStyle: CitationStyle;
}

export interface NavigationTarget {
  docId: string;
  sectionIndex: number;
  annotationId?: string;
  blockId?: string;
  searchQuery?: string;
  /** Highlight every word of `searchQuery` anywhere in the text (FTS hits). */
  searchAllWords?: boolean;
  nonce: number;
}

export type SearchScope = 'all' | 'documents' | 'fulltext' | 'annotations' | 'notes';

export interface SearchHit {
  id: string;
  kind: 'document' | 'fulltext' | 'annotation' | 'note';
  title: string;
  subtitle: string;
  snippet?: string;
  matchQuery?: string;
  format?: DocFormat;
  color?: HighlightColor;
  docId?: string;
  sectionIndex?: number;
  blockId?: string;
  annotationId?: string;
  noteId?: string;
  locationLabel?: string;
  /** Full-text hits from FTS match words anywhere in the block, not as a phrase. */
  searchAllWords?: boolean;
}

export interface InDocMatch {
  id: string;
  sectionIndex: number;
  blockId: string;
  start: number;
  end: number;
  locationLabel: string;
}

/** A full-text hit from the SQLite FTS5 index. */
export interface FtsHit {
  docId: string;
  sectionIndex: number;
  blockId: string;
  location: string;
  text: string;
}

export interface ToastMessage {
  id: string;
  text: string;
  tone?: 'default' | 'success';
}
