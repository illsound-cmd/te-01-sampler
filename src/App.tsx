import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  TapTempoTracker,
  audioEngine,
  detectBeats,
  detectBpm,
  exportMp3,
  exportSlicesZip,
  exportWav,
  sliceBuffer,
  splitAt,
  cut as cutBuffer,
  deleteRegion,
  applyFade,
  insertSilence,
  cloneSnapshot,
  triggerDownload,
} from './audio/core';
import { DEMO_SAMPLES, generateDemoSample } from './audio/demoSamples';
import { processMultibandC4Offline } from './audio/dsp/multiband/MultibandC4DSP';
import { useEditorStore } from './store/useEditorStore';
import type {
  AudioBufferSnapshot,
  ExportFormat,
  FadeCurve,
  Marker,
  SelectionRegion,
} from './types/audio';
import { TopIconBar } from './components/workspace/TopIconBar';
import { WaveformCanvas } from './components/workspace/WaveformCanvas';
import { MultibandC4Modal, MultibandC4Rack } from './components/plugins/MultibandC4Modal';
import { PitchShiftModal, PitchShiftRack } from './components/plugins/PitchShiftModal';
import { SaturatorModal } from './components/plugins/SaturatorModal';
import { IconClose, IconExport } from './components/ui/TEIcons';

function concatBuffers(parts: AudioBufferSnapshot[]): AudioBufferSnapshot {
  const sampleRate = parts[0]?.sampleRate ?? 44100;
  const numChannels = Math.max(1, ...parts.map((p) => p.channels.length));
  const totalLength = parts.reduce((acc, p) => acc + p.length, 0);
  const channels: Float32Array[] = [];

  for (let ch = 0; ch < numChannels; ch++) {
    const out = new Float32Array(totalLength);
    let offset = 0;
    for (const part of parts) {
      const src = part.channels[ch] ?? part.channels[0];
      if (src && part.length > 0) {
        out.set(src.subarray(0, part.length), offset);
      }
      offset += part.length;
    }
    channels.push(out);
  }

  return {
    sampleRate,
    channels,
    length: totalLength,
    duration: totalLength / sampleRate,
  };
}

function spliceSelectionInBuffer(
  full: AudioBufferSnapshot,
  processedSlice: AudioBufferSnapshot,
  selection: SelectionRegion,
  markers: Marker[]
): { buffer: AudioBufferSnapshot; markers: Marker[]; selection: SelectionRegion } {
  const startSec = Math.max(0, Math.min(full.duration, selection.startSec));
  const endSec = Math.max(startSec, Math.min(full.duration, selection.endSec));
  const before = sliceBuffer(full, 0, startSec);
  const after = sliceBuffer(full, endSec, full.duration);
  const combined = concatBuffers([before, processedSlice, after]);

  const oldLen = endSec - startSec;
  const delta = processedSlice.duration - oldLen;
  const newEnd = startSec + processedSlice.duration;

  const adjustedMarkers = markers
    .map((m) => {
      if (m.timeSec > endSec + 1e-4) {
        return { ...m, timeSec: Math.max(0, Math.min(combined.duration, m.timeSec + delta)) };
      }
      if (m.timeSec >= startSec && m.timeSec <= endSec && oldLen > 1e-4) {
        const rel = (m.timeSec - startSec) / oldLen;
        return { ...m, timeSec: startSec + rel * processedSlice.duration };
      }
      return m;
    })
    .filter((m) => m.timeSec >= 0 && m.timeSec <= combined.duration);

  return {
    buffer: combined,
    markers: adjustedMarkers,
    selection: {
      ...selection,
      startSec,
      endSec: newEnd,
      fadeInSec: 0,
      fadeOutSec: 0,
    },
  };
}

function scaleMarkers(markers: Marker[], oldDur: number, newDur: number): Marker[] {
  if (oldDur <= 1e-6) return markers;
  const scale = newDur / oldDur;
  return markers.map((m) => ({
    ...m,
    timeSec: Math.max(0, Math.min(newDur, m.timeSec * scale)),
  }));
}

function stripFileExtension(name: string): string {
  return name.replace(/\.(wav|mp3|flac|ogg|aac|m4a|aif|aiff)$/i, '');
}

export default function App() {
  const theme = useEditorStore((s) => s.theme);
  const fileName = useEditorStore((s) => s.fileName);
  const bitDepth = useEditorStore((s) => s.bitDepth);
  const buffer = useEditorStore((s) => s.buffer);
  const markers = useEditorStore((s) => s.markers);
  const selection = useEditorStore((s) => s.selection);
  const activeTool = useEditorStore((s) => s.activeTool);
  const activeModal = useEditorStore((s) => s.activeModal);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const isLooping = useEditorStore((s) => s.isLooping);
  const playheadSec = useEditorStore((s) => s.playheadSec);
  const bpm = useEditorStore((s) => s.bpm);
  const timeSignature = useEditorStore((s) => s.timeSignature);
  const zoom = useEditorStore((s) => s.zoom);
  const scrollOffsetSec = useEditorStore((s) => s.scrollOffsetSec);
  const autoSliceSensitivity = useEditorStore((s) => s.autoSliceSensitivity);
  const autoSliceMinMs = useEditorStore((s) => s.autoSliceMinMs);
  const undoStack = useEditorStore((s) => s.undoStack);
  const redoStack = useEditorStore((s) => s.redoStack);
  const pitchShift = useEditorStore((s) => s.pitchShift);
  const pitchShiftCompareB = useEditorStore((s) => s.pitchShiftCompareB);
  const saturator = useEditorStore((s) => s.saturator);
  const multibandC4 = useEditorStore((s) => s.multibandC4);
  const c4Telemetry = useEditorStore((s) => s.c4Telemetry);

  const toggleTheme = useEditorStore((s) => s.toggleTheme);
  const loadSampleBuffer = useEditorStore((s) => s.loadSampleBuffer);
  const commitBufferMutation = useEditorStore((s) => s.commitBufferMutation);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setMarkers = useEditorStore((s) => s.setMarkers);
  const addMarker = useEditorStore((s) => s.addMarker);
  const updateMarkerTime = useEditorStore((s) => s.updateMarkerTime);
  const removeMarker = useEditorStore((s) => s.removeMarker);
  const setSelection = useEditorStore((s) => s.setSelection);
  const setClipboard = useEditorStore((s) => s.setClipboard);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setActiveModal = useEditorStore((s) => s.setActiveModal);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const setLooping = useEditorStore((s) => s.setLooping);
  const setPlayheadSec = useEditorStore((s) => s.setPlayheadSec);
  const setBpm = useEditorStore((s) => s.setBpm);
  const setZoom = useEditorStore((s) => s.setZoom);
  const setScrollOffsetSec = useEditorStore((s) => s.setScrollOffsetSec);
  const setAutoSliceConfig = useEditorStore((s) => s.setAutoSliceConfig);
  const updatePitchShift = useEditorStore((s) => s.updatePitchShift);
  const togglePitchShiftCompare = useEditorStore((s) => s.togglePitchShiftCompare);
  const updateSaturator = useEditorStore((s) => s.updateSaturator);
  const updateMultibandC4 = useEditorStore((s) => s.updateMultibandC4);
  const updateC4Band = useEditorStore((s) => s.updateC4Band);
  const setC4Telemetry = useEditorStore((s) => s.setC4Telemetry);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);

  const [selectedDemoId, setSelectedDemoId] = useState<string>('lomka-100');
  const [exportScope, setExportScope] = useState<'wholeFile' | 'selection' | 'slicesZip'>('wholeFile');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('wav24');
  const [isExporting, setIsExporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const tapTrackerRef = useRef<TapTempoTracker>(new TapTempoTracker());

  // Sync theme attribute on root element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Sync main buffer into AudioEngine whenever buffer changes
  useEffect(() => {
    audioEngine.loadBuffer(buffer);
    if (!buffer) return;
    audioEngine.seek(Math.min(useEditorStore.getState().playheadSec, buffer.duration));
  }, [buffer]);

  // Sync C4 live monitor settings into AudioEngine
  useEffect(() => {
    audioEngine.setC4Params(multibandC4);
  }, [multibandC4]);

  // Sync loop state and selection bounds into AudioEngine
  useEffect(() => {
    const loopBounds =
      selection && selection.endSec - selection.startSec > 0.005
        ? { startSec: selection.startSec, endSec: selection.endSec }
        : null;
    audioEngine.setLoop(isLooping, loopBounds);
  }, [isLooping, selection]);

  // Animation loop for transport playhead and C4 telemetry
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      const enginePlaying = audioEngine.getIsPlaying();
      const pos = audioEngine.getPlayheadSec();
      setPlayheadSec(pos);
      setC4Telemetry(audioEngine.getTelemetry());
      if (!enginePlaying) {
        setPlaying(false);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, setPlayheadSec, setC4Telemetry, setPlaying]);

  const handleTogglePlay = useCallback(() => {
    if (!buffer || buffer.length === 0) return;
    if (isPlaying) {
      audioEngine.pause();
      setPlaying(false);
      setPlayheadSec(audioEngine.getPlayheadSec());
      setC4Telemetry({
        bandGrDb: { low: 0, lmid: 0, hmid: 0, high: 0 },
        outputPeakL: 0,
        outputPeakR: 0,
      });
    } else {
      const loopBounds =
        selection && selection.endSec - selection.startSec > 0.005
          ? { startSec: selection.startSec, endSec: selection.endSec }
          : null;
      audioEngine.setLoop(isLooping, loopBounds);
      let startAt = playheadSec;
      if (isLooping && loopBounds && (startAt < loopBounds.startSec || startAt >= loopBounds.endSec)) {
        startAt = loopBounds.startSec;
      }
      audioEngine.play(startAt, loopBounds);
      setPlaying(true);
    }
  }, [
    buffer,
    isPlaying,
    selection,
    isLooping,
    playheadSec,
    setPlaying,
    setPlayheadSec,
    setC4Telemetry,
  ]);

  const handleSeek = useCallback(
    (timeSec: number) => {
      if (!buffer) return;
      const clamped = Math.max(0, Math.min(buffer.duration, timeSec));
      audioEngine.seek(clamped);
      setPlayheadSec(clamped);
    },
    [buffer, setPlayheadSec]
  );

  const handleLoadAudioFile = useCallback(
    async (file: File) => {
      try {
        if (isPlaying) {
          audioEngine.stop();
          setPlaying(false);
        }
        const decoded = await audioEngine.decodeAudioFile(file);
        const bpmEstimate = detectBpm(decoded.buffer);
        const detectedMarkers = detectBeats(decoded.buffer, {
          sensitivity: autoSliceSensitivity,
          minSliceMs: autoSliceMinMs,
        });
        const initialSel =
          detectedMarkers.length >= 3
            ? { startSec: detectedMarkers[0].timeSec, endSec: detectedMarkers[2].timeSec }
            : null;
        loadSampleBuffer(file.name, decoded.buffer, {
          bitDepth: decoded.bitDepth,
          bpm: bpmEstimate.bpm,
          markers: detectedMarkers,
          selection: initialSel,
          resetHistory: true,
          statusMessage: `LOADED // ${file.name.toUpperCase()} (${bpmEstimate.bpm.toFixed(1)} BPM)`,
        });
        setSelectedDemoId('');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to decode audio file';
        setStatusMessage(`IMPORT ERROR // ${msg}`);
      }
    },
    [
      isPlaying,
      autoSliceSensitivity,
      autoSliceMinMs,
      loadSampleBuffer,
      setPlaying,
      setStatusMessage,
    ]
  );

  // Prevent browser file-open navigation anywhere on the window and accept audio drops outside modal dialogs
  useEffect(() => {
    const onWinDragOver = (e: globalThis.DragEvent) => {
      e.preventDefault();
    };
    const onWinDrop = (e: globalThis.DragEvent) => {
      e.preventDefault();
      if (activeModal !== 'none') return;
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleLoadAudioFile(file);
      }
    };
    window.addEventListener('dragover', onWinDragOver);
    window.addEventListener('drop', onWinDrop);
    return () => {
      window.removeEventListener('dragover', onWinDragOver);
      window.removeEventListener('drop', onWinDrop);
    };
  }, [activeModal, handleLoadAudioFile]);

  const handleFileInputChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        void handleLoadAudioFile(file);
      }
      e.target.value = '';
    },
    [handleLoadAudioFile]
  );

  const handleSelectDemoSample = useCallback(
    (sampleId: string) => {
      const sample = DEMO_SAMPLES.find((s) => s.id === sampleId);
      if (!sample) return;
      if (isPlaying) {
        audioEngine.stop();
        setPlaying(false);
      }
      const generated = generateDemoSample(sample.id);
      setSelectedDemoId(sample.id);
      loadSampleBuffer(generated.meta.fileName, generated.buffer, {
        bitDepth: generated.meta.bitDepth,
        bpm: generated.meta.bpm,
        markers: generated.markers,
        selection: generated.selection,
        resetHistory: true,
        statusMessage: `LOADED DEMO // ${generated.meta.fileName}`,
      });
    },
    [isPlaying, loadSampleBuffer, setPlaying]
  );

  const handleSplit = useCallback(() => {
    if (!buffer) return;
    const targetSec =
      playheadSec > 0.005 && playheadSec < buffer.duration - 0.005
        ? playheadSec
        : selection
          ? selection.startSec
          : buffer.duration * 0.5;
    const res = splitAt(buffer, markers, targetSec);
    commitBufferMutation('Split Slice', cloneSnapshot(buffer), res.markers, selection);
  }, [buffer, playheadSec, selection, markers, commitBufferMutation]);

  const handleCut = useCallback(() => {
    if (!buffer || !selection || selection.endSec - selection.startSec <= 0.005) return;
    const { startSec, endSec } = selection;
    const { buffer: nextBuf, clipboard } = cutBuffer(buffer, startSec, endSec);
    const removedLen = endSec - startSec;
    const nextMarkers = markers
      .filter((m) => m.timeSec < startSec - 1e-4 || m.timeSec > endSec + 1e-4)
      .map((m) => (m.timeSec > endSec ? { ...m, timeSec: Math.max(0, m.timeSec - removedLen) } : m));
    setClipboard(clipboard);
    commitBufferMutation('Cut Selection', nextBuf, nextMarkers, null);
    setPlayheadSec(Math.min(startSec, nextBuf.duration));
  }, [buffer, selection, markers, setClipboard, commitBufferMutation, setPlayheadSec]);

  const handleDelete = useCallback(
    (ripple = true) => {
      if (!buffer || !selection || selection.endSec - selection.startSec <= 0.005) return;
      const { startSec, endSec } = selection;
      const nextBuf = deleteRegion(buffer, startSec, endSec, ripple);
      const removedLen = endSec - startSec;
      const nextMarkers = ripple
        ? markers
            .filter((m) => m.timeSec < startSec - 1e-4 || m.timeSec > endSec + 1e-4)
            .map((m) => (m.timeSec > endSec ? { ...m, timeSec: Math.max(0, m.timeSec - removedLen) } : m))
        : markers;
      commitBufferMutation(ripple ? 'Delete Selection' : 'Silence Selection', nextBuf, nextMarkers, ripple ? null : selection);
      if (ripple) {
        setPlayheadSec(Math.min(startSec, nextBuf.duration));
      }
    },
    [buffer, selection, markers, commitBufferMutation, setPlayheadSec]
  );

  const handleFade = useCallback(
    (type: 'in' | 'out') => {
      if (!buffer) return;
      const hasSel = selection && selection.endSec - selection.startSec > 0.005;
      const startSec = hasSel
        ? type === 'in'
          ? selection.startSec
          : selection.fadeOutSec && selection.fadeOutSec > 0.01
            ? Math.max(selection.startSec, selection.endSec - selection.fadeOutSec)
            : selection.startSec
        : type === 'in'
          ? 0
          : Math.max(0, buffer.duration - Math.min(0.6, buffer.duration * 0.25));
      const endSec = hasSel
        ? type === 'in'
          ? selection.fadeInSec && selection.fadeInSec > 0.01
            ? Math.min(selection.endSec, selection.startSec + selection.fadeInSec)
            : selection.endSec
          : selection.endSec
        : type === 'in'
          ? Math.min(buffer.duration, Math.min(0.6, buffer.duration * 0.25))
          : buffer.duration;
      const curve: FadeCurve =
        type === 'in' ? selection?.fadeInCurve ?? 'linear' : selection?.fadeOutCurve ?? 'linear';
      const faded = applyFade(buffer, startSec, endSec, type, curve);
      const clearedSel = selection
        ? {
            ...selection,
            fadeInSec: type === 'in' ? 0 : selection.fadeInSec,
            fadeOutSec: type === 'out' ? 0 : selection.fadeOutSec,
          }
        : null;
      commitBufferMutation(type === 'in' ? 'Fade In' : 'Fade Out', faded, markers, clearedSel);
    },
    [buffer, selection, markers, commitBufferMutation]
  );

  const handleSilence = useCallback(() => {
    if (!buffer) return;
    const durSec = selection && selection.endSec - selection.startSec > 0.02
      ? Math.min(2.0, selection.endSec - selection.startSec)
      : 0.5;
    const atSec = selection ? selection.startSec : playheadSec;
    const nextBuf = insertSilence(buffer, atSec, durSec);
    const nextMarkers = markers.map((m) =>
      m.timeSec >= atSec ? { ...m, timeSec: m.timeSec + durSec } : m
    );
    commitBufferMutation(`Insert ${durSec.toFixed(2)}s Silence`, nextBuf, nextMarkers, selection);
  }, [buffer, selection, playheadSec, markers, commitBufferMutation]);

  const handleAutoBeat = useCallback(() => {
    if (!buffer) return;
    const detected = detectBeats(buffer, {
      sensitivity: autoSliceSensitivity,
      minSliceMs: autoSliceMinMs,
    });
    commitBufferMutation('Auto-Detect Slices', cloneSnapshot(buffer), detected, selection);
    setActiveModal('autoSlice');
  }, [buffer, autoSliceSensitivity, autoSliceMinMs, selection, commitBufferMutation, setActiveModal]);

  const handleTapTempo = useCallback(() => {
    const res = tapTrackerRef.current.tap(performance.now());
    if (res.tapCount >= 2 && res.bpm > 0) {
      setBpm(res.bpm);
      setStatusMessage(`TAP TEMPO // ${res.bpm.toFixed(2)} BPM (${res.tapCount} TAPS)`);
    } else {
      setStatusMessage('TAP TEMPO // KEEP TAPPING...');
    }
  }, [setBpm, setStatusMessage]);

  const handleZoomIn = useCallback(() => {
    if (!buffer) return;
    const nextZoom = Math.min(32, Number((zoom * 1.5).toFixed(2)));
    const visibleDur = buffer.duration / nextZoom;
    const nextOffset = Math.max(0, Math.min(buffer.duration - visibleDur, playheadSec - visibleDur / 2));
    setZoom(nextZoom);
    setScrollOffsetSec(nextOffset);
  }, [buffer, zoom, playheadSec, setZoom, setScrollOffsetSec]);

  const handleZoomOut = useCallback(() => {
    if (!buffer) return;
    const nextZoom = Math.max(1, Number((zoom / 1.5).toFixed(2)));
    const visibleDur = buffer.duration / nextZoom;
    const nextOffset =
      nextZoom <= 1.01
        ? 0
        : Math.max(0, Math.min(buffer.duration - visibleDur, scrollOffsetSec));
    setZoom(nextZoom <= 1.02 ? 1 : nextZoom);
    setScrollOffsetSec(nextOffset);
  }, [buffer, zoom, scrollOffsetSec, setZoom, setScrollOffsetSec]);

  const handleExportSliceImmediate = useCallback(() => {
    if (!buffer || !selection || selection.endSec - selection.startSec <= 0.005) return;
    const sub = sliceBuffer(buffer, selection.startSec, selection.endSec);
    const bytes = exportWav(sub, bitDepth);
    const base = stripFileExtension(fileName);
    const outName = `${base}_SLICE_${selection.startSec.toFixed(2)}s.wav`;
    triggerDownload(bytes, outName, 'audio/wav');
    setStatusMessage(`EXPORTED SLICE // ${outName}`);
  }, [buffer, selection, bitDepth, fileName, setStatusMessage]);

  const handleRunExport = useCallback(async () => {
    if (!buffer) return;
    setIsExporting(true);
    try {
      const base = stripFileExtension(fileName) || 'TE01_AUDIO';
      if (exportScope === 'slicesZip') {
        const zipBlob = await exportSlicesZip(buffer, markers, exportFormat, base);
        triggerDownload(zipBlob, `${base}_SLICES_${exportFormat.toUpperCase()}.zip`, 'application/zip');
        setStatusMessage(`EXPORTED SLICES ZIP // ${base}`);
      } else {
        const target =
          exportScope === 'selection' && selection && selection.endSec - selection.startSec > 0.005
            ? sliceBuffer(buffer, selection.startSec, selection.endSec)
            : buffer;
        const suffix = exportScope === 'selection' ? '_SELECTION' : '';
        if (exportFormat === 'mp3') {
          const mp3Bytes = exportMp3(target, 192);
          triggerDownload(mp3Bytes, `${base}${suffix}.mp3`, 'audio/mpeg');
          setStatusMessage(`EXPORTED MP3 // ${base}${suffix}.mp3`);
        } else {
          const depth = exportFormat === 'wav24' ? 24 : 16;
          const wavBytes = exportWav(target, depth);
          triggerDownload(wavBytes, `${base}${suffix}_${depth}BIT.wav`, 'audio/wav');
          setStatusMessage(`EXPORTED WAV // ${base}${suffix}_${depth}BIT.wav`);
        }
      }
      setActiveModal('none');
    } finally {
      setIsExporting(false);
    }
  }, [buffer, fileName, exportScope, exportFormat, markers, selection, setActiveModal, setStatusMessage]);

  const handleRenderPitchShift = useCallback(
    (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => {
      if (!buffer) return;
      if (scope === 'selection' && selection && selection.endSec - selection.startSec > 0.01) {
        const spliced = spliceSelectionInBuffer(buffer, result, selection, markers);
        commitBufferMutation('Pitch Shift Selection', spliced.buffer, spliced.markers, spliced.selection);
      } else {
        const nextMarkers = scaleMarkers(markers, buffer.duration, result.duration);
        const nextSel = selection
          ? {
              ...selection,
              startSec: selection.startSec * (result.duration / Math.max(1e-6, buffer.duration)),
              endSec: selection.endSec * (result.duration / Math.max(1e-6, buffer.duration)),
            }
          : null;
        commitBufferMutation('Pitch Shift / Time Stretch', result, nextMarkers, nextSel);
      }
      if (activeModal === 'pitchShift') {
        setActiveModal('none');
      }
    },
    [buffer, selection, markers, activeModal, commitBufferMutation, setActiveModal]
  );

  const handleRenderSaturator = useCallback(
    (result: AudioBufferSnapshot, scope: 'wholeFile' | 'selection') => {
      if (!buffer) return;
      if (scope === 'selection' && selection && selection.endSec - selection.startSec > 0.01) {
        const spliced = spliceSelectionInBuffer(buffer, result, selection, markers);
        commitBufferMutation('PSP Saturator Selection', spliced.buffer, spliced.markers, spliced.selection);
      } else {
        commitBufferMutation('PSP Saturator', result, markers, selection);
      }
      setActiveModal('none');
    },
    [buffer, selection, markers, commitBufferMutation, setActiveModal]
  );

  const handleRenderC4 = useCallback(
    (result?: AudioBufferSnapshot, scope: 'wholeFile' | 'selection' = 'wholeFile') => {
      if (!buffer) return;
      const rendered = result ?? processMultibandC4Offline(buffer, multibandC4).output;
      if (scope === 'selection' && selection && selection.endSec - selection.startSec > 0.01) {
        const spliced = spliceSelectionInBuffer(buffer, rendered, selection, markers);
        commitBufferMutation('Multiband C4 Selection', spliced.buffer, spliced.markers, spliced.selection);
      } else {
        commitBufferMutation('Multiband C4', rendered, markers, selection);
      }
      if (activeModal === 'multibandC4') {
        setActiveModal('none');
      }
    },
    [buffer, multibandC4, selection, markers, activeModal, commitBufferMutation, setActiveModal]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Escape') {
        if (activeModal !== 'none') {
          e.preventDefault();
          setActiveModal('none');
        }
        return;
      }

      if (activeModal !== 'none') return;

      const isMod = e.ctrlKey || e.metaKey;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (isMod && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
      } else if (isMod && e.code === 'KeyY') {
        e.preventDefault();
        redo();
      } else if (!isMod && e.code === 'KeyS') {
        e.preventDefault();
        handleSplit();
      } else if (!isMod && e.code === 'KeyM') {
        e.preventDefault();
        addMarker(playheadSec);
      } else if (e.code === 'Backspace' || e.code === 'Delete') {
        if (selection && selection.endSec - selection.startSec > 0.005) {
          e.preventDefault();
          handleDelete(!e.shiftKey);
        }
      } else if (!isMod && e.code === 'KeyT') {
        e.preventDefault();
        handleTapTempo();
      } else if (!isMod && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        handleZoomIn();
      } else if (!isMod && e.key === '-') {
        e.preventDefault();
        handleZoomOut();
      } else if (!isMod && e.code === 'KeyL') {
        e.preventDefault();
        setLooping(!isLooping);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeModal,
    setActiveModal,
    handleTogglePlay,
    undo,
    redo,
    handleSplit,
    addMarker,
    playheadSec,
    selection,
    handleDelete,
    handleTapTempo,
    handleZoomIn,
    handleZoomOut,
    isLooping,
    setLooping,
  ]);

  const hasSelection = Boolean(selection && selection.endSec - selection.startSec > 0.005);

  return (
    <div
      className="min-h-screen lg:h-screen w-full lg:overflow-hidden flex flex-col gap-1.5 p-1.5"
      style={{ backgroundColor: 'var(--te-bg-canvas)', color: 'var(--te-text-primary)' }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".wav,.mp3,.flac,.ogg,.aac,.m4a,.aif,.aiff,audio/*"
        className="hidden"
        data-testid="audio-file-input"
        onChange={handleFileInputChange}
      />

      {/* TOP TRANSPORT & TOOL BAR */}
      <div className="shrink-0">
        <TopIconBar
          fileName={fileName}
          bitDepth={bitDepth}
          sampleRate={buffer?.sampleRate ?? 44100}
          channels={buffer?.channels.length ?? 2}
          durationSec={buffer?.duration ?? 0}
          playheadSec={playheadSec}
          bpm={bpm}
          timeSignature={timeSignature}
          isPlaying={isPlaying}
          isLooping={isLooping}
          theme={theme}
          activeTool={activeTool}
          activeModal={activeModal}
          hasSelection={hasSelection}
          hasBuffer={Boolean(buffer)}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          zoom={zoom}
          onImportFile={() => fileInputRef.current?.click()}
          onExport={() => {
            setExportScope(hasSelection ? 'selection' : 'wholeFile');
            setActiveModal('export');
          }}
          onSelectTool={setActiveTool}
          onTogglePlay={handleTogglePlay}
          onSlice={handleSplit}
          onCut={handleCut}
          onDelete={() => handleDelete(true)}
          onFadeIn={() => handleFade('in')}
          onFadeOut={() => handleFade('out')}
          onSilence={handleSilence}
          onAddMarker={() => addMarker(playheadSec)}
          onAutoBeat={handleAutoBeat}
          onOpenPitchShift={() => setActiveModal('pitchShift')}
          onOpenSaturator={() => setActiveModal('saturator')}
          onOpenMultiband={() => setActiveModal('multibandC4')}
          onUndo={undo}
          onRedo={redo}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onBpmChange={setBpm}
          onTapTempo={handleTapTempo}
          onToggleLoop={() => setLooping(!isLooping)}
          onToggleTheme={toggleTheme}
        />
      </div>

      {/* MAIN WAVEFORM WORKSPACE */}
      <div className="flex-1 min-h-0 flex flex-col">
        <WaveformCanvas
          buffer={buffer}
          markers={markers}
          selection={selection}
          playheadSec={playheadSec}
          isPlaying={isPlaying}
          activeTool={activeTool}
          zoom={zoom}
          scrollOffsetSec={scrollOffsetSec}
          theme={theme}
          selectedSampleId={selectedDemoId}
          fileName={fileName}
          onSelectDemoSample={handleSelectDemoSample}
          onSeek={handleSeek}
          onChangeSelection={setSelection}
          onAddMarker={(t) => addMarker(t)}
          onUpdateMarkerTime={updateMarkerTime}
          onRemoveMarker={removeMarker}
          onZoomChange={(nextZoom, nextOffset) => {
            setZoom(nextZoom);
            setScrollOffsetSec(nextOffset);
          }}
          onScrollChange={setScrollOffsetSec}
          onDropAudioFile={(file) => void handleLoadAudioFile(file)}
          onImportClick={() => fileInputRef.current?.click()}
          onSplit={handleSplit}
          onCut={handleCut}
          onDelete={() => handleDelete(true)}
          onFadeIn={() => handleFade('in')}
          onFadeOut={() => handleFade('out')}
          onSilence={handleSilence}
          onExportSlice={handleExportSliceImmediate}
          onOpenPitchShift={() => setActiveModal('pitchShift')}
          onOpenSaturator={() => setActiveModal('saturator')}
          onOpenMultiband={() => setActiveModal('multibandC4')}
        />
      </div>

      {/* BOTTOM SPLIT RACK: C4 MULTIBAND (LEFT) + TIME STRETCH / PITCH SHIFT (RIGHT) */}
      <div className="shrink-0 lg:h-[360px] grid grid-cols-1 lg:grid-cols-2 gap-1.5">
        <div className="min-w-0 h-full">
          <MultibandC4Rack
            params={multibandC4}
            telemetry={c4Telemetry}
            onUpdateParams={updateMultibandC4}
            onUpdateBand={updateC4Band}
            onOpenExpanded={() => setActiveModal('multibandC4')}
            onRender={() => handleRenderC4(undefined, 'wholeFile')}
          />
        </div>

        <div className="min-w-0 h-full">
          <PitchShiftRack
            buffer={buffer}
            selection={selection}
            editorBpm={bpm}
            params={pitchShift}
            compareActive={Boolean(pitchShiftCompareB)}
            isExpandedOpen={activeModal === 'pitchShift'}
            onChange={updatePitchShift}
            onToggleCompare={togglePitchShiftCompare}
            onOpenExpanded={() => setActiveModal('pitchShift')}
            onRender={handleRenderPitchShift}
          />
        </div>
      </div>

      {/* EXPANDED PITCH SHIFT + BPM TIME STRETCH MODAL */}
      <PitchShiftModal
        isOpen={activeModal === 'pitchShift'}
        buffer={buffer}
        selection={selection}
        editorBpm={bpm}
        params={pitchShift}
        compareActive={Boolean(pitchShiftCompareB)}
        onChange={updatePitchShift}
        onToggleCompare={togglePitchShiftCompare}
        onRender={handleRenderPitchShift}
        onClose={() => setActiveModal('none')}
      />

      {/* PSP SATURATOR MODAL */}
      <SaturatorModal
        isOpen={activeModal === 'saturator'}
        buffer={buffer}
        selection={selection}
        params={saturator}
        onChange={updateSaturator}
        onRender={handleRenderSaturator}
        onClose={() => setActiveModal('none')}
      />

      {/* EXPANDED WAVES C4 MULTIBAND MODAL */}
      <MultibandC4Modal
        isOpen={activeModal === 'multibandC4'}
        buffer={buffer}
        selection={selection}
        params={multibandC4}
        telemetry={c4Telemetry}
        onUpdateParams={updateMultibandC4}
        onUpdateBand={updateC4Band}
        onRender={(res, scope) => handleRenderC4(res, scope)}
        onClose={() => setActiveModal('none')}
      />

      {/* AUTO-SLICE TUNER MODAL */}
      {activeModal === 'autoSlice' && buffer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          data-testid="autoslice-modal"
          onClick={() => setActiveModal('none')}
        >
          <div
            className="te-panel w-full max-w-md p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--te-border)] pb-2">
              <span className="font-mono-te text-xs font-semibold tracking-wider uppercase">
                AUTO-BEAT TRANSIENT DETECTOR
              </span>
              <button
                type="button"
                className="te-btn p-1"
                onClick={() => setActiveModal('none')}
                aria-label="Close Auto-Slice"
              >
                <IconClose className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-col gap-3 font-mono-te text-[11px]">
              <label className="flex flex-col gap-1">
                <div className="flex justify-between text-[var(--te-text-secondary)]">
                  <span>SENSITIVITY</span>
                  <span className="text-[var(--te-text-primary)]">{autoSliceSensitivity}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={autoSliceSensitivity}
                  onChange={(e) => {
                    const nextSens = Number(e.target.value);
                    setAutoSliceConfig(nextSens, autoSliceMinMs);
                    const nextMarkers = detectBeats(buffer, {
                      sensitivity: nextSens,
                      minSliceMs: autoSliceMinMs,
                    });
                    setMarkers(nextMarkers);
                  }}
                  className="accent-[#FF5500]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <div className="flex justify-between text-[var(--te-text-secondary)]">
                  <span>MIN SLICE INTERVAL</span>
                  <span className="text-[var(--te-text-primary)]">{autoSliceMinMs} ms</span>
                </div>
                <input
                  type="range"
                  min={30}
                  max={500}
                  step={10}
                  value={autoSliceMinMs}
                  onChange={(e) => {
                    const nextMin = Number(e.target.value);
                    setAutoSliceConfig(autoSliceSensitivity, nextMin);
                    const nextMarkers = detectBeats(buffer, {
                      sensitivity: autoSliceSensitivity,
                      minSliceMs: nextMin,
                    });
                    setMarkers(nextMarkers);
                  }}
                  className="accent-[#FF5500]"
                />
              </label>

              <div className="flex items-center justify-between px-2.5 py-2 rounded bg-[var(--te-bg-inset)] border border-[var(--te-border)]">
                <span className="text-[var(--te-text-muted)]">DETECTED SLICES</span>
                <span className="text-[var(--te-accent-orange)] font-semibold">{markers.length} MARKERS</span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                className="te-btn px-3 py-1.5 text-[11px]"
                onClick={() => {
                  const nextMarkers = detectBeats(buffer, {
                    sensitivity: autoSliceSensitivity,
                    minSliceMs: autoSliceMinMs,
                  });
                  setMarkers(nextMarkers);
                }}
              >
                RE-SCAN
              </button>
              <button
                type="button"
                className="te-btn-orange px-3 py-1.5 text-[11px]"
                onClick={() => setActiveModal('none')}
              >
                DONE
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EXPORT MODAL */}
      {activeModal === 'export' && buffer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          data-testid="export-modal"
          onClick={() => setActiveModal('none')}
        >
          <div
            className="te-panel w-full max-w-md p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--te-border)] pb-2">
              <div className="flex items-center gap-2">
                <IconExport className="w-4 h-4 text-[var(--te-accent-orange)]" />
                <span className="font-mono-te text-xs font-semibold tracking-wider uppercase">
                  EXPORT AUDIO // WAV / MP3 / BATCH SLICES
                </span>
              </div>
              <button
                type="button"
                className="te-btn p-1"
                onClick={() => setActiveModal('none')}
                aria-label="Close Export"
              >
                <IconClose className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-col gap-3 font-mono-te text-[11px]">
              <div className="flex flex-col gap-1.5">
                <span className="text-[10px] tracking-wider text-[var(--te-text-muted)] uppercase">
                  SOURCE RANGE
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    className={`te-btn py-1.5 text-[10px] ${
                      exportScope === 'wholeFile'
                        ? '!border-[var(--te-accent-orange)] !text-[var(--te-accent-orange)]'
                        : ''
                    }`}
                    onClick={() => setExportScope('wholeFile')}
                  >
                    WHOLE FILE
                  </button>
                  <button
                    type="button"
                    disabled={!hasSelection}
                    className={`te-btn py-1.5 text-[10px] ${
                      exportScope === 'selection'
                        ? '!border-[var(--te-accent-orange)] !text-[var(--te-accent-orange)]'
                        : ''
                    }`}
                    onClick={() => setExportScope('selection')}
                  >
                    SELECTION
                  </button>
                  <button
                    type="button"
                    disabled={markers.length === 0}
                    className={`te-btn py-1.5 text-[10px] ${
                      exportScope === 'slicesZip'
                        ? '!border-[var(--te-accent-orange)] !text-[var(--te-accent-orange)]'
                        : ''
                    }`}
                    onClick={() => setExportScope('slicesZip')}
                  >
                    SLICES ZIP ({markers.length})
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[10px] tracking-wider text-[var(--te-text-muted)] uppercase">
                  OUTPUT FORMAT
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['wav16', 'wav24', 'mp3'] as ExportFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      className={`te-btn py-1.5 text-[10px] uppercase ${
                        exportFormat === fmt
                          ? '!border-[var(--te-accent-orange)] !text-[var(--te-accent-orange)]'
                          : ''
                      }`}
                      onClick={() => setExportFormat(fmt)}
                    >
                      {fmt === 'wav16' ? 'WAV 16-BIT' : fmt === 'wav24' ? 'WAV 24-BIT' : 'MP3 192K'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="px-2.5 py-2 rounded bg-[var(--te-bg-inset)] border border-[var(--te-border)] text-[10px] text-[var(--te-text-secondary)]">
                FILE: {stripFileExtension(fileName)} · {buffer.sampleRate} HZ · {buffer.channels.length}CH ·{' '}
                {buffer.duration.toFixed(3)}S
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                className="te-btn px-3 py-1.5 text-[11px]"
                onClick={() => setActiveModal('none')}
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={isExporting}
                data-testid="confirm-export-btn"
                className="te-btn-orange px-4 py-1.5 text-[11px]"
                onClick={() => void handleRunExport()}
              >
                {isExporting ? 'ENCODING...' : 'DOWNLOAD EXPORT'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
