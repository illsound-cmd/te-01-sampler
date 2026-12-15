import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ActiveModal, ActiveTool, AudioState, ThemeMode } from '../../types/audio';
import { useEditorStore } from '../../store/useEditorStore';
import {
  IconAutoBeat,
  IconCut,
  IconDelete,
  IconExport,
  IconFadeIn,
  IconFadeOut,
  IconImport,
  IconMarker,
  IconMoon,
  IconMultiband,
  IconPause,
  IconPitchShift,
  IconPlay,
  IconRedo,
  IconSaturator,
  IconSelect,
  IconSilence,
  IconSlice,
  IconStems,
  IconSun,
  IconUndo,
  IconZoomIn,
  IconZoomOut,
} from '../ui/TEIcons';

export interface TopIconBarProps {
  fileName?: string;
  bitDepth?: 16 | 24;
  sampleRate?: number;
  channels?: number;
  durationSec?: number;
  playheadSec?: number;
  bpm?: number;
  timeSignature?: string;
  isPlaying?: boolean;
  isLooping?: boolean;
  theme?: ThemeMode;
  activeTool?: ActiveTool;
  activeModal?: ActiveModal;
  hasSelection?: boolean;
  hasBuffer?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  zoom?: number;
  stemsStatus?: AudioState['stemsStatus'];
  onImportFile?: () => void;
  onExport?: () => void;
  onSelectTool?: (tool: ActiveTool) => void;
  onTogglePlay?: () => void;
  onSlice?: () => void;
  onCut?: () => void;
  onDelete?: () => void;
  onFadeIn?: () => void;
  onFadeOut?: () => void;
  onSilence?: () => void;
  onAddMarker?: () => void;
  onAutoBeat?: () => void;
  onOpenPitchShift?: () => void;
  onOpenSaturator?: () => void;
  onOpenMultiband?: () => void;
  onSeparateStems?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onBpmChange?: (bpm: number) => void;
  onTapTempo?: () => void;
  onToggleLoop?: () => void;
  onToggleTheme?: () => void;
}

export function formatTimecode(sec: number): string {
  const totalMs = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatBarBeat(sec: number, bpm: number, timeSignature: string): string {
  const beatsPerBar = Math.max(1, parseInt(timeSignature.split('/')[0] ?? '4', 10) || 4);
  const safeBpm = bpm > 0 ? bpm : 100;
  const totalBeats = Math.max(0, Number.isFinite(sec) ? sec : 0) * (safeBpm / 60);
  const bar = Math.floor(totalBeats / beatsPerBar) + 1;
  const beat = Math.floor(totalBeats % beatsPerBar) + 1;
  const sub = Math.floor((totalBeats % 1) * 16);
  return `${String(bar).padStart(2, '0')}:${String(beat).padStart(2, '0')}:${String(sub).padStart(2, '0')}`;
}

interface ToolbarBtnProps {
  testId: string;
  title: string;
  ariaLabel: string;
  active?: boolean;
  accent?: 'orange' | 'teal';
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}

function ToolbarBtn({
  testId,
  title,
  ariaLabel,
  active = false,
  accent,
  disabled = false,
  onClick,
  children,
}: ToolbarBtnProps) {
  let stateClass =
    'text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)] hover:bg-[var(--te-bg-hover)] border-transparent';

  if (active && accent === 'orange') {
    stateClass =
      'bg-[var(--te-accent-orange-tint)] text-[var(--te-accent-orange)] border-[var(--te-accent-orange)]';
  } else if (active && accent === 'teal') {
    stateClass =
      'bg-[var(--te-accent-teal-dim)] text-[var(--te-accent-teal)] border-[var(--te-accent-teal)]';
  } else if (active) {
    stateClass =
      'bg-[var(--te-bg-active)] text-[var(--te-text-primary)] border-[var(--te-border-strong)]';
  }

  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`w-6 h-6 inline-flex items-center justify-center rounded-[4px] border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${stateClass}`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="w-px h-4 bg-[var(--te-border)] mx-0.5 shrink-0" aria-hidden="true" />;
}

export function TopIconBar(props: TopIconBarProps) {
  const store = useEditorStore();

  const fileName = props.fileName ?? store.fileName;
  const bitDepth = props.bitDepth ?? store.bitDepth;
  const sampleRate = props.sampleRate ?? store.buffer?.sampleRate ?? 44100;
  const channels = props.channels ?? store.buffer?.channels.length ?? 2;
  const durationSec = props.durationSec ?? store.buffer?.duration ?? 0;
  const playheadSec = props.playheadSec ?? store.playheadSec;
  const bpm = props.bpm ?? store.bpm;
  const timeSignature = props.timeSignature ?? store.timeSignature;
  const isPlaying = props.isPlaying ?? store.isPlaying;
  const isLooping = props.isLooping ?? store.isLooping;
  const theme = props.theme ?? store.theme;
  const activeTool = props.activeTool ?? store.activeTool;
  const activeModal = props.activeModal ?? store.activeModal;
  const hasBuffer = props.hasBuffer ?? Boolean(store.buffer);
  const hasSelection = props.hasSelection ?? Boolean(store.selection);
  const canUndo = props.canUndo ?? store.undoStack.length > 0;
  const canRedo = props.canRedo ?? store.redoStack.length > 0;
  const zoom = props.zoom ?? store.zoom;
  const stemsStatus = props.stemsStatus ?? store.stemsStatus;

  const [bpmDraft, setBpmDraft] = useState(bpm.toFixed(2));
  const [tapFlash, setTapFlash] = useState(false);

  useEffect(() => {
    setBpmDraft(bpm.toFixed(2));
  }, [bpm]);

  const commitBpm = () => {
    const parsed = parseFloat(bpmDraft);
    if (Number.isFinite(parsed) && parsed > 0) {
      const clamped = Math.max(30, Math.min(300, parsed));
      (props.onBpmChange ?? store.setBpm)(clamped);
      setBpmDraft(clamped.toFixed(2));
    } else {
      setBpmDraft(bpm.toFixed(2));
    }
  };

  const handleBpmKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      commitBpm();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      setBpmDraft(bpm.toFixed(2));
      e.currentTarget.blur();
    }
  };

  const handleTap = () => {
    setTapFlash(true);
    setTimeout(() => setTapFlash(false), 120);
    props.onTapTempo?.();
  };

  const sampleRateKHz = (sampleRate / 1000).toFixed(1);
  const channelLabel = channels >= 2 ? 'STEREO' : 'MONO';
  const durationFormatted = formatTimecode(durationSec);
  const playheadFormatted = formatTimecode(playheadSec);
  const barBeat = formatBarBeat(playheadSec, bpm, timeSignature);

  return (
    <header
      data-testid="top-icon-bar"
      className="w-full flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 px-1.5 py-1 select-none"
    >
      {/* Left: Workstation title + loaded file specification */}
      <div className="flex flex-col justify-center min-w-0 shrink">
        <h1 className="text-[13px] font-bold tracking-[0.04em] text-[var(--te-text-primary)] leading-tight uppercase truncate">
          TE-AUDIO EDIT // SAMPLER WORKSTATION
        </h1>
        <div
          data-testid="file-spec-line"
          className="font-mono-te text-[9.5px] tracking-[0.02em] text-[var(--te-text-muted)] leading-tight uppercase truncate mt-0.5"
        >
          FILE: <span className="text-[var(--te-text-secondary)]">{fileName}</span> ({bitDepth}-BIT /{' '}
          {sampleRateKHz} KHZ / {channelLabel}) [{durationFormatted}]
        </div>
      </div>

      {/* Center: Hardware Capsule Toolbar */}
      <nav
        aria-label="Workstation tools"
        className="flex items-center flex-nowrap overflow-x-auto bg-[var(--te-bg-pill)] border border-[var(--te-border)] rounded-[7px] px-1.5 py-1 gap-0.5 shadow-sm shrink-0"
      >
        <ToolbarBtn
          testId="btn-import"
          title="Import Audio File (WAV, MP3, FLAC)"
          ariaLabel="Import Audio File"
          onClick={props.onImportFile}
        >
          <IconImport size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-export"
          title="Export Audio / Slices"
          ariaLabel="Export Audio"
          disabled={!hasBuffer}
          onClick={props.onExport ?? (() => store.setActiveModal('export'))}
        >
          <IconExport size={16} />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn
          testId="tool-select"
          title="Select Tool (V)"
          ariaLabel="Select Tool"
          active={activeTool === 'select'}
          onClick={() => (props.onSelectTool ?? store.setActiveTool)('select')}
        >
          <IconSelect size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-play-pause"
          title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          ariaLabel={isPlaying ? 'Pause Playback' : 'Play Playback'}
          active={isPlaying}
          accent="orange"
          disabled={!hasBuffer}
          onClick={props.onTogglePlay ?? (() => store.setPlaying(!isPlaying))}
        >
          {isPlaying ? <IconPause size={16} /> : <IconPlay size={16} />}
        </ToolbarBtn>
        <ToolbarBtn
          testId="tool-slice"
          title="Slice / Split Tool (S)"
          ariaLabel="Slice Tool"
          active={activeTool === 'slice'}
          accent="orange"
          disabled={!hasBuffer}
          onClick={() => {
            if (props.onSlice) {
              props.onSlice();
            } else {
              store.setActiveTool(activeTool === 'slice' ? 'select' : 'slice');
            }
          }}
        >
          <IconSlice size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-cut"
          title="Cut Selection (Ctrl+X)"
          ariaLabel="Cut Selection"
          disabled={!hasSelection}
          onClick={props.onCut}
        >
          <IconCut size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-delete"
          title="Delete Selection (Del)"
          ariaLabel="Delete Selection"
          disabled={!hasSelection}
          onClick={props.onDelete}
        >
          <IconDelete size={16} />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn
          testId="btn-fade-in"
          title="Apply Fade In"
          ariaLabel="Fade In"
          disabled={!hasSelection}
          onClick={props.onFadeIn}
        >
          <IconFadeIn size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-fade-out"
          title="Apply Fade Out"
          ariaLabel="Fade Out"
          disabled={!hasSelection}
          onClick={props.onFadeOut}
        >
          <IconFadeOut size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-silence"
          title="Silence Selection / Insert Silence"
          ariaLabel="Silence"
          disabled={!hasBuffer}
          onClick={props.onSilence}
        >
          <IconSilence size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-marker"
          title="Drop Slice Marker at Playhead (M)"
          ariaLabel="Add Marker"
          disabled={!hasBuffer}
          onClick={props.onAddMarker ?? (() => store.addMarker(playheadSec))}
        >
          <IconMarker size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-auto-beat"
          title="Auto-Beat Transient Detection"
          ariaLabel="Auto-Beat Detect"
          active={activeModal === 'autoSlice'}
          disabled={!hasBuffer}
          onClick={props.onAutoBeat ?? (() => store.setActiveModal('autoSlice'))}
        >
          <IconAutoBeat size={16} />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn
          testId="btn-pitch-shift"
          title="Pitch Shift & BPM Time-Stretch"
          ariaLabel="Pitch Shift"
          active={activeModal === 'pitchShift'}
          accent="orange"
          disabled={!hasBuffer}
          onClick={props.onOpenPitchShift ?? (() => store.setActiveModal('pitchShift'))}
        >
          <IconPitchShift size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-saturator"
          title="Analog Saturator"
          ariaLabel="Saturator"
          active={activeModal === 'saturator'}
          accent="orange"
          disabled={!hasBuffer}
          onClick={props.onOpenSaturator ?? (() => store.setActiveModal('saturator'))}
        >
          <IconSaturator size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-multiband"
          title="C4 Multiband Parametric Processor"
          ariaLabel="C4 Multiband"
          active={activeModal === 'multibandC4'}
          accent="teal"
          disabled={!hasBuffer}
          onClick={props.onOpenMultiband ?? (() => store.setActiveModal('multibandC4'))}
        >
          <IconMultiband size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-stems"
          title="4-Stem AI Separation (HTDemucs)"
          ariaLabel="Separate Stems"
          active={stemsStatus === 'separating' || stemsStatus === 'ready'}
          accent={stemsStatus === 'separating' ? 'orange' : 'teal'}
          disabled={!hasBuffer}
          onClick={props.onSeparateStems}
        >
          <IconStems size={16} />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn
          testId="btn-undo"
          title="Undo (Ctrl+Z)"
          ariaLabel="Undo"
          disabled={!canUndo}
          onClick={props.onUndo ?? store.undo}
        >
          <IconUndo size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-redo"
          title="Redo (Ctrl+Y)"
          ariaLabel="Redo"
          disabled={!canRedo}
          onClick={props.onRedo ?? store.redo}
        >
          <IconRedo size={16} />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn
          testId="btn-zoom-in"
          title="Zoom In (+)"
          ariaLabel="Zoom In"
          disabled={!hasBuffer || zoom >= 32}
          onClick={props.onZoomIn ?? (() => store.setZoom(Math.min(32, zoom * 1.5)))}
        >
          <IconZoomIn size={16} />
        </ToolbarBtn>
        <ToolbarBtn
          testId="btn-zoom-out"
          title="Zoom Out (-)"
          ariaLabel="Zoom Out"
          disabled={!hasBuffer || zoom <= 1}
          onClick={props.onZoomOut ?? (() => store.setZoom(Math.max(1, zoom / 1.5)))}
        >
          <IconZoomOut size={16} />
        </ToolbarBtn>
      </nav>

      {/* Right: BPM + TAP | Time Signature | Timecode | BAR:BEAT | LOOP | THEME */}
      <div className="flex items-center gap-2.5 font-mono-te shrink-0">
        {/* BPM + TAP */}
        <div className="flex flex-col items-start">
          <span className="text-[9px] uppercase tracking-wider text-[var(--te-text-muted)] leading-none mb-0.5">
            BPM
          </span>
          <div className="flex items-center gap-1">
            <input
              type="text"
              inputMode="decimal"
              data-testid="bpm-input"
              aria-label="Project BPM"
              value={bpmDraft}
              onChange={(e) => setBpmDraft(e.target.value)}
              onBlur={commitBpm}
              onKeyDown={handleBpmKeyDown}
              className="w-[56px] bg-transparent border border-transparent hover:border-[var(--te-border)] focus:border-[var(--te-accent-orange)] focus:bg-[var(--te-bg-inset)] rounded-[3px] px-1 py-0 text-[12.5px] font-medium text-[var(--te-text-primary)] tabular-nums outline-none leading-tight"
            />
            <button
              type="button"
              data-testid="btn-tap-tempo"
              title="Tap Tempo"
              aria-label="Tap Tempo"
              onClick={handleTap}
              className={`px-1.5 py-0.5 text-[9px] font-semibold tracking-wider rounded-[3px] border transition-colors cursor-pointer ${
                tapFlash
                  ? 'bg-[var(--te-accent-orange)] border-[var(--te-accent-orange)] text-white'
                  : 'bg-[var(--te-bg-elevated)] border-[var(--te-border)] text-[var(--te-text-secondary)] hover:text-[var(--te-text-primary)] hover:border-[var(--te-border-strong)]'
              }`}
            >
              TAP
            </button>
          </div>
        </div>

        {/* Time Signature */}
        <div className="flex flex-col items-center justify-end self-end pb-0.5">
          <span className="text-[12px] text-[var(--te-text-secondary)] tabular-nums leading-tight">
            {timeSignature}
          </span>
        </div>

        {/* Timecode stack */}
        <div className="flex flex-col items-start">
          <span
            data-testid="playhead-time"
            className="text-[10px] text-[var(--te-text-muted)] tabular-nums leading-none mb-0.5"
          >
            {playheadFormatted}
          </span>
          <span
            data-testid="duration-time"
            className="text-[13px] font-medium text-[var(--te-text-primary)] tabular-nums leading-tight"
          >
            / {durationFormatted}
          </span>
        </div>

        {/* BAR:BEAT */}
        <div className="hidden sm:flex flex-col items-start">
          <span className="text-[9px] uppercase tracking-wider text-[var(--te-text-muted)] leading-none mb-0.5">
            BAR:BEAT
          </span>
          <span
            data-testid="bar-beat-readout"
            className="text-[13px] font-medium text-[var(--te-text-primary)] tabular-nums leading-tight"
          >
            {barBeat}
          </span>
        </div>

        {/* LOOP Toggle */}
        <div className="flex flex-col items-start">
          <span className="text-[9px] uppercase tracking-wider text-[var(--te-text-muted)] leading-none mb-0.5">
            LOOP
          </span>
          <button
            type="button"
            data-testid="loop-toggle"
            title="Toggle Loop Playback (L)"
            aria-label="Toggle Loop Playback"
            aria-pressed={isLooping}
            onClick={props.onToggleLoop ?? (() => store.setLooping(!isLooping))}
            className="text-[12px] font-medium tabular-nums leading-tight cursor-pointer bg-transparent border-0 p-0"
          >
            <span className={isLooping ? 'text-[var(--te-accent-orange)]' : 'text-[var(--te-text-muted)]'}>
              [{isLooping ? 'ON' : 'OFF'}]
            </span>
          </button>
        </div>

        {/* Theme Toggle */}
        <button
          type="button"
          data-testid="theme-toggle"
          title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          aria-label="Toggle Theme"
          onClick={props.onToggleTheme ?? store.toggleTheme}
          className="te-btn inline-flex items-center gap-1.5 px-2 py-1 text-[10px] font-medium tracking-wider uppercase"
        >
          {theme === 'dark' ? <IconMoon size={13} /> : <IconSun size={13} />}
          <span>{theme === 'dark' ? 'DARK' : 'LIGHT'}</span>
        </button>
      </div>
    </header>
  );
}
