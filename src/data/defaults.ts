import type { ReaderSettings } from '../types';

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'newsreader',
  fontSize: 18,
  lineHeight: 1.72,
  width: 'comfortable',
  pdfZoom: 100,
  pdfFitMode: 'custom',
  docxCleanMode: false,
  showSpeakerNotes: true,
  justifyText: false,
  dropCaps: true,
  keyboardPageTurn: true,
  pdfView: 'page',
  libraryLayout: 'grid',
  librarySort: 'recent',
  continueReading: true,
  confirmRemoveDocument: true,
  citationStyle: 'apa',
};
