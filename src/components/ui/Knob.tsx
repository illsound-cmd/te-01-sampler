import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export interface KnobProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  size?: number;
  label?: string;
  unit?: string;
  accent?: 'orange' | 'teal' | 'neutral';
  disabled?: boolean;
  formatValue?: (v: number) => string;
  onChange: (value: number) => void;
}

const START_DEG = -135;
const END_DEG = 135;
const TOTAL_DEG = END_DEG - START_DEG;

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

function degToRad(deg: number): number {
  return ((deg - 90) * Math.PI) / 180;
}

function polarToCartesian(cx: number, cy: number, r: number, deg: number): { x: number; y: number } {
  const rad = degToRad(deg);
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const s = Math.min(startDeg, endDeg);
  const e = Math.max(startDeg, endDeg);
  if (e - s < 0.5) return '';
  const start = polarToCartesian(cx, cy, r, e);
  const end = polarToCartesian(cx, cy, r, s);
  const largeArc = e - s <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function formatDefault(v: number, step?: number, unit?: string): string {
  const dec = step && step < 1 ? Math.min(3, (step.toString().split('.')[1] ?? '').length) : Number.isInteger(v) ? 0 : 1;
  const txt = v.toFixed(dec);
  return unit ? `${txt}${unit}` : txt;
}

export function Knob({
  value,
  min,
  max,
  step,
  defaultValue,
  size = 48,
  label,
  unit,
  accent = 'orange',
  disabled = false,
  formatValue,
  onChange,
}: KnobProps) {
  const knobRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const dragStateRef = useRef<{
    active: boolean;
    lastY: number;
    rawValue: number;
    lastEmitted: number;
  }>({ active: false, lastY: 0, rawValue: value, lastEmitted: value });

  const latestRef = useRef({ value, min, max, step, disabled, onChange });
  latestRef.current = { value, min, max, step, disabled, onChange };

  useEffect(() => {
    if (!dragStateRef.current.active) {
      dragStateRef.current.rawValue = value;
      dragStateRef.current.lastEmitted = value;
    }
  }, [value]);

  useEffect(() => {
    const el = knobRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const { value: cur, min: lo, max: hi, step: st, disabled: isDis, onChange: emit } = latestRef.current;
      if (isDis || hi <= lo) return;
      e.preventDefault();
      const baseStep = st && st > 0 ? st : (hi - lo) / 100;
      const mult = e.shiftKey ? 0.1 : 1;
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = quantize(cur + dir * baseStep * mult, lo, hi, e.shiftKey ? undefined : st);
      if (next !== cur) emit(next);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0 || max <= min) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        active: true,
        lastY: e.clientY,
        rawValue: value,
        lastEmitted: value,
      };
      setIsDragging(true);
    },
    [disabled, min, max, value]
  );

  const handlePointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag.active) return;
    const { min: lo, max: hi, step: st, onChange: emit } = latestRef.current;
    const dy = drag.lastY - e.clientY;
    drag.lastY = e.clientY;
    if (dy === 0) return;

    const span = hi - lo;
    const sensitivity = e.shiftKey ? 0.1 : 1.0;
    const delta = (dy / 145) * span * sensitivity;
    drag.rawValue = clamp(drag.rawValue + delta, lo, hi);

    const next = quantize(drag.rawValue, lo, hi, st);
    if (next !== drag.lastEmitted) {
      drag.lastEmitted = next;
      emit(next);
    }
  }, []);

  const endDrag = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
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

  const range = max - min || 1;
  const norm = clamp((value - min) / range, 0, 1);
  const currentDeg = START_DEG + norm * TOTAL_DEG;

  const isBipolar = min < 0 && max > 0;
  const zeroNorm = isBipolar ? clamp((0 - min) / range, 0, 1) : 0;
  const zeroDeg = START_DEG + zeroNorm * TOTAL_DEG;

  const cx = size / 2;
  const cy = size / 2;
  const strokeWidth = Math.max(2.5, Math.round(size * 0.08));
  const arcR = size / 2 - strokeWidth / 2 - 2;
  const dialR = Math.max(6, arcR - strokeWidth - 2.5);

  const trackPath = describeArc(cx, cy, arcR, START_DEG, END_DEG);
  const activePath = describeArc(cx, cy, arcR, isBipolar ? zeroDeg : START_DEG, currentDeg);

  const accentColor =
    accent === 'orange'
      ? 'var(--te-accent-orange)'
      : accent === 'teal'
        ? 'var(--te-accent-teal)'
        : 'var(--te-thumb-neutral)';

  const needleOuter = polarToCartesian(cx, cy, dialR - 2, currentDeg);
  const needleInner = polarToCartesian(cx, cy, Math.max(2, dialR * 0.32), currentDeg);
  const displayValue = formatValue ? formatValue(value) : formatDefault(value, step, unit);

  return (
    <div
      className={`inline-flex flex-col items-center gap-1 select-none ${
        disabled ? 'opacity-45 pointer-events-none' : ''
      }`}
    >
      {label && (
        <span className="font-mono-te text-[9px] font-medium uppercase tracking-wider text-[var(--te-text-secondary)] leading-none">
          {label}
        </span>
      )}
      <div
        ref={knobRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label ?? 'Rotary control'}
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
        title={`${label ? `${label}: ` : ''}${displayValue} (Drag vertical, Shift = fine, Dbl-click = reset)`}
        className={`relative outline-none rounded-full focus-visible:ring-1 focus-visible:ring-[var(--te-accent-orange)] ${
          isDragging ? 'cursor-ns-resize' : 'cursor-ns-resize'
        }`}
        style={{ width: size, height: size, touchAction: 'none' }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block overflow-visible">
          {trackPath && (
            <path
              d={trackPath}
              fill="none"
              stroke="var(--te-track-well)"
              strokeWidth={strokeWidth}
              strokeLinecap="butt"
            />
          )}
          {activePath && (
            <path
              d={activePath}
              fill="none"
              stroke={accentColor}
              strokeWidth={strokeWidth}
              strokeLinecap="butt"
            />
          )}
          <circle
            cx={cx}
            cy={cy}
            r={dialR}
            fill="var(--te-bg-elevated)"
            stroke={isDragging ? accentColor : 'var(--te-border-strong)'}
            strokeWidth={1}
          />
          <line
            x1={needleInner.x}
            y1={needleInner.y}
            x2={needleOuter.x}
            y2={needleOuter.y}
            stroke={accent === 'neutral' ? 'var(--te-text-primary)' : accentColor}
            strokeWidth={Math.max(1.75, size * 0.045)}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <span className="font-mono-te text-[10px] font-medium text-[var(--te-text-primary)] leading-none tabular-nums">
        {displayValue}
      </span>
    </div>
  );
}
