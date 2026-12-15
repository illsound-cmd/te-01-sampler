import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';

export interface FloatingBarProps {
  anchorX: number;
  anchorY: number;
  containerWidth: number;
  containerHeight: number;
  onSplit?: () => void;
  onCut?: () => void;
  onDelete?: () => void;
  onFadeIn?: () => void;
  onFadeOut?: () => void;
  onSilence?: () => void;
  onExportSlice?: () => void;
  onOpenPitchShift?: () => void;
  onOpenSaturator?: () => void;
  onOpenMultiband?: () => void;
}

export function FloatingBar({
  anchorX,
  anchorY,
  containerWidth,
  containerHeight,
  onSplit,
  onCut,
  onDelete,
  onFadeIn,
  onFadeOut,
  onSilence,
  onExportSlice,
  onOpenPitchShift,
  onOpenSaturator,
  onOpenMultiband,
}: FloatingBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [dspOpen, setDspOpen] = useState(false);
  const [barSize, setBarSize] = useState({ width: 356, height: 26 });
  const [dragOffset, setDragOffset] = useState({ dx: 0, dy: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origDx: number;
    origDy: number;
  }>({ active: false, startX: 0, startY: 0, origDx: 0, origDy: 0 });

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setBarSize((prev) =>
        Math.abs(prev.width - rect.width) > 1 || Math.abs(prev.height - rect.height) > 1
          ? { width: rect.width, height: rect.height }
          : prev
      );
    }
  }, [dspOpen]);

  useEffect(() => {
    if (!dspOpen) return;
    const handleDocDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setDspOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDspOpen(false);
    };
    document.addEventListener('mousedown', handleDocDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleDocDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [dspOpen]);

  const handleDragStart = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button')) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        origDx: dragOffset.dx,
        origDy: dragOffset.dy,
      };
      setIsDragging(true);
    },
    [dragOffset]
  );

  const handleDragMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    e.stopPropagation();
    setDragOffset({
      dx: d.origDx + (e.clientX - d.startX),
      dy: d.origDy + (e.clientY - d.startY),
    });
  }, []);

  const handleDragEnd = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const maxLeft = Math.max(8, containerWidth - barSize.width - 8);
  const maxTop = Math.max(4, containerHeight - barSize.height - 8);
  const left = Math.min(maxLeft, Math.max(8, anchorX - barSize.width / 2 + dragOffset.dx));
  const top = Math.min(maxTop, Math.max(4, anchorY + dragOffset.dy));

  const btnClass =
    'px-1.5 py-1 font-mono-te text-[9.5px] font-medium tracking-[0.03em] uppercase text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)] hover:bg-[var(--te-bg-hover)] transition-colors cursor-pointer whitespace-nowrap';

  return (
    <div
      ref={barRef}
      data-testid="floating-bar"
      onPointerDown={handleDragStart}
      onPointerMove={handleDragMove}
      onPointerUp={handleDragEnd}
      onPointerCancel={handleDragEnd}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        boxShadow: 'var(--te-shadow-floating)',
      }}
      className={`absolute z-20 inline-flex items-center rounded-[6px] border border-[var(--te-border-strong)] bg-[var(--te-bg-pill)] select-none ${
        isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
    >
      {/* Subtle 6-dot drag grip (double-click to re-center) */}
      <div
        title="Drag bar (Double-click to re-center)"
        onDoubleClick={() => setDragOffset({ dx: 0, dy: 0 })}
        className="px-1.5 py-1.5 flex items-center justify-center text-[var(--te-text-muted)] hover:text-[var(--te-text-secondary)] border-r border-[var(--te-border)]"
      >
        <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" aria-hidden="true">
          <circle cx="1.5" cy="1.5" r="0.9" />
          <circle cx="4.5" cy="1.5" r="0.9" />
          <circle cx="1.5" cy="5" r="0.9" />
          <circle cx="4.5" cy="5" r="0.9" />
          <circle cx="1.5" cy="8.5" r="0.9" />
          <circle cx="4.5" cy="8.5" r="0.9" />
        </svg>
      </div>

      <div className="inline-flex items-center divide-x divide-[var(--te-border)]">
        <button
          type="button"
          data-testid="floating-split"
          title="Add Slice Markers at Selection Bounds"
          onClick={onSplit}
          className={btnClass}
        >
          SPLIT
        </button>
        <button
          type="button"
          data-testid="floating-cut"
          title="Cut Selection to Clipboard"
          onClick={onCut}
          className={btnClass}
        >
          CUT
        </button>
        <button
          type="button"
          data-testid="floating-delete"
          title="Delete Selection"
          onClick={onDelete}
          className={btnClass}
        >
          DELETE
        </button>
        <button
          type="button"
          data-testid="floating-fade-in"
          title="Apply Fade In to Selection"
          onClick={onFadeIn}
          className={btnClass}
        >
          FADE IN
        </button>
        <button
          type="button"
          data-testid="floating-fade-out"
          title="Apply Fade Out to Selection"
          onClick={onFadeOut}
          className={btnClass}
        >
          FADE OUT
        </button>
        <button
          type="button"
          data-testid="floating-silence"
          title="Zero / Silence Selection"
          onClick={onSilence}
          className={btnClass}
        >
          SILENCE
        </button>
        <button
          type="button"
          data-testid="floating-export-slice"
          title="Export Selection as WAV/MP3"
          onClick={onExportSlice}
          className={btnClass}
        >
          EXPORT SLICE
        </button>

        {/* DSP Popover Trigger */}
        <div className="relative">
          <button
            type="button"
            data-testid="floating-dsp"
            title="Open DSP Processors on Selection"
            aria-expanded={dspOpen}
            onClick={() => setDspOpen((prev) => !prev)}
            className={`${btnClass} rounded-r-[5px] inline-flex items-center gap-1 ${
              dspOpen
                ? 'bg-[var(--te-accent-orange)] text-white hover:bg-[var(--te-accent-orange-hover)] hover:text-white'
                : ''
            }`}
          >
            <span>DSP</span>
            <span className="text-[8px] opacity-80">▾</span>
          </button>

          {dspOpen && (
            <div
              role="menu"
              className="absolute right-0 top-[calc(100%+4px)] min-w-[144px] rounded-[5px] border border-[var(--te-border-strong)] bg-[var(--te-bg-elevated)] p-1 flex flex-col gap-0.5 z-30"
              style={{ boxShadow: 'var(--te-shadow-floating)' }}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="floating-dsp-stretch"
                onClick={() => {
                  setDspOpen(false);
                  onOpenPitchShift?.();
                }}
                className="flex items-center justify-between px-2 py-1.5 rounded-[3px] font-mono-te text-[10px] text-[var(--te-text-primary)] hover:bg-[var(--te-bg-hover)] cursor-pointer text-left"
              >
                <span className="font-semibold">STRETCH</span>
                <span className="text-[9px] text-[var(--te-text-muted)]">PITCH/BPM</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="floating-dsp-sat"
                onClick={() => {
                  setDspOpen(false);
                  onOpenSaturator?.();
                }}
                className="flex items-center justify-between px-2 py-1.5 rounded-[3px] font-mono-te text-[10px] text-[var(--te-text-primary)] hover:bg-[var(--te-bg-hover)] cursor-pointer text-left"
              >
                <span className="font-semibold">SAT</span>
                <span className="text-[9px] text-[var(--te-text-muted)]">SATURATOR</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="floating-dsp-c4"
                onClick={() => {
                  setDspOpen(false);
                  onOpenMultiband?.();
                }}
                className="flex items-center justify-between px-2 py-1.5 rounded-[3px] font-mono-te text-[10px] text-[var(--te-text-primary)] hover:bg-[var(--te-bg-hover)] cursor-pointer text-left"
              >
                <span className="font-semibold">C4</span>
                <span className="text-[9px] text-[var(--te-text-muted)]">MULTIBAND</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
