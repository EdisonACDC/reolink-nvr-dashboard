import { useState } from "react"
import { useGetRecordings, useGetCameras, type Recording } from "@workspace/api-client-react"
import { format } from "date-fns"
import { Calendar as CalendarIcon, Play, HardDrive, Filter, Download, Clock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { RecordingPlayback } from "@/components/recording-playback"
import { RecordingTimeline } from "@/components/recording-timeline"
import { Skeleton } from "@/components/ui/skeleton"

// I filmati della seconda lente (TrackMix) arrivano dal server con il nome
// prefissato da "tele_": non sono righe a sé, ma si affiancano alla panoramica.
function isTelephoto(rec: Recording): boolean {
  return /[?&]file=tele_/.test(rec.playbackUrl ?? "")
}

function findTelephoto(main: Recording, all: Recording[]): Recording | undefined {
  const start = new Date(main.startTime).getTime()
  let best: Recording | undefined
  let bestGap = Infinity
  for (const rec of all) {
    if (rec.cameraId !== main.cameraId || !isTelephoto(rec)) continue
    const teleStart = new Date(rec.startTime).getTime()
    const teleEnd = new Date(rec.endTime).getTime()
    // Deve coprire l'inizio della panoramica (i file sono tagliati agli stessi
    // orari, quindi di solito lo scarto è di pochi secondi).
    if (teleStart > start + 30_000 || teleEnd < start) continue
    const gap = Math.abs(teleStart - start)
    if (gap < bestGap) { best = rec; bestGap = gap }
  }
  return best
}

export default function Recordings() {
  const [date, setDate] = useState<Date>(new Date())
  const [cameraId, setCameraId] = useState<string>("all")
  const [selectedVideo, setSelectedVideo] = useState<Recording | null>(null)
  // Secondi dall'inizio del file da cui partire (barra oraria / orologio).
  const [startAt, setStartAt] = useState(0)
  const [openCount, setOpenCount] = useState(0)
  const [clockValue, setClockValue] = useState("")
  const [pickMessage, setPickMessage] = useState("")

  const { data: cameras } = useGetCameras()
  
  // I file sono nominati con l'orologio del componente aggiuntivo (UTC), mentre
  // il calendario mostra il giorno locale: una giornata italiana copre due date
  // UTC. Le chiediamo entrambe e teniamo solo i filmati del giorno scelto.
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dayEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  const firstUtcDate = dayStart.toISOString().slice(0, 10)
  const lastUtcDate = new Date(dayEnd.getTime() - 1).toISOString().slice(0, 10)
  const selectedCamera = cameraId === "all" ? undefined : parseInt(cameraId)

  const firstDay = useGetRecordings({ cameraId: selectedCamera, date: firstUtcDate })
  const secondDay = useGetRecordings({ cameraId: selectedCamera, date: lastUtcDate })
  const isLoadingRecords = firstDay.isLoading || secondDay.isLoading
  const activeRecordings = isLoadingRecords ? undefined : [
    ...(firstDay.data ?? []),
    ...(lastUtcDate === firstUtcDate ? [] : secondDay.data ?? []),
  ]
    .filter((rec) => {
      const start = new Date(rec.startTime).getTime()
      return start >= dayStart.getTime() && start < dayEnd.getTime()
    })
    .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime())
  const visibleRecordings = activeRecordings?.filter((rec) => !isTelephoto(rec))
  const selectedTele = selectedVideo && activeRecordings ? findTelephoto(selectedVideo, activeRecordings) : undefined

  const openRecording = (rec: Recording, offsetSeconds = 0) => {
    setSelectedVideo(rec)
    setStartAt(Math.max(0, offsetSeconds))
    setOpenCount((value) => value + 1)
    setPickMessage("")
  }

  // Filmati della panoramica di una telecamera in ordine di orario.
  const cameraTimeline = (id: number) => (visibleRecordings ?? [])
    .filter((rec) => rec.cameraId === id)
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())

  // Apre il filmato che contiene l'istante "time" della telecamera indicata;
  // se in quel momento non si registrava, il primo filmato successivo.
  const playAt = (id: number, time: number) => {
    const list = cameraTimeline(id)
    const containing = list.find((rec) => new Date(rec.startTime).getTime() <= time && time < new Date(rec.endTime).getTime())
    if (containing) {
      openRecording(containing, (time - new Date(containing.startTime).getTime()) / 1000)
      return true
    }
    const next = list.find((rec) => new Date(rec.startTime).getTime() > time)
    if (next) {
      openRecording(next, 0)
      return true
    }
    return false
  }

  const goToClock = () => {
    const match = clockValue.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
    if (!match) { setPickMessage("Scrivi un orario, per esempio 14:32"); return }
    const time = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(),
      Number(match[1]), Number(match[2]), Number(match[3] || 0)).getTime()
    const candidates = selectedCamera ? [selectedCamera] : (cameras ?? []).map((cam) => cam.id)
    const camera = candidates.find((id) => cameraTimeline(id).some((rec) =>
      new Date(rec.startTime).getTime() <= time && time < new Date(rec.endTime).getTime())) ?? candidates[0]
    if (camera === undefined || !playAt(camera, time)) setPickMessage("Nessuna registrazione da quell'orario in poi")
  }

  const neighbours = (rec: Recording | null) => {
    if (!rec) return { previous: undefined, next: undefined }
    const list = cameraTimeline(rec.cameraId)
    const start = new Date(rec.startTime).getTime()
    const end = new Date(rec.endTime).getTime()
    return {
      previous: [...list].reverse().find((item) => new Date(item.startTime).getTime() < start),
      next: list.find((item) => new Date(item.startTime).getTime() > start && new Date(item.startTime).getTime() >= end - 15_000),
    }
  }
  const { previous: previousVideo, next: nextVideo } = neighbours(selectedVideo)
  const timelineCameras = (cameras ?? [])
    .filter((cam) => (selectedCamera ? cam.id === selectedCamera : true))
    .filter((cam) => cameraTimeline(cam.id).length > 0)
    .map((cam) => ({ id: cam.id, name: cam.name || `CH${cam.channel}` }))

  const formatDuration = (seconds: number) => {
    const total = Math.round(seconds)
    const m = Math.floor(total / 60)
    const s = total % 60
    return `${m}m ${s}s`
  }

  const formatFileSize = (bytes?: number) => {
    if (!bytes) return "Unknown"
    const mb = bytes / (1024 * 1024)
    return `${mb.toFixed(1)} MB`
  }

  return (
    <div className="flex flex-col bg-background p-4 md:p-6 pb-24 min-h-full">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Recordings</h1>
          <p className="text-sm text-muted-foreground mt-1">Browse and playback stored footage</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Select value={cameraId} onValueChange={setCameraId}>
            <SelectTrigger className="w-[180px] bg-card border-border/50">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-muted-foreground" />
                <SelectValue placeholder="All Cameras" />
              </div>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Cameras</SelectItem>
              {cameras?.map(cam => (
                <SelectItem key={cam.id} value={cam.id.toString()}>{cam.name || `CH${cam.channel}`}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className="w-[240px] justify-start text-left font-normal bg-card border-border/50">
                <CalendarIcon className="mr-2 h-4 w-4 text-primary" />
                {date ? format(date, "PPP") : <span>Pick a date</span>}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="end">
              <Calendar
                mode="single"
                selected={date}
                onSelect={(d) => d && setDate(d)}
                initialFocus
                className="bg-card"
              />
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="mb-4 rounded-xl border border-border/50 bg-card p-3 md:p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="w-4 h-4 text-primary" />
          <span className="text-sm font-medium">Vai all'orario</span>
          <input
            type="time"
            step={1}
            value={clockValue}
            onChange={(event) => setClockValue(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") goToClock() }}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            aria-label="Orario della registrazione"
          />
          <Button size="sm" onClick={goToClock} disabled={!visibleRecordings?.length}>Riproduci</Button>
          {pickMessage && <span className="text-xs text-muted-foreground">{pickMessage}</span>}
        </div>
        {visibleRecordings && timelineCameras.length > 0 ? (
          <RecordingTimeline
            cameras={timelineCameras}
            recordings={visibleRecordings}
            dayStart={dayStart}
            dayEnd={dayEnd}
            playingAt={selectedVideo ? { cameraId: selectedVideo.cameraId, time: new Date(selectedVideo.startTime).getTime() + startAt * 1000 } : null}
            onPick={(id, time) => { if (!playAt(id, time)) setPickMessage("Nessuna registrazione da quell'orario in poi") }}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{isLoadingRecords ? "Caricamento della giornata…" : "Nessuna registrazione in questa giornata."}</p>
        )}
      </div>

      <div className="flex-1 bg-card rounded-xl border border-border/50 shadow-lg shadow-black/5 overflow-hidden flex flex-col">
        <div className="grid grid-cols-12 gap-4 p-4 border-b border-border/50 bg-muted/20 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <div className="col-span-3">Time</div>
          <div className="col-span-3">Camera</div>
          <div className="col-span-2">Type</div>
          <div className="col-span-2">Duration</div>
          <div className="col-span-2 text-right">Actions</div>
        </div>

        <div className="flex-1 overflow-auto p-2">
          {isLoadingRecords ? (
            Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center p-4 mb-2">
                <Skeleton className="h-6 w-full" />
              </div>
            ))
          ) : !visibleRecordings || visibleRecordings.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground p-8 text-center">
              <HardDrive className="w-16 h-16 mb-4 opacity-20" />
              <h3 className="text-lg font-medium text-foreground">No recordings found</h3>
              <p className="text-sm mt-1 max-w-md">No video footage was found for the selected date and camera filters. Try changing your search parameters.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {visibleRecordings.map((rec) => (
                <div 
                  key={`${rec.cameraId}-${rec.startTime}`} 
                  className="grid grid-cols-12 gap-4 p-4 items-center rounded-lg hover:bg-secondary/50 transition-colors border border-transparent hover:border-border/50 group"
                >
                  <div className="col-span-3 font-mono text-sm">
                    {format(new Date(rec.startTime), "HH:mm:ss")} - {format(new Date(rec.endTime), "HH:mm:ss")}
                  </div>
                  <div className="col-span-3 font-medium text-sm">
                    {rec.cameraName}
                  </div>
                  <div className="col-span-2">
                    <Badge variant={rec.type === 'motion' ? 'destructive' : 'secondary'} className={rec.type === 'motion' ? 'bg-destructive/20 text-destructive hover:bg-destructive/30' : ''}>
                      {rec.type}
                    </Badge>
                    {activeRecordings && findTelephoto(rec, activeRecordings) && (
                      <Badge variant="outline" className="ml-1 border-primary/40 text-primary">2 lenti</Badge>
                    )}
                  </div>
                  <div className="col-span-2 text-sm text-muted-foreground">
                    {formatDuration(rec.duration)} <span className="opacity-50 text-xs ml-1">({formatFileSize(rec.fileSize)})</span>
                  </div>
                  <div className="col-span-2 flex justify-end gap-2 opacity-100">
                    <Button size="icon" variant="ghost" className="h-8 w-8 text-primary hover:bg-primary/20" onClick={() => openRecording(rec, 0)}>
                      <Play className="w-4 h-4" />
                    </Button>
                    {rec.playbackUrl && (
                      <Button asChild size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-foreground">
                        <a href={rec.playbackUrl} download aria-label="Scarica registrazione">
                          <Download className="w-4 h-4" />
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <Dialog open={!!selectedVideo} onOpenChange={(open) => !open && setSelectedVideo(null)}>
        <DialogContent className={`${selectedTele ? "max-w-6xl" : "max-w-4xl"} p-0 bg-black border-border overflow-hidden max-h-[100dvh] overflow-y-auto`}>
          <DialogHeader className="px-4 pt-4 pb-1">
            <DialogTitle className="text-white text-base">
              <span>{selectedVideo?.cameraName}</span>
              <span> - </span>
              <span>{selectedVideo && format(new Date(selectedVideo.startTime), "PPP HH:mm:ss")}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="w-full bg-black p-2 pt-0">
            {selectedVideo && (
              <RecordingPlayback
                key={`${selectedVideo.cameraId}-${selectedVideo.startTime}-${openCount}`}
                main={{
                  playbackUrl: selectedVideo.playbackUrl ?? "",
                  startTime: selectedVideo.startTime,
                  duration: selectedVideo.duration,
                }}
                tele={selectedTele ? {
                  playbackUrl: selectedTele.playbackUrl ?? "",
                  startTime: selectedTele.startTime,
                  duration: selectedTele.duration,
                } : undefined}
                startAt={startAt}
                onPrevious={previousVideo ? () => openRecording(previousVideo, 0) : undefined}
                onNext={nextVideo ? () => openRecording(nextVideo, 0) : undefined}
                onEnded={nextVideo ? () => openRecording(nextVideo, 0) : undefined}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

