import type {
  Annotation,
  Bookmark,
  Collection,
  DropResult,
  DocumentContent,
  FtsHit,
  LibraryChanged,
  LibraryDocument,
  LibraryFolder,
  LibraryPage,
  LibraryQuery,
  NotebookNote,
  ReaderSettings,
  ScanProgress,
  ScanReport,
} from './types';

export interface PersistedState {
  documents: LibraryDocument[];
  annotations: Annotation[];
  bookmarks: Bookmark[];
  collections: Collection[];
  notes: NotebookNote[];
  settings: ReaderSettings;
}

export interface WorkspaceSnapshot extends PersistedState {
  folders: LibraryFolder[];
}

export interface ImportFileRequest {
  path: string;
  title?: string;
  author?: string;
  format?: string;
  collectionId?: string;
  tags: string[];
}

export interface ImportTextRequest {
  title?: string;
  author?: string;
  format?: string;
  text: string;
  collectionId?: string;
  tags: string[];
}

export interface FileProbe {
  path: string;
  fileName: string;
  fileSize: string;
  format: string;
  title: string;
  author: string;
}

/** True when the app runs inside the Tauri desktop shell. */
export const isDesktop =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

export async function loadWorkspace(): Promise<WorkspaceSnapshot> {
  return call<WorkspaceSnapshot>('load_workspace');
}

export async function initializeWorkspace(
  workspace: PersistedState
): Promise<WorkspaceSnapshot> {
  return call<WorkspaceSnapshot>('initialize_workspace', { workspace });
}

export async function saveWorkspace(workspace: PersistedState): Promise<void> {
  await call<void>('save_workspace', { workspace });
}

/** Adaptive per-document metadata patch (progress, star, tags, status…). */
export async function updateDocumentMeta(
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  await call<void>('update_document_meta', { id, patch });
}

/** Parsed content for one document, loaded when the reader opens it. */
export async function getDocumentContent(id: string): Promise<DocumentContent> {
  return call<DocumentContent>('get_document_content', { id });
}

/** Downscaled cover thumbnail data URL for library cards. */
export async function getCoverImage(id: string): Promise<string | null> {
  return call<string | null>('get_cover_image', { id });
}

/** Resolve an extracted inline image (`asset:<name>`) for a document. */
export async function getDocumentAsset(id: string, name: string): Promise<string> {
  return call<string>('get_document_asset', { id, name });
}

/** Filtered, sorted and paginated library query evaluated in SQLite. */
export async function queryLibrary(query: LibraryQuery): Promise<LibraryPage> {
  return call<LibraryPage>('query_library', { query });
}

export async function saveAnnotations(annotations: Annotation[]): Promise<void> {
  await call<void>('save_annotations', { annotations });
}

export async function saveBookmarks(bookmarks: Bookmark[]): Promise<void> {
  await call<void>('save_bookmarks', { bookmarks });
}

export async function saveCollections(collections: Collection[]): Promise<void> {
  await call<void>('save_collections', { collections });
}

export async function saveNotes(notes: NotebookNote[]): Promise<void> {
  await call<void>('save_notes', { notes });
}

export async function saveReaderSettings(settings: ReaderSettings): Promise<void> {
  await call<void>('save_settings', { settings });
}

export async function deleteDocumentDoc(id: string): Promise<void> {
  await call<void>('delete_document', { id });
}

export async function probeImportFile(path: string): Promise<FileProbe> {
  return call<FileProbe>('probe_file', { path });
}

export async function importDocument(
  request: ImportFileRequest
): Promise<LibraryDocument> {
  return call<LibraryDocument>('import_document', { request });
}

export async function importText(
  request: ImportTextRequest
): Promise<LibraryDocument> {
  return call<LibraryDocument>('import_text', { request });
}

/** Full-text search across indexed documents (SQLite FTS5). */
export async function searchDocuments(query: string, limit = 60): Promise<FtsHit[]> {
  return call<FtsHit[]>('search_documents', { query, limit });
}

/** Render one PDF page to a PNG data URL for the Page view. */
export async function renderPdfPage(
  path: string,
  pageIndex: number,
  width = 1400,
  priority = true
): Promise<string> {
  return call<string>('render_pdf_page', { path, pageIndex, width, priority });
}

export async function addLibraryFolder(
  path: string,
  recursive = true
): Promise<ScanReport> {
  return call<ScanReport>('add_library_folder', { path, recursive });
}

/** Re-index every watched folder, or a single one when `folderId` is given. */
export async function rescanLibrary(folderId?: string): Promise<ScanReport> {
  return call<ScanReport>('rescan_library', { folderId: folderId ?? null });
}

export async function removeLibraryFolder(id: string): Promise<void> {
  await call<void>('remove_library_folder', { id });
}

/** Show a file in the OS file manager. */
export async function revealInExplorer(path: string): Promise<void> {
  if (!isDesktop) return;
  await call<void>('reveal_in_explorer', { path });
}

/** Handle files or folders dropped onto the window. */
export async function openPaths(paths: string[]): Promise<DropResult> {
  return call<DropResult>('open_paths', { paths });
}

/** Open the native folder picker. Returns null if cancelled or unavailable. */
export async function pickFolder(title = 'Add a reading folder'): Promise<string | null> {
  if (!isDesktop) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({ multiple: false, directory: true, title });
  if (typeof selected === 'string') return selected;
  if (Array.isArray(selected)) return selected[0] ?? null;
  return null;
}

/** Progress events emitted while a folder is being indexed. */
export async function listenForScanProgress(
  handler: (progress: ScanProgress) => void
): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<ScanProgress>('library-scan', (event) => handler(event.payload));
}

/** Fired by the background file watcher when tracked files change on disk. */
export async function listenForLibraryChanged(
  handler: (change: LibraryChanged) => void
): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<LibraryChanged>('library-changed', (event) => handler(event.payload));
}

/** Files/folders passed on the command line for this launch. */
export async function takeLaunchPaths(): Promise<string[]> {
  if (!isDesktop) return [];
  return call<string[]>('take_launch_paths');
}

/** Fired when a second launch passes files/folders to the running instance. */
export async function listenForCliPaths(
  handler: (paths: string[]) => void
): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string[]>('cli-open-paths', (event) => handler(event.payload));
}

const IMPORT_FILTERS = [
  {
    name: 'Reading formats',
    extensions: [
      'epub',
      'pdf',
      'docx',
      'pptx',
      'xlsx',
      'xls',
      'ods',
      'xlsb',
      'csv',
      'txt',
      'md',
      'markdown',
    ],
  },
];

/** Open the native file picker. Returns null if cancelled or unavailable. */
export async function pickImportFile(): Promise<string | null> {
  if (!isDesktop) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    directory: false,
    title: 'Import to Library',
    filters: IMPORT_FILTERS,
  });
  if (typeof selected === 'string') return selected;
  if (Array.isArray(selected)) return selected[0] ?? null;
  return null;
}

/** Save text through the native save dialog. Returns the chosen path or null. */
export async function saveExport(
  filename: string,
  contents: string,
  extension?: string
): Promise<string | null> {
  if (!isDesktop) return null;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const ext = extension ?? (filename.includes('.') ? filename.split('.').pop() : undefined);
  const selected = await save({
    title: 'Save export',
    defaultPath: filename,
    filters: ext
      ? [
          {
            name: ext === 'md' ? 'Markdown' : 'JSON',
            extensions: [ext],
          },
        ]
      : undefined,
  });
  if (!selected) return null;
  await call<void>('write_export', { path: selected, contents });
  return selected;
}

/** Read a UTF-8 file chosen by the user (restoring a library backup). */
export async function readTextFile(path: string): Promise<string> {
  return call<string>('read_text_file', { path });
}

/** Open the native picker for a JSON backup file. Returns null if cancelled. */
export async function pickBackupFile(): Promise<string | null> {
  if (!isDesktop) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    directory: false,
    title: 'Restore Quire backup',
    filters: [{ name: 'Quire backup', extensions: ['json'] }],
  });
  if (typeof selected === 'string') return selected;
  if (Array.isArray(selected)) return selected[0] ?? null;
  return null;
}

export async function copyText(text: string): Promise<void> {
  if (isDesktop) {
    try {
      await call<void>('copy_text', { text });
      return;
    } catch {
      // Fall through to the web clipboard below.
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
}

/** Subscribe to OS file drops on the webview. Returns an unlisten function. */
export async function listenForFileDrop(
  handler: (paths: string[]) => void
): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
      handler(event.payload.paths);
    }
  });
}
