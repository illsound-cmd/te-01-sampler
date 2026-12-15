import { useMemo } from 'react';

export interface AnalogVUMeterProps {
  label: string;
  valueDb: number;
  minDb?: number;
  maxDb?: number;
  width?: number;
  height?: number;
}

export interface BarMeterProps {
  level: number;
  peak?: number;
  orientation?: 'vertical' | 'horizontal';
  color?: 'teal' | 'orange';
  width?: number;
  height?: number;
  bipolarGr?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

const VU_TICKS = [-20, -10, -7, -5, -3, 0, 1, 2, 3];

function dbToNormalized(db: number, minDb: number, maxDb: number): number {
  const c = clamp(db, minDb, maxDb);
  // Use authentic analog VU voltage law when standard -20..+3 scale is active
  if (minDb === -20 && maxDb === 3) {
    const vMin = Math.pow(10, -20 / 20); // 0.1
    const vMax = Math.pow(10, 3 / 20); // ~1.4125
    const v = Math.pow(10, c / 20);
    return clamp((v - vMin) / (vMax - vMin), 0, 1);
  }
  const span = maxDb - minDb || 1;
  return clamp((c - minDb) / span, 0, 1);
}

function normToRad(norm: number): number {
  // -46 deg to +46 deg around straight up (-90 deg in SVG coords)
  const deg = -90 + (-46 + norm * 92);
  return (deg * Math.PI) / 180;
}

export function AnalogVUMeter({
  label,
  valueDb,
  minDb = -20,
  maxDb = 3,
  width = 188,
  height = 108,
}: AnalogVUMeterProps) {
  const safeDb = Number.isFinite(valueDb) ? valueDb : minDb;
  const norm = dbToNormalized(safeDb, minDb, maxDb);
  const angleDeg = -46 + norm * 92;

  const cx = width / 2;
  const cy = height - 18;
  const arcR = Math.min(width * 0.44, height * 0.72);

  const ticks = useMemo(() => {
    const tickValues =
      minDb === -20 && maxDb === 3
        ? VU_TICKS
        : Array.from({ length: 7 }, (_, i) => minDb + ((maxDb - minDb) * i) / 6);

    return tickValues.map((tv) => {
      const n = dbToNormalized(tv, minDb, maxDb);
      const rad = normToRad(n);
      const isZero = Math.abs(tv) < 0.01;
      const isMajor = isZero || tv === -20 || tv === -10 || tv === -5 || tv === -3 || tv === 3;
      const innerR = arcR - (isMajor ? 7 : 4);
      const labelR = arcR + 9;
      return {
        val: tv,
        isRed: tv > 0,
        isZero,
        isMajor,
        x1: cx + Math.cos(rad) * innerR,
        y1: cy + Math.sin(rad) * innerR,
        x2: cx + Math.cos(rad) * arcR,
        y2: cy + Math.sin(rad) * arcR,
        lx: cx + Math.cos(rad) * labelR,
        ly: cy + Math.sin(rad) * labelR,
      };
    });
  }, [cx, cy, arcR, minDb, maxDb]);

  const zeroNorm = dbToNormalized(0, minDb, maxDb);
  const startRad = normToRad(0);
  const zeroRad = normToRad(zeroNorm);
  const endRad = normToRad(1);

  const arcPt = (r: number, rad: number) => `${(cx + Math.cos(rad) * r).toFixed(2)} ${(cy + Math.sin(rad) * r).toFixed(2)}`;
  const mainArcPath = `M ${arcPt(arcR, startRad)} A ${arcR} ${arcR} 0 0 1 ${arcPt(arcR, zeroRad)}`;
  const redArcPath = `M ${arcPt(arcR, zeroRad)} A ${arcR} ${arcR} 0 0 1 ${arcPt(arcR, endRad)}`;

  const clampedVu = clamp(safeDb, minDb, maxDb);
  const vuLabel = `${clampedVu >= 0 ? '+' : ''}${clampedVu.toFixed(1)} VU`;
  const dbLabel = safeDb <= -60 ? '-INF dB' : `${safeDb >= 0 ? '+' : ''}${safeDb.toFixed(1)} dB`;

  return (
    <div
      className="relative flex flex-col justify-between rounded-[4px] border border-[var(--te-border)] bg-[var(--te-bg-inset)] px-2 py-1.5 select-none"
      style={{ width, height }}
    >
      <div className="flex items-center justify-between text-[9px] font-mono-te leading-none">
        <span className="font-semibold tracking-wider text-[var(--te-text-secondary)] uppercase">
          {label}
        </span>
        <span
          className={`tabular-nums font-medium ${
            safeDb > 0 ? 'text-[var(--te-accent-orange)]' : 'text-[var(--te-text-primary)]'
          }`}
        >
          {vuLabel}
        </span>
      </div>

      <svg
        width={width - 16}
        height={height - 34}
        viewBox={`0 0 ${width} ${height - 10}`}
        className="overflow-visible self-center"
      >
        {/* Main neutral arc (-20..0 VU) */}
        <path
          d={mainArcPath}
          fill="none"
          stroke="var(--te-border-strong)"
          strokeWidth={1.75}
        />
        {/* Red-zone arc (0..+3 VU) */}
        <path
          d={redArcPath}
          fill="none"
          stroke="var(--te-accent-orange)"
          strokeWidth={2.25}
        />

        {/* Scale ticks & numbers */}
        {ticks.map((t) => (
          <g key={t.val}>
            <line
              x1={t.x1}
              y1={t.y1}
              x2={t.x2}
              y2={t.y2}
              stroke={t.isRed ? 'var(--te-accent-orange)' : t.isZero ? 'var(--te-text-primary)' : 'var(--te-text-secondary)'}
              strokeWidth={t.isMajor ? 1.5 : 1}
            />
            {t.isMajor && (
              <text
                x={t.lx}
                y={t.ly}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={8}
                fontFamily="JetBrains Mono, monospace"
                fill={t.isRed ? 'var(--te-accent-orange)' : 'var(--te-text-muted)'}
              >
                {t.val > 0 ? `+${t.val}` : t.val}
              </text>
            )}
          </g>
        ))}

        {/* Needle */}
        <g
          style={{
            transform: `rotate(${angleDeg.toFixed(2)}deg)`,
            transformOrigin: `${cx}px ${cy}px`,
            transition: 'transform 65ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <line
            x1={cx}
            y1={cy}
            x2={cx}
            y2={cy - arcR + 4}
            stroke={safeDb > 0 ? 'var(--te-accent-orange)' : 'var(--te-text-primary)'}
            strokeWidth={1.75}
            strokeLinecap="round"
          />
          <circle
            cx={cx}
            cy={cy - arcR + 8}
            r={1.5}
            fill="var(--te-accent-orange)"
          />
        </g>

        {/* Pivot cap */}
        <circle
          cx={cx}
          cy={cy}
          r={4.5}
          fill="var(--te-bg-elevated)"
          stroke="var(--te-border-strong)"
          strokeWidth={1.25}
        />
      </svg>

      <div className="flex items-center justify-between text-[9px] font-mono-te leading-none text-[var(--te-text-muted)]">
        <span>VU</span>
        <span className="tabular-nums">{dbLabel}</span>
      </div>
    </div>
  );
}

export function BarMeter({
  level,
  peak,
  orientation = 'vertical',
  color = 'teal',
  width,
  height,
  bipolarGr = false,
}: BarMeterProps) {
  const isVertical = orientation === 'vertical';
  const w = width ?? (isVertical ? 8 : 112);
  const h = height ?? (isVertical ? 96 : 6);

  const safeLevel = Number.isFinite(level) ? level : 0;
  const fillColor = color === 'orange' ? 'var(--te-accent-orange)' : 'var(--te-accent-teal)';

  if (bipolarGr) {
    const bipolar = clamp(safeLevel, -1, 1);
    const magPct = Math.abs(bipolar) * 50;
    const isReduction = bipolar < 0;
    const barColor = isReduction ? 'var(--te-accent-orange)' : 'var(--te-accent-teal)';

    return (
      <div
        className="relative overflow-hidden rounded-[2px] border border-[var(--te-border)] bg-[var(--te-bg-inset)]"
        style={{ width: w, height: h }}
        aria-label="Gain reduction meter"
      >
        {/* Zero center hairline */}
        <div
          className="absolute pointer-events-none"
          style={
            isVertical
              ? { left: 0, right: 0, top: '50%', height: '1px', backgroundColor: 'var(--te-border-strong)' }
              : { top: 0, bottom: 0, left: '50%', width: '1px', backgroundColor: 'var(--te-border-strong)' }
          }
        />
        {magPct > 0.2 && (
          <div
            className="absolute"
            style={
              isVertical
                ? {
                    left: 0,
                    right: 0,
                    top: isReduction ? '50%' : `${50 - magPct}%`,
                    height: `${magPct}%`,
                    backgroundColor: barColor,
                  }
                : {
                    top: 0,
                    bottom: 0,
                    left: isReduction ? `${50 - magPct}%` : '50%',
                    width: `${magPct}%`,
                    backgroundColor: barColor,
                  }
            }
          />
        )}
      </div>
    );
  }

  const normLevel = clamp(safeLevel, 0, 1);
  const normPeak = peak !== undefined && Number.isFinite(peak) ? clamp(peak, 0, 1) : undefined;
  const isHot = safeLevel > 0.92;

  return (
    <div
      className="relative overflow-hidden rounded-[2px] border border-[var(--te-border)] bg-[var(--te-bg-inset)]"
      style={{ width: w, height: h }}
      aria-label="Signal level meter"
    >
      {/* Main signal level bar */}
      <div
        className="absolute"
        style={
          isVertical
            ? {
                left: 0,
                right: 0,
                bottom: 0,
                height: `${(normLevel * 100).toFixed(2)}%`,
                backgroundColor: isHot ? 'var(--te-accent-orange)' : fillColor,
                transition: 'height 35ms linear',
              }
            : {
                top: 0,
                bottom: 0,
                left: 0,
                width: `${(normLevel * 100).toFixed(2)}%`,
                backgroundColor: isHot ? 'var(--te-accent-orange)' : fillColor,
                transition: 'width 35ms linear',
              }
        }
      />

      {/* Orange peak hold cap */}
      {normPeak !== undefined && normPeak > 0.01 && (
        <div
          className="absolute pointer-events-none"
          style={
            isVertical
              ? {
                  left: 0,
                  right: 0,
                  bottom: `calc(${(normPeak * 100).toFixed(2)}% - 2px)`,
                  height: '2px',
                  backgroundColor: 'var(--te-accent-orange)',
                }
              : {
                  top: 0,
                  bottom: 0,
                  left: `calc(${(normPeak * 100).toFixed(2)}% - 2px)`,
                  width: '2px',
                  backgroundColor: 'var(--te-accent-orange)',
                }
          }
        />
      )}
    </div>
  );
}
