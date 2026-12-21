import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  MessageSquarePlus,
  Minus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type { Annotation, InDocMatch, LibraryDocument } from '../types';
import { HIGHLIGHT_META } from '../utils/text';
import { cn } from '../utils/cn';

const MIN_ZOOM = 40;
const MAX_ZOOM = 250;

interface SpreadsheetViewProps {
  doc: LibraryDocument;
  sectionIndex: number;
  selectedCell: { row: number; col: number };
  onSelectCell: (cell: { row: number; col: number }) => void;
  annotations: Annotation[];
  searchMatches: InDocMatch[];
  activeSearchMatchId?: string;
  pulsingAnnotationId: string | null;
  onSelectSheet: (idx: number) => void;
  onAnnotateCell: (sheetIdx: number, rowIdx: number, colIdx: number) => void;
  onOpenAnnotation: (ann: Annotation) => void;
}

type SortDir = 'asc' | 'desc';
interface SortState {
  col: number;
  dir: SortDir;
}

/** Selection range in displayed-row coordinates; `anchorRow` is the original row. */
interface RangeState {
  anchorRow: number;
  anchorCol: number;
  anchorDisplayRow: number;
  focusRow: number;
  focusCol: number;
}

const numFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function parseNumeric(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let cleaned = trimmed.replace(/[\s,]/g, '').replace(/^[$€£¥]/, '');
  let percent = false;
  if (cleaned.endsWith('%')) {
    percent = true;
    cleaned = cleaned.slice(0, -1);
  }
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return percent ? value / 100 : value;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
    return;
  } catch {
    // Fall back to a temporary textarea below.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch {
    // Ignore clipboard failures (for example when unfocused).
  }
}

/**
 * Full-area spreadsheet workspace: filter bar, formula bar, Excel-style grid
 * with sticky headers, drag/shift range selection with status-bar statistics,
 * copy, column sorting, sheet tabs and zoom (buttons, Fit, Ctrl + wheel).
 */
export const SpreadsheetView: React.FC<SpreadsheetViewProps> = ({
  doc,
  sectionIndex,
  selectedCell,
  onSelectCell,
  annotations,
  searchMatches,
  activeSearchMatchId,
  pulsingAnnotationId,
  onSelectSheet,
  onAnnotateCell,
  onOpenAnnotation,
}) => {
  const sheet = doc.sheets?.[sectionIndex];
  const [zoom, setZoom] = useState(100);
  const [filterText, setFilterText] = useState('');
  const [sort, setSort] = useState<SortState | null>(null);
  const [range, setRange] = useState<RangeState | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const draggingRef = useRef(false);

  const clampZoom = (value: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value)));

  // Reset zoom when switching documents; reset view/search state per sheet.
  useEffect(() => {
    setZoom(100);
  }, [doc.id]);

  useEffect(() => {
    setFilterText('');
    setSort(null);
    setRange(null);
    setCopied(null);
  }, [doc.id, sectionIndex]);

  // Clear range selection when the view changes (filter/sort reorder rows).
  useEffect(() => {
    setRange(null);
  }, [filterText, sort?.col, sort?.dir]);

  // Copied feedback auto-dismiss.
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // End drag-selection on mouseup anywhere.
  useEffect(() => {
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('mouseup', onUp);
    return () => window.removeEventListener('mouseup', onUp);
  }, []);

  // Ctrl / ⌘ + mouse wheel zooms the grid without scrolling the page.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => clampZoom(z + (e.deltaY < 0 ? 10 : -10)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [sheet?.id]);

  const headerRowCount = useMemo(() => {
    if (!sheet || sheet.rows.length === 0) return 0;
    return sheet.rows[0].some((c) => c.highlight === 'header' || c.bold) ? 1 : 0;
  }, [sheet]);

  const displayRows = useMemo(() => {
    if (!sheet) return [];
    const all = sheet.rows.map((row, originalIndex) => ({ row, originalIndex }));
    const header = all.slice(0, headerRowCount);
    let data = all.slice(headerRowCount);
    const q = filterText.trim().toLowerCase();
    if (q) {
      data = data.filter((item) =>
        item.row.some(
          (cell) =>
            (cell.value || '').toLowerCase().includes(q) ||
            (cell.formula || '').toLowerCase().includes(q)
        )
      );
    }
    if (sort) {
      const { col, dir } = sort;
      const direction = dir === 'asc' ? 1 : -1;
      data = [...data].sort((a, b) => {
        const av = a.row[col]?.value ?? '';
        const bv = b.row[col]?.value ?? '';
        const an = parseNumeric(av);
        const bn = parseNumeric(bv);
        if (an !== null && bn !== null) return (an - bn) * direction;
        if (av === '' && bv !== '') return 1;
        if (bv === '' && av !== '') return -1;
        return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * direction;
      });
    }
    return [...header, ...data];
  }, [sheet, headerRowCount, filterText, sort]);

  const matchBlockIds = useMemo(
    () => new Set(searchMatches.map((m) => m.blockId)),
    [searchMatches]
  );

  const visibleBlockIds = useMemo(() => {
    const set = new Set<string>();
    if (!sheet) return set;
    for (const item of displayRows) {
      sheet.columns.forEach((col, ci) => {
        if (item.row[ci]?.value || item.row[ci]?.formula) {
          set.add(`cell:${sheet.id}:${col}${item.originalIndex + 1}`);
        }
      });
    }
    return set;
  }, [displayRows, sheet]);

  const scrollToCell = useCallback((displayRowIdx: number, col: number) => {
    const target = scrollRef.current?.querySelector(
      `[data-display-row="${displayRowIdx}"][data-cell-col="${col}"]`
    ) as HTMLElement | null;
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  if (!sheet) return null;

  const rowCount = sheet.rows.length;
  const colCount = sheet.columns.length;
  const safeRow = Math.min(selectedCell.row, Math.max(0, rowCount - 1));
  const safeCol = Math.min(selectedCell.col, Math.max(0, colCount - 1));
  const selectedDisplayIdx = displayRows.findIndex((d) => d.originalIndex === safeRow);

  // Effective selection range in displayed-row coordinates. Falls back to the
  // selected cell when the stored range belongs to a different anchor.
  const clampD = (v: number) => Math.max(0, Math.min(displayRows.length - 1, v));
  const anchorDisplay =
    range && range.anchorRow === safeRow && range.anchorCol === safeCol
      ? clampD(range.anchorDisplayRow)
      : selectedDisplayIdx >= 0
        ? selectedDisplayIdx
        : 0;
  const effRange =
    range && range.anchorRow === safeRow && range.anchorCol === safeCol
      ? {
          r1: Math.min(anchorDisplay, clampD(range.focusRow)),
          r2: Math.max(anchorDisplay, clampD(range.focusRow)),
          c1: Math.min(range.anchorCol, range.focusCol),
          c2: Math.max(range.anchorCol, range.focusCol),
          focusRow: clampD(range.focusRow),
          focusCol: range.focusCol,
        }
      : {
          r1: anchorDisplay,
          r2: anchorDisplay,
          c1: safeCol,
          c2: safeCol,
          focusRow: anchorDisplay,
          focusCol: safeCol,
        };
  const isMultiCell = effRange.r1 !== effRange.r2 || effRange.c1 !== effRange.c2;

  // Statistics over the selected range (shown in the status bar).
  let rangeCount = 0;
  let rangeNumeric = 0;
  let rangeSum = 0;
  let rangeMin = Infinity;
  let rangeMax = -Infinity;
  for (let r = effRange.r1; r <= effRange.r2; r++) {
    const row = displayRows[r]?.row;
    if (!row) continue;
    for (let c = effRange.c1; c <= effRange.c2; c++) {
      const value = row[c]?.value ?? '';
      if (value.trim() === '') continue;
      rangeCount++;
      const n = parseNumeric(value);
      if (n !== null) {
        rangeNumeric++;
        rangeSum += n;
        if (n < rangeMin) rangeMin = n;
        if (n > rangeMax) rangeMax = n;
      }
    }
  }
  const rangeCellCount = (effRange.r2 - effRange.r1 + 1) * (effRange.c2 - effRange.c1 + 1);

  const curCell = sheet.rows[safeRow]?.[safeCol];
  const curRef = `${sheet.columns[safeCol]}${safeRow + 1}`;
  const curBlockId = `cell:${sheet.id}:${curRef}`;
  const curAnn = annotations.find((a) => a.blockId === curBlockId);
  const dataRowCount = Math.max(0, rowCount - headerRowCount);
  const visibleDataCount = Math.max(0, displayRows.length - headerRowCount);
  const isFiltered = filterText.trim().length > 0;
  const sheetHiddenMatches = (() => {
    if (!isFiltered) return 0;
    const prefix = `cell:${sheet.id}:`;
    return searchMatches.filter((m) => m.blockId.startsWith(prefix) && !visibleBlockIds.has(m.blockId))
      .length;
  })();

  const toggleSort = (col: number) => {
    setSort((prev) => {
      if (!prev || prev.col !== col) return { col, dir: 'asc' };
      if (prev.dir === 'asc') return { col, dir: 'desc' };
      return null;
    });
  };

  const copySelection = () => {
    const lines: string[] = [];
    for (let r = effRange.r1; r <= effRange.r2; r++) {
      const row = displayRows[r]?.row;
      if (!row) continue;
      const cells: string[] = [];
      for (let c = effRange.c1; c <= effRange.c2; c++) {
        cells.push(row[c]?.value ?? '');
      }
      lines.push(cells.join('\t'));
    }
    void copyText(lines.join('\n'));
    setCopied(
      isMultiCell
        ? `${rangeCellCount} cells copied`
        : `${curRef} copied`
    );
  };

  const fitToWidth = () => {
    const scroller = scrollRef.current;
    const table = tableRef.current;
    if (!scroller || !table) return;
    const visualTableWidth = table.getBoundingClientRect().width;
    const available = scroller.clientWidth - 2;
    if (visualTableWidth <= 0 || available <= 0) return;
    setZoom(clampZoom((zoom * available) / visualTableWidth));
  };

  const selectCell = (displayRowIdx: number, col: number) => {
    const item = displayRows[displayRowIdx];
    if (!item) return;
    const nextCol = Math.max(0, Math.min(colCount - 1, col));
    setRange({
      anchorRow: item.originalIndex,
      anchorCol: nextCol,
      anchorDisplayRow: displayRowIdx,
      focusRow: displayRowIdx,
      focusCol: nextCol,
    });
    onSelectCell({ row: item.originalIndex, col: nextCol });
  };

  const moveSelection = (
    targetDisplayRow: number,
    targetCol: number,
    extend: boolean
  ) => {
    if (displayRows.length === 0) return;
    const nextRow = Math.max(0, Math.min(displayRows.length - 1, targetDisplayRow));
    const nextCol = Math.max(0, Math.min(colCount - 1, targetCol));
    if (extend) {
      // Shift + movement extends from the existing anchor and keeps it active.
      setRange({
        anchorRow: safeRow,
        anchorCol: safeCol,
        anchorDisplayRow: anchorDisplay,
        focusRow: nextRow,
        focusCol: nextCol,
      });
      scrollToCell(nextRow, nextCol);
    } else {
      selectCell(nextRow, nextCol);
      scrollToCell(nextRow, nextCol);
    }
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      e.stopPropagation();
      copySelection();
      return;
    }
    if (displayRows.length === 0) return;
    const focusRow = effRange.focusRow;
    const focusCol = effRange.focusCol;
    const baseRow = e.shiftKey ? focusRow : anchorDisplay;
    const baseCol = e.shiftKey ? focusCol : safeCol;
    const extend = e.shiftKey;
    let nextRow = baseRow;
    let nextCol = baseCol;

    if ((e.ctrlKey || e.metaKey) && e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      moveSelection(0, 0, extend);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopPropagation();
      const first = displayRows[0];
      const lastIdx = displayRows.length - 1;
      if (!first) return;
      onSelectCell({ row: first.originalIndex, col: 0 });
      setRange({
        anchorRow: first.originalIndex,
        anchorCol: 0,
        anchorDisplayRow: 0,
        focusRow: lastIdx,
        focusCol: colCount - 1,
      });
      return;
    }

    const page = Math.max(1, Math.min(20, Math.floor((scrollRef.current?.clientHeight ?? 400) / 30)));
    switch (e.key) {
      case 'ArrowUp':
        nextRow -= 1;
        break;
      case 'ArrowDown':
      case 'Enter':
        nextRow += 1;
        break;
      case 'ArrowLeft':
        nextCol -= 1;
        break;
      case 'ArrowRight':
        nextCol += 1;
        break;
      case 'Tab':
        nextCol += e.shiftKey ? -1 : 1;
        break;
      case 'PageUp':
        nextRow -= page;
        break;
      case 'PageDown':
        nextRow += page;
        break;
      case 'Home':
        nextCol = 0;
        break;
      case 'End':
        nextCol = colCount - 1;
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        setRange({
          anchorRow: safeRow,
          anchorCol: safeCol,
          anchorDisplayRow: anchorDisplay,
          focusRow: anchorDisplay,
          focusCol: safeCol,
        });
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    moveSelection(nextRow, nextCol, extend);
  };

  const handleCellMouseDown = (
    e: React.MouseEvent,
    displayRowIdx: number,
    col: number
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    scrollRef.current?.focus({ preventScroll: true });
    const item = displayRows[displayRowIdx];
    if (!item) return;
    if (e.shiftKey) {
      setRange({
        anchorRow: safeRow,
        anchorCol: safeCol,
        anchorDisplayRow: anchorDisplay,
        focusRow: displayRowIdx,
        focusCol: col,
      });
      draggingRef.current = true;
      return;
    }
    draggingRef.current = true;
    selectCell(displayRowIdx, col);
    const bId = `cell:${sheet.id}:${sheet.columns[col]}${item.originalIndex + 1}`;
    const ann = annotations.find((a) => a.blockId === bId);
    if (ann) onOpenAnnotation(ann);
  };

  const handleCellMouseEnter = (
    e: React.MouseEvent,
    displayRowIdx: number,
    col: number
  ) => {
    if (!draggingRef.current) return;
    if ((e.buttons & 1) === 0) {
      draggingRef.current = false;
      return;
    }
    if (range && range.anchorRow === safeRow && range.anchorCol === safeCol) {
      if (range.focusRow === displayRowIdx && range.focusCol === col) return;
    }
    setRange({
      anchorRow: safeRow,
      anchorCol: safeCol,
      anchorDisplayRow: anchorDisplay,
      focusRow: displayRowIdx,
      focusCol: col,
    });
  };

  const clearView = () => {
    setFilterText('');
    setSort(null);
  };

  return (
    <div className="flex flex-col w-full h-[calc(100vh-50px)] min-h-[420px] bg-white text-[#1C1B18]">
      {/* Top toolbar: sheet info, filter and hidden-match notice */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[#E3DFD5] bg-[#F7F5F0] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[12.5px] font-semibold text-[#1C1B18] truncate">
            {sheet.name}
          </span>
          <span className="font-mono text-[10.5px] text-[#7A7468] bg-white/70 border border-[#E0DCD2] rounded px-1.5 py-0.5 tabular-nums shrink-0">
            {rowCount} × {colCount}
          </span>
          {sheet.note && (
            <span
              title={sheet.note}
              className="text-[10.5px] text-[#8A6A3B] bg-[#FBF4E6] border border-[#EADBBE] rounded px-1.5 py-0.5 truncate max-w-[200px] hidden md:inline"
            >
              Truncated view
            </span>
          )}
        </div>
        {(sort || isFiltered) && (
          <button
            onClick={clearView}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-white border border-[#DCD6CA] text-[11px] text-[#524E46] hover:bg-[#F3F0EA] shrink-0"
            title="Clear filter and sorting"
          >
            <X className="w-3 h-3" />
            Clear view
          </button>
        )}
        <div className="flex-1" />
        {sheetHiddenMatches > 0 && (
          <span className="hidden sm:inline text-[11px] text-[#8A6A3B] whitespace-nowrap">
            {sheetHiddenMatches} search {sheetHiddenMatches === 1 ? 'match' : 'matches'} hidden by filter
          </span>
        )}
        <div className="relative shrink-0">
          <Search className="w-3.5 h-3.5 text-[#8A857A] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setFilterText('');
              }
            }}
            placeholder="Filter rows…"
            aria-label="Filter rows"
            className="h-7 w-36 sm:w-52 pl-7 pr-6 text-[12px] bg-white border border-[#DCD6CA] rounded-md text-[#1C1B18] placeholder:text-[#9A9488] focus:outline-none focus:ring-2 focus:ring-[#23423A]/15"
          />
          {filterText && (
            <button
              onClick={() => setFilterText('')}
              title="Clear filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#8A857A] hover:text-[#1C1B18] hover:bg-black/[0.05]"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Formula bar */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[#E3DFD5] bg-white shrink-0">
        <span className="font-mono text-[11.5px] font-semibold text-[#1C1B18] bg-[#F6F4EE] border border-[#DCD6CA] rounded px-2 h-6 min-w-[48px] inline-flex items-center justify-center tabular-nums">
          {curRef}
        </span>
        <span className="font-serif italic text-[13px] text-[#878175] px-0.5">fx</span>
        <div
          className="flex-1 min-w-0 h-6 px-2 flex items-center font-mono text-[12px] text-[#2B2924] bg-[#FBFAF7] border border-[#E5E0D6] rounded truncate select-all"
          title={curCell?.formula || curCell?.value || ''}
        >
          {curCell?.formula || curCell?.value || ''}
        </div>
        <button
          onClick={copySelection}
          title="Copy selected cell or range (Ctrl+C)"
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[#DCD6CA] bg-white text-[11.5px] font-medium text-[#524E46] hover:bg-[#F3F0EA] shrink-0"
        >
          <Copy className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Copy</span>
        </button>
        <button
          onClick={() => onAnnotateCell(sectionIndex, safeRow, safeCol)}
          title="Add or open a note for the selected cell"
          className={cn(
            'inline-flex items-center gap-1 px-2.5 h-6 rounded-md text-[11.5px] font-medium shrink-0 transition-colors',
            curAnn
              ? 'bg-[#E6EFF8] text-[#21446A] border border-[#B8D0E8]'
              : 'bg-[#23423A] text-white hover:bg-[#1B342D]'
          )}
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{curAnn ? 'View cell note' : 'Annotate cell'}</span>
        </button>
      </div>

      {/* Grid: fills the remaining workspace, scrolls internally */}
      <div
        ref={scrollRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        aria-label={`${sheet.name} grid. Use arrow keys to move, Shift plus arrows to select a range, Ctrl+C to copy.`}
        className="flex-1 min-h-0 w-full overflow-auto bg-white focus:outline-none select-none relative"
      >
        <div style={{ zoom: `${zoom}%` } as React.CSSProperties}>
          <table
            ref={tableRef}
            className="w-max min-w-full border-separate border-spacing-0 text-[12.5px]"
          >
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-30 w-11 min-w-[44px] h-7 bg-[#F2EFE8] border-b border-r border-[#DCD6CA] text-center font-normal text-[10.5px] text-[#878175] select-none" />
                {sheet.columns.map((col, ci) => {
                  const inCol = ci >= effRange.c1 && ci <= effRange.c2;
                  const isActiveCol = ci === safeCol;
                  const sorted = sort?.col === ci ? sort.dir : null;
                  return (
                    <th
                      key={col}
                      onClick={() => toggleSort(ci)}
                      title={`Sort by column ${col}`}
                      className={cn(
                        'sticky top-0 z-20 h-7 min-w-[72px] px-2.5 bg-[#F2EFE8] border-b border-r border-[#DCD6CA] text-center font-mono text-[11px] font-medium text-[#6E695E] select-none cursor-pointer hover:bg-[#EAE6DC] transition-colors whitespace-nowrap',
                        inCol && 'bg-[#E6ECE9]',
                        isActiveCol && 'bg-[#DCE7E1] text-[#1B342D] font-semibold'
                      )}
                    >
                      <span className="inline-flex items-center justify-center gap-1">
                        {col}
                        {sorted === 'asc' && <ChevronUp className="w-3 h-3 text-[#23423A]" />}
                        {sorted === 'desc' && <ChevronDown className="w-3 h-3 text-[#23423A]" />}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {displayRows.length > 0 && isFiltered && visibleDataCount === 0 && (
                <tr>
                  <td
                    colSpan={colCount + 1}
                    className="px-4 py-8 text-center text-[12.5px] text-[#7A7468] bg-white border-b border-[#ECE8DF]"
                  >
                    No rows match “{filterText.trim()}”.
                    <button
                      onClick={() => setFilterText('')}
                      className="ml-1.5 text-[#23423A] font-medium hover:underline"
                    >
                      Clear filter
                    </button>
                  </td>
                </tr>
              )}
              {displayRows.map((item, di) => {
                const ri = item.originalIndex;
                const inRangeRow = di >= effRange.r1 && di <= effRange.r2;
                const isSelectedRow = ri === safeRow;
                return (
                  <tr key={ri}>
                    <td
                      className={cn(
                        'sticky left-0 z-10 h-7 w-11 min-w-[44px] px-1 text-center font-mono text-[10.5px] text-[#878175] bg-[#F6F4EE] border-b border-r border-[#E4E0D6] tabular-nums select-none',
                        inRangeRow && !isSelectedRow && 'bg-[#EDF3F0] text-[#4F6259]',
                        isSelectedRow && 'bg-[#DCE7E1] text-[#1B342D] font-semibold'
                      )}
                    >
                      {ri + 1}
                    </td>
                    {sheet.columns.map((col, ci) => {
                      const cell = item.row[ci] ?? { value: '' };
                      const ref = `${col}${ri + 1}`;
                      const bId = `cell:${sheet.id}:${ref}`;
                      const ann = annotations.find((a) => a.blockId === bId);
                      const isActive = ri === safeRow && ci === safeCol;
                      const isMatch = matchBlockIds.has(bId);
                      const isActiveMatch =
                        isMatch &&
                        searchMatches.some((m) => m.blockId === bId && m.id === activeSearchMatchId);
                      const inRange =
                        di >= effRange.r1 && di <= effRange.r2 && ci >= effRange.c1 && ci <= effRange.c2;
                      return (
                        <td
                          key={ci}
                          data-block-id={bId}
                          data-annotation-id={ann?.id}
                          data-cell-row={ri}
                          data-cell-col={ci}
                          data-display-row={di}
                          title={cell.value || undefined}
                          onMouseDown={(e) => handleCellMouseDown(e, di, ci)}
                          onMouseEnter={(e) => handleCellMouseEnter(e, di, ci)}
                          className={cn(
                            'relative h-7 px-2.5 py-1 border-b border-r border-[#ECE8DF] whitespace-nowrap max-w-[380px] overflow-hidden text-ellipsis cursor-cell tabular-nums transition-colors',
                            cell.align === 'right' && 'text-right font-mono text-[12px]',
                            cell.bold && 'font-semibold text-[#1C1B18]',
                            cell.muted && 'text-[#8A857A]',
                            cell.highlight === 'header' &&
                              'bg-[#EEF3F0] text-[#1B342D] font-sans text-[11.5px]',
                            cell.highlight === 'total' && 'bg-[#F6F4EE] border-t border-t-[#CFC9BC]',
                            cell.highlight === 'accent' && 'bg-[#E9F3EC] text-[#1E5233]',
                            // Column/row bands for the active cell
                            (ci === safeCol || di === selectedDisplayIdx) && 'bg-[#F6F9F7]',
                            inRange && 'bg-[#E7F0EB]',
                            isMatch && 'bg-amber-200/60',
                            isActiveMatch && 'bg-amber-300/80',
                            isActive &&
                              'bg-white outline-2 -outline-offset-2 outline-[#23423A] z-[1]',
                            isActiveMatch &&
                              isActive &&
                              'ring-2 ring-inset ring-amber-500/70',
                            ann && pulsingAnnotationId === ann.id && 'quire-pulse'
                          )}
                        >
                          {cell.value || (
                            cell.formula && (
                              <span className="font-mono text-[10.5px] text-[#8A857A]">
                                {cell.formula}
                              </span>
                            )
                          )}
                          {ann && (
                            <span
                              className="absolute top-0 right-0 w-0 h-0 border-t-[8px] border-l-[8px] border-l-transparent"
                              style={{ borderTopColor: HIGHLIGHT_META[ann.color].border }}
                              title={ann.note || 'Annotated cell'}
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom bar: sheet tabs + selection/status info + zoom */}
      <div className="flex items-center justify-between gap-2 px-2 py-1 border-t border-[#DDD8CE] bg-[#F3F1EC] shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto min-w-0 quire-no-scrollbar">
          {doc.sheets?.map((sh, idx) => (
            <button
              key={sh.id}
              onClick={() => onSelectSheet(idx)}
              className={cn(
                'px-3 h-7 rounded-md text-[12px] transition-colors whitespace-nowrap',
                idx === sectionIndex
                  ? 'bg-white text-[#1B342D] font-medium shadow-xs border border-[#D6D0C4]'
                  : 'text-[#666157] hover:text-[#1C1B18] hover:bg-black/[0.04]'
              )}
            >
              {sh.name}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {copied ? (
            <span className="text-[11px] font-medium text-[#23423A] whitespace-nowrap">
              {copied}
            </span>
          ) : isMultiCell ? (
            <span className="font-mono text-[11px] tabular-nums whitespace-nowrap text-[#524E46] hidden sm:inline">
              {rangeCellCount} cells
              {rangeCount > 0 && ` · ${rangeCount} filled`}
              {rangeNumeric > 0 &&
                ` · Sum ${numFormat.format(rangeSum)} · Avg ${numFormat.format(
                  rangeSum / rangeNumeric
                )} · Min ${numFormat.format(rangeMin)} · Max ${numFormat.format(rangeMax)}`}
            </span>
          ) : (
            <span className="font-mono text-[11px] tabular-nums whitespace-nowrap text-[#6E695E] hidden md:inline">
              {isFiltered
                ? `${visibleDataCount} of ${dataRowCount} rows`
                : `${rowCount} rows × ${colCount} cols`}
            </span>
          )}

          <div className="flex items-center gap-0.5 bg-white/80 border border-[#D8D2C6] rounded-md p-0.5">
            <button
              onClick={() => setZoom((z) => clampZoom(z - 10))}
              disabled={zoom <= MIN_ZOOM}
              className="p-1 rounded text-[#524E46] hover:bg-[#F0ECE4] disabled:opacity-30"
              title="Zoom out (Ctrl + wheel)"
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              onClick={() => setZoom(100)}
              className="px-1.5 min-w-[42px] text-[11px] font-mono text-[#3D3A34] tabular-nums rounded hover:bg-[#F0ECE4]"
              title="Reset zoom to 100%"
            >
              {zoom}%
            </button>
            <button
              onClick={() => setZoom((z) => clampZoom(z + 10))}
              disabled={zoom >= MAX_ZOOM}
              className="p-1 rounded text-[#524E46] hover:bg-[#F0ECE4] disabled:opacity-30"
              title="Zoom in (Ctrl + wheel)"
            >
              <Plus className="w-3 h-3" />
            </button>
            <span className="w-px h-4 bg-[#DDD7CB] mx-0.5" />
            <button
              onClick={fitToWidth}
              className="px-2 h-5 rounded text-[11px] font-medium text-[#524E46] hover:bg-[#F0ECE4]"
              title="Fit all columns to the window width"
            >
              Fit
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
