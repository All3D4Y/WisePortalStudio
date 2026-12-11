import React, { memo, useLayoutEffect, useRef, useState } from 'react';
import { BaseEdge, EdgeProps, EdgeTypes, getSmoothStepPath, Position } from '@xyflow/react';

interface TextBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WiseEdgeTextProps {
  x: number;
  y: number;
  label: React.ReactNode;
  labelStyle?: React.CSSProperties;
  labelShowBg?: boolean;
  labelBgStyle?: React.CSSProperties;
  labelBgPadding?: [number, number];
  labelBgBorderRadius?: number;
}

/**
 * Replacement for @xyflow/react's built-in <EdgeText /> that re-measures SVG text bbox
 * whenever typography styles (fontSize / fontWeight / fontFamily / letterSpacing) OR label text
 * change, and anchors the text dead-center so selecting an edge never shifts or clips the label.
 */
const WiseEdgeText: React.FC<WiseEdgeTextProps> = memo(
  ({
    x,
    y,
    label,
    labelStyle,
    labelShowBg = true,
    labelBgStyle,
    labelBgPadding = [2, 4],
    labelBgBorderRadius = 2,
  }) => {
    const textRef = useRef<SVGTextElement | null>(null);
    const [bbox, setBbox] = useState<TextBBox>({ x: 0, y: 0, width: 0, height: 0 });

    const fontSize = labelStyle?.fontSize;
    const fontWeight = labelStyle?.fontWeight;
    const fontFamily = labelStyle?.fontFamily;
    const letterSpacing = labelStyle?.letterSpacing;

    useLayoutEffect(() => {
      let cancelled = false;
      let rafId: number | null = null;

      const measure = (): boolean => {
        const el = textRef.current;
        if (!el) return false;
        try {
          const b = el.getBBox();
          if (b.width <= 0 || b.height <= 0) return false;
          setBbox((prev) => {
            if (
              Math.abs(prev.x - b.x) < 0.2 &&
              Math.abs(prev.y - b.y) < 0.2 &&
              Math.abs(prev.width - b.width) < 0.2 &&
              Math.abs(prev.height - b.height) < 0.2
            ) {
              return prev;
            }
            return { x: b.x, y: b.y, width: b.width, height: b.height };
          });
          return true;
        } catch {
          return false;
        }
      };

      if (!measure() && typeof window !== 'undefined') {
        rafId = window.requestAnimationFrame(() => {
          if (!cancelled) measure();
        });
      }

      if (typeof document !== 'undefined' && document.fonts && document.fonts.status !== 'loaded') {
        document.fonts.ready.then(() => {
          if (!cancelled) measure();
        });
      }

      return () => {
        cancelled = true;
        if (rafId !== null && typeof window !== 'undefined') {
          window.cancelAnimationFrame(rafId);
        }
      };
    }, [label, fontSize, fontWeight, fontFamily, letterSpacing]);

    if (label === undefined || label === null || label === '') {
      return null;
    }

    const padX = labelBgPadding[0] ?? 2;
    const padY = labelBgPadding[1] ?? 4;
    const hasMeasured = bbox.width > 0 && bbox.height > 0;
    const centerOffsetX = hasMeasured ? bbox.x + bbox.width / 2 : 0;
    const centerOffsetY = hasMeasured ? bbox.y + bbox.height / 2 : 0;

    return (
      <g
        transform={`translate(${x - centerOffsetX} ${y - centerOffsetY})`}
        className="react-flow__edge-textwrapper"
        visibility={hasMeasured ? 'visible' : 'hidden'}
      >
        {labelShowBg && hasMeasured && (
          <rect
            x={bbox.x - padX}
            y={bbox.y - padY}
            width={bbox.width + 2 * padX}
            height={bbox.height + 2 * padY}
            className="react-flow__edge-textbg"
            style={labelBgStyle}
            rx={labelBgBorderRadius}
            ry={labelBgBorderRadius}
          />
        )}
        <text
          ref={textRef}
          x={0}
          y={0}
          textAnchor="middle"
          dominantBaseline="central"
          className="react-flow__edge-text"
          style={labelStyle}
        >
          {label}
        </text>
      </g>
    );
  }
);

WiseEdgeText.displayName = 'WiseEdgeText';

export const WiseSmoothStepEdge: React.FC<EdgeProps> = memo(
  ({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition = Position.Bottom,
    targetPosition = Position.Top,
    label,
    labelStyle,
    labelShowBg = true,
    labelBgStyle,
    labelBgPadding,
    labelBgBorderRadius,
    style,
    markerEnd,
    markerStart,
    pathOptions,
    interactionWidth,
  }) => {
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: pathOptions?.borderRadius,
      offset: pathOptions?.offset,
      stepPosition: pathOptions?.stepPosition,
    });

    const hasLabel = label !== undefined && label !== null && label !== '' && Number.isFinite(labelX) && Number.isFinite(labelY);

    return (
      <>
        <BaseEdge
          path={path}
          style={style}
          markerEnd={markerEnd}
          markerStart={markerStart}
          interactionWidth={interactionWidth}
        />
        {hasLabel && (
          <WiseEdgeText
            x={labelX}
            y={labelY}
            label={label}
            labelStyle={labelStyle}
            labelShowBg={labelShowBg}
            labelBgStyle={labelBgStyle}
            labelBgPadding={labelBgPadding}
            labelBgBorderRadius={labelBgBorderRadius}
          />
        )}
      </>
    );
  }
);

WiseSmoothStepEdge.displayName = 'WiseSmoothStepEdge';

export const WISE_EDGE_TYPES: EdgeTypes = {
  smoothstep: WiseSmoothStepEdge,
};
