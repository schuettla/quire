import type { PersistedState } from '../api';
import type { ReaderSettings } from '../types';
import { DEFAULT_READER_SETTINGS } from '../data/defaults';

export interface BackupSummary {
  exportedAt?: string;
  documents: number;
  annotations: number;
  bookmarks: number;
  notes: number;
  collections: number;
}

export interface ParsedBackup {
  state: PersistedState;
  summary: BackupSummary;
}

/** Shape written by "Export backup" in Settings. */
export function buildBackupFile(state: PersistedState): string {
  return JSON.stringify(
    {
      app: 'Quire',
      format: 'quire-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      workspace: state,
    },
    null,
    2
  );
}

/**
 * Validate and normalise a backup file. Accepts both the wrapped export format
 * and a bare workspace snapshot. Throws a readable error for anything else.
 */
export function parseWorkspaceBackup(raw: string): ParsedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const root = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const inner =
    root.workspace && typeof root.workspace === 'object'
      ? (root.workspace as Record<string, unknown>)
      : root;
  if (!Array.isArray(inner.documents)) {
    throw new Error('That file is not a Quire backup — no documents list was found.');
  }
  const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  const rawSettings =
    inner.settings && typeof inner.settings === 'object'
      ? (inner.settings as Partial<ReaderSettings>)
      : {};
  const state: PersistedState = {
    documents: list(inner.documents),
    annotations: list(inner.annotations),
    bookmarks: list(inner.bookmarks),
    collections: list(inner.collections),
    notes: list(inner.notes),
    settings: { ...DEFAULT_READER_SETTINGS, ...rawSettings },
  };
  return {
    state,
    summary: {
      exportedAt: typeof root.exportedAt === 'string' ? root.exportedAt : undefined,
      documents: state.documents.length,
      annotations: state.annotations.length,
      bookmarks: state.bookmarks.length,
      notes: state.notes.length,
      collections: state.collections.length,
    },
  };
}
