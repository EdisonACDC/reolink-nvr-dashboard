import { useRef, useState } from "react";
import type { Recording } from "@workspace/api-client-react";

// Barra delle 24 ore come in un NVR: una riga per telecamera con i tratti
// registrati. Un clic (o un tocco) su un punto avvia la riproduzione da
// quell'istante.

interface TimelineCamera {
  id: number;
  name: string;
}

interface RecordingTimelineProps {
  cameras: TimelineCamera[];
  recordings: Recording[];
  dayStart: Date;
  dayEnd: Date;
  /** Istante in riproduzione, per evidenziarlo. */
  playingAt?: { cameraId: number; time: number } | null;
  onPick: (cameraId: number, time: number) => void;
}

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

function timeLabel(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function RecordingTimeline({ cameras, recordings, dayStart, dayEnd, playingAt, onPick }: RecordingTimelineProps) {
  const span = dayEnd.getTime() - dayStart.getTime();
  const [hover, setHover] = useState<{ cameraId: number; time: number; x: number } | null>(null);
  const trackRefs = useRef(new Map<number, HTMLDivElement>());
  const nowMs = Date.now();

  const timeAt = (cameraId: number, clientX: number) => {
    const track = trackRefs.current.get(cameraId);
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return { time: dayStart.getTime() + ratio * span, x: clientX - rect.left };
  };

  return (
    <div className="nvr-timeline" translate="no">
      <div className="nvr-timeline-hours">
        <span className="nvr-timeline-name" />
        <div className="nvr-timeline-scale">
          {HOURS.map((hour) => (
            <span key={hour} style={{ left: `${(hour / 24) * 100}%` }}>{hour.toString().padStart(2, "0")}</span>
          ))}
        </div>
      </div>
      {cameras.map((camera) => {
        const own = recordings.filter((rec) => rec.cameraId === camera.id);
        return (
          <div key={camera.id} className="nvr-timeline-row">
            <span className="nvr-timeline-name" title={camera.name}>{camera.name}</span>
            <div
              className="nvr-timeline-track"
              ref={(el) => { if (el) trackRefs.current.set(camera.id, el); else trackRefs.current.delete(camera.id); }}
              onPointerMove={(event) => {
                const at = timeAt(camera.id, event.clientX);
                if (at) setHover({ cameraId: camera.id, ...at });
              }}
              onPointerLeave={() => setHover(null)}
              onClick={(event) => {
                const at = timeAt(camera.id, event.clientX);
                if (at) onPick(camera.id, at.time);
              }}
              role="slider"
              aria-label={`Barra oraria ${camera.name}`}
              aria-valuemin={0}
              aria-valuemax={24}
              tabIndex={0}
            >
              {HOURS.slice(1, -1).map((hour) => (
                <i key={hour} className="nvr-timeline-tick" style={{ left: `${(hour / 24) * 100}%` }} />
              ))}
              {own.map((rec) => {
                const start = new Date(rec.startTime).getTime();
                const end = new Date(rec.endTime).getTime();
                const left = Math.max(0, (start - dayStart.getTime()) / span);
                const right = Math.min(1, (end - dayStart.getTime()) / span);
                if (right <= left) return null;
                return (
                  <b key={rec.startTime} className="nvr-timeline-block" style={{ left: `${left * 100}%`, width: `${Math.max(0.15, (right - left) * 100)}%` }} />
                );
              })}
              {nowMs > dayStart.getTime() && nowMs < dayEnd.getTime() && (
                <i className="nvr-timeline-now" style={{ left: `${((nowMs - dayStart.getTime()) / span) * 100}%` }} />
              )}
              {playingAt && playingAt.cameraId === camera.id && playingAt.time >= dayStart.getTime() && playingAt.time < dayEnd.getTime() && (
                <i className="nvr-timeline-cursor" style={{ left: `${((playingAt.time - dayStart.getTime()) / span) * 100}%` }} />
              )}
              {hover && hover.cameraId === camera.id && (
                <span className="nvr-timeline-hover" style={{ left: hover.x }}>{timeLabel(hover.time)}</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
