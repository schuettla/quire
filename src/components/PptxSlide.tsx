import React, { useEffect, useRef, useState } from 'react';
import type {
  Annotation,
  InDocMatch,
  LibraryDocument,
  SlideData,
  SlideParagraph,
} from '../types';
import { HighlightedText } from './HighlightedText';
import { AssetImage } from './AssetImage';
import { cn } from '../utils/cn';

const EMU_PER_PX = 9525;
const PT_TO_PX = 96 / 72;
const FALLBACK_W = 1280;
const FALLBACK_H = 720;

export interface SlideRenderCommon {
  docId: string;
  annotations?: Annotation[];
  searchMatches?: InDocMatch[];
  activeAnnotationId?: string | null;
  pulsingAnnotationId?: string | null;
  activeSearchMatchId?: string;
  onClickAnnotation?: (annotationId: string) => void;
}

interface SlideCanvasProps extends SlideRenderCommon {
  doc: LibraryDocument;
  slide: SlideData;
  /** Rendered width in CSS pixels; the design canvas scales to this width. */
  width: number;
  /** When false text is drawn plain (thumbnails, sorter, slideshow). */
  interactive?: boolean;
}

/** Width / height ratio used to letterbox a slide (presentation mode). */
export function slideAspect(slide: SlideData): number {
  if (slide.shapes && slide.shapes.length > 0 && slide.widthEmu && slide.heightEmu) {
    return slide.widthEmu / slide.heightEmu;
  }
  return FALLBACK_W / FALLBACK_H;
}

function isDarkBackground(bg?: string): boolean {
  if (!bg) return false;
  const match = /^#?([0-9a-f]{6})/i.exec(bg.trim()) || /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(bg);
  if (!match) return /gradient/i.test(bg) && /#(0|1|2)[0-9a-f]{5}/i.test(bg);
  let r: number;
  let g: number;
  let b: number;
  if (match.length >= 4) {
    r = Number(match[1]) / 255;
    g = Number(match[2]) / 255;
    b = Number(match[3]) / 255;
  } else {
    const hex = match[1];
    r = parseInt(hex.slice(0, 2), 16) / 255;
    g = parseInt(hex.slice(2, 4), 16) / 255;
    b = parseInt(hex.slice(4, 6), 16) / 255;
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

/**
 * One slide rendered to scale. Slides with real PPTX geometry use absolutely
 * positioned shapes; older/template-only slides use the designed reading layout.
 */
export const SlideCanvas: React.FC<SlideCanvasProps> = ({
  doc,
  slide,
  width,
  interactive = true,
  docId,
  annotations = [],
  searchMatches = [],
  activeAnnotationId,
  pulsingAnnotationId,
  activeSearchMatchId,
  onClickAnnotation,
}) => {
  const hasGeometry = Boolean(slide.shapes && slide.shapes.length > 0);
  const designW = hasGeometry && slide.widthEmu ? slide.widthEmu / EMU_PER_PX : FALLBACK_W;
  const designH = hasGeometry && slide.heightEmu ? slide.heightEmu / EMU_PER_PX : FALLBACK_H;
  const scale = width / designW;

  const common = {
    annotations,
    searchMatches,
    activeAnnotationId,
    pulsingAnnotationId,
    activeSearchMatchId,
    onClickAnnotation: onClickAnnotation ?? (() => {}),
  };
  const text = (blockId: string, value: string) =>
    interactive ? (
      <HighlightedText blockId={blockId} text={value} {...common} />
    ) : (
      <>{value}</>
    );

  const canvas = (
    <div
      className="relative overflow-hidden"
      style={{
        width,
        height: designH * scale,
        backgroundColor: hasGeometry ? slide.background ?? '#FFFFFF' : slide.layout === 'title' ? '#1F2A2E' : '#FFFFFF',
        borderRadius: 4,
        userSelect: interactive ? 'text' : 'none',
      }}
    >
      <div
        style={{
          width: designW,
          height: designH,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {hasGeometry ? (
          <GeometryLayer
            docId={docId}
            slide={slide}
            text={text}
          />
        ) : (
          <TemplateLayer
            docId={docId}
            slide={slide}
            totalSlides={doc.slides?.length ?? 1}
            text={text}
          />
        )}
      </div>
    </div>
  );

  return <div className="inline-block sheet-shadow rounded-[4px] align-top">{canvas}</div>;
};

interface GeometryLayerProps {
  docId: string;
  slide: SlideData;
  text: (blockId: string, value: string) => React.ReactNode;
}

const GeometryLayer: React.FC<GeometryLayerProps> = ({ docId, slide, text }) => {
  const darkBg = isDarkBackground(slide.background);
  const fallbackColor = darkBg ? '#F7F4EE' : '#1C1B18';

  return (
    <>
      {(slide.shapes ?? []).map((shape, idx) => {
        const box: React.CSSProperties = {
          position: 'absolute',
          left: shape.x / EMU_PER_PX,
          top: shape.y / EMU_PER_PX,
          width: shape.w / EMU_PER_PX,
          height: shape.h / EMU_PER_PX,
          transform: shape.rotation ? `rotate(${shape.rotation}deg)` : undefined,
          boxSizing: 'border-box',
        };
        if (shape.kind === 'rect') {
          return (
            <div
              key={idx}
              style={{ ...box, backgroundColor: shape.fill ?? 'transparent' }}
              aria-hidden="true"
            />
          );
        }
        if (shape.kind === 'image') {
          const src = slide.images?.[shape.imageIndex ?? -1]?.src;
          if (!src) return null;
          return (
            <div key={idx} style={{ ...box, overflow: 'hidden' }}>
              <AssetImage
                docId={docId}
                src={src}
                alt={slide.images?.[shape.imageIndex ?? -1]?.alt ?? ''}
                className="w-full h-full object-contain"
                loading="lazy"
              />
            </div>
          );
        }
        if (shape.kind === 'table') {
          return (
            <div
              key={idx}
              data-block-id={`${slide.id}-table`}
              style={{ ...box, overflow: 'hidden', backgroundColor: '#FFFFFF' }}
            >
              <SlideTable table={shape.table} designW={shape.w / EMU_PER_PX} />
            </div>
          );
        }
        // Text box
        const paragraphs = shape.paragraphs ?? [];
        const justify =
          shape.valign === 'middle' ? 'center' : shape.valign === 'bottom' ? 'flex-end' : 'flex-start';
        let numbered = 0;
        return (
          <div
            key={idx}
            style={{
              ...box,
              backgroundColor: shape.fill,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: justify,
              padding: '6px 10px',
              overflow: 'hidden',
              fontFamily: "Calibri, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif",
            }}
          >
            {paragraphs.map((p, pi) => {
              if (p.numbered) numbered += 1;
              return (
                <GeometryParagraph
                  key={p.id}
                  para={p}
                  first={pi === 0}
                  last={pi === paragraphs.length - 1}
                  marker={p.numbered ? `${numbered}.` : p.bullet ? '•' : null}
                  fallbackColor={fallbackColor}
                  text={text}
                />
              );
            })}
          </div>
        );
      })}
    </>
  );
};

const GeometryParagraph: React.FC<{
  para: SlideParagraph;
  first: boolean;
  last: boolean;
  marker: string | null;
  fallbackColor: string;
  text: (blockId: string, value: string) => React.ReactNode;
}> = ({ para, first, last, marker, fallbackColor, text }) => {
  const level = para.level ?? 0;
  const indent = level * 30;
  const fontSize = Math.max(6, para.size * PT_TO_PX);
  return (
    <p
      style={{
        margin: 0,
        marginBottom: last ? 0 : Math.max(4, para.size * 0.38),
        marginTop: first ? 0 : 0,
        paddingLeft: marker ? indent + fontSize * 0.95 : indent,
        textIndent: marker ? -fontSize * 0.95 : 0,
        fontSize,
        fontWeight: para.bold ? 700 : 400,
        fontStyle: para.italic ? 'italic' : 'normal',
        color: para.color ?? fallbackColor,
        textAlign: para.align ?? 'left',
        lineHeight: 1.18,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'break-word',
        position: 'relative',
      }}
    >
      {marker && (
        <span
          style={{
            display: 'inline-block',
            width: fontSize * 0.95,
            textIndent: 0,
            color: para.bullet && !para.numbered ? para.color ?? fallbackColor : undefined,
          }}
          aria-hidden="true"
        >
          {marker}
        </span>
      )}
      {text(para.id, para.text)}
    </p>
  );
};

const SlideTable: React.FC<{
  table?: { headers: string[]; rows: string[][]; colWidths?: number[] };
  designW: number;
}> = ({ table, designW }) => {
  if (!table) return null;
  const cols = Math.max(table.headers.length, ...table.rows.map((r) => r.length), 1);
  const fontSize = Math.max(10, Math.min(22, designW / 42));
  return (
    <table
      style={{
        width: '100%',
        height: '100%',
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
        fontFamily: "Calibri, 'Segoe UI', sans-serif",
        fontSize,
        color: '#1C1B18',
      }}
    >
      {table.colWidths && table.colWidths.length === cols && (
        <colgroup>
          {table.colWidths.map((w, i) => (
            <col key={i} style={{ width: `${w * 100}%` }} />
          ))}
        </colgroup>
      )}
      <thead>
        <tr>
          {Array.from({ length: cols }).map((_, ci) => (
            <th
              key={ci}
              style={{
                backgroundColor: '#EEF3F0',
                border: '1px solid #C9D3CE',
                padding: '0.4em 0.6em',
                textAlign: 'left',
                fontWeight: 700,
                verticalAlign: 'middle',
                overflow: 'hidden',
              }}
            >
              {table.headers[ci] ?? ''}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, ri) => (
          <tr key={ri} style={{ backgroundColor: ri % 2 === 1 ? '#F8F6F1' : '#FFFFFF' }}>
            {Array.from({ length: cols }).map((_, ci) => (
              <td
                key={ci}
                style={{
                  border: '1px solid #DAD5CA',
                  padding: '0.35em 0.6em',
                  verticalAlign: 'middle',
                  overflow: 'hidden',
                  fontWeight: ci === 0 ? 600 : 400,
                }}
              >
                {row[ci] ?? ''}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/** Designed fallback used for slides without stored shape geometry. */
const TemplateLayer: React.FC<{
  docId: string;
  slide: SlideData;
  totalSlides: number;
  text: (blockId: string, value: string) => React.ReactNode;
}> = ({ docId, slide, totalSlides, text }) => {
  const num = String(slide.number).padStart(2, '0');
  const total = String(totalSlides).padStart(2, '0');

  if (slide.layout === 'title') {
    return (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundColor: '#1F2A2E',
          color: '#F7F4EE',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '56px 68px',
          gap: 20,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontFamily: 'monospace', fontSize: 14, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#D98245' }}>
            {slide.kicker}
          </span>
          <span style={{ fontFamily: 'monospace', fontSize: 14, color: 'rgba(255,255,255,0.5)' }}>
            Slide {slide.number}
          </span>
        </div>
        <div style={{ maxWidth: '82%' }}>
          <div style={{ height: 4, width: 56, backgroundColor: '#D98245', borderRadius: 999, marginBottom: 24 }} />
          <h2 style={{ margin: 0, fontFamily: "Newsreader, Georgia, serif", fontSize: 64, fontWeight: 500, lineHeight: 1.08, letterSpacing: '-0.02em' }}>
            {text(`${slide.id}-title`, slide.title)}
          </h2>
          {slide.subtitle && (
            <p style={{ margin: '20px 0 0', fontSize: 26, color: 'rgba(255,255,255,0.75)', lineHeight: 1.4, maxWidth: 860 }}>
              {text(`${slide.id}-subtitle`, slide.subtitle)}
            </p>
          )}
        </div>
        {slide.images && slide.images.length > 0 && (
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            {slide.images.map((img, idx) => (
              <AssetImage key={idx} docId={docId} src={img.src} alt={img.alt ?? ''} className="max-h-[220px] max-w-[45%] rounded object-contain ring-1 ring-white/15" loading="lazy" />
            ))}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'monospace', fontSize: 14, color: 'rgba(255,255,255,0.45)' }}>
          <span>{slide.number === 1 ? '' : `Slide ${slide.number}`}</span>
          <span>{num} / {total}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        backgroundColor: '#FFFFFF',
        color: '#1C1B18',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '52px 64px',
        gap: 20,
      }}
    >
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <span style={{ fontFamily: 'monospace', fontSize: 14, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#B05D24', fontWeight: 500 }}>
            {slide.kicker}
          </span>
          <span style={{ fontFamily: 'monospace', fontSize: 14, color: '#9A9488' }}>
            {num} / {total}
          </span>
        </div>
        <h2 style={{ margin: 0, fontFamily: "Newsreader, Georgia, serif", fontSize: 46, fontWeight: 500, lineHeight: 1.15, letterSpacing: '-0.015em' }}>
          {text(`${slide.id}-title`, slide.title)}
        </h2>
        {slide.subtitle && (
          <p style={{ margin: '10px 0 0', fontSize: 21, color: '#6E695E' }}>
            {text(`${slide.id}-subtitle`, slide.subtitle)}
          </p>
        )}
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: 0 }}>
        {slide.layout === 'bullets' && (
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 980 }}>
            {slide.bullets?.map((b) => (
              <li key={b.id} style={{ display: 'flex', gap: 16, alignItems: 'flex-start', fontSize: 24, lineHeight: 1.35, color: '#2B2924' }}>
                <span style={{ marginTop: 12, width: 9, height: 9, borderRadius: 999, backgroundColor: '#D98245', flexShrink: 0 }} />
                {text(b.id, b.lead ? `${b.lead}: ${b.text}` : b.text)}
              </li>
            ))}
          </ul>
        )}
        {slide.layout === 'table' && slide.table && (
          <div data-block-id={`${slide.id}-table`} style={{ border: '1px solid #E2DDD2', borderRadius: 10, overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 21 }}>
              <thead>
                <tr style={{ backgroundColor: '#F4F1EA' }}>
                  {slide.table.headers.map((h) => (
                    <th key={h} style={{ padding: '14px 18px', fontWeight: 600, borderBottom: '1px solid #E2DDD2' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {slide.table.rows.map((r, ri) => (
                  <tr key={ri} style={{ borderTop: ri > 0 ? '1px solid #ECE8DF' : undefined }}>
                    {r.map((c, ci) => (
                      <td key={ci} style={{ padding: '13px 18px', fontWeight: ci === 0 ? 500 : 400 }}>
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {slide.images && slide.images.length > 0 && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', justifyContent: 'center', marginTop: 14 }}>
            {slide.images.map((img, idx) => (
              <AssetImage key={idx} docId={docId} src={img.src} alt={img.alt ?? ''} className="max-h-[300px] max-w-full rounded object-contain ring-1 ring-black/5" loading="lazy" />
            ))}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 12, borderTop: '1px solid #ECE8DF', fontFamily: 'monospace', fontSize: 13, color: '#9A9488' }}>
        <span>Slide {slide.number}</span>
        <span>{num} / {total}</span>
      </div>
    </div>
  );
};

interface AutoWidthSlideProps extends SlideRenderCommon {
  doc: LibraryDocument;
  slide: SlideData;
  interactive?: boolean;
  /** Provide to skip measuring and render at an exact width. */
  width?: number;
  className?: string;
}

/** Measures its container and renders a <SlideCanvas /> at that exact width. */
export const AutoWidthSlide: React.FC<AutoWidthSlideProps> = ({
  width,
  className,
  ...rest
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState(0);

  useEffect(() => {
    if (width !== undefined) return;
    const el = ref.current;
    if (!el) return;
    const update = () => setMeasured(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  const w = width ?? measured;
  return (
    <div ref={ref} className={cn('w-full leading-none', className)}>
      {w > 0 && <SlideCanvas width={w} {...rest} />}
    </div>
  );
};
