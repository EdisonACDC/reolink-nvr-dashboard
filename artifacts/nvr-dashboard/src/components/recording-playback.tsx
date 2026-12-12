import { useEffect, useRef, useState } from "react";
import {
  Pause, Play, RotateCcw, RotateCw, Maximize, Columns2, Square, Download,
  Volume2, VolumeX, SkipBack, SkipForward, Loader2,
} from "lucide-react";
import { VideoPlayer } from "@/components/video-player";

// Riproduzione di un filmato registrato come in un NVR: una barra di comandi
// unica e, per le telecamere a doppia lente (TrackMix), panoramica e zoom
// affiancati e sincronizzati sullo stesso istante. Ogni immagine si può
// ingrandire in modo indipendente. Si può partire da un istante qualsiasi del
// file (barra oraria / orologio) e alla fine si passa al file successivo.

export interface PlaybackSource {
  /** URL del file originale (./api/recordings/play/<id>?file=<nome>). */
  playbackUrl: string;
  /** Istante di inizio del file (ISO). */
  startTime: string;
  /** Durata del file in secondi. */
  duration: number;
}

interface RecordingPlaybackProps {
  main: PlaybackSource;
  tele?: PlaybackSource;
  /** Secondi dall'inizio del file da cui partire. */
  startAt?: number;
  onPrevious?: () => void;
  onNext?: () => void;
  /** La panoramica è arrivata alla fine del file. */
  onEnded?: () => void;
}

const SPEEDS = [0.5, 1, 2, 4, 8];
// Oltre questo scarto la lente zoom viene riallineata alla panoramica.
const MAX_DRIFT_SECONDS = 0.35;

// URL HLS compatibile che parte da "start" secondi del file.
export function streamUrlFor(playbackUrl: string, start = 0): string {
  const match = playbackUrl.match(/^(.*)\/recordings\/play\/(\d+)\?file=([^&]+)/);
  if (!match) return playbackUrl;
  const name = decodeURIComponent(match[3]);
  const suffix = start > 0 ? `@${Math.floor(start)}` : "";
  return `${match[1]}/recordings/stream/${match[2]}/${encodeURIComponent(name + suffix)}/index.m3u8`;
}

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function bufferedEnd(video: HTMLVideoElement): number {
  let end = 0;
  for (let i = 0; i < video.seekable.length; i++) end = Math.max(end, video.seekable.end(i));
  for (let i = 0; i < video.buffered.length; i++) end = Math.max(end, video.buffered.end(i));
  return end;
}

export function RecordingPlayback({ main, tele, startAt = 0, onPrevious, onNext, onEnded }: RecordingPlaybackProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mainVideo, setMainVideo] = useState<HTMLVideoElement | null>(null);
  const [teleVideo, setTeleVideo] = useState<HTMLVideoElement | null>(null);
  const [split, setSplit] = useState(true);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(false);
  // Punto del file da cui parte la conversione in corso: il tempo del lettore
  // conta da qui.
  const [sessionStart, setSessionStart] = useState(() => Math.max(0, Math.floor(startAt)));
  const [localTime, setLocalTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [teleOutOfRange, setTeleOutOfRange] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [muted, setMuted] = useState(true);
  const resumePaused = useRef(false);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const fileDuration = Math.max(1, main.duration || 0);
  const position = sessionStart + localTime;

  const showTele = Boolean(tele) && split;
  // Secondi da aggiungere al tempo della panoramica per ottenere il tempo
  // dentro il file della lente zoom (i file iniziano quasi allo stesso istante).
  const teleOffset = tele
    ? (new Date(main.startTime).getTime() - new Date(tele.startTime).getTime()) / 1000
    : 0;
  const teleSessionStart = Math.max(0, Math.floor(sessionStart + teleOffset));

  const mainSrc = streamUrlFor(main.playbackUrl, sessionStart);
  const teleSrc = tele ? streamUrlFor(tele.playbackUrl, teleSessionStart) : undefined;

  // Stato della barra comandi dalla panoramica (lettore principale).
  useEffect(() => {
    if (!mainVideo) return;
    const update = () => {
      setPaused(mainVideo.paused);
      setLocalTime(mainVideo.currentTime);
    };
    const onWaiting = () => setBuffering(true);
    const onPlaying = () => setBuffering(false);
    const onEnd = () => onEndedRef.current?.();
    // Dopo un salto (nuova conversione) mantiene la pausa se era in pausa.
    const onCanPlay = () => {
      setBuffering(false);
      if (resumePaused.current) { mainVideo.pause(); resumePaused.current = false; }
    };
    const events = ["timeupdate", "play", "pause", "seeked", "loadedmetadata"];
    events.forEach((name) => mainVideo.addEventListener(name, update));
    mainVideo.addEventListener("waiting", onWaiting);
    mainVideo.addEventListener("playing", onPlaying);
    mainVideo.addEventListener("canplay", onCanPlay);
    mainVideo.addEventListener("ended", onEnd);
    update();
    return () => {
      events.forEach((name) => mainVideo.removeEventListener(name, update));
      mainVideo.removeEventListener("waiting", onWaiting);
      mainVideo.removeEventListener("playing", onPlaying);
      mainVideo.removeEventListener("canplay", onCanPlay);
      mainVideo.removeEventListener("ended", onEnd);
    };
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
      const desired = sessionStart + mainVideo.currentTime + teleOffset - teleSessionStart;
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
  }, [showTele, mainVideo, teleVideo, teleOffset, sessionStart, teleSessionStart]);

  const togglePlay = () => {
    if (!mainVideo) return;
    if (mainVideo.paused) mainVideo.play().catch(() => {});
    else mainVideo.pause();
  };

  // Salta a "target" secondi dall'inizio del file: dentro la parte già
  // pronta basta spostare il lettore, altrimenti si riparte da lì.
  const seekTo = (target: number) => {
    const clamped = Math.max(0, Math.min(target, fileDuration - 0.5));
    if (mainVideo && clamped >= sessionStart && clamped - sessionStart <= bufferedEnd(mainVideo) + 1) {
      mainVideo.currentTime = clamped - sessionStart;
      return;
    }
    resumePaused.current = mainVideo?.paused ?? false;
    setLocalTime(0);
    setBuffering(true);
    setSessionStart(Math.floor(clamped));
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  const clock = (secondsIntoFile: number) => {
    const date = new Date(new Date(main.startTime).getTime() + secondsIntoFile * 1000);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  const shownPosition = seeking ?? position;

  return (
    <div ref={containerRef} className="nvr-playback">
      <div className={`nvr-playback-grid ${showTele ? "is-split" : ""}`}>
        <div className="nvr-playback-cell">
          <VideoPlayer
            key={mainSrc}
            src={mainSrc}
            autoPlay
            zoomable
            onVideoElement={setMainVideo}
            label={tele ? "Panoramica" : undefined}
          />
          {buffering && (
            <div className="nvr-playback-loading"><Loader2 className="h-6 w-6 animate-spin" /></div>
          )}
        </div>
        {showTele && teleSrc && (
          <div className="nvr-playback-cell">
            <VideoPlayer
              key={teleSrc}
              src={teleSrc}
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
        {onPrevious && (
          <button type="button" aria-label="Filmato precedente" title="Filmato precedente" onClick={onPrevious}><SkipBack className="h-4 w-4" /></button>
        )}
        <button type="button" aria-label="Indietro di 10 secondi" onClick={() => seekTo(position - 10)}><RotateCcw className="h-4 w-4" /></button>
        <button type="button" aria-label={paused ? "Riproduci" : "Pausa"} onClick={togglePlay} className="is-primary">
          {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
        </button>
        <button type="button" aria-label="Avanti di 10 secondi" onClick={() => seekTo(position + 10)}><RotateCw className="h-4 w-4" /></button>
        {onNext && (
          <button type="button" aria-label="Filmato successivo" title="Filmato successivo" onClick={onNext}><SkipForward className="h-4 w-4" /></button>
        )}

        <span className="nvr-playback-time" translate="no">{clock(shownPosition)}</span>
        <input
          type="range"
          min={0}
          max={fileDuration}
          step={1}
          value={Math.min(shownPosition, fileDuration)}
          onChange={(event) => setSeeking(Number(event.target.value))}
          onPointerUp={() => { if (seeking !== null) seekTo(seeking); setSeeking(null); }}
          onKeyUp={() => { if (seeking !== null) seekTo(seeking); setSeeking(null); }}
          aria-label="Posizione nel filmato"
        />
        <span className="nvr-playback-time is-muted" translate="no">{formatClock(shownPosition)} / {formatClock(fileDuration)}</span>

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
        <a href={main.playbackUrl} download aria-label="Scarica panoramica" title="Scarica panoramica"><Download className="h-4 w-4" /></a>
        {tele && (
          <a href={tele.playbackUrl} download aria-label="Scarica lente zoom" title="Scarica lente zoom" className="has-badge"><Download className="h-4 w-4" /><span>Z</span></a>
        )}
        <button type="button" aria-label="Schermo intero" onClick={toggleFullscreen}><Maximize className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
