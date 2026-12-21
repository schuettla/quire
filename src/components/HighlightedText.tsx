import React from 'react';
import type { Annotation, InDocMatch } from '../types';
import { computeTextSegments } from '../utils/text';
import { cn } from '../utils/cn';

interface HighlightedTextProps {
  blockId: string;
  text: string;
  annotations: Annotation[];
  searchMatches: InDocMatch[];
  activeAnnotationId?: string | null;
  pulsingAnnotationId?: string | null;
  activeSearchMatchId?: string;
  onClickAnnotation: (annotationId: string) => void;
  className?: string;
  as?: 'span' | 'p' | 'div';
}

export const HighlightedText: React.FC<HighlightedTextProps> = ({
  blockId,
  text,
  annotations,
  searchMatches,
  activeAnnotationId,
  pulsingAnnotationId,
  activeSearchMatchId,
  onClickAnnotation,
  className,
  as = 'span',
}) => {
  const blockAnns = React.useMemo(
    () => annotations.filter((a) => a.blockId === blockId),
    [annotations, blockId]
  );
  const blockMatches = React.useMemo(
    () => searchMatches.filter((m) => m.blockId === blockId),
    [searchMatches, blockId]
  );
  const segments = React.useMemo(
    () => computeTextSegments(text, blockAnns, blockMatches, activeSearchMatchId),
    [text, blockAnns, blockMatches, activeSearchMatchId]
  );

  const Tag = as;

  return (
    <Tag data-block-id={blockId} className={className}>
      {segments.map((seg) => {
        const ann = seg.annotation;
        const hasSearch = Boolean(seg.searchMatchId);

        if (!ann && !hasSearch) {
          return <React.Fragment key={seg.start}>{seg.text}</React.Fragment>;
        }

        const inner = hasSearch ? (
          <mark
            data-search-match-id={seg.searchMatchId}
            className={seg.isActiveSearch ? 'quire-search-hit-active' : 'quire-search-hit'}
          >
            {seg.text}
          </mark>
        ) : (
          seg.text
        );

        if (!ann) {
          return <React.Fragment key={seg.start}>{inner}</React.Fragment>;
        }

        const isActive = ann.id === activeAnnotationId;
        const isPulsing = ann.id === pulsingAnnotationId;
        const hasNote = ann.note.trim().length > 0;

        return (
          <span
            key={seg.start}
            data-annotation-id={ann.id}
            role="button"
            tabIndex={0}
            title={hasNote ? ann.note : 'Click to inspect highlight'}
            onClick={(e) => {
              // Don't hijack if user is dragging a text selection
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
              e.stopPropagation();
              onClickAnnotation(ann.id);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClickAnnotation(ann.id);
              }
            }}
            className={cn(
              'quire-hl',
              `quire-hl-${ann.color}`,
              hasNote && `quire-hl-noted-${ann.color}`,
              isActive && 'quire-hl-active',
              isPulsing && 'quire-pulse'
            )}
          >
            {inner}
          </span>
        );
      })}
    </Tag>
  );
};
