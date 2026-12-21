import React, { useRef, useState } from 'react';
import {
  AlignJustify,
  Archive,
  BookOpen,
  Check,
  Database,
  FileJson,
  FileText,
  FileUp,
  Grid2x2,
  Keyboard,
  Library,
  List,
  Loader2,
  Menu,
  PanelLeftOpen,
  RotateCcw,
  ShieldCheck,
  Type,
  X,
} from 'lucide-react';
import type {
  CitationStyle,
  LibraryLayout,
  LibrarySort,
  PdfViewMode,
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
  ReaderWidth,
} from '../types';
import type { PersistedState } from '../api';
import { isDesktop, pickBackupFile, readTextFile } from '../api';
import { DEFAULT_READER_SETTINGS } from '../data/defaults';
import { parseWorkspaceBackup, type BackupSummary } from '../utils/backup';
import { cn } from '../utils/cn';

export interface SettingsStats {
  documents: number;
  annotations: number;
  bookmarks: number;
  notes: number;
  collections: number;
  folders: number;
}

interface SettingsViewProps {
  settings: ReaderSettings;
  stats: SettingsStats;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenMobileSidebar: () => void;
  onUpdateSettings: (patch: Partial<ReaderSettings>) => void;
  onResetSettings: () => void;
  onToast: (text: string) => void;
  onExportBackup: () => Promise<void> | void;
  onRestoreBackup: (state: PersistedState) => Promise<void> | void;
}

const FONT_CLASS: Record<ReaderFont, string> = {
  newsreader: 'font-serif',
  'source-serif': 'font-serif-alt',
  inter: 'font-sans',
};

const PREVIEW_WIDTH: Record<ReaderWidth, string> = {
  narrow: 'max-w-[330px]',
  comfortable: 'max-w-[440px]',
  wide: 'max-w-[580px]',
};

const THEMES: { id: ReaderTheme; label: string; hint: string; bg: string; fg: string }[] = [
  { id: 'paper', label: 'Paper', hint: 'Crisp white pages', bg: '#FCFBF8', fg: '#1C1B18' },
  { id: 'sepia', label: 'Sepia', hint: 'Warm, low glare', bg: '#F4ECD8', fg: '#2E251A' },
  { id: 'night', label: 'Night', hint: 'Dim, easy on the eyes', bg: '#171715', fg: '#E6E3DC' },
];

const FONTS: { id: ReaderFont; label: string; family: string }[] = [
  { id: 'newsreader', label: 'Editorial', family: 'Newsreader' },
  { id: 'source-serif', label: 'Classic', family: 'Source Serif 4' },
  { id: 'inter', label: 'Sans', family: 'Inter' },
];

const LINE_SPACING = [
  { value: '1.5', label: 'Tight' },
  { value: '1.72', label: 'Calm' },
  { value: '1.92', label: 'Airy' },
];

const MEASURES: { value: ReaderWidth; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'comfortable', label: 'Mid' },
  { value: 'wide', label: 'Wide' },
];

const CITATION_STYLES: { value: CitationStyle; label: string }[] = [
  { value: 'apa', label: 'APA' },
  { value: 'mla', label: 'MLA' },
  { value: 'chicago', label: 'Chicago' },
  { value: 'bibtex', label: 'BibTeX' },
];

const SORT_OPTIONS: { value: LibrarySort; label: string }[] = [
  { value: 'recent', label: 'Recently opened' },
  { value: 'title', label: 'Title (A–Z)' },
  { value: 'author', label: 'Author (A–Z)' },
  { value: 'progress', label: 'Reading progress' },
  { value: 'annotations', label: 'Most annotated' },
];

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['Ctrl', 'K'], label: 'Search the whole library' },
  { keys: ['Ctrl', 'F'], label: 'Find inside the open document' },
  { keys: ['[', ']'], label: 'Show or hide sidebar and inspector' },
  { keys: ['←', '→'], label: 'Previous or next chapter / page' },
  { keys: ['Ctrl', ','], label: 'Open Settings' },
  { keys: ['Esc'], label: 'Close search, popovers and dialogs' },
];

/* ---------------- Small building blocks ---------------- */

const SectionCard: React.FC<{
  icon: React.FC<{ className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}> = ({ icon: Icon, title, description, action, children }) => (
  <section className="rounded-2xl bg-white border border-[#E3DFD5] shadow-[0_1px_2px_rgba(28,27,24,0.03)] overflow-hidden">
    <div className="flex items-start justify-between gap-3 px-4 sm:px-5 pt-4 pb-3.5">
      <div className="flex items-start gap-3 min-w-0">
        <span className="w-8 h-8 rounded-lg bg-[#F3F0EA] text-[#23423A] flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold text-[#1C1B18] leading-5">{title}</h2>
          {description && (
            <p className="text-[12px] text-[#7A7468] leading-relaxed mt-0.5">{description}</p>
          )}
        </div>
      </div>
      {action && <div className="shrink-0 pt-0.5">{action}</div>}
    </div>
    <div className="px-4 sm:px-5 pb-1 border-t border-[#EFECE4]">{children}</div>
  </section>
);

const Row: React.FC<{
  label: string;
  hint?: string;
  children?: React.ReactNode;
  /** Wider controls that should sit under the label on narrow windows. */
  wide?: boolean;
}> = ({ label, hint, children, wide = false }) => (
  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 py-3.5 border-b border-[#EFECE4] last:border-b-0">
    <div className="min-w-0 max-w-[430px]">
      <div className="text-[13px] font-medium text-[#1C1B18]">{label}</div>
      {hint && <p className="text-[12px] text-[#7A7468] leading-relaxed mt-0.5">{hint}</p>}
    </div>
    {children && (
      <div
        className={cn(
          'flex items-center gap-2 flex-wrap shrink-0',
          wide && 'w-full sm:w-auto sm:justify-end'
        )}
      >
        {children}
      </div>
    )}
  </div>
);

const Toggle: React.FC<{
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cn(
      'relative inline-flex h-[22px] w-[38px] items-center rounded-full border transition-colors shrink-0',
      checked ? 'bg-[#23423A] border-[#23423A]' : 'bg-[#E9E5DC] border-[#D6D1C5]'
    )}
  >
    <span
      className={cn(
        'inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.25)] transition-transform duration-150',
        checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
      )}
    />
  </button>
);

function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: React.ReactNode; title?: string }[];
  onChange: (value: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center p-0.5 rounded-lg bg-[#F3F0EA] border border-[#E5E0D6]"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          onClick={() => onChange(option.value)}
          className={cn(
            'inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[6px] text-[12px] whitespace-nowrap border transition-colors',
            value === option.value
              ? 'bg-white text-[#1C1B18] font-medium border-[#E1DCD1] shadow-[0_1px_2px_rgba(28,27,24,0.08)]'
              : 'text-[#6E695E] hover:text-[#1C1B18] border-transparent'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Settings view ---------------- */

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  stats,
  sidebarCollapsed,
  onExpandSidebar,
  onOpenMobileSidebar,
  onUpdateSettings,
  onResetSettings,
  onToast,
  onExportBackup,
  onRestoreBackup,
}) => {
  const [exporting, setExporting] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{
    state: PersistedState;
    summary: BackupSummary;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isNight = settings.theme === 'night';
  const spacingKey =
    Math.abs(settings.lineHeight - 1.5) < 0.05
      ? '1.5'
      : Math.abs(settings.lineHeight - 1.92) < 0.05
        ? '1.92'
        : '1.72';

  const resetAppearance = () => {
    onUpdateSettings({
      theme: DEFAULT_READER_SETTINGS.theme,
      font: DEFAULT_READER_SETTINGS.font,
      fontSize: DEFAULT_READER_SETTINGS.fontSize,
      lineHeight: DEFAULT_READER_SETTINGS.lineHeight,
      width: DEFAULT_READER_SETTINGS.width,
      justifyText: DEFAULT_READER_SETTINGS.justifyText,
      dropCaps: DEFAULT_READER_SETTINGS.dropCaps,
    });
    onToast('Reading appearance reset to defaults');
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await onExportBackup();
    } finally {
      setExporting(false);
    }
  };

  const acceptBackupText = (raw: string) => {
    try {
      setPendingRestore(parseWorkspaceBackup(raw));
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error));
    }
  };

  const handlePickBackup = async () => {
    if (!isDesktop) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const path = await pickBackupFile();
      if (!path) return;
      const raw = await readTextFile(path);
      acceptBackupText(raw);
    } catch (error) {
      onToast(`Could not open that backup: ${String(error)}`);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    setRestoring(true);
    try {
      await onRestoreBackup(pendingRestore.state);
      setPendingRestore(null);
    } catch (error) {
      onToast(`Could not restore backup: ${String(error)}`);
    } finally {
      setRestoring(false);
    }
  };

  const statTiles: { label: string; value: number }[] = [
    { label: 'Documents', value: stats.documents },
    { label: 'Highlights', value: stats.annotations },
    { label: 'Bookmarks', value: stats.bookmarks },
    { label: 'Notes', value: stats.notes },
    { label: 'Collections', value: stats.collections },
    { label: 'Folders', value: stats.folders },
  ];

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 bg-[#FAF9F6]">
      <header
        data-view-header
        data-tauri-drag-region="deep"
        className="h-12 px-4 sm:px-6 border-b border-[#E3DFD5] flex items-center justify-between gap-3 shrink-0 bg-[#FAF9F6]/95 backdrop-blur-sm"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onOpenMobileSidebar}
            className="lg:hidden p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
            aria-label="Open navigation"
          >
            <Menu className="w-4 h-4" />
          </button>
          {sidebarCollapsed && (
            <button
              onClick={onExpandSidebar}
              title="Expand sidebar ([)"
              className="hidden lg:flex p-1.5 -ml-1.5 rounded-md text-[#5C584F] hover:bg-black/[0.05]"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}
          <h1 className="font-serif text-[20px] font-medium tracking-[-0.015em] text-[#1C1B18] truncate">
            Settings
          </h1>
        </div>
        <span className="hidden md:inline text-[11.5px] text-[#878175] pr-1">
          Changes apply immediately and are saved automatically
        </span>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[860px] mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-16 space-y-5">
          {/* 1 — Reading appearance */}
          <SectionCard
            icon={Type}
            title="Reading appearance"
            description="How books, documents and slides look inside the reader."
            action={
              <button
                type="button"
                onClick={resetAppearance}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-[#E0DBD1] bg-white hover:bg-[#F6F3EE] text-[11.5px] font-medium text-[#524E46] transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            }
          >
            <div className="py-4">
              <div
                className={cn(
                  'reader-surface-' + settings.theme,
                  'rounded-xl border border-[#E6E1D8] overflow-hidden relative transition-colors duration-200'
                )}
                style={{ backgroundColor: 'var(--r-bg)' }}
              >
                <span
                  className="absolute top-3 right-3.5 font-mono text-[9.5px] uppercase tracking-[0.12em]"
                  style={{ color: 'var(--r-ink-muted)' }}
                >
                  Preview
                </span>
                <div
                  className={cn(
                    'mx-auto px-5 sm:px-8 py-6 transition-all duration-200',
                    PREVIEW_WIDTH[settings.width],
                    FONT_CLASS[settings.font]
                  )}
                  style={{
                    fontSize: `${settings.fontSize}px`,
                    lineHeight: settings.lineHeight,
                    color: 'var(--r-ink)',
                  }}
                >
                  <div
                    className="font-mono text-[10px] uppercase tracking-[0.14em] mb-2"
                    style={{ color: 'var(--r-ink-muted)' }}
                  >
                    Chapter IV · Page 87
                  </div>
                  <p
                    className={cn(
                      'mb-4',
                      settings.justifyText && 'text-justify hyphens-auto',
                      settings.dropCaps && 'epub-dropcap'
                    )}
                  >
                    The quiet room slowly filled with afternoon light as she turned another page.
                    Every book opens twice — once to the reader, and once again in memory.
                  </p>
                  <p
                    className={cn(
                      'pl-3.5 border-l-2 italic text-[0.9em]',
                      settings.justifyText && 'text-justify hyphens-auto'
                    )}
                    style={{
                      borderColor: isNight ? '#69A892' : '#23423A',
                      color: 'var(--r-ink-muted)',
                    }}
                  >
                    “A library is not a luxury but one of the necessities of life.”
                  </p>
                </div>
              </div>
            </div>

            <Row label="Page theme" hint="Surface colour used for the reading area." wide>
              <div className="grid grid-cols-3 gap-2 w-full sm:w-[320px]">
                {THEMES.map((theme) => {
                  const active = settings.theme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      title={theme.hint}
                      onClick={() => onUpdateSettings({ theme: theme.id })}
                      className={cn(
                        'rounded-lg border p-1.5 text-left transition-all',
                        active
                          ? 'border-[#23423A] ring-2 ring-[#23423A]/15'
                          : 'border-[#E0DBD1] hover:border-[#C9C3B6]'
                      )}
                    >
                      <div
                        className="h-11 rounded-md flex flex-col justify-center gap-1 px-2.5 border border-black/[0.04]"
                        style={{ backgroundColor: theme.bg }}
                      >
                        <span
                          className="h-[3px] w-8 rounded-full"
                          style={{ backgroundColor: theme.fg, opacity: 0.75 }}
                        />
                        <span
                          className="h-[2px] w-11 rounded-full"
                          style={{ backgroundColor: theme.fg, opacity: 0.32 }}
                        />
                        <span
                          className="h-[2px] w-7 rounded-full"
                          style={{ backgroundColor: theme.fg, opacity: 0.32 }}
                        />
                      </div>
                      <div className="flex items-center justify-between mt-1.5 px-0.5">
                        <span className="text-[11.5px] font-medium text-[#1C1B18]">
                          {theme.label}
                        </span>
                        {active && <Check className="w-3 h-3 text-[#23423A]" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Row>

            <Row label="Typeface" hint="Font family for reflowable books and clean documents." wide>
              <div className="grid grid-cols-3 gap-2 w-full sm:w-[320px]">
                {FONTS.map((font) => {
                  const active = settings.font === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      title={font.family}
                      onClick={() => onUpdateSettings({ font: font.id })}
                      className={cn(
                        'h-[52px] rounded-lg border px-2 flex flex-col items-center justify-center gap-0.5 transition-all',
                        FONT_CLASS[font.id],
                        active
                          ? 'border-[#23423A] bg-[#F2F6F4] text-[#1B342D] ring-2 ring-[#23423A]/15'
                          : 'border-[#E0DBD1] text-[#3D3A34] hover:bg-[#FAF8F3]'
                      )}
                    >
                      <span className="text-[16px] leading-none">Aa</span>
                      <span className="text-[10.5px] font-sans opacity-75">{font.label}</span>
                    </button>
                  );
                })}
              </div>
            </Row>

            <Row label="Text size" hint="Base size of body text, from 14 to 23 px.">
              <div className="flex items-center gap-0.5 bg-[#F3F0EA] border border-[#E5E0D6] rounded-lg p-0.5">
                <button
                  type="button"
                  disabled={settings.fontSize <= 14}
                  onClick={() =>
                    onUpdateSettings({ fontSize: Math.max(14, settings.fontSize - 1) })
                  }
                  title="Smaller text"
                  className="w-8 h-7 rounded-md hover:bg-white text-[11.5px] font-medium text-[#3D3A34] disabled:opacity-35 transition-colors"
                >
                  A−
                </button>
                <span className="w-11 text-center font-mono text-[12px] tabular-nums text-[#1C1B18]">
                  {settings.fontSize}px
                </span>
                <button
                  type="button"
                  disabled={settings.fontSize >= 23}
                  onClick={() =>
                    onUpdateSettings({ fontSize: Math.min(23, settings.fontSize + 1) })
                  }
                  title="Larger text"
                  className="w-8 h-7 rounded-md hover:bg-white text-[12.5px] font-medium text-[#3D3A34] disabled:opacity-35 transition-colors"
                >
                  A+
                </button>
              </div>
            </Row>

            <Row label="Line spacing" hint="Vertical rhythm between lines of text.">
              <Segmented
                ariaLabel="Line spacing"
                value={spacingKey}
                options={LINE_SPACING}
                onChange={(value) => onUpdateSettings({ lineHeight: Number(value) })}
              />
            </Row>

            <Row label="Measure" hint="How wide the text column is allowed to grow.">
              <Segmented
                ariaLabel="Text measure"
                value={settings.width}
                options={MEASURES}
                onChange={(value) => onUpdateSettings({ width: value })}
              />
            </Row>

            <Row
              label="Justify text"
              hint="Align body text to both margins in EPUB chapters and clean Word views."
            >
              <Toggle
                label="Justify text"
                checked={settings.justifyText}
                onChange={(value) => onUpdateSettings({ justifyText: value })}
              />
            </Row>

            <Row
              label="Drop caps"
              hint="Start a chapter's opening paragraph with a decorative drop cap."
            >
              <Toggle
                label="Drop caps"
                checked={settings.dropCaps}
                onChange={(value) => onUpdateSettings({ dropCaps: value })}
              />
            </Row>
          </SectionCard>

          {/* 2 — Reader behaviour */}
          <SectionCard
            icon={BookOpen}
            title="Reader behaviour"
            description="Navigation and how each document format is presented."
          >
            <Row
              label="Turn pages with arrow keys"
              hint="Use ← and → in the reader to move between chapters, pages and slides."
            >
              <Toggle
                label="Turn pages with arrow keys"
                checked={settings.keyboardPageTurn}
                onChange={(value) => onUpdateSettings({ keyboardPageTurn: value })}
              />
            </Row>

            <Row
              label="Show speaker notes"
              hint="Display presenter notes beneath slides in PowerPoint decks."
            >
              <Toggle
                label="Show speaker notes"
                checked={settings.showSpeakerNotes}
                onChange={(value) => onUpdateSettings({ showSpeakerNotes: value })}
              />
            </Row>

            <Row
              label="Clean reading view for Word documents"
              hint="Ignore the printed page layout and reflow .docx files in your reading typeface."
            >
              <Toggle
                label="Clean reading view for Word documents"
                checked={settings.docxCleanMode}
                onChange={(value) => onUpdateSettings({ docxCleanMode: value })}
              />
            </Row>

            <Row
              label="PDF default view"
              hint="Rendered page shows the original layout; extracted text is selectable and annotatable."
            >
              <Segmented
                ariaLabel="PDF default view"
                value={settings.pdfView}
                options={[
                  { value: 'page' as PdfViewMode, label: 'Rendered page', title: 'Actual PDF layout' },
                  { value: 'text' as PdfViewMode, label: 'Extracted text', title: 'Selectable text' },
                ]}
                onChange={(value) => onUpdateSettings({ pdfView: value })}
              />
            </Row>

            <Row
              label="PDF zoom"
              hint="Manual magnification of rendered PDF pages. The reader toolbar also has Fit (whole page) and Width modes."
            >
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min={50}
                  max={250}
                  step={5}
                  value={Math.min(250, Math.max(50, settings.pdfZoom))}
                  onChange={(e) =>
                    onUpdateSettings({ pdfZoom: Number(e.target.value), pdfFitMode: 'custom' })
                  }
                  aria-label="PDF zoom"
                  className="w-36 sm:w-44 accent-[#23423A] cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-[12px] tabular-nums text-[#1C1B18]">
                  {settings.pdfZoom}%
                </span>
              </div>
            </Row>
          </SectionCard>

          {/* 3 — Library */}
          <SectionCard
            icon={Library}
            title="Library"
            description="Defaults for browsing and organising your documents."
          >
            <Row label="Default layout" hint="How the library lists your documents when it opens.">
              <Segmented
                ariaLabel="Default library layout"
                value={settings.libraryLayout}
                options={[
                  {
                    value: 'grid' as LibraryLayout,
                    label: (
                      <>
                        <Grid2x2 className="w-3.5 h-3.5" />
                        Grid
                      </>
                    ),
                  },
                  {
                    value: 'list' as LibraryLayout,
                    label: (
                      <>
                        <List className="w-3.5 h-3.5" />
                        List
                      </>
                    ),
                  },
                ]}
                onChange={(value) => onUpdateSettings({ libraryLayout: value })}
              />
            </Row>

            <Row label="Default sort order" hint="The ordering applied when the library opens.">
              <div className="relative flex items-center">
                <select
                  value={settings.librarySort}
                  onChange={(e) => onUpdateSettings({ librarySort: e.target.value as LibrarySort })}
                  aria-label="Default sort order"
                  className="h-8 pl-3 pr-8 rounded-lg bg-white border border-[#DED9CE] text-[12.5px] text-[#1C1B18] focus:outline-none focus:border-[#23423A]/50 focus:ring-2 focus:ring-[#23423A]/10"
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </Row>

            <Row
              label="Citation style"
              hint="Format used by “Copy citation” in document details and the reader inspector."
            >
              <Segmented
                ariaLabel="Citation style"
                value={settings.citationStyle}
                options={CITATION_STYLES}
                onChange={(value) => onUpdateSettings({ citationStyle: value })}
              />
            </Row>

            <Row
              label="Continue Reading spotlight"
              hint="Show the most recent books at the top of the unfiltered library."
            >
              <Toggle
                label="Continue Reading spotlight"
                checked={settings.continueReading}
                onChange={(value) => onUpdateSettings({ continueReading: value })}
              />
            </Row>

            <Row
              label="Confirm before removing documents"
              hint="Ask for confirmation before a document leaves the library. Files on disk are never touched."
            >
              <Toggle
                label="Confirm before removing documents"
                checked={settings.confirmRemoveDocument}
                onChange={(value) => onUpdateSettings({ confirmRemoveDocument: value })}
              />
            </Row>
          </SectionCard>

          {/* 4 — Data & backups */}
          <SectionCard
            icon={Database}
            title="Data & backups"
            description="Everything stays on this computer. Backups let you move or safeguard it."
          >
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 py-4">
              {statTiles.map((tile) => (
                <div
                  key={tile.label}
                  className="rounded-lg bg-[#FAF9F6] border border-[#EAE6DC] px-3 py-2.5"
                >
                  <div className="text-[17px] font-serif font-medium text-[#1C1B18] tabular-nums leading-none">
                    {tile.value}
                  </div>
                  <div className="text-[10.5px] uppercase tracking-[0.06em] text-[#878175] mt-1.5">
                    {tile.label}
                  </div>
                </div>
              ))}
            </div>

            <Row
              label="Export backup"
              hint="Save documents, highlights, bookmarks, notes, collections and settings as one JSON file."
            >
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={exporting}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#D8D3C8] bg-white hover:bg-[#F6F3EE] text-[12.5px] font-medium text-[#1C1B18] disabled:opacity-50 transition-colors"
              >
                {exporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Archive className="w-3.5 h-3.5 text-[#5C584F]" />
                )}
                {exporting ? 'Preparing…' : 'Export backup'}
              </button>
            </Row>

            <Row
              label="Restore from backup"
              hint="Replace the current library with a backup file. You will be asked to confirm first."
            >
              <button
                type="button"
                onClick={() => void handlePickBackup()}
                disabled={restoring}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#D8D3C8] bg-white hover:bg-[#F6F3EE] text-[12.5px] font-medium text-[#1C1B18] disabled:opacity-50 transition-colors"
              >
                <FileUp className="w-3.5 h-3.5 text-[#5C584F]" />
                Restore backup…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void file
                    .text()
                    .then(acceptBackupText)
                    .catch((error) => onToast(`Could not read that file: ${String(error)}`));
                }}
              />
            </Row>

            {pendingRestore && (
              <div className="mb-4 rounded-xl border border-[#E6D3B4] bg-[#FBF6EA] p-3.5 animate-pop">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <FileJson className="w-4 h-4 text-[#8A6420] mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold text-[#3F2F12]">
                        Replace the current library with this backup?
                      </p>
                      <p className="text-[12px] text-[#6B5527] leading-relaxed mt-0.5">
                        {pendingRestore.summary.exportedAt
                          ? `Exported ${pendingRestore.summary.exportedAt.slice(0, 10)} · `
                          : ''}
                        {pendingRestore.summary.documents} documents,{' '}
                        {pendingRestore.summary.annotations} highlights,{' '}
                        {pendingRestore.summary.notes} notes, {pendingRestore.summary.bookmarks}{' '}
                        bookmarks.
                      </p>
                      <p className="text-[11.5px] text-[#7A6233] leading-relaxed mt-1">
                        Your current library, highlights and notes will be replaced. Files on disk
                        are not touched. Export a backup first if you are unsure.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingRestore(null)}
                    className="p-1 rounded text-[#8A7443] hover:text-[#3F2F12] hover:bg-black/[0.05] shrink-0"
                    aria-label="Cancel restore"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-2 mt-3 pl-[26px]">
                  <button
                    type="button"
                    onClick={() => void handleConfirmRestore()}
                    disabled={restoring}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#23423A] hover:bg-[#1B342D] text-white text-[12.5px] font-medium disabled:opacity-50 transition-colors"
                  >
                    {restoring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {restoring ? 'Restoring…' : 'Restore backup'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingRestore(null)}
                    disabled={restoring}
                    className="h-8 px-3 rounded-lg border border-[#DCCBA8] bg-white hover:bg-[#FBF7EE] text-[12.5px] text-[#4F3E1C] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-start gap-2.5 py-3.5 border-t border-[#EFECE4] text-[12px] text-[#7A7468] leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-[#23423A] mt-0.5 shrink-0" />
              {isDesktop ? (
                <p>
                  Quire keeps your library, highlights and settings in a local database on this
                  computer. Your documents are read in place and never copied, moved or uploaded.
                </p>
              ) : (
                <p>
                  This browser build stores your library in local browser storage. Use{' '}
                  <span className="font-medium text-[#524E46]">Export backup</span> to move it to
                  another browser or computer.
                </p>
              )}
            </div>
          </SectionCard>

          {/* 5 — Shortcuts & about */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
            <div className="lg:col-span-3">
              <SectionCard
                icon={Keyboard}
                title="Keyboard shortcuts"
                description="Work faster without leaving the page."
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
                  {SHORTCUTS.map((shortcut) => (
                    <div
                      key={shortcut.label}
                      className="flex items-center justify-between gap-3 py-2.5 border-b border-[#EFECE4] last:border-b-0 sm:[&:nth-last-child(2)]:border-b-0"
                    >
                      <span className="text-[12.5px] text-[#423F38]">{shortcut.label}</span>
                      <span className="flex items-center gap-1 shrink-0">
                        {shortcut.keys.map((key) => (
                          <kbd
                            key={key}
                            className="font-mono text-[10.5px] text-[#524E46] bg-[#F3F0EA] border border-[#E0DCD2] rounded px-1.5 py-[2px] leading-none"
                          >
                            {key}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </SectionCard>
            </div>

            <div className="lg:col-span-2 flex">
              <SectionCard icon={FileText} title="About Quire" description="Version 0.1.0">
                <div className="py-3.5 space-y-3">
                  <p className="text-[12px] text-[#6E695E] leading-relaxed">
                    A calm reading and knowledge workspace for EPUB, PDF, Word, PowerPoint and
                    spreadsheets — with highlights, bookmarks, a notebook and full-text search.
                  </p>
                  <div className="flex items-center gap-2 text-[11.5px] text-[#878175]">
                    <AlignJustify className="w-3.5 h-3.5" />
                    Built for focused, long-form reading.
                  </div>
                </div>
                <div className="py-3.5 border-t border-[#EFECE4]">
                  <button
                    type="button"
                    onClick={onResetSettings}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#E6C9C1] bg-[#FCF6F4] hover:bg-[#F8ECE8] text-[12.5px] font-medium text-[#8A3A2C] transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset all settings
                  </button>
                  <p className="text-[11.5px] text-[#8A857A] leading-relaxed mt-2">
                    Restores every option on this page to its default. Your library, highlights
                    and notes are not affected.
                  </p>
                </div>
              </SectionCard>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
