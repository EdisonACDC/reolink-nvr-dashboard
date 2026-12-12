import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { VideoOff, Loader2, RotateCcw, ZoomIn, ZoomOut, Maximize2 } from "lucide-react";
import { resolveAppUrl } from "@/lib/app-url";
import { useZoomPan } from "@/hooks/use-zoom-pan";

// Safari e la WebView dell'app Home Assistant su iPhone/iPad hanno un lettore
// HLS nativo affidabile. Chrome e gli altri browser ora dichiarano anch'essi
// supporto HLS ("maybe"), ma il loro lettore nativo non ritenta i segmenti non
// ancora pronti: per loro usiamo sempre hls.js, che riprova da solo.
function preferNativeHls(): boolean {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /AppleWebKit/i.test(ua) && !/(Chrome|Chromium|Edg|Android)\//i.test(ua);
}

// Un play() rifiutato perché il browser blocca l'autoplay, o perché una nuova
// sorgente ha interrotto la precedente, non significa che il video sia rotto.
function isBenignPlayRejection(error: unknown): boolean {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  return name === "NotAllowedError" || name === "AbortError";
}

interface VideoPlayerProps {
  src?: string;
  autoPlay?: boolean;
  muted?: boolean;
  controls?: boolean;
  className?: string;
  fallbackText?: string;
  /** Zoom digitale: rotella/trascinamento, pizzico, doppio clic. */
  zoomable?: boolean;
  /** Riceve l'elemento <video> (per sincronizzare più lettori). */
  onVideoElement?: (video: HTMLVideoElement | null) => void;
  /** Etichetta mostrata in alto a sinistra (es. "Panoramica", "Zoom"). */
  label?: string;
}

export function VideoPlayer({
  src,
  autoPlay = true,
  muted = true,
  controls = false,
  className = "",
  fallbackText = "No signal",
  zoomable = false,
  onVideoElement,
  label,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const zoom = useZoomPan(zoomable);
  useEffect(() => {
    onVideoElement?.(videoRef.current);
    return () => onVideoElement?.(null);
  }, [onVideoElement]);
  const [error, setError] = useState(false);
  const [detail, setDetail] = useState("");
  const [loading, setLoading] = useState(true);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    const streamUrl = resolveAppUrl(src);

    setLoading(true);
    setError(false);
    setDetail("");

    let disposed = false;
    const controller = new AbortController();
    let hls: Hls | null = null;
    let mediaRecoveryAttempted = false;
    let nativeRetryAttempted = false;
    const startupTimer = window.setTimeout(() => {
      controller.abort();
      setDetail("Il video non è partito entro 120 secondi. Premi Riprova.");
      setError(true);
      setLoading(false);
    }, 120_000);

    const startRecordingAtBeginning = () => {
      if (src.includes("/recordings/stream/")) video.currentTime = 0;
    };
    video.addEventListener("loadedmetadata", startRecordingAtBeginning, { once: true });
    // "canplay" scatta anche dopo ogni ricerca: l'avvio automatico va fatto
    // solo la prima volta, altrimenti una pausa seguita da una ricerca
    // farebbe ripartire il video da solo.
    let autoPlayed = false;
    const markReady = () => {
      if (disposed || controller.signal.aborted) return;
      window.clearTimeout(startupTimer);
      setLoading(false);
      setError(false);
      if (autoPlay && !autoPlayed) {
        autoPlayed = true;
        video.play().catch((e) => console.log("Autoplay prevented:", e));
      }
    };

    const handlePlayRejection = (e: unknown) => {
      if (isBenignPlayRejection(e)) {
        console.log("Autoplay prevented:", e);
        return;
      }
      markError();
    };

    const markError = () => {
      if (disposed) return;
      window.clearTimeout(startupTimer);
      setError(true);
      setLoading(false);
    };

    // Il lettore nativo non ritenta: alla prima interruzione ricarichiamo la
    // playlist una volta dopo 2 secondi prima di dichiarare l'errore.
    const onNativeError = () => {
      if (disposed || controller.signal.aborted) return;
      if (nativeRetryAttempted) {
        markError();
        return;
      }
      nativeRetryAttempted = true;
      window.setTimeout(() => {
        if (disposed || controller.signal.aborted) return;
        video.src = streamUrl;
        video.load();
        if (autoPlay) video.play().catch(handlePlayRejection);
      }, 2000);
    };

    const start = async () => {
      try {
        if (src.includes(".m3u8")) {
          let response: Response;
          while (true) {
            response = await fetch(streamUrl, {
              signal: controller.signal,
              cache: "no-store",
              credentials: "same-origin",
            });
            if (response.status !== 202) break;
            const progress = await response.json();
            if (disposed || controller.signal.aborted) return;
            setDetail(progress.message || "Avvio video…");
            await new Promise((resolve) => window.setTimeout(resolve, 1000));
            if (disposed || controller.signal.aborted) return;
          }
          if (!response.ok) {
            let message = `Flusso non disponibile (HTTP ${response.status}).`;
            try {
              const data = await response.json();
              message = [data.error || message, data.detail]
                .filter(Boolean)
                .join(" ")
                .slice(0, 2500);
            } catch {}
            throw new Error(message);
          }
          if (!(await response.text()).trimStart().startsWith("#EXTM3U"))
            throw new Error(
              "Risposta video non valida. Riapri il pannello dall'app Home Assistant.",
            );
        }
        if (disposed || controller.signal.aborted) return;
        const useNative =
          preferNativeHls() &&
          video.canPlayType("application/vnd.apple.mpegurl") !== "";
        if (src.includes(".m3u8") && !useNative && Hls.isSupported()) {
          hls = new Hls({
            enableWorker: true,
            startPosition: src.includes("/recordings/stream/") ? 0 : -1,
            lowLatencyMode: false,
            manifestLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 1000,
            levelLoadingMaxRetry: 4,
            fragLoadingMaxRetry: 4,
          });

          hls.loadSource(streamUrl);
          hls.attachMedia(video);

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (autoPlay) video.play().catch(handlePlayRejection);
          });
          video.addEventListener("canplay", markReady);

          hls.on(Hls.Events.ERROR, (event, data) => {
            if (!data.fatal) return;
            setDetail(
              `Errore video: ${data.details}. Verifica RTSP e sub-stream H.264.`,
            );
            if (
              data.type === Hls.ErrorTypes.MEDIA_ERROR &&
              !mediaRecoveryAttempted
            ) {
              mediaRecoveryAttempted = true;
              hls?.recoverMediaError();
              return;
            }
            markError();
          });
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
          // Native Safari support
          video.src = streamUrl;
          video.addEventListener("canplay", markReady);
          video.load();
          if (autoPlay) video.play().catch(handlePlayRejection);
          video.addEventListener("error", onNativeError);
        } else {
          // Standard MP4 or other native supported format
          video.src = streamUrl;
          video.addEventListener("canplay", markReady);
          video.addEventListener("error", markError);
        }
      } catch (err) {
        if (!disposed && !controller.signal.aborted) {
          setDetail(
            err instanceof Error ? err.message : "Flusso non disponibile",
          );
          markError();
        }
      }
    };
    void start();
    return () => {
      disposed = true;
      controller.abort();
      // Libera subito sul server la conversione del filmato registrato.
      if (src.includes("/recordings/stream/") && src.endsWith("/index.m3u8")) {
        fetch(streamUrl.replace(/\/index\.m3u8$/, ""), {
          method: "DELETE",
          credentials: "same-origin",
          keepalive: true,
        }).catch(() => {});
      }
      window.clearTimeout(startupTimer);
      video.removeEventListener("loadedmetadata", startRecordingAtBeginning);
      video.removeEventListener("canplay", markReady);
      video.removeEventListener("error", markError);
      video.removeEventListener("error", onNativeError);
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [src, autoPlay, retryToken]);

  return (
    <div
      ref={zoom.containerRef}
      className={`nvr-video-player ${className}`}
      style={zoom.surfaceStyle}
      {...zoom.handlers}
    >
      <video
        ref={videoRef}
        className="nvr-video-element"
        style={zoom.transformStyle}
        autoPlay={autoPlay}
        muted={muted}
        controls={controls && !zoomable}
        playsInline
      />
      {label && <span className="nvr-video-label" translate="no">{label}</span>}
      {zoomable && (
        <div className="nvr-zoom-controls">
          <button type="button" aria-label="Ingrandisci" onClick={zoom.zoomIn}><ZoomIn className="h-4 w-4" /></button>
          <button type="button" aria-label="Riduci" onClick={zoom.zoomOut} disabled={zoom.scale <= 1}><ZoomOut className="h-4 w-4" /></button>
          <button type="button" aria-label="Torna a 1×" onClick={zoom.reset} disabled={zoom.scale <= 1}><Maximize2 className="h-4 w-4" /></button>
          <span translate="no">{zoom.scale.toFixed(1)}×</span>
        </div>
      )}
      {src && loading && !error && (
        <div className="nvr-video-message">
          <Loader2 className="w-8 h-8 text-primary animate-spin" />
          <span>{detail || "Avvio video…"}</span>
        </div>
      )}
      {(!src || error) && (
        <div className="nvr-video-message" role={error ? "alert" : "status"}>
          <VideoOff className="w-8 h-8 opacity-50" />
          <span>{error ? "Video non disponibile" : fallbackText}</span>
          {error && detail && (
            <details className="nvr-video-details">
              <summary>Dettagli dell’errore</summary>
              <p>{detail}</p>
            </details>
          )}
          {src && (
            <button
              type="button"
              className="nvr-video-retry"
              onClick={() => setRetryToken((value) => value + 1)}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Riprova
            </button>
          )}
        </div>
      )}
    </div>
  );
}

