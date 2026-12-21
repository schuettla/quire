import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  Highlighter,
  Library,
  Loader2,
  NotebookPen,
  PanelLeftClose,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Settings,
  Star,
  X,
} from 'lucide-react';
import type {
  ActiveView,
  Collection,
  DocFormat,
  LibraryDocument,
  LibraryFolder,
  ScanProgress,
} from '../types';
import { FORMAT_META } from '../utils/text';
import { QuireLogo } from './DocumentCover';
import { cn } from '../utils/cn';

interface SidebarProps {
  activeView: ActiveView;
  documents: LibraryDocument[];
  collections: Collection[];
  annotationCount: number;
  noteCount: number;
  selectedCollectionId: string | null;
  selectedFormat: DocFormat | 'all';
  selectedTag: string | null;
  starredOnly: boolean;
  folders: LibraryFolder[];
  selectedFolderId: string | null;
  scanning: boolean;
  scanProgress: ScanProgress | null;
  onSelectFolder: (id: string | null) => void;
  onAddFolder: () => void;
  onRescanLibrary: () => void;
  onRemoveFolder: (id: string) => void;
  onSelectView: (view: ActiveView) => void;
  onSelectCollection: (id: string | null) => void;
  onSelectFormat: (fmt: DocFormat | 'all') => void;
  onSelectTag: (tag: string | null) => void;
  onToggleStarredOnly: () => void;
  onCreateCollection: (name: string) => void;
  onOpenSearch: () => void;
  collapsed: boolean;
  onCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const FORMAT_ICONS: Record<DocFormat, React.FC<{ className?: string }>> = {
  epub: BookOpen,
  pdf: FileText,
  docx: FileText,
  pptx: Presentation,
  xlsx: FileSpreadsheet,
};

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  documents,
  collections,
  annotationCount,
  noteCount,
  selectedCollectionId,
  selectedFormat,
  selectedTag,
  starredOnly,
  folders,
  selectedFolderId,
  scanning,
  scanProgress,
  onSelectFolder,
  onAddFolder,
  onRescanLibrary,
  onRemoveFolder,
  onSelectView,
  onSelectCollection,
  onSelectFormat,
  onSelectTag,
  onToggleStarredOnly,
  onCreateCollection,
  onOpenSearch,
  collapsed,
  onCollapse,
  mobileOpen,
  onCloseMobile,
}) => {
  const [foldersOpen, setFoldersOpen] = useState(true);
  const [collectionsOpen, setCollectionsOpen] = useState(true);
  const [formatsOpen, setFormatsOpen] = useState(true);
  const [tagsOpen, setTagsOpen] = useState(true);
  const [addingCollection, setAddingCollection] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [confirmRemoveFolderId, setConfirmRemoveFolderId] = useState<string | null>(null);

  const readingCount = documents.filter((d) => d.status === 'reading').length;
  const starredCount = documents.filter((d) => d.starred).length;

  const tagCounts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const d of documents) {
      for (const t of d.tags) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [documents]);

  const formatCounts = React.useMemo(() => {
    const map: Record<DocFormat, number> = { epub: 0, pdf: 0, docx: 0, pptx: 0, xlsx: 0 };
    for (const d of documents) map[d.format]++;
    return map;
  }, [documents]);

  const handleCreateCol = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newColName.trim();
    if (!trimmed) return;
    onCreateCollection(trimmed);
    setNewColName('');
    setAddingCollection(false);
  };

  /** Drop the folder filter when another library scope is chosen. */
  const clearFolder = () => {
    if (selectedFolderId) onSelectFolder(null);
  };

  const showAllLibrary = () => {
    onSelectView('library');
    onSelectCollection(null);
    if (selectedFolderId) onSelectFolder(null);
    if (selectedFormat !== 'all') onSelectFormat('all');
    if (selectedTag) onSelectTag(null);
    if (starredOnly) onToggleStarredOnly();
    onCloseMobile();
  };

  const isLibraryAll =
    activeView === 'library' &&
    !selectedCollectionId &&
    !selectedFolderId &&
    selectedFormat === 'all' &&
    !selectedTag &&
    !starredOnly;

  const content = (
    <aside className="w-[244px] h-full bg-[#F3F0EA] border-r border-[#E3DFD5] flex flex-col select-none shrink-0">
      {/* Brand header — doubles as the window drag region on desktop */}
      <div
        data-tauri-drag-region="deep"
        className="h-12 px-3.5 flex items-center justify-between shrink-0"
      >
        <button
          onClick={showAllLibrary}
          className="flex items-center gap-2 rounded-md py-1 pr-2 -ml-0.5 hover:opacity-85 transition-opacity"
        >
          <QuireLogo />
          <span className="font-serif text-[18px] font-medium tracking-[-0.02em] text-[#1C1B18]">
            Quire
          </span>
        </button>
        <button
          onClick={() => (mobileOpen ? onCloseMobile() : onCollapse())}
          title={mobileOpen ? 'Close menu' : 'Collapse sidebar ([)'}
          className="p-1.5 rounded-md text-[#6E695E] hover:text-[#1C1B18] hover:bg-black/[0.05] transition-colors"
        >
          {mobileOpen ? <X className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
        </button>
      </div>

      {/* Quick global search trigger */}
      <div className="px-3 pb-2.5 shrink-0">
        <button
          onClick={() => {
            onOpenSearch();
            onCloseMobile();
          }}
          className="w-full h-8 px-2.5 rounded-md bg-white/80 hover:bg-white border border-[#DED9CE] text-[12.5px] text-[#7A7468] flex items-center justify-between transition-colors shadow-[0_1px_1px_rgba(0,0,0,0.02)]"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="w-3.5 h-3.5 text-[#8A857A] shrink-0" />
            <span className="truncate">Search everything…</span>
          </span>
          <kbd className="font-mono text-[10px] text-[#8A857A] bg-[#F3F0EA] border border-[#E0DCD2] rounded px-1 py-[1px] leading-none">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Scrollable navigation */}
      <div className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-5">
        {/* Primary views */}
        <nav className="space-y-0.5" aria-label="Workspace">
          <NavItem
            icon={Library}
            label="All Library"
            count={documents.length}
            active={isLibraryAll}
            onClick={showAllLibrary}
          />
          <NavItem
            icon={BookOpen}
            label="Reading Now"
            count={readingCount}
            active={activeView === 'reading'}
            onClick={() => {
              onSelectView('reading');
              onCloseMobile();
            }}
          />
          <NavItem
            icon={Star}
            label="Starred"
            count={starredCount}
            active={activeView === 'library' && starredOnly}
            onClick={() => {
              onSelectView('library');
              onSelectCollection(null);
              if (selectedFolderId) onSelectFolder(null);
              if (selectedFormat !== 'all') onSelectFormat('all');
              if (selectedTag) onSelectTag(null);
              if (!starredOnly) onToggleStarredOnly();
              onCloseMobile();
            }}
          />
          <div className="my-1.5 border-t border-[#E3DFD5]/80" />
          <NavItem
            icon={Highlighter}
            label="Annotations"
            count={annotationCount}
            active={activeView === 'annotations'}
            onClick={() => {
              onSelectView('annotations');
              onCloseMobile();
            }}
          />
          <NavItem
            icon={NotebookPen}
            label="Notebook"
            count={noteCount}
            active={activeView === 'notebook'}
            onClick={() => {
              onSelectView('notebook');
              onCloseMobile();
            }}
          />
        </nav>

        {/* Folders on disk — lives with the other library sections */}
        <div>
          <div className="flex items-center justify-between px-1.5 mb-1">
            <button
              onClick={() => setFoldersOpen((v) => !v)}
              className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468] hover:text-[#1C1B18]"
            >
              {foldersOpen ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronRight className="w-3 h-3" />
              )}
              Folders
              {folders.length > 0 && (
                <span className="ml-0.5 text-[10px] font-medium normal-case tracking-normal text-[#9A9488] tabular-nums">
                  {folders.length}
                </span>
              )}
            </button>
            <div className="flex items-center gap-0.5">
              <button
                onClick={onRescanLibrary}
                disabled={scanning || folders.length === 0}
                title="Rescan folders for new or changed files"
                className="p-0.5 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.05] disabled:opacity-40"
              >
                {scanning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={onAddFolder}
                title="Add a folder from disk"
                className="p-0.5 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.05]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {foldersOpen && (
            <>
              {scanning && (
                <div className="mx-1 mb-1.5 rounded-md bg-white/70 border border-[#E3DFD5] px-2 py-1.5">
                  <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-[#6E695E] tabular-nums">
                    <Loader2 className="w-3 h-3 animate-spin text-[#23423A] shrink-0" />
                    <span className="truncate">
                      {scanProgress
                        ? `${scanProgress.done}/${scanProgress.total} · ${scanProgress.file}`
                        : 'Indexing…'}
                    </span>
                  </div>
                  {scanProgress && scanProgress.total > 0 && (
                    <div className="mt-1.5 h-1 rounded-full bg-[#E3DFD5] overflow-hidden">
                      <div
                        className="h-full bg-[#23423A] rounded-full transition-all duration-200"
                        style={{
                          width: `${Math.min(100, Math.round((scanProgress.done / scanProgress.total) * 100))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              {folders.length === 0 ? (
                <button
                  onClick={onAddFolder}
                  className="w-full flex items-center gap-2 px-2 py-2 rounded-md border border-dashed border-[#D8D2C4] text-[12px] text-[#7A7468] hover:border-[#23423A]/40 hover:text-[#1C1B18] hover:bg-white/50 transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                  Add a folder of books…
                </button>
              ) : (
                <div className="space-y-0.5">
                  {folders.map((folder) => {
                    const active = activeView === 'library' && selectedFolderId === folder.id;
                    const confirming = confirmRemoveFolderId === folder.id;
                    return (
                      <div key={folder.id}>
                        {confirming ? (
                          <div className="rounded-md border border-[#E0C9C2] bg-[#FBF3F1] px-2.5 py-2 space-y-2">
                            <p className="text-[12px] font-medium text-[#4F332B]">
                              Remove “{folder.name}” from the library?
                            </p>
                            <p className="text-[11.5px] leading-snug text-[#6B4A42]">
                              The files on disk are kept and never modified.
                              {folder.docCount > 0
                                ? ` Its ${folder.docCount} indexed document${folder.docCount === 1 ? '' : 's'} leave the library, and the highlights, bookmarks and note links attached to them are removed.`
                                : ' It has no indexed documents.'}
                            </p>
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => {
                                  setConfirmRemoveFolderId(null);
                                  onRemoveFolder(folder.id);
                                }}
                                className="px-2.5 py-1 rounded bg-[#9E3D2E] hover:bg-[#873326] text-white text-[11px] font-medium"
                              >
                                Remove folder
                              </button>
                              <button
                                onClick={() => setConfirmRemoveFolderId(null)}
                                className="px-2.5 py-1 rounded border border-[#D8C3BD] bg-white hover:bg-[#FAF6F5] text-[11px] text-[#4F332B]"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="group relative">
                            <button
                              onClick={() => {
                                onSelectView('library');
                                const next = active ? null : folder.id;
                                onSelectFolder(next);
                                if (next) {
                                  onSelectCollection(null);
                                  if (selectedFormat !== 'all') onSelectFormat('all');
                                  if (selectedTag) onSelectTag(null);
                                  if (starredOnly) onToggleStarredOnly();
                                }
                                onCloseMobile();
                              }}
                              title={folder.path}
                              className={cn(
                                'w-full flex items-center justify-between pl-2 pr-7 py-1.5 rounded-md text-[13px] transition-colors',
                                active
                                  ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
                                  : 'text-[#423F38] hover:bg-black/[0.04]'
                              )}
                            >
                              <span className="flex items-center gap-2.5 truncate">
                                <Folder className="w-3.5 h-3.5 shrink-0 text-[#8A857A]" />
                                <span className="truncate">{folder.name}</span>
                              </span>
                              <span className="text-[11px] text-[#878175] tabular-nums ml-2 shrink-0">
                                {folder.missingCount > 0 ? (
                                  <span className="text-[#9E5A36]">
                                    {folder.docCount - folder.missingCount}/{folder.docCount}
                                  </span>
                                ) : (
                                  folder.docCount
                                )}
                              </span>
                            </button>
                            <button
                              onClick={() => setConfirmRemoveFolderId(folder.id)}
                              title="Remove folder from library…"
                              className="absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded text-[#9A9488] opacity-0 group-hover:opacity-100 hover:text-[#9E3D2E] transition-opacity"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Collections */}
        <div>
          <div className="flex items-center justify-between px-1.5 mb-1">
            <button
              onClick={() => setCollectionsOpen((v) => !v)}
              className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468] hover:text-[#1C1B18]"
            >
              {collectionsOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Collections
            </button>
            <button
              onClick={() => {
                setCollectionsOpen(true);
                setAddingCollection(true);
              }}
              title="New collection"
              className="p-0.5 rounded text-[#7A7468] hover:text-[#1C1B18] hover:bg-black/[0.05]"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {collectionsOpen && (
            <div className="space-y-0.5">
              {collections.map((col) => {
                const count = documents.filter((d) => d.collectionId === col.id).length;
                const active = activeView === 'library' && selectedCollectionId === col.id;
                return (
                  <button
                    key={col.id}
                    onClick={() => {
                      onSelectView('library');
                      onSelectCollection(active ? null : col.id);
                      if (!active) clearFolder();
                      if (starredOnly) onToggleStarredOnly();
                      onCloseMobile();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between px-2 py-1.5 rounded-md text-[13px] transition-colors',
                      active
                        ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
                        : 'text-[#423F38] hover:bg-black/[0.04]'
                    )}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <span
                        className="w-2 h-2 rounded-[2px] shrink-0"
                        style={{ backgroundColor: col.color }}
                      />
                      <span className="truncate">{col.name}</span>
                    </span>
                    <span className="text-[11px] text-[#878175] tabular-nums ml-2">{count}</span>
                  </button>
                );
              })}
              {addingCollection && (
                <form onSubmit={handleCreateCol} className="px-1 pt-1">
                  <input
                    autoFocus
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    onBlur={() => {
                      if (!newColName.trim()) setAddingCollection(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setNewColName('');
                        setAddingCollection(false);
                      }
                    }}
                    placeholder="Collection name…"
                    className="w-full h-7 px-2 rounded bg-white border border-[#23423A]/40 text-[12.5px] focus:outline-none focus:ring-2 focus:ring-[#23423A]/20"
                  />
                </form>
              )}
            </div>
          )}
        </div>

        {/* Formats */}
        <div>
          <button
            onClick={() => setFormatsOpen((v) => !v)}
            className="flex items-center gap-1 px-1.5 mb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468] hover:text-[#1C1B18]"
          >
            {formatsOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            Formats
          </button>
          {formatsOpen && (
            <div className="space-y-0.5">
              {(['epub', 'pdf', 'docx', 'pptx', 'xlsx'] as DocFormat[]).map((fmt) => {
                const Icon = FORMAT_ICONS[fmt];
                const meta = FORMAT_META[fmt];
                const active = activeView === 'library' && selectedFormat === fmt;
                return (
                  <button
                    key={fmt}
                    onClick={() => {
                      onSelectView('library');
                      onSelectFormat(active ? 'all' : fmt);
                      if (!active) clearFolder();
                      if (starredOnly) onToggleStarredOnly();
                      onCloseMobile();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between px-2 py-1 rounded-md text-[12.5px] transition-colors',
                      active
                        ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
                        : 'text-[#524E46] hover:bg-black/[0.04]'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="w-3.5 h-3.5 text-[#7A7468]" />
                      <span className="font-mono text-[11.5px]">{meta.label}</span>
                      <span className="text-[11px] text-[#8A857A]">{meta.group}</span>
                    </span>
                    <span className="text-[11px] text-[#878175] tabular-nums">{formatCounts[fmt]}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Tags */}
        {tagCounts.length > 0 && (
          <div>
            <button
              onClick={() => setTagsOpen((v) => !v)}
              className="flex items-center gap-1 px-1.5 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7A7468] hover:text-[#1C1B18]"
            >
              {tagsOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Tags
            </button>
            {tagsOpen && (
              <div className="flex flex-wrap gap-1 px-1">
                {tagCounts.map(([tag, count]) => {
                  const active = activeView === 'library' && selectedTag === tag;
                  return (
                    <button
                      key={tag}
                      onClick={() => {
                        onSelectView('library');
                        onSelectTag(active ? null : tag);
                        if (!active) clearFolder();
                        if (starredOnly) onToggleStarredOnly();
                        onCloseMobile();
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-[3px] rounded-full text-[11px] border transition-colors',
                        active
                          ? 'bg-[#23423A] text-[#FAF9F6] border-[#23423A]'
                          : 'bg-white/60 text-[#57534A] border-[#DFDBD1] hover:bg-white hover:border-[#CBC5B8]'
                      )}
                    >
                      <span>#{tag}</span>
                      <span className={cn('text-[10px] tabular-nums', active ? 'text-white/70' : 'text-[#9A9488]')}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="p-2.5 pt-2 border-t border-[#E3DFD5] shrink-0">
        <NavItem
          icon={Settings}
          label="Settings"
          active={activeView === 'settings'}
          onClick={() => {
            onSelectView('settings');
            onCloseMobile();
          }}
        />
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop rail */}
      {!collapsed && <div className="hidden lg:block h-full shrink-0">{content}</div>}

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full shadow-2xl">{content}</div>
        </div>
      )}
    </>
  );
};

function NavItem({
  icon: Icon,
  label,
  count,
  active,
  onClick,
}: {
  icon: React.FC<{ className?: string }>;
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full flex items-center justify-between px-2 py-1.5 rounded-md text-[13px] transition-colors',
        active
          ? 'bg-[#E6ECE9] text-[#1B342D] font-medium'
          : 'text-[#3D3A34] hover:bg-black/[0.04]'
      )}
    >
      <span className="flex items-center gap-2.5">
        <Icon className={cn('w-4 h-4', active ? 'text-[#23423A]' : 'text-[#757065]')} />
        <span>{label}</span>
      </span>
      {typeof count === 'number' && (
        <span
          className={cn(
            'text-[11px] tabular-nums',
            active ? 'text-[#23423A]/80 font-medium' : 'text-[#8A857A]'
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}
