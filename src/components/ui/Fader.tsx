import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export interface FaderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  orientation?: 'vertical' | 'horizontal';
  thumbColor?: 'orange' | 'neutral';
  height?: number;
  width?: number;
  label?: string;
  disabled?: boolean;
  className?: string;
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
  orientation = 'vertical',
  thumbColor = 'orange',
  height,
  width,
  label,
  disabled = false,
  className = '',
  onChange,
}: FaderProps) {
  const isVertical = orientation === 'vertical';
  const trackWidth = width ?? (isVertical ? 22 : 140);
  const trackHeight = height ?? (isVertical ? 96 : 22);

  const thumbW = isVertical ? Math.min(20, Math.max(14, trackWidth - 2)) : 9;
  const thumbH = isVertical ? 9 : Math.min(18, Math.max(14, trackHeight - 2));

  const containerRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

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

  const usableSpan = isVertical ? Math.max(1, trackHeight - thumbH) : Math.max(1, trackWidth - thumbW);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0 || max <= min) return;
      const el = containerRef.current;
      if (!el) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);

      const rect = el.getBoundingClientRect();
      const pos = isVertical ? e.clientY - rect.top : e.clientX - rect.left;
      const thumbCenter = isVertical
        ? thumbH / 2 + (1 - norm) * usableSpan
        : thumbW / 2 + norm * usableSpan;
      const hitThumb = Math.abs(pos - thumbCenter) <= (isVertical ? thumbH : thumbW) * 0.8;

      let startVal = value;
      if (!hitThumb && !e.shiftKey) {
        const clickNorm = isVertical
          ? clamp(1 - (pos - thumbH / 2) / usableSpan, 0, 1)
          : clamp((pos - thumbW / 2) / usableSpan, 0, 1);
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
    [disabled, min, max, step, value, norm, isVertical, thumbH, thumbW, usableSpan, onChange]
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

      const sensitivity = e.shiftKey ? 0.1 : 1.0;
      const deltaVal = (deltaPx / usableSpan) * (hi - lo) * sensitivity;
      drag.rawValue = clamp(drag.rawValue + deltaVal, lo, hi);
      const next = quantize(drag.rawValue, lo, hi, st);
      if (next !== drag.lastEmitted) {
        drag.lastEmitted = next;
        emit(next);
      }
    },
    [isVertical, usableSpan]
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
      className={`inline-flex flex-col items-center gap-1 select-none ${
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
        }`}
        style={{
          width: `${trackWidth}px`,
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
                  height: '3px',
                  left: `${Math.floor(thumbW / 2)}px`,
                  right: `${Math.floor(thumbW / 2)}px`,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  backgroundColor: 'var(--te-track-well)',
                  boxShadow: 'inset 0 0 0 1px var(--te-border)',
                }
          }
        />

        {/* Center/Zero reference notch on track */}
        {min < 0 && max > 0 && (
          <div
            className="absolute pointer-events-none"
            style={
              isVertical
                ? {
                    height: '1px',
                    width: `${thumbW - 4}px`,
                    left: '50%',
                    top: `${thumbH / 2 + (1 - (0 - min) / span) * usableSpan}px`,
                    transform: 'translateX(-50%)',
                    backgroundColor: 'var(--te-border-strong)',
                  }
                : {
                    width: '1px',
                    height: `${thumbH - 4}px`,
                    top: '50%',
                    left: `${thumbW / 2 + ((0 - min) / span) * usableSpan}px`,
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
