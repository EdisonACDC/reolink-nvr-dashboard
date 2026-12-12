import { useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, RotateCw, Maximize, Columns2, Square, Download, Volume2, VolumeX } from "lucide-react";
import { VideoPlayer } from "@/components/video-player";

// Riproduzione di un filmato registrato come in un NVR: una barra di comandi
// unica e, per le telecamere a doppia lente (TrackMix), panoramica e zoom
// affiancati e sincronizzati sullo stesso istante. Ogni immagine si può
// ingrandire in modo indipendente.

export interface PlaybackSource {
  /** URL HLS compatibile (index.m3u8). */
  streamUrl: string;
  /** URL del file originale da scaricare. */
  downloadUrl?: string;
  /** Istante di inizio del file (ISO). */
  startTime: string;
}

interface RecordingPlaybackProps {
  main: PlaybackSource;
  tele?: PlaybackSource;
}

const SPEEDS = [0.5, 1, 2, 4, 8];
// Oltre questo scarto la lente zoom viene riallineata alla panoramica.
const MAX_DRIFT_SECONDS = 0.35;

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function RecordingPlayback({ main, tele }: RecordingPlaybackProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mainVideo, setMainVideo] = useState<HTMLVideoElement | null>(null);
  const [teleVideo, setTeleVideo] = useState<HTMLVideoElement | null>(null);
  const [split, setSplit] = useState(true);
  const [paused, setPaused] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [teleOutOfRange, setTeleOutOfRange] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [muted, setMuted] = useState(true);

  const showTele = Boolean(tele) && split;
  // Secondi da aggiungere al tempo della panoramica per ottenere il tempo
  // dentro il file della lente zoom (i file iniziano quasi allo stesso istante).
  const teleOffset = tele
    ? (new Date(main.startTime).getTime() - new Date(tele.startTime).getTime()) / 1000
    : 0;

  // Stato della barra comandi dalla panoramica (lettore principale).
  useEffect(() => {
    if (!mainVideo) return;
    const update = () => {
      setPaused(mainVideo.paused);
      setTime(mainVideo.currentTime);
      const d = mainVideo.duration;
      setDuration(Number.isFinite(d) ? d : mainVideo.seekable.length ? mainVideo.seekable.end(mainVideo.seekable.length - 1) : 0);
    };
    const events = ["timeupdate", "play", "pause", "durationchange", "loadedmetadata", "seeked", "progress"];
    events.forEach((name) => mainVideo.addEventListener(name, update));
    update();
    return () => events.forEach((name) => mainVideo.removeEventListener(name, update));
  }, [mainVideo]);

  useEffect(() => {
    if (mainVideo) mainVideo.playbackRate = speed;
  }, [mainVideo, speed]);

  // L'audio (se la telecamera lo registra) viene solo dalla panoramica.
  useEffect(() => {
    if (mainVideo) mainVideo.muted = muted;
  }, [mainVideo, muted]);

  // Sincronizzazione: la lente zoom segue la panoramica (play, pausa,
  // velocità e posizione).
  useEffect(() => {
    if (!showTele || !mainVideo || !teleVideo) return;
    const sync = () => {
      const desired = mainVideo.currentTime + teleOffset;
      const teleEnd = Number.isFinite(teleVideo.duration) ? teleVideo.duration : Infinity;
      const outside = desired < 0 || desired > teleEnd + 0.5;
      setTeleOutOfRange(outside);
      if (outside) {
        if (!teleVideo.paused) teleVideo.pause();
        return;
      }
      if (teleVideo.playbackRate !== mainVideo.playbackRate) teleVideo.playbackRate = mainVideo.playbackRate;
      if (Math.abs(teleVideo.currentTime - desired) > MAX_DRIFT_SECONDS && teleVideo.readyState >= 1) {
        teleVideo.currentTime = desired;
      }
      if (mainVideo.paused && !teleVideo.paused) teleVideo.pause();
      if (!mainVideo.paused && teleVideo.paused && teleVideo.readyState >= 2) {
        teleVideo.play().catch(() => {});
      }
    };
    const timer = window.setInterval(sync, 250);
    const events = ["play", "pause", "seeked", "ratechange"];
    events.forEach((name) => mainVideo.addEventListener(name, sync));
    sync();
    return () => {
      window.clearInterval(timer);
      events.forEach((name) => mainVideo.removeEventListener(name, sync));
    };
  }, [showTele, mainVideo, teleVideo, teleOffset]);

  const togglePlay = () => {
    if (!mainVideo) return;
    if (mainVideo.paused) mainVideo.play().catch(() => {});
    else mainVideo.pause();
  };

  const seekTo = (seconds: number) => {
    if (!mainVideo) return;
    mainVideo.currentTime = Math.max(0, Math.min(seconds, duration || seconds));
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  const clock = (offsetSeconds: number) => {
    const date = new Date(new Date(main.startTime).getTime() + offsetSeconds * 1000);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  const shownTime = seeking ?? time;

  return (
    <div ref={containerRef} className="nvr-playback">
      <div className={`nvr-playback-grid ${showTele ? "is-split" : ""}`}>
        <div className="nvr-playback-cell">
          <VideoPlayer
            src={main.streamUrl}
            autoPlay
            zoomable
            onVideoElement={setMainVideo}
            label={tele ? "Panoramica" : undefined}
          />
        </div>
        {showTele && tele && (
          <div className="nvr-playback-cell">
            <VideoPlayer
              src={tele.streamUrl}
              autoPlay={false}
              zoomable
              onVideoElement={setTeleVideo}
              label="Zoom"
            />
            {teleOutOfRange && (
              <div className="nvr-playback-gap">Nessuna immagine della lente zoom per questo istante</div>
            )}
          </div>
        )}
      </div>

      <div className="nvr-playback-bar">
        <button type="button" aria-label="Indietro di 10 secondi" onClick={() => seekTo(time - 10)}><RotateCcw className="h-4 w-4" /></button>
        <button type="button" aria-label={paused ? "Riproduci" : "Pausa"} onClick={togglePlay} className="is-primary">
          {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
        </button>
        <button type="button" aria-label="Avanti di 10 secondi" onClick={() => seekTo(time + 10)}><RotateCw className="h-4 w-4" /></button>

        <span className="nvr-playback-time" translate="no">{clock(shownTime)}</span>
        <input
          type="range"
          min={0}
          max={Math.max(duration, 0.1)}
          step={0.1}
          value={Math.min(shownTime, Math.max(duration, 0.1))}
          onChange={(event) => setSeeking(Number(event.target.value))}
          onPointerUp={() => { if (seeking !== null) seekTo(seeking); setSeeking(null); }}
          onKeyUp={() => { if (seeking !== null) seekTo(seeking); setSeeking(null); }}
          aria-label="Posizione nel filmato"
        />
        <span className="nvr-playback-time is-muted" translate="no">{formatClock(shownTime)} / {formatClock(duration)}</span>

        <button type="button" aria-label={muted ? "Attiva audio" : "Disattiva audio"} onClick={() => setMuted((value) => !value)}>
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
        <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} aria-label="Velocità" translate="no">
          {SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
        </select>
        {tele && (
          <button type="button" aria-label={split ? "Solo panoramica" : "Mostra le due lenti"} title={split ? "Solo panoramica" : "Due lenti affiancate"} onClick={() => setSplit((value) => !value)}>
            {split ? <Square className="h-4 w-4" /> : <Columns2 className="h-4 w-4" />}
          </button>
        )}
        {main.downloadUrl && (
          <a href={main.downloadUrl} download aria-label="Scarica panoramica" title="Scarica panoramica"><Download className="h-4 w-4" /></a>
        )}
        {tele?.downloadUrl && (
          <a href={tele.downloadUrl} download aria-label="Scarica lente zoom" title="Scarica lente zoom" className="has-badge"><Download className="h-4 w-4" /><span>Z</span></a>
        )}
        <button type="button" aria-label="Schermo intero" onClick={toggleFullscreen}><Maximize className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
