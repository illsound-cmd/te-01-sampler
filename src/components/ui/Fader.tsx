import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export interface FaderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  referenceValue?: number;
  orientation?: 'vertical' | 'horizontal';
  fluid?: boolean;
  thumbColor?: 'orange' | 'neutral';
  height?: number;
  width?: number;
  label?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
  onChange: (value: number) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function quantize(v: number, min: number, max: number, step?: number): number {
  const clamped = clamp(v, min, max);
  if (!step || step <= 0) return clamped;
  const snapped = Math.round((clamped - min) / step) * step + min;
  const dec = (step.toString().split('.')[1] ?? '').length;
  return clamp(Number(snapped.toFixed(Math.min(6, dec + 2))), min, max);
}

export function Fader({
  value,
  min,
  max,
  step,
  defaultValue,
  referenceValue,
  orientation = 'vertical',
  fluid = false,
  thumbColor = 'orange',
  height,
  width,
  label,
  disabled = false,
  className = '',
  testId,
  onChange,
}: FaderProps) {
  const isVertical = orientation === 'vertical';
  const fallbackWidth = width ?? (isVertical ? 22 : 160);
  const trackHeight = height ?? (isVertical ? 96 : 20);

  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(fallbackWidth);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (isVertical || !fluid) {
      setMeasuredWidth(fallbackWidth);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 20) {
        setMeasuredWidth(w);
      }
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => updateWidth());
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [isVertical, fluid, fallbackWidth]);

  const trackWidth = isVertical || !fluid ? fallbackWidth : measuredWidth;
  const thumbW = isVertical ? Math.min(20, Math.max(14, trackWidth - 2)) : 10;
  const thumbH = isVertical ? 9 : Math.min(16, Math.max(12, trackHeight - 2));

  const dragRef = useRef<{
    active: boolean;
    lastPos: number;
    rawValue: number;
    lastEmitted: number;
  }>({ active: false, lastPos: 0, rawValue: value, lastEmitted: value });

  const latestRef = useRef({ value, min, max, step, onChange });
  latestRef.current = { value, min, max, step, onChange };

  useEffect(() => {
    if (!dragRef.current.active) {
      dragRef.current.rawValue = value;
      dragRef.current.lastEmitted = value;
    }
  }, [value]);

  const span = max - min || 1;
  const norm = clamp((value - min) / span, 0, 1);

  const usableSpan = isVertical
    ? Math.max(1, trackHeight - thumbH)
    : Math.max(1, trackWidth - thumbW);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0 || max <= min) return;
      const el = containerRef.current;
      if (!el) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);

      const rect = el.getBoundingClientRect();
      const liveWidth = rect.width > 20 ? rect.width : trackWidth;
      const liveUsableSpan = isVertical
        ? Math.max(1, trackHeight - thumbH)
        : Math.max(1, liveWidth - thumbW);

      const pos = isVertical ? e.clientY - rect.top : e.clientX - rect.left;
      const thumbCenter = isVertical
        ? thumbH / 2 + (1 - norm) * liveUsableSpan
        : thumbW / 2 + norm * liveUsableSpan;
      const hitThumb = Math.abs(pos - thumbCenter) <= (isVertical ? thumbH : thumbW) * 0.9;

      let startVal = value;
      if (!hitThumb && !e.shiftKey) {
        const clickNorm = isVertical
          ? clamp(1 - (pos - thumbH / 2) / liveUsableSpan, 0, 1)
          : clamp((pos - thumbW / 2) / liveUsableSpan, 0, 1);
        startVal = quantize(min + clickNorm * (max - min), min, max, step);
        if (startVal !== value) {
          onChange(startVal);
        }
      }

      dragRef.current = {
        active: true,
        lastPos: isVertical ? e.clientY : e.clientX,
        rawValue: startVal,
        lastEmitted: startVal,
      };
      setIsDragging(true);
    },
    [disabled, min, max, step, value, norm, isVertical, thumbH, thumbW, trackWidth, trackHeight, onChange]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag.active) return;
      const { min: lo, max: hi, step: st, onChange: emit } = latestRef.current;
      const currentPos = isVertical ? e.clientY : e.clientX;
      const deltaPx = isVertical ? drag.lastPos - currentPos : currentPos - drag.lastPos;
      drag.lastPos = currentPos;
      if (deltaPx === 0) return;

      const elWidth = containerRef.current?.getBoundingClientRect().width ?? trackWidth;
      const liveSpan = isVertical
        ? Math.max(1, trackHeight - thumbH)
        : Math.max(1, (elWidth > 20 ? elWidth : trackWidth) - thumbW);

      const sensitivity = e.shiftKey ? 0.1 : 1.0;
      const deltaVal = (deltaPx / liveSpan) * (hi - lo) * sensitivity;
      drag.rawValue = clamp(drag.rawValue + deltaVal, lo, hi);
      const next = quantize(drag.rawValue, lo, hi, st);
      if (next !== drag.lastEmitted) {
        drag.lastEmitted = next;
        emit(next);
      }
    },
    [isVertical, trackWidth, trackHeight, thumbH, thumbW]
  );

  const endDrag = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const handleDoubleClick = useCallback(() => {
    if (disabled) return;
    const fallback = min < 0 && max > 0 ? 0 : min;
    const target = quantize(defaultValue ?? fallback, min, max, step);
    onChange(target);
  }, [disabled, defaultValue, min, max, step, onChange]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (disabled || max <= min) return;
      const baseStep = step && step > 0 ? step : (max - min) / 50;
      const mult = e.shiftKey ? 0.1 : 1;
      let next: number | null = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        next = quantize(value + baseStep * mult, min, max, e.shiftKey ? undefined : step);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        next = quantize(value - baseStep * mult, min, max, e.shiftKey ? undefined : step);
      } else if (e.key === 'Home') {
        next = min;
      } else if (e.key === 'End') {
        next = max;
      }
      if (next !== null) {
        e.preventDefault();
        if (next !== value) onChange(next);
      }
    },
    [disabled, min, max, step, value, onChange]
  );

  const thumbBg =
    thumbColor === 'orange' ? 'var(--te-accent-orange)' : 'var(--te-thumb-neutral)';

  const refTarget =
    referenceValue !== undefined
      ? referenceValue
      : min < 0 && max > 0
        ? 0
        : undefined;
  const showRefTick = refTarget !== undefined && refTarget > min && refTarget < max;
  const refNorm = showRefTick ? clamp((refTarget - min) / span, 0, 1) : 0;

  const thumbOffsetStyle = isVertical
    ? {
        width: `${thumbW}px`,
        height: `${thumbH}px`,
        left: '50%',
        top: `${(1 - norm) * usableSpan}px`,
        transform: 'translateX(-50%)',
      }
    : {
        width: `${thumbW}px`,
        height: `${thumbH}px`,
        top: '50%',
        left: `${norm * usableSpan}px`,
        transform: 'translateY(-50%)',
      };

  return (
    <div
      className={`${!isVertical && fluid ? 'flex w-full' : 'inline-flex'} flex-col items-center gap-1 select-none ${
        disabled ? 'opacity-45 pointer-events-none' : ''
      } ${className}`}
    >
      {label && (
        <span className="font-mono-te text-[9px] font-medium uppercase tracking-wider text-[var(--te-text-secondary)] leading-none">
          {label}
        </span>
      )}
      <div
        ref={containerRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        data-testid={testId}
        aria-label={label ?? 'Hardware fader'}
        aria-orientation={orientation}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-disabled={disabled}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        title={`${label ? `${label}: ` : ''}${value.toFixed(step && step < 1 ? 2 : 1)} (Drag, Shift = fine, Dbl-click = reset)`}
        className={`relative outline-none rounded-sm focus-visible:ring-1 focus-visible:ring-[var(--te-accent-orange)] ${
          isVertical ? 'cursor-ns-resize' : 'cursor-ew-resize'
        } ${!isVertical && fluid ? 'w-full' : ''}`}
        style={{
          width: !isVertical && fluid ? '100%' : `${trackWidth}px`,
          height: `${trackHeight}px`,
          touchAction: 'none',
        }}
      >
        {/* Recessed track slot */}
        <div
          className="absolute rounded-[1px]"
          style={
            isVertical
              ? {
                  width: '3px',
                  top: `${Math.floor(thumbH / 2)}px`,
                  bottom: `${Math.floor(thumbH / 2)}px`,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  backgroundColor: 'var(--te-track-well)',
                  boxShadow: 'inset 0 0 0 1px var(--te-border)',
                }
              : {
                  height: '4px',
                  left: `${Math.floor(thumbW / 2)}px`,
                  right: `${Math.floor(thumbW / 2)}px`,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  backgroundColor: 'var(--te-track-well)',
                  boxShadow: 'inset 0 0 0 1px var(--te-border)',
                }
          }
        />

        {/* Center/Reference notch on track */}
        {showRefTick && (
          <div
            className="absolute pointer-events-none"
            style={
              isVertical
                ? {
                    height: '1px',
                    width: `${thumbW - 4}px`,
                    left: '50%',
                    top: `${thumbH / 2 + (1 - refNorm) * usableSpan}px`,
                    transform: 'translateX(-50%)',
                    backgroundColor: 'var(--te-border-strong)',
                  }
                : {
                    width: '1px',
                    height: `${thumbH - 2}px`,
                    top: '50%',
                    left: `${thumbW / 2 + refNorm * usableSpan}px`,
                    transform: 'translateY(-50%)',
                    backgroundColor: 'var(--te-border-strong)',
                  }
            }
          />
        )}

        {/* Hardware rectangular fader cap */}
        <div
          className="absolute rounded-[2px] flex items-center justify-center pointer-events-none"
          style={{
            ...thumbOffsetStyle,
            backgroundColor: thumbBg,
            boxShadow: isDragging
              ? '0 0 0 1px var(--te-text-primary), 0 1px 4px rgba(0,0,0,0.45)'
              : '0 1px 2px rgba(0,0,0,0.45)',
          }}
        >
          <div
            style={
              isVertical
                ? {
                    width: '68%',
                    height: '1px',
                    backgroundColor:
                      thumbColor === 'orange' ? 'rgba(255,255,255,0.65)' : 'var(--te-bg-inset)',
                  }
                : {
                    width: '1px',
                    height: '68%',
                    backgroundColor:
                      thumbColor === 'orange' ? 'rgba(255,255,255,0.65)' : 'var(--te-bg-inset)',
                  }
            }
          />
        </div>
      </div>
    </div>
  );
}
