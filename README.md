# TE-01 // Precision Sound Editor & Sampler Workstation

Flat Teenage Engineering-inspired browser sound editor, sample slicer, dynamics/coloration processor, and 4-stem AI splitter built with Vite, React, TypeScript, Tailwind CSS, Zustand, Web Audio API, and optional local Python FastAPI + Demucs worker.

## Features
- **Waveform Workspace (`WaveformCanvas`)**: 60fps HiDPI stereo L/R waveform display, zoom/pan, drag-and-drop `WAV`/`MP3`/`FLAC` import, sample-accurate scrubbing, slice markers (`SLICE 01`..), draggable top-corner Fade In/Out handles, and a floating contextual action bar (`SPLIT`, `CUT`, `DELETE`, `FADE IN`, `FADE OUT`, `SILENCE`, `EXPORT SLICE`, `DSP`).
- **Auto-Beat Slicer & BPM Engine**: Spectral-flux transient onset detector (`sensitivity` & `minSliceMs`), onset autocorrelation BPM estimator, and rolling-average `TAP` tempo.
- **Pitch Shift Legacy + BPM Time-Stretch Sync (`PitchShiftModal`)**: Pro Tools AudioSuite Pitch Shift Legacy layout with bidirectional `SOURCE BPM` → `TARGET BPM` sync (`½x`, `2x`, `-1`, `+1`), `TIME CORRECTION` ON (WSOLA granular stretch/pitch) vs OFF (classic sampler varispeed), `COMPARE` A/B, `Reference pitch` sine generator (`C1`–`C7`), and offline `RENDER`.
- **PSP Saturator Clone (`SaturatorModal`)**: 7 oversampled waveshaping curves (`Warm Tape`, `Soft Tube`, `Hard Valve`, `Triode`, `Transformer`, `Clip`, `Asymmetric`), dual flat-vector analog VU meters (`PRE` / `DRV` / `POST`), `LOW` warmth & `HIGH` softness bands, `MIX`, and `LIM` / `SAT` / `OFF` output stages.
- **Waves C4 Multiband Parametric Dynamics (`MultibandC4Rack` / `MultibandC4Modal`)**: Phase-aligned 4-band Linkwitz-Riley (LR24) crossover graph (`16 Hz`–`16 kHz`) with draggable crossover pills (`80 Hz`, `3268 Hz`, `11396 Hz`), live FFT spectrum & GR shading, 4 band strips (`LOW`, `L-MID`, `H-MID`, `HIGH`) with `S`/`BYP`/Threshold/Gain/Range/Attack/Release, `ARC`/`MANUAL`, `ELECTRO`/`OPTO`, `SOFT`/`HARD`, Master global offsets, and real-time monitor insert + offline render.
- **4-Stem AI Separation (`StemSeparatorPanel` + `backend/stem_server.py`)**: Local FastAPI worker running `demucs` (`htdemucs`) with SSE progress and local model caching — plus automatic pure-DSP fallback when running standalone in the browser (e.g. GitHub Pages). Includes Solo/Mute/Volume mixer, stem mini-waveforms, WAV/MP3/ZIP export, and one-click `SEND TO EDITOR`.
- **Dark & Light Themes**: Matte dark hardware theme + Teenage Engineering anodized matte aluminum light theme (`#F4F4F2`).

## Quick Start (2 Commands)

```bash
# Terminal 1: Frontend workstation
npm install && npm run dev

# Terminal 2: Optional local AI stem separation worker (uses Demucs htdemucs if installed)
pip install -r backend/requirements.txt && uvicorn backend.stem_server:app --reload --port 8000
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
