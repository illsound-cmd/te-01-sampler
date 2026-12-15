# TE-01 // Precision Sound Editor & Sampler Workstation

Flat Teenage Engineering-inspired browser sound editor, sample slicer, time-stretch / pitch-shift workstation, analog saturator, and 4-band dynamics processor built with Vite, React, TypeScript, Tailwind CSS, Zustand, and the Web Audio API.

## Features
- **Waveform Workspace (`WaveformCanvas`)**: 60fps HiDPI stereo L/R waveform editor, direct drag-and-drop `WAV`/`MP3`/`FLAC`/`OGG`/`M4A` sample import into the waveform field, zoom/pan, sample-accurate scrubbing, slice markers (`SLICE 01`..), draggable top-corner Fade In/Out handles, and a floating contextual action bar (`SPLIT`, `CUT`, `DELETE`, `FADE IN`, `FADE OUT`, `SILENCE`, `EXPORT SLICE`, `DSP`).
- **Auto-Beat Slicer & BPM Engine**: Spectral-flux transient onset detector (`sensitivity` & `minSliceMs`), onset autocorrelation BPM estimator, and rolling-average `TAP` tempo.
- **Docked Horizontal Time-Stretch & Pitch Shift (`PitchShiftRack` + `PitchShiftModal`)**: Pro Tools AudioSuite Pitch Shift Legacy inspired processor redesigned with full-width horizontal faders (`RATIO`, `COARSE`, `FINE`, `GAIN`, `CROSSFADE`, `MIN PITCH`, `ACCURACY`), bidirectional `SOURCE BPM` → `TARGET BPM` sync (`½x`, `2x`, `-1`, `+1`), `TIME CORRECTION` ON (WSOLA granular stretch/pitch) vs OFF (classic sampler varispeed), `COMPARE` A/B, `C1`–`C7` sine reference generator, live preview, and offline `RENDER`.
- **Waves C4 Multiband Parametric Dynamics (`MultibandC4Rack` / `MultibandC4Modal`)**: Phase-aligned 4-band Linkwitz-Riley (LR24) crossover graph (`16 Hz`–`16 kHz`) with draggable crossover pills (`80 Hz`, `3268 Hz`, `11396 Hz`), live FFT spectrum & GR shading, 4 band strips (`LOW`, `L-MID`, `H-MID`, `HIGH`), `ARC`/`MANUAL`, `ELECTRO`/`OPTO`, `SOFT`/`HARD`, Master offsets, and live monitor insert + offline `RENDER`.
- **PSP Saturator Clone (`SaturatorModal`)**: 7 oversampled waveshaping curves (`Warm Tape`, `Soft Tube`, `Hard Valve`, `Triode`, `Transformer`, `Clip`, `Asymmetric`), dual flat-vector analog VU meters (`PRE` / `DRV` / `POST`), `LOW` warmth & `HIGH` softness bands, `MIX`, and `LIM` / `SAT` / `OFF` output stages.
- **Dark & Light Themes**: Matte dark hardware theme + Teenage Engineering anodized matte aluminum light theme (`#F4F4F2`).

## Quick Start

```bash
npm install && npm run dev
```

## Keyboard Shortcuts
- `Space` — Play / Pause
- `S` — Split / Drop Slice marker at playhead
- `M` — Drop Marker at playhead
- `Backspace` / `Delete` — Delete selection (`Shift+Delete` replaces with silence)
- `Cmd/Ctrl + Z` — Undo (`Cmd/Ctrl + Shift + Z` or `Cmd/Ctrl + Y` — Redo)
- `T` — Tap Tempo
- `+` / `-` — Zoom In / Zoom Out
- `L` — Toggle Loop
- `Esc` — Close open plugin modal

## Verification & Build
```bash
npx tsc --noEmit
npm run build
npm test
```
