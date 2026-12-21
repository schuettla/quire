import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type {
  ActiveView,
  Annotation,
  Bookmark,
  Collection,
  DocFormat,
  DocumentContent,
  LibraryDocument,
  LibraryFolder,
  NavigationTarget,
  NotebookNote,
  ReaderSettings,
  ScanProgress,
  SearchHit,
  ToastMessage,
} from './types';
import { DEFAULT_READER_SETTINGS } from './data/defaults';
import {
  downloadTextFile,
  exportAllAnnotationsMarkdown,
  exportDocAnnotationsMarkdown,
  exportNotebookNoteMarkdown,
  makeId,
  slugify,
} from './utils/text';
import { buildBackupFile } from './utils/backup';
import { Sidebar } from './components/Sidebar';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import { AnnotationsView } from './components/AnnotationsView';
import { NotebookView } from './components/NotebookView';
import { SettingsView } from './components/SettingsView';
import { WindowControls } from './components/WindowControls';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import {
  ExportModal,
  ImportModal,
  SendToNotebookModal,
  ToastContainer,
  type ExportPayload,
} from './components/Modals';
import {
  addLibraryFolder,
  deleteDocumentDoc,
  getDocumentContent,
  initializeWorkspace,
  isDesktop,
  listenForCliPaths,
  listenForFileDrop,
  listenForLibraryChanged,
  listenForScanProgress,
  loadWorkspace,
  openPaths,
  pickFolder,
  removeLibraryFolder,
  rescanLibrary,
  saveAnnotations,
  saveBookmarks,
  saveCollections,
  saveExport,
  saveNotes,
  saveReaderSettings,
  saveWorkspace,
  takeLaunchPaths,
  updateDocumentMeta,
  type PersistedState,
} from './api';

const STORAGE_KEY = 'quire_workspace_v1';

function parseStoredState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.documents)) {
        return {
          documents: parsed.documents,
          annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
          collections: Array.isArray(parsed.collections) ? parsed.collections : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          settings: { ...DEFAULT_READER_SETTINGS, ...(parsed.settings ?? {}) },
        };
      }
    }
  } catch {
    // Fall through to an empty workspace.
  }
  return null;
}

function emptyState(): PersistedState {
  return {
    documents: [],
    annotations: [],
    bookmarks: [],
    collections: [],
    notes: [],
    settings: DEFAULT_READER_SETTINGS,
  };
}

function loadState(): PersistedState {
  return parseStoredState() ?? emptyState();
}

const COLLECTION_COLORS = ['#23423A', '#9E5A36', '#356496', '#7A6330', '#6E4B6B', '#3D7A56'];

interface SavedSlices {
  annotations: string;
  bookmarks: string;
  collections: string;
  notes: string;
  settings: string;
}

/**
 * Debounced, slice-scoped persistence: a change to one small collection saves
 * only that collection, never the whole library.
 */
function useSliceSaver<T>(
  key: keyof SavedSlices,
  value: T,
  ready: boolean,
  save: (value: T) => Promise<void>,
  onError: (error: unknown) => void,
  savedRef: MutableRefObject<SavedSlices>
): void {
  useEffect(() => {
    if (!isDesktop || !ready) return;
    const serialized = JSON.stringify(value);
    if (serialized === savedRef.current[key]) return;
    const timer = window.setTimeout(() => {
      savedRef.current[key] = serialized;
      void save(value).catch(onError);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [key, value, ready, save, onError, savedRef]);
}

export function App() {
  const [initial] = useState<PersistedState>(loadState);
  const [documents, setDocuments] = useState<LibraryDocument[]>(initial.documents);
  const [annotations, setAnnotations] = useState<Annotation[]>(initial.annotations);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(initial.bookmarks);
  const [collections, setCollections] = useState<Collection[]>(initial.collections);
  const [notes, setNotes] = useState<NotebookNote[]>(initial.notes);
  const [settings, setSettings] = useState<ReaderSettings>(initial.settings);
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [scanning, setScanning] = useState(false);

  const [activeView, setActiveView] = useState<ActiveView>('library');
  const [previousView, setPreviousView] = useState<Exclude<ActiveView, 'reader'>>('library');
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [activeContent, setActiveContent] = useState<{ docId: string; content: DocumentContent } | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(initial.notes[0]?.id ?? null);
  const [navTarget, setNavTarget] = useState<NavigationTarget | null>(null);

  // Library filters
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<DocFormat | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [starredOnly, setStarredOnly] = useState(false);

  // Chrome & modals
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportPayload, setExportPayload] = useState<ExportPayload | null>(null);
  const [notebookLinkAnn, setNotebookLinkAnn] = useState<Annotation | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Backend hydration / persistence
  const [storageReady, setStorageReady] = useState(!isDesktop);
  const storageReadyRef = useRef(!isDesktop);
  const stateRef = useRef<PersistedState>({
    documents: initial.documents,
    annotations: initial.annotations,
    bookmarks: initial.bookmarks,
    collections: initial.collections,
    notes: initial.notes,
    settings: initial.settings,
  });
  const saveErrorShownRef = useRef(false);
  const activeDocIdRef = useRef<string | null>(activeDocId);
  const activeViewRef = useRef<ActiveView>(activeView);
  const contentCacheRef = useRef<Map<string, DocumentContent>>(new Map());
  const savedSlicesRef = useRef<SavedSlices>({
    annotations: JSON.stringify(initial.annotations),
    bookmarks: JSON.stringify(initial.bookmarks),
    collections: JSON.stringify(initial.collections),
    notes: JSON.stringify(initial.notes),
    settings: JSON.stringify(initial.settings),
  });

  stateRef.current = { documents, annotations, bookmarks, collections, notes, settings };
  storageReadyRef.current = storageReady;
  activeDocIdRef.current = activeDocId;
  activeViewRef.current = activeView;

  const showToast = useCallback((text: string) => {
    const id = makeId('toast');
    setToasts((prev) => [...prev.slice(-2), { id, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2400);
  }, []);

  const notifySaveError = useCallback(
    (error: unknown) => {
      if (!saveErrorShownRef.current) {
        saveErrorShownRef.current = true;
        showToast(`Could not save your library: ${String(error)}`);
        window.setTimeout(() => {
          saveErrorShownRef.current = false;
        }, 8000);
      }
    },
    [showToast]
  );

  const markSlicesSaved = useCallback(
    (ws: {
      annotations: Annotation[];
      bookmarks: Bookmark[];
      collections: Collection[];
      notes: NotebookNote[];
      settings: ReaderSettings;
    }) => {
      savedSlicesRef.current = {
        annotations: JSON.stringify(ws.annotations),
        bookmarks: JSON.stringify(ws.bookmarks),
        collections: JSON.stringify(ws.collections),
        notes: JSON.stringify(ws.notes),
        settings: JSON.stringify(ws.settings),
      };
    },
    []
  );

  // Browser build keeps its localStorage fallback; the desktop shell persists
  // metadata per document and each slice independently (see useSliceSaver).
  useEffect(() => {
    if (isDesktop || !storageReady) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stateRef.current));
    } catch {
      // Ignore quota errors in restricted sandboxes.
    }
  }, [documents, annotations, bookmarks, collections, notes, settings, storageReady]);

  useSliceSaver('annotations', annotations, storageReady, saveAnnotations, notifySaveError, savedSlicesRef);
  useSliceSaver('bookmarks', bookmarks, storageReady, saveBookmarks, notifySaveError, savedSlicesRef);
  useSliceSaver('collections', collections, storageReady, saveCollections, notifySaveError, savedSlicesRef);
  useSliceSaver('notes', notes, storageReady, saveNotes, notifySaveError, savedSlicesRef);
  useSliceSaver('settings', settings, storageReady, saveReaderSettings, notifySaveError, savedSlicesRef);

  const applyWorkspace = useCallback(
    (workspace: PersistedState & { folders?: LibraryFolder[] }) => {
      const nextSettings = { ...DEFAULT_READER_SETTINGS, ...workspace.settings };
      markSlicesSaved({ ...workspace, settings: nextSettings });
      setDocuments(workspace.documents);
      setAnnotations(workspace.annotations);
      setBookmarks(workspace.bookmarks);
      setCollections(workspace.collections);
      setNotes(workspace.notes);
      setSettings(nextSettings);
      if (workspace.folders) setFolders(workspace.folders);
      setActiveDocId(null);
      setActiveContent(null);
      setContentError(null);
      contentCacheRef.current.clear();
      setActiveView('library');
      setPreviousView('library');
      setSelectedFolderId(null);
      setSelectedCollectionId(null);
      setSelectedFormat('all');
      setSelectedTag(null);
      setStarredOnly(false);
      setActiveNoteId((prev) =>
        workspace.notes.some((n) => n.id === prev) ? prev : workspace.notes[0]?.id ?? null
      );
    },
    [markSlicesSaved]
  );

  /**
   * Refresh data after a folder scan/watcher event without disturbing the
   * reader: the open document stays open unless it disappeared from the library.
   */
  const syncWorkspace = useCallback(
    (workspace: PersistedState & { folders?: LibraryFolder[] }) => {
      // Library discovery/watcher events only change documents and folders.
      // Annotations, notes, collections and settings stay locally authoritative
      // so a background refresh can never overwrite unsaved edits in flight.
      setDocuments(workspace.documents);
      if (workspace.folders) {
        const nextFolders = workspace.folders;
        setFolders(nextFolders);
        setSelectedFolderId((prev) =>
          prev && nextFolders.some((f) => f.id === prev) ? prev : null
        );
      }
      const validDocIds = new Set(workspace.documents.map((d) => d.id));
      setAnnotations((prev) =>
        prev.every((a) => validDocIds.has(a.docId))
          ? prev
          : prev.filter((a) => validDocIds.has(a.docId))
      );
      setBookmarks((prev) =>
        prev.every((b) => validDocIds.has(b.docId))
          ? prev
          : prev.filter((b) => validDocIds.has(b.docId))
      );
      setSelectedCollectionId((prev) =>
        prev && stateRef.current.collections.some((c) => c.id === prev) ? prev : null
      );
      setSelectedTag((prev) =>
        prev && workspace.documents.some((d) => d.tags.includes(prev)) ? prev : null
      );
      const currentDoc = activeDocIdRef.current;
      if (currentDoc && !validDocIds.has(currentDoc)) {
        setActiveDocId(null);
        setActiveContent(null);
        if (activeViewRef.current === 'reader') setActiveView('library');
      }
    },
    []
  );

  const flushSave = useCallback(async () => {
    if (!isDesktop || !storageReadyRef.current) return;
    const current = stateRef.current;
    const tasks: Promise<void>[] = [];
    const flush = <T,>(key: keyof SavedSlices, value: T, save: (v: T) => Promise<void>) => {
      const serialized = JSON.stringify(value);
      if (serialized === savedSlicesRef.current[key]) return;
      savedSlicesRef.current[key] = serialized;
      tasks.push(save(value));
    };
    flush('annotations', current.annotations, saveAnnotations);
    flush('bookmarks', current.bookmarks, saveBookmarks);
    flush('collections', current.collections, saveCollections);
    flush('notes', current.notes, saveNotes);
    flush('settings', current.settings, saveReaderSettings);
    await Promise.all(tasks);
  }, []);

  // First desktop launch: migrate an existing browser workspace, otherwise start empty.
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    (async () => {
      try {
        const workspace = await initializeWorkspace(parseStoredState() ?? emptyState());
        if (cancelled) return;
        applyWorkspace(workspace);
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {
          // Ignore storage restrictions.
        }
        storageReadyRef.current = true;
        setStorageReady(true);
      } catch (error) {
        if (!cancelled) {
          showToast(`Could not open the Quire library: ${String(error)}`);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyWorkspace, showToast]);

  // Flush pending edits before the native window closes.
  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const stop = await win.onCloseRequested(async (event) => {
        event.preventDefault();
        try {
          await flushSave();
        } catch {
          // Closing must never be blocked by a write failure.
        }
        await win.destroy();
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
  }, [flushSave]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        const current = activeViewRef.current;
        if (current !== 'reader') setPreviousView(current);
        setActiveView('settings');
        return;
      }
      if (e.key === 'Escape') {
        setImportOpen(false);
        setExportPayload(null);
        setNotebookLinkAnn(null);
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!isTyping && e.key === '[') {
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSelectView = useCallback((view: ActiveView) => {
    if (view !== 'reader') setPreviousView(view);
    setActiveView(view);
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetSettings = useCallback(() => {
    setSettings({ ...DEFAULT_READER_SETTINGS });
    showToast('All settings reset to defaults');
  }, [showToast]);

  /** Save the whole workspace (library, annotations, notes, settings) as one JSON file. */
  const handleExportBackup = useCallback(async () => {
    const workspace: PersistedState = {
      documents,
      annotations,
      bookmarks,
      collections,
      notes,
      settings,
    };
    const content = buildBackupFile(workspace);
    const filename = `quire-backup-${new Date().toISOString().slice(0, 10)}.json`;
    try {
      if (isDesktop) {
        const path = await saveExport(filename, content, 'json');
        if (path) showToast('Backup exported');
      } else {
        downloadTextFile(filename, content, 'application/json;charset=utf-8');
        showToast('Backup downloaded');
      }
    } catch (error) {
      showToast(`Could not export backup: ${String(error)}`);
    }
  }, [annotations, bookmarks, collections, documents, notes, settings, showToast]);

  /** Replace the current workspace with a validated backup. */
  const handleRestoreBackup = useCallback(
    async (workspace: PersistedState) => {
      applyWorkspace(workspace);
      if (isDesktop) {
        await saveWorkspace(workspace);
      }
      showToast(
        `Restored ${workspace.documents.length} document${workspace.documents.length === 1 ? '' : 's'} from backup`
      );
    },
    [applyWorkspace, showToast]
  );

  const handleOpenDocument = useCallback(
    (docId: string, target?: Omit<NavigationTarget, 'docId' | 'nonce'>) => {
      if (activeView !== 'reader') setPreviousView(activeView);
      setActiveDocId(docId);
      activeDocIdRef.current = docId;
      setActiveView('reader');
      setContentError(null);
      if (target) {
        setNavTarget({ docId, ...target, nonce: Date.now() });
      } else {
        setNavTarget(null);
      }

      // Open instantly from cache, otherwise fetch only this document's content.
      const cached = contentCacheRef.current.get(docId);
      if (cached) {
        setActiveContent({ docId, content: cached });
      } else {
        setActiveContent(null);
        void getDocumentContent(docId)
          .then((content) => {
            const cache = contentCacheRef.current;
            cache.set(docId, content);
            while (cache.size > 4) {
              const oldest = cache.keys().next().value;
              if (oldest === undefined) break;
              cache.delete(oldest);
            }
            if (activeDocIdRef.current === docId) {
              setActiveContent({ docId, content });
            }
          })
          .catch((error) => {
            if (activeDocIdRef.current === docId) {
              setContentError(String(error));
            }
          });
      }

      const current = stateRef.current.documents.find((d) => d.id === docId);
      const nextStatus = current?.status === 'unread' ? 'reading' : current?.status;
      const now = new Date().toISOString();
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === docId
            ? {
                ...d,
                lastOpened: now,
                status: d.status === 'unread' ? 'reading' : d.status,
              }
            : d
        )
      );
      if (isDesktop && current) {
        const patch: Record<string, unknown> = { lastOpened: now };
        if (nextStatus && nextStatus !== current.status) patch.status = nextStatus;
        void updateDocumentMeta(docId, patch).catch(notifySaveError);
      }
    },
    [activeView, notifySaveError]
  );

  const handleUpdateDocument = useCallback(
    (docId: string, patch: Partial<LibraryDocument>) => {
      setDocuments((prev) => prev.map((d) => (d.id === docId ? { ...d, ...patch } : d)));
      if (isDesktop && storageReadyRef.current) {
        const metaPatch: Record<string, unknown> = {};
        for (const key of [
          'title',
          'subtitle',
          'authors',
          'year',
          'publisher',
          'status',
          'progress',
          'currentIndex',
          'lastOpened',
          'starred',
          'collectionId',
          'tags',
          'summary',
          'docNote',
          'doi',
          'isbn',
          'journal',
          'fileMissing',
        ]) {
          if (key in patch) metaPatch[key] = (patch as Record<string, unknown>)[key];
        }
        if (Object.keys(metaPatch).length > 0) {
          void updateDocumentMeta(docId, metaPatch).catch(notifySaveError);
        }
      }
    },
    [notifySaveError]
  );

  const handleDeleteDocument = useCallback(
    (docId: string) => {
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setAnnotations((prev) => prev.filter((a) => a.docId !== docId));
      setBookmarks((prev) => prev.filter((b) => b.docId !== docId));
      contentCacheRef.current.delete(docId);
      // Removes the index entry only; the file on disk is never touched.
      void deleteDocumentDoc(docId).catch((error) =>
        showToast(`Could not remove that document: ${String(error)}`)
      );
      if (activeDocId === docId) {
        setActiveDocId(null);
        setActiveContent(null);
        setActiveView('library');
      }
      showToast('Removed from library — the original file was left in place');
    },
    [activeDocId, showToast]
  );

  const refreshFromBackend = useCallback(async () => {
    const workspace = await loadWorkspace();
    // Refresh in place: rescanning or adding folders must not close the reader.
    syncWorkspace(workspace);
  }, [syncWorkspace]);

  /** Pick a folder on disk and index everything readable inside it. */
  const handleAddFolder = useCallback(async () => {
    try {
      const path = await pickFolder();
      if (!path) return;
      setScanning(true);
      const report = await addLibraryFolder(path);
      await refreshFromBackend();
      const skipped = report.skipped.length ? `, ${report.skipped.length} skipped` : '';
      showToast(`Indexed ${report.added + report.updated + report.unchanged} files${skipped}`);
    } catch (error) {
      showToast(`Could not add that folder: ${String(error)}`);
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  }, [refreshFromBackend, showToast]);

  const handleRescanLibrary = useCallback(async () => {
    setScanning(true);
    try {
      const report = await rescanLibrary();
      await refreshFromBackend();
      const parts: string[] = [];
      if (report.added) parts.push(`${report.added} new`);
      if (report.updated) parts.push(`${report.updated} changed`);
      if (report.missing) parts.push(`${report.missing} missing`);
      showToast(parts.length ? `Library updated: ${parts.join(', ')}` : 'Library is up to date');
    } catch (error) {
      showToast(`Could not rescan: ${String(error)}`);
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  }, [refreshFromBackend, showToast]);

  const handleRemoveFolder = useCallback(
    async (folderId: string) => {
      try {
        await removeLibraryFolder(folderId);
        await refreshFromBackend();
        showToast('Folder removed from the library — your files were not deleted');
      } catch (error) {
        showToast(`Could not remove that folder: ${String(error)}`);
      }
    },
    [refreshFromBackend, showToast]
  );

  // Live progress while a folder is indexed.
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | undefined;
    void listenForScanProgress((progress) => setScanProgress(progress)).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  // Dropping files or folders on the window opens them directly. While the
  // "Open a file" dialog is up it handles its own drops.
  const importOpenRef = useRef(false);
  importOpenRef.current = importOpen;
  const openDocRef = useRef(handleOpenDocument);
  openDocRef.current = handleOpenDocument;

  const processPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      try {
        const result = await openPaths(paths);
        await refreshFromBackend();
        if (result.openDocumentId) {
          openDocRef.current(result.openDocumentId);
        } else if (result.added > 0) {
          showToast(`Indexed ${result.added} files from that folder`);
        }
        if (result.skipped.length > 0) {
          showToast(`Skipped ${result.skipped.length}: ${result.skipped[0]}`);
        }
      } catch (error) {
        showToast(`Could not open those files: ${String(error)}`);
      }
    },
    [refreshFromBackend, showToast]
  );

  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listenForFileDrop((paths) => {
      if (importOpenRef.current) return;
      void processPaths(paths);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [processPaths]);

  // Files/folders passed on the command line ("Open with Quire", or dropping a
  // file onto quire.exe).
  const launchPathsReadRef = useRef(false);
  useEffect(() => {
    if (!isDesktop || !storageReady || launchPathsReadRef.current) return;
    launchPathsReadRef.current = true;
    void takeLaunchPaths().then((paths) => {
      if (paths.length > 0) void processPaths(paths);
    });
  }, [storageReady, processPaths]);

  // A second launch with a path hands it to the already-running window.
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listenForCliPaths((paths) => {
      void processPaths(paths);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [processPaths]);

  // Background file watcher: refresh in place when tracked files change.
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listenForLibraryChanged((change) => {
      void (async () => {
        try {
          const workspace = await loadWorkspace();
          syncWorkspace(workspace);
          const parts: string[] = [];
          if (change.added) parts.push(`${change.added} new`);
          if (change.updated) parts.push(`${change.updated} changed`);
          if (change.missing) parts.push(`${change.missing} missing`);
          if (parts.length > 0) {
            showToast(`Library updated from disk: ${parts.join(', ')}`);
          }
        } catch {
          // The next manual rescan will reconcile any failure here.
        }
      })();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [syncWorkspace, showToast]);

  // Check watched folders once per launch so files added or edited outside
  // Quire appear without pressing Rescan. Navigation state is left untouched.
  const autoRescanRanRef = useRef(false);
  useEffect(() => {
    if (!isDesktop || !storageReady || autoRescanRanRef.current) return;
    if (folders.length === 0) return;
    autoRescanRanRef.current = true;
    void (async () => {
      try {
        await rescanLibrary();
        // Always refresh once after the scan: a resumed background indexing
        // queue may also have completed work since the initial load.
        const workspace = await loadWorkspace();
        syncWorkspace(workspace);
      } catch {
        // A failed automatic scan is not fatal; manual rescan is still available.
      }
    })();
  }, [storageReady, folders.length, syncWorkspace]);

  const handleAddAnnotation = useCallback((ann: Annotation) => {
    setAnnotations((prev) => [ann, ...prev]);
  }, []);

  const handleUpdateAnnotation = useCallback((id: string, patch: Partial<Annotation>) => {
    setAnnotations((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }, []);

  const handleDeleteAnnotation = useCallback(
    (id: string) => {
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
      setNotes((prev) =>
        prev.map((n) =>
          n.linkedAnnotationIds.includes(id)
            ? { ...n, linkedAnnotationIds: n.linkedAnnotationIds.filter((x) => x !== id) }
            : n
        )
      );
      showToast('Annotation deleted');
    },
    [showToast]
  );

  const handleToggleBookmark = useCallback(
    (docId: string, sectionIndex: number, label: string) => {
      setBookmarks((prev) => {
        const existing = prev.find((b) => b.docId === docId && b.sectionIndex === sectionIndex);
        if (existing) {
          showToast('Bookmark removed');
          return prev.filter((b) => b.id !== existing.id);
        }
        showToast('Location bookmarked');
        return [
          { id: makeId('bm'), docId, sectionIndex, label, createdAt: new Date().toISOString() },
          ...prev,
        ];
      });
    },
    [showToast]
  );

  const handleCreateCollection = useCallback(
    (name: string) => {
      const color = COLLECTION_COLORS[collections.length % COLLECTION_COLORS.length];
      const col: Collection = { id: makeId('col'), name, color };
      setCollections((prev) => [...prev, col]);
      showToast(`Created collection “${name}”`);
    },
    [collections.length, showToast]
  );

  const handleCreateNote = useCallback(() => {
    const now = new Date().toISOString();
    const note: NotebookNote = {
      id: makeId('note'),
      title: 'Untitled synthesis note',
      body: '',
      tags: [],
      linkedAnnotationIds: [],
      createdAt: now,
      updatedAt: now,
    };
    setNotes((prev) => [note, ...prev]);
    setActiveNoteId(note.id);
  }, []);

  const handleUpdateNote = useCallback((id: string, patch: Partial<NotebookNote>) => {
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  }, []);

  const handleDeleteNote = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const next = prev.filter((n) => n.id !== id);
        if (activeNoteId === id) setActiveNoteId(next[0]?.id ?? null);
        return next;
      });
      showToast('Note deleted');
    },
    [activeNoteId, showToast]
  );

  const handleAttachToNote = useCallback(
    (noteId: string, annotationId: string) => {
      setNotes((prev) =>
        prev.map((n) =>
          n.id === noteId && !n.linkedAnnotationIds.includes(annotationId)
            ? {
                ...n,
                linkedAnnotationIds: [...n.linkedAnnotationIds, annotationId],
                updatedAt: new Date().toISOString(),
              }
            : n
        )
      );
      const target = notes.find((n) => n.id === noteId);
      showToast(`Linked to “${target?.title ?? 'note'}”`);
    },
    [notes, showToast]
  );

  const handleCreateAndAttachNote = useCallback(
    (title: string, annotationId: string) => {
      const now = new Date().toISOString();
      const note: NotebookNote = {
        id: makeId('note'),
        title,
        body: '',
        tags: [],
        linkedAnnotationIds: [annotationId],
        createdAt: now,
        updatedAt: now,
      };
      setNotes((prev) => [note, ...prev]);
      setActiveNoteId(note.id);
      showToast(`Created “${title}” with linked excerpt`);
    },
    [showToast]
  );

  const handlePromoteDocNote = useCallback(
    (doc: LibraryDocument) => {
      const now = new Date().toISOString();
      const docAnnIds = annotations.filter((a) => a.docId === doc.id).map((a) => a.id);
      const note: NotebookNote = {
        id: makeId('note'),
        title: `Notes on ${doc.title}`,
        body: doc.docNote.trim() || `## Summary\n\n${doc.summary}\n`,
        tags: [...doc.tags],
        linkedAnnotationIds: docAnnIds,
        createdAt: now,
        updatedAt: now,
      };
      setNotes((prev) => [note, ...prev]);
      setActiveNoteId(note.id);
      setActiveView('notebook');
      showToast('Promoted to Notebook');
    },
    [annotations, showToast]
  );

  const handleJumpToAnnotation = useCallback(
    (ann: Annotation) => {
      handleOpenDocument(ann.docId, {
        sectionIndex: ann.sectionIndex,
        annotationId: ann.id,
        blockId: ann.blockId,
      });
    },
    [handleOpenDocument]
  );

  const handleSelectSearchHit = useCallback(
    (hit: SearchHit) => {
      if (hit.kind === 'note' && hit.noteId) {
        setActiveNoteId(hit.noteId);
        setActiveView('notebook');
        return;
      }
      if (hit.docId) {
        handleOpenDocument(hit.docId, {
          sectionIndex: hit.sectionIndex ?? 0,
          annotationId: hit.annotationId,
          blockId: hit.blockId,
          searchQuery: hit.kind === 'fulltext' ? hit.matchQuery : undefined,
          searchAllWords: hit.kind === 'fulltext' && hit.searchAllWords,
        });
      }
    },
    [handleOpenDocument]
  );

  const handleExportDoc = useCallback(
    (doc: LibraryDocument) => {
      const docAnns = annotations.filter((a) => a.docId === doc.id);
      setExportPayload({
        title: `Export — ${doc.title}`,
        filename: `${slugify(doc.title)}-notes`,
        markdown: exportDocAnnotationsMarkdown(doc, docAnns),
        json: JSON.stringify({ document: { id: doc.id, title: doc.title, authors: doc.authors, year: doc.year, format: doc.format, docNote: doc.docNote }, annotations: docAnns }, null, 2),
      });
    },
    [annotations]
  );

  const handleExportAllAnnotations = useCallback(
    (list: Annotation[]) => {
      setExportPayload({
        title: `Export — ${list.length} Annotations`,
        filename: 'quire-annotations',
        markdown: exportAllAnnotationsMarkdown(documents, list),
        json: JSON.stringify(list, null, 2),
      });
    },
    [documents]
  );

  const handleExportNote = useCallback(
    (note: NotebookNote) => {
      setExportPayload({
        title: `Export — ${note.title}`,
        filename: slugify(note.title),
        markdown: exportNotebookNoteMarkdown(note, annotations, documents),
        json: JSON.stringify(note, null, 2),
      });
    },
    [annotations, documents]
  );

  const activeDocMeta = activeDocId ? documents.find((d) => d.id === activeDocId) ?? null : null;
  const activeDocContent =
    activeContent && activeDocId && activeContent.docId === activeDocId
      ? activeContent.content
      : null;
  const activeDoc =
    activeDocMeta && activeDocContent
      ? { ...activeDocMeta, ...activeDocContent }
      : activeDocMeta;

  return (
    <div
      className={`h-screen w-screen overflow-hidden flex bg-[#FAF9F6] text-[#1C1B18]${
        isDesktop ? ' quire-desktop' : ''
      }`}
    >
      <WindowControls />
      <Sidebar
        activeView={activeView}
        documents={documents}
        collections={collections}
        annotationCount={annotations.length}
        noteCount={notes.length}
        selectedCollectionId={selectedCollectionId}
        selectedFormat={selectedFormat}
        selectedTag={selectedTag}
        starredOnly={starredOnly}
        folders={folders}
        selectedFolderId={selectedFolderId}
        scanning={scanning}
        scanProgress={scanProgress}
        onSelectFolder={setSelectedFolderId}
        onAddFolder={handleAddFolder}
        onRescanLibrary={handleRescanLibrary}
        onRemoveFolder={handleRemoveFolder}
        onSelectView={handleSelectView}
        onSelectCollection={setSelectedCollectionId}
        onSelectFormat={setSelectedFormat}
        onSelectTag={setSelectedTag}
        onToggleStarredOnly={() => setStarredOnly((v) => !v)}
        onCreateCollection={handleCreateCollection}
        onOpenSearch={() => setSearchOpen(true)}
        collapsed={sidebarCollapsed}
        onCollapse={() => setSidebarCollapsed(true)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      {(activeView === 'library' || activeView === 'reading') && (
        <LibraryView
          mode={activeView}
          documents={documents}
          annotations={annotations}
          collections={collections}
          selectedCollectionId={selectedCollectionId}
          selectedFolderId={selectedFolderId}
          folders={folders}
          selectedFormat={selectedFormat}
          selectedTag={selectedTag}
          starredOnly={starredOnly}
          settings={settings}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onUpdateSettings={handleUpdateSettings}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onSelectFormat={setSelectedFormat}
          onClearFilters={() => {
            setSelectedCollectionId(null);
            setSelectedFolderId(null);
            setSelectedFormat('all');
            setSelectedTag(null);
            setStarredOnly(false);
          }}
          onOpenDocument={(id) => handleOpenDocument(id)}
          onUpdateDocument={handleUpdateDocument}
          onDeleteDocument={handleDeleteDocument}
          onOpenImport={() => setImportOpen(true)}
          onAddFolder={handleAddFolder}
          onToast={showToast}
        />
      )}

      {activeView === 'reader' && activeDocMeta && !activeDocContent && (
        <div className="flex-1 h-full flex items-center justify-center bg-[#FAF9F6]">
          {contentError ? (
            <div className="max-w-sm text-center px-6">
              <AlertTriangle className="w-6 h-6 mx-auto text-[#9E5A36]" />
              <p className="mt-2 font-serif text-[18px] text-[#1C1B18]">
                Could not open this document
              </p>
              <p className="mt-1 text-[12.5px] text-[#7A7468] break-words">{contentError}</p>
              <button
                onClick={() => {
                  setActiveDocId(null);
                  setContentError(null);
                  setActiveView(previousView);
                }}
                className="mt-4 h-8 px-3 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3F0EA] text-[12.5px] font-medium text-[#1C1B18]"
              >
                Back to library
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-3 text-[13px] text-[#5C584F]">
              <Loader2 className="w-4 h-4 animate-spin text-[#23423A]" />
              Opening {activeDocMeta.title}…
            </div>
          )}
        </div>
      )}

      {activeView === 'reader' && activeDoc && activeDocContent && (
        <ReaderView
          doc={activeDoc}
          annotations={annotations}
          bookmarks={bookmarks}
          collections={collections}
          settings={settings}
          navTarget={navTarget}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onSetSidebarCollapsed={setSidebarCollapsed}
          onBack={() => setActiveView(previousView)}
          onUpdateSettings={handleUpdateSettings}
          onUpdateDocument={handleUpdateDocument}
          onAddAnnotation={handleAddAnnotation}
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onToggleBookmark={handleToggleBookmark}
          onRemoveBookmark={(id) => {
            setBookmarks((prev) => prev.filter((b) => b.id !== id));
            showToast('Bookmark removed');
          }}
          onSendToNotebook={(ann) => setNotebookLinkAnn(ann)}
          onPromoteDocNote={handlePromoteDocNote}
          onExportDoc={handleExportDoc}
          onToast={showToast}
        />
      )}

      {activeView === 'annotations' && (
        <AnnotationsView
          documents={documents}
          annotations={annotations}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onJumpToAnnotation={handleJumpToAnnotation}
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onSendToNotebook={(ann) => setNotebookLinkAnn(ann)}
          onExportAll={handleExportAllAnnotations}
          onToast={showToast}
        />
      )}

      {activeView === 'notebook' && (
        <NotebookView
          notes={notes}
          annotations={annotations}
          documents={documents}
          activeNoteId={activeNoteId}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onSelectNote={setActiveNoteId}
          onCreateNote={handleCreateNote}
          onUpdateNote={handleUpdateNote}
          onDeleteNote={handleDeleteNote}
          onJumpToAnnotation={handleJumpToAnnotation}
          onExportNote={handleExportNote}
        />
      )}

      {activeView === 'settings' && (
        <SettingsView
          settings={settings}
          stats={{
            documents: documents.length,
            annotations: annotations.length,
            bookmarks: bookmarks.length,
            notes: notes.length,
            collections: collections.length,
            folders: folders.length,
          }}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onUpdateSettings={handleUpdateSettings}
          onResetSettings={handleResetSettings}
          onToast={showToast}
          onExportBackup={handleExportBackup}
          onRestoreBackup={handleRestoreBackup}
        />
      )}

      <GlobalSearchModal
        open={searchOpen}
        documents={documents}
        annotations={annotations}
        notes={notes}
        onClose={() => setSearchOpen(false)}
        onSelectHit={handleSelectSearchHit}
      />

      <ImportModal
        open={importOpen}
        collections={collections}
        onClose={() => setImportOpen(false)}
        onImport={(doc) => {
          setDocuments((prev) => [doc, ...prev]);
          showToast(`Imported “${doc.title}”`);
          handleOpenDocument(doc.id);
        }}
      />

      <ExportModal
        payload={exportPayload}
        onClose={() => setExportPayload(null)}
        onToast={showToast}
      />

      <SendToNotebookModal
        annotation={notebookLinkAnn}
        notes={notes}
        onClose={() => setNotebookLinkAnn(null)}
        onAttach={handleAttachToNote}
        onCreateAndAttach={handleCreateAndAttachNote}
      />

      <ToastContainer toasts={toasts} />
    </div>
  );
}

export default App;
