import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { 
  useGetNvrConfig, 
  useUpdateNvrConfig, 
  useGetCameras,
  customFetch,
  type Camera
} from "@workspace/api-client-react"
import { 
  Settings2, 
  Save, 
  Server, 
  Network, 
  Shield, 
  Plus,
  Trash2,
  Edit2,
  Camera as CameraIcon,
  RefreshCw,
  Wifi,
  WifiOff,
  RotateCcw,
  HardDrive,
  Database,
  AlertTriangle
} from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { useToast } from "@/hooks/use-toast"
import { Switch } from "@/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"

// Zod schemas matching OpenAPI
const nvrConfigSchema = z.object({
  host: z.string().min(1, "Host is required"),
  port: z.coerce.number().min(1).max(65535),
  username: z.string().min(1, "Username is required"),
  password: z.string().optional(),
  rtspPort: z.coerce.number().min(1).max(65535),
  httpPort: z.coerce.number().min(1).max(65535),
  channelCount: z.coerce.number().min(1).max(128),
  name: z.string().min(1, "Name is required"),
})

const cameraSchema = z.object({
  channel: z.coerce.number().min(1),
  name: z.string().min(1, "Name is required"),
  recordingEnabled: z.boolean().default(true),
  motionDetection: z.boolean().default(true),
  sourceType: z.enum(["standalone", "reolink_nvr"]),
  rtspUrl: z.string().optional(),
  subStreamUrl: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  recordingMode: z.enum(["continuous", "motion", "off"]),
  retentionDays: z.coerce.number().min(1).max(3650).nullable().optional(),
  recordTelephoto: z.boolean().default(false),
  telephotoHost: z.string().optional(),
  telephotoUsername: z.string().optional(),
  telephotoPassword: z.string().optional(),
}).refine((value) => value.sourceType === "reolink_nvr" || Boolean(value.rtspUrl), {
  message: "Inserisci l'indirizzo RTSP principale",
  path: ["rtspUrl"],
})

type NvrCamera = Camera & {
  sourceType?: "standalone" | "reolink_nvr"
  rtspUrl?: string
  subStreamUrl?: string
  username?: string
  recordingMode?: "continuous" | "motion" | "off"
  retentionDays?: number | null
  lastError?: string
  recordingStatus?: string
  recordTelephoto?: boolean
  telephotoRecordingStatus?: string
  telephotoError?: string
  telephotoHost?: string
  telephotoUsername?: string
  hasTelephotoPassword?: boolean
}

type StorageStatus = {
  path: string
  totalBytes: number
  freeBytes: number
  recordingsBytes: number
  reservedBytes: number
  availableForRecordingsBytes: number
  estimatedDays: number | null
  retentionMode: "auto" | "days"
  retentionDays: number
  reservePercent: number
  reserveGb: number
  recordingProcesses: number
  warning: string | null
  locations?: Array<{ path: string; label: string }>
}

export default function Settings() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  
  // NVR Config Queries
  const { data: nvrConfig, isLoading: isNvrLoading } = useGetNvrConfig()
  const updateNvr = useUpdateNvrConfig()

  // Camera Queries
  const { data: cameras, isLoading: isCamerasLoading } = useGetCameras()
  const [activeTab, setActiveTab] = useState("cameras")
  const [cameraDialogOpen, setCameraDialogOpen] = useState(false)
  const [editingCamera, setEditingCamera] = useState<NvrCamera | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<{ online: boolean; camerasCount: number } | null>(null)
  const [resetting, setResetting] = useState(false)
  const [savingCamera, setSavingCamera] = useState(false)
  const [storage, setStorage] = useState<StorageStatus | null>(null)
  const [savingStorage, setSavingStorage] = useState(false)

  const loadStorage = async () => {
    try {
      setStorage(await customFetch<StorageStatus>('/api/nvr/storage', { responseType: 'json' }))
    } catch (error: any) {
      toast({ title: "Archivio non disponibile", description: error?.message, variant: "destructive" })
    }
  }

  useEffect(() => {
    loadStorage()
    const timer = setInterval(loadStorage, 15000)
    return () => clearInterval(timer)
  }, [])

  // Forms
  const nvrForm = useForm<z.infer<typeof nvrConfigSchema>>({
    resolver: zodResolver(nvrConfigSchema),
    values: nvrConfig ? {
      host: nvrConfig.host,
      port: nvrConfig.port,
      username: nvrConfig.username,
      password: "", // Don't populate password
      rtspPort: nvrConfig.rtspPort,
      httpPort: nvrConfig.httpPort,
      channelCount: nvrConfig.channelCount,
      name: nvrConfig.name
    } : undefined
  })

  const camForm = useForm<z.infer<typeof cameraSchema>>({
    resolver: zodResolver(cameraSchema),
    defaultValues: {
      channel: 1,
      name: "",
      recordingEnabled: true,
      motionDetection: true,
      sourceType: "standalone",
      rtspUrl: "",
      subStreamUrl: "",
      username: "admin",
      password: "",
      recordingMode: "continuous",
      retentionDays: null,
    }
  })

  const onNvrSubmit = async (values: z.infer<typeof nvrConfigSchema>) => {
    try {
      await updateNvr.mutateAsync({ data: values })
      await queryClient.invalidateQueries({ queryKey: ['/api/nvr/config'] })
      toast({ title: "Configurazione salvata", description: "Prova di collegamento al NVR in corso..." })
      await handleSync()
    } catch (err: any) {
      toast({ title: "Errore nel salvataggio", description: err?.message, variant: "destructive" })
    }
  }

  const handleSync = async () => {
    setSyncing(true)
    setSyncResult(null)
    try {
      // Use customFetch so the Home Assistant ingress base URL is applied
      // (a raw relative fetch would hit Home Assistant instead of the addon).
      const data = await customFetch<{ online: boolean; reason?: string; camerasCount: number }>(
        '/api/nvr/sync',
        { method: 'POST', responseType: 'json' }
      )
      setSyncResult({ online: data.online, camerasCount: data.camerasCount })
      queryClient.invalidateQueries({ queryKey: ['/api/nvr/cameras'] })
      if (data.online) {
        toast({ title: `NVR connesso ✓ — ${data.camerasCount} telecamere sincronizzate`, description: data.reason })
      } else {
        toast({
          title: "Collegamento NVR non riuscito",
          description: data.reason ?? "Controlla IP, porta API (80) e credenziali locali dell'NVR.",
          variant: "destructive",
        })
      }
    } catch (err: any) {
      toast({ title: "Errore di sincronizzazione", description: err?.message ?? "Errore sconosciuto", variant: "destructive" })
    } finally {
      setSyncing(false)
    }
  }

  const handleReset = async () => {
    setResetting(true)
    try {
      await customFetch('/api/nvr/config', { method: 'DELETE', responseType: 'json' })
      setSyncResult(null)
      queryClient.invalidateQueries({ queryKey: ['/api/nvr/config'] })
      queryClient.invalidateQueries({ queryKey: ['/api/nvr/cameras'] })
      nvrForm.reset({
        name: "My NVR",
        host: "",
        port: 80,
        username: "admin",
        password: "",
        rtspPort: 554,
        httpPort: 80,
        channelCount: 4,
      })
      toast({ title: "Configurazione azzerata", description: "Inserisci le nuove credenziali e salva." })
    } catch (err: any) {
      toast({ title: "Errore nel reset", description: err?.message ?? "Errore sconosciuto", variant: "destructive" })
    } finally {
      setResetting(false)
    }
  }

  const openCameraDialog = (cam?: NvrCamera) => {
    if (cam) {
      setEditingCamera(cam)
      camForm.reset({
        channel: cam.channel,
        name: cam.name,
        recordingEnabled: cam.recordingEnabled,
        motionDetection: cam.motionDetection,
        sourceType: cam.sourceType || "reolink_nvr",
        rtspUrl: cam.rtspUrl || "",
        subStreamUrl: cam.subStreamUrl || "",
        username: cam.username || "admin",
        password: "",
        recordingMode: cam.recordingMode || "continuous",
        retentionDays: cam.retentionDays ?? null,
        recordTelephoto: cam.recordTelephoto === true,
        telephotoHost: cam.telephotoHost || "",
        telephotoUsername: cam.telephotoUsername || "",
        telephotoPassword: "",
      })
    } else {
      setEditingCamera(null)
      // Auto-suggest next channel
      const nextCh = cameras ? Math.max(...cameras.map(c => c.channel), 0) + 1 : 1
      camForm.reset({
        channel: nextCh, name: `Camera ${nextCh}`, recordingEnabled: true,
        motionDetection: true, sourceType: "standalone", rtspUrl: "",
        subStreamUrl: "", username: "admin", password: "",
        recordingMode: "continuous", retentionDays: null, recordTelephoto: false,
        telephotoHost: "", telephotoUsername: "", telephotoPassword: "",
      })
    }
    setCameraDialogOpen(true)
  }

  const onCameraSubmit = async (values: z.infer<typeof cameraSchema>) => {
    setSavingCamera(true)
    try {
      await customFetch(editingCamera ? `/api/nvr/cameras/${editingCamera.id}` : '/api/nvr/cameras', {
        method: editingCamera ? 'PUT' : 'POST',
        body: JSON.stringify(values),
        headers: { 'Content-Type': 'application/json' },
        responseType: 'json'
      })
      toast({ title: editingCamera ? "Telecamera aggiornata" : "Telecamera aggiunta" })
      queryClient.invalidateQueries({ queryKey: ['/api/nvr/cameras'] })
      setCameraDialogOpen(false)
    } catch (error: any) {
      toast({ title: "Errore telecamera", description: error?.message, variant: "destructive" })
    } finally {
      setSavingCamera(false)
    }
  }

  const handleDeleteCamera = async (id: number) => {
    if (confirm("Are you sure you want to remove this camera?")) {
      await customFetch(`/api/nvr/cameras/${id}`, { method: 'DELETE' })
      toast({ title: "Telecamera rimossa" })
      queryClient.invalidateQueries({ queryKey: ['/api/nvr/cameras'] })
    }
  }

  const saveStorage = async () => {
    if (!storage) return
    setSavingStorage(true)
    try {
      const updated = await customFetch<StorageStatus>('/api/nvr/storage', {
        method: 'PUT', responseType: 'json',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: storage.path,
          retentionMode: storage.retentionMode,
          retentionDays: storage.retentionDays,
          reservePercent: storage.reservePercent,
          reserveGb: storage.reserveGb,
        })
      })
      setStorage({ ...storage, ...updated })
      toast({ title: "Archivio registrazioni salvato" })
    } catch (error: any) {
      toast({ title: "Errore archivio", description: error?.message, variant: "destructive" })
    } finally {
      setSavingStorage(false)
    }
  }

  const formatBytes = (bytes: number) => `${(bytes / (1024 ** 3)).toFixed(1)} GB`

  return (
    <div className="flex flex-col bg-background p-4 md:p-6 pb-24">
      <div className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
          <Settings2 className="w-6 h-6 text-primary" /> Configuration
        </h1>
        <p className="text-sm text-muted-foreground mt-1">NVR autonomo: telecamere, registrazione e memoria</p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="w-full max-w-2xl grid grid-cols-3 mb-6 bg-card border border-border/50 p-1">
          <TabsTrigger value="nvr" className="data-[state=active]:bg-primary/20 data-[state=active]:text-primary">
            <Server className="w-4 h-4 mr-2" /> NVR Reolink
          </TabsTrigger>
          <TabsTrigger value="cameras" className="data-[state=active]:bg-primary/20 data-[state=active]:text-primary">
            <CameraIcon className="w-4 h-4 mr-2" /> Cameras
          </TabsTrigger>
          <TabsTrigger value="storage" className="data-[state=active]:bg-primary/20 data-[state=active]:text-primary">
            <HardDrive className="w-4 h-4 mr-2" /> Memoria
          </TabsTrigger>
        </TabsList>

        <div>
          <TabsContent value="nvr" className="mt-0">
            <Card className="border-border/50 shadow-lg shadow-black/5 bg-card max-w-3xl">
              <CardHeader className="border-b border-border/50 bg-muted/10">
                <CardTitle>Importazione da NVR Reolink (opzionale)</CardTitle>
                <CardDescription>Serve solo se vuoi mantenere temporaneamente il registratore fisico. Le telecamere autonome si configurano nella scheda Telecamere.</CardDescription>
              </CardHeader>
              <CardContent className="p-6">
                {isNvrLoading ? (
                  <div className="space-y-4">
                    <Skeleton className="h-12 w-full" />
                    <Skeleton className="h-12 w-full" />
                    <Skeleton className="h-12 w-full" />
                  </div>
                ) : (
                  <Form {...nvrForm}>
                    <form onSubmit={nvrForm.handleSubmit(onNvrSubmit)} className="space-y-6">
                      
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <FormField control={nvrForm.control} name="name" render={({ field }) => (
                          <FormItem>
                            <FormLabel>System Name</FormLabel>
                            <FormControl><Input {...field} className="bg-background" /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        
                        <FormField control={nvrForm.control} name="channelCount" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Total Channels</FormLabel>
                            <FormControl><Input type="number" {...field} className="bg-background" /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                      </div>

                      <div className="space-y-4 p-4 border border-border/50 rounded-xl bg-muted/5">
                        <h3 className="text-sm font-medium flex items-center gap-2 text-foreground"><Network className="w-4 h-4 text-primary" /> Network</h3>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          <FormField control={nvrForm.control} name="host" render={({ field }) => (
                            <FormItem className="col-span-1 md:col-span-2">
                              <FormLabel>IP Address / Hostname</FormLabel>
                              <FormControl><Input placeholder="192.168.1.100" {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                          
                          <FormField control={nvrForm.control} name="port" render={({ field }) => (
                            <FormItem>
                              <FormLabel>API Port</FormLabel>
                              <FormControl><Input type="number" {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />

                          <FormField control={nvrForm.control} name="httpPort" render={({ field }) => (
                            <FormItem>
                              <FormLabel>HTTP Port</FormLabel>
                              <FormControl><Input type="number" {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />

                          <FormField control={nvrForm.control} name="rtspPort" render={({ field }) => (
                            <FormItem>
                              <FormLabel>RTSP Port</FormLabel>
                              <FormControl><Input type="number" {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                        </div>
                      </div>

                      <div className="space-y-4 p-4 border border-border/50 rounded-xl bg-muted/5">
                        <h3 className="text-sm font-medium flex items-center gap-2 text-foreground"><Shield className="w-4 h-4 text-primary" /> Authentication</h3>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <FormField control={nvrForm.control} name="username" render={({ field }) => (
                            <FormItem>
                              <FormLabel>Username</FormLabel>
                              <FormControl><Input {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                          
                          <FormField control={nvrForm.control} name="password" render={({ field }) => (
                            <FormItem>
                              <FormLabel>Password</FormLabel>
                              <FormControl><Input type="password" placeholder="Leave blank to keep unchanged" {...field} className="bg-background" /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row justify-between gap-3 pt-4">
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={resetting}
                          onClick={handleReset}
                          className="w-full sm:w-auto"
                        >
                          <RotateCcw className={`w-4 h-4 mr-2 ${resetting ? 'animate-spin' : ''}`} />
                          {resetting ? "Reset..." : "Reset credenziali"}
                        </Button>
                        <div className="flex flex-col sm:flex-row gap-3">
                          <Button type="submit" disabled={updateNvr.isPending || syncing} className="w-full sm:w-auto shadow-md shadow-primary/20">
                            {updateNvr.isPending ? "Salvataggio..." : <><Save className="w-4 h-4 mr-2" /> Salva e collega</>}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={syncing || updateNvr.isPending || !nvrConfig?.configured || nvrForm.formState.isDirty}
                            onClick={handleSync}
                            className="w-full sm:w-auto border-primary/30 text-primary hover:bg-primary/10"
                          >
                            {syncing ? (
                              <><RefreshCw className="w-4 h-4 mr-2 animate-spin" /> Connessione in corso...</>
                            ) : syncResult !== null ? (
                              syncResult.online
                                ? <><Wifi className="w-4 h-4 mr-2 text-green-500" /> NVR connesso ✓</>
                                : <><WifiOff className="w-4 h-4 mr-2 text-red-500" /> Collegamento non riuscito</>
                            ) : (
                              <><RefreshCw className="w-4 h-4 mr-2" /> Sincronizza telecamere</>
                            )}
                          </Button>
                        </div>
                      </div>
                    </form>
                  </Form>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="storage" className="mt-0 space-y-4">
            <Card className="border-border/50 shadow-lg shadow-black/5 bg-card max-w-4xl">
              <CardHeader className="border-b border-border/50 bg-muted/10">
                <CardTitle className="flex items-center gap-2"><Database className="w-5 h-5 text-primary" /> Archivio registrazioni</CardTitle>
                <CardDescription>Lo spazio riservato non viene mai utilizzato dalle registrazioni.</CardDescription>
              </CardHeader>
              <CardContent className="p-6 space-y-6">
                {!storage ? (
                  <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-32 w-full" /></div>
                ) : (
                  <>
                    {storage.warning && (
                      <div className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-destructive">
                        <AlertTriangle className="w-5 h-5 shrink-0" /><span>{storage.warning}</span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="rounded-lg border border-border/50 p-3"><div className="text-xs text-muted-foreground">Capacità</div><div className="font-semibold">{formatBytes(storage.totalBytes)}</div></div>
                      <div className="rounded-lg border border-border/50 p-3"><div className="text-xs text-muted-foreground">Libero</div><div className="font-semibold text-success">{formatBytes(storage.freeBytes)}</div></div>
                      <div className="rounded-lg border border-border/50 p-3"><div className="text-xs text-muted-foreground">Registrazioni</div><div className="font-semibold text-primary">{formatBytes(storage.recordingsBytes)}</div></div>
                      <div className="rounded-lg border border-border/50 p-3"><div className="text-xs text-muted-foreground">Riservato HA</div><div className="font-semibold text-warning">{formatBytes(storage.reservedBytes)}</div></div>
                    </div>

                    <div className="space-y-2">
                      <Label>Percorso di registrazione</Label>
                      <Input
                        list="storage-locations"
                        value={storage.path}
                        onChange={(event) => setStorage({ ...storage, path: event.target.value })}
                        placeholder="/media/reolink-nvr"
                      />
                      <datalist id="storage-locations">
                        {storage.locations?.map((location) => <option key={location.path} value={location.path}>{location.label}</option>)}
                      </datalist>
                      <p className="text-xs text-muted-foreground">Sono ammessi percorsi sotto /media, /share o /data.</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label>Gestione conservazione</Label>
                        <select
                          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          value={storage.retentionMode}
                          onChange={(event) => setStorage({ ...storage, retentionMode: event.target.value as "auto" | "days" })}
                        >
                          <option value="auto">Automatica — usa lo spazio disponibile</option>
                          <option value="days">Numero di giorni scelto</option>
                        </select>
                      </div>
                      <div className="space-y-2">
                        <Label>Giorni da conservare</Label>
                        <Input type="number" min={1} max={3650} disabled={storage.retentionMode === "auto"} value={storage.retentionDays} onChange={(event) => setStorage({ ...storage, retentionDays: Number(event.target.value) })} />
                      </div>
                      <div className="space-y-2">
                        <Label>Riserva minima (%)</Label>
                        <Input type="number" min={5} max={50} value={storage.reservePercent} onChange={(event) => setStorage({ ...storage, reservePercent: Number(event.target.value) })} />
                      </div>
                      <div className="space-y-2">
                        <Label>Riserva minima (GB)</Label>
                        <Input type="number" min={5} max={1000} value={storage.reserveGb} onChange={(event) => setStorage({ ...storage, reserveGb: Number(event.target.value) })} />
                      </div>
                    </div>

                    <div className="rounded-lg bg-muted/20 border border-border/50 p-4 text-sm">
                      <div>Telecamere che stanno registrando: <strong>{storage.recordingProcesses}</strong></div>
                      <div>Spazio ancora utilizzabile: <strong>{formatBytes(storage.availableForRecordingsBytes)}</strong></div>
                      <div>Autonomia stimata: <strong>{storage.estimatedDays === null ? "in calcolo dopo le prime registrazioni" : `${storage.estimatedDays} giorni`}</strong></div>
                    </div>

                    <div className="flex justify-end">
                      <Button onClick={saveStorage} disabled={savingStorage}><Save className="w-4 h-4 mr-2" />{savingStorage ? "Salvataggio..." : "Salva archivio"}</Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="cameras" className="mt-0 space-y-4">
            <div className="flex justify-between items-center max-w-4xl">
              <h2 className="text-lg font-semibold text-foreground">Configured Cameras</h2>
              <Button onClick={() => openCameraDialog()} size="sm" className="bg-primary/20 text-primary hover:bg-primary/30 hover:text-primary">
                <Plus className="w-4 h-4 mr-2" /> Add Camera
              </Button>
            </div>

            <Card className="border-border/50 shadow-lg shadow-black/5 bg-card max-w-4xl overflow-hidden">
              <div className="grid grid-cols-12 gap-4 p-4 border-b border-border/50 bg-muted/20 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <div className="col-span-1 text-center">CH</div>
                <div className="col-span-4">Name</div>
                <div className="col-span-3">Features</div>
                <div className="col-span-2">Status</div>
                <div className="col-span-2 text-right">Actions</div>
              </div>

              <div className="flex flex-col">
                {isCamerasLoading ? (
                  <div className="p-4 space-y-3">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : !cameras?.length ? (
                  <div className="p-8 text-center text-muted-foreground">
                    <CameraIcon className="w-12 h-12 mx-auto mb-3 opacity-20" />
                    <p>No cameras configured yet.</p>
                  </div>
                ) : (
                  cameras.map(cam => (
                    <div key={cam.id} className="grid grid-cols-12 gap-4 p-4 items-center border-b border-border/10 last:border-0 hover:bg-secondary/30 transition-colors group">
                      <div className="col-span-1 text-center font-mono text-muted-foreground">{cam.channel}</div>
                      <div className="col-span-4 font-medium">{cam.name}{(cam as NvrCamera).lastError && <details className="text-xs text-destructive break-all mt-1"><summary>Errore registrazione</summary>{(cam as NvrCamera).lastError}</details>}</div>
                      <div className="col-span-3 flex gap-2">
                        {cam.recordingEnabled && <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded border border-primary/20">{(cam as NvrCamera).recordingStatus === "recording" ? "REC attiva" : (cam as NvrCamera).recordingStatus === "error" ? "REC errore" : "REC in attesa"}</span>}
                        {cam.motionDetection && <span className="text-[10px] bg-warning/10 text-warning px-2 py-0.5 rounded border border-warning/20">MOTION</span>}
                      </div>
                      <div className="col-span-2">
                        <div className={`flex items-center gap-1.5 text-xs font-medium ${cam.status === 'online' ? 'text-success' : 'text-destructive'}`}>
                          <div className={`w-1.5 h-1.5 rounded-full ${cam.status === 'online' ? 'bg-success' : 'bg-destructive'}`} />
                          {cam.status}
                        </div>
                      </div>
                      <div className="col-span-2 flex justify-end gap-1 opacity-50 group-hover:opacity-100 transition-opacity">
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-foreground" onClick={() => openCameraDialog(cam)}>
                          <Edit2 className="w-4 h-4" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:bg-destructive/20" onClick={() => handleDeleteCamera(cam.id)}>
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>

            <Dialog open={cameraDialogOpen} onOpenChange={setCameraDialogOpen}>
              <DialogContent className="bg-card border-border/50 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <DialogHeader className="pr-8">
                  <DialogTitle>{editingCamera ? "Edit Camera" : "Add Camera"}</DialogTitle>
                </DialogHeader>
                <Form {...camForm}>
                  <form onSubmit={camForm.handleSubmit(onCameraSubmit)} className="space-y-4 pt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                      <FormField control={camForm.control} name="channel" render={({ field }) => (
                        <FormItem className="col-span-1">
                          <FormLabel>Channel</FormLabel>
                          <FormControl><Input type="number" {...field} className="bg-background" /></FormControl>
                          <FormMessage />
                        </FormItem>
                      )} />
                      <FormField control={camForm.control} name="name" render={({ field }) => (
                        <FormItem className="col-span-1 sm:col-span-3">
                          <FormLabel>Camera Name</FormLabel>
                          <FormControl><Input {...field} className="bg-background" /></FormControl>
                          <FormMessage />
                        </FormItem>
                      )} />
                    </div>

                    <FormField control={camForm.control} name="sourceType" render={({ field }) => (
                      <FormItem>
                        <FormLabel>Tipo collegamento</FormLabel>
                        <FormControl>
                          <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" {...field}>
                            <option value="standalone">Telecamera autonoma RTSP / ONVIF</option>
                            <option value="reolink_nvr">Canale del vecchio NVR Reolink</option>
                          </select>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )} />

                    {camForm.watch("sourceType") === "standalone" && (
                      <div className="space-y-4 rounded-xl border border-border/50 p-4 bg-muted/5">
                        <FormField control={camForm.control} name="rtspUrl" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Flusso RTSP principale (registrazione)</FormLabel>
                            <FormControl><Input placeholder="rtsp://192.168.1.120:554/stream1" {...field} className="bg-background" /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={camForm.control} name="subStreamUrl" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Sub-stream RTSP (live, opzionale)</FormLabel>
                            <FormControl><Input placeholder="rtsp://192.168.1.120:554/stream2" {...field} className="bg-background" /></FormControl>
                            <FormDescription className="text-xs">Se vuoto viene utilizzato il flusso principale.</FormDescription>
                          </FormItem>
                        )} />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <FormField control={camForm.control} name="username" render={({ field }) => (
                            <FormItem><FormLabel>Utente locale</FormLabel><FormControl><Input {...field} className="bg-background" /></FormControl></FormItem>
                          )} />
                          <FormField control={camForm.control} name="password" render={({ field }) => (
                            <FormItem><FormLabel>Password</FormLabel><FormControl><Input type="password" placeholder={editingCamera ? "Lascia vuoto per non cambiarla" : "Password telecamera"} {...field} className="bg-background" /></FormControl></FormItem>
                          )} />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <FormField control={camForm.control} name="recordingMode" render={({ field }) => (
                        <FormItem>
                          <FormLabel>Modalità registrazione</FormLabel>
                          <FormControl>
                            <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" {...field}>
                              <option value="continuous">Continua 24/7</option>
                              <option value="motion" disabled>Movimento (prossimo aggiornamento)</option>
                              <option value="off">Disattivata</option>
                            </select>
                          </FormControl>
                        </FormItem>
                      )} />
                      <FormField control={camForm.control} name="retentionDays" render={({ field }) => (
                        <FormItem>
                          <FormLabel>Giorni personalizzati</FormLabel>
                          <FormControl><Input type="number" min={1} max={3650} placeholder="Usa impostazione globale" value={field.value ?? ""} onChange={(event) => field.onChange(event.target.value === "" ? null : Number(event.target.value))} /></FormControl>
                          <FormDescription className="text-xs">Vuoto = gestione globale dell'archivio.</FormDescription>
                        </FormItem>
                      )} />
                    </div>
                    
                    <div className="space-y-4 pt-2 border-t border-border/50">
                      <FormField control={camForm.control} name="recordingEnabled" render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between rounded-lg border border-border/50 p-3 shadow-sm bg-background/50">
                          <div className="space-y-0.5">
                            <FormLabel>Enable Recording</FormLabel>
                            <FormDescription className="text-xs">Save stream to NVR storage</FormDescription>
                          </div>
                          <FormControl>
                            <Switch checked={field.value} onCheckedChange={field.onChange} />
                          </FormControl>
                        </FormItem>
                      )} />

                      {camForm.watch("sourceType") === "reolink_nvr" && (
                        <FormField control={camForm.control} name="recordTelephoto" render={({ field }) => (
                          <FormItem className="flex flex-row items-center justify-between rounded-lg border border-border/50 p-3 shadow-sm bg-background/50">
                            <div className="space-y-0.5">
                              <FormLabel>Registra anche la lente zoom</FormLabel>
                              <FormDescription className="text-xs">Per telecamere a doppia lente (es. TrackMix): registra anche il flusso zoom/autotrack per la riproduzione affiancata. Occupa circa il doppio dello spazio.</FormDescription>
                              {editingCamera?.recordTelephoto && editingCamera.telephotoRecordingStatus && (
                                <p className="text-xs text-muted-foreground">Stato lente zoom: <span translate="no">{editingCamera.telephotoRecordingStatus}</span>{editingCamera.telephotoError ? ` — ${editingCamera.telephotoError}` : ""}</p>
                              )}
                            </div>
                            <FormControl>
                              <Switch checked={field.value} onCheckedChange={field.onChange} />
                            </FormControl>
                          </FormItem>
                        )} />
                      )}

                      {camForm.watch("sourceType") === "reolink_nvr" && camForm.watch("recordTelephoto") && (
                        <div className="space-y-3 rounded-lg border border-border/50 p-3 bg-background/50">
                          <p className="text-xs text-muted-foreground">Molti NVR Reolink non forniscono la lente zoom in RTSP. Indica l'IP della telecamera per leggerla direttamente. Utente e password vuoti = gli stessi dell'NVR.</p>
                          <FormField control={camForm.control} name="telephotoHost" render={({ field }) => (
                            <FormItem>
                              <FormLabel>IP diretto della telecamera (lente zoom)</FormLabel>
                              <FormControl><Input placeholder="es. 192.168.1.6" {...field} value={field.value ?? ""} /></FormControl>
                              <FormDescription className="text-xs">Vuoto = prova a leggerla dall'NVR.</FormDescription>
                            </FormItem>
                          )} />
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <FormField control={camForm.control} name="telephotoUsername" render={({ field }) => (
                              <FormItem>
                                <FormLabel>Utente telecamera</FormLabel>
                                <FormControl><Input autoComplete="off" placeholder="come NVR" {...field} value={field.value ?? ""} /></FormControl>
                              </FormItem>
                            )} />
                            <FormField control={camForm.control} name="telephotoPassword" render={({ field }) => (
                              <FormItem>
                                <FormLabel>Password telecamera</FormLabel>
                                <FormControl><Input type="password" autoComplete="new-password" placeholder={editingCamera?.hasTelephotoPassword ? "salvata (lascia vuoto per non cambiarla)" : "come NVR"} {...field} value={field.value ?? ""} /></FormControl>
                              </FormItem>
                            )} />
                          </div>
                        </div>
                      )}

                      <FormField control={camForm.control} name="motionDetection" render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between rounded-lg border border-border/50 p-3 shadow-sm bg-background/50">
                          <div className="space-y-0.5">
                            <FormLabel>Motion Detection</FormLabel>
                            <FormDescription className="text-xs">Trigger alerts on movement</FormDescription>
                          </div>
                          <FormControl>
                            <Switch checked={field.value} onCheckedChange={field.onChange} />
                          </FormControl>
                        </FormItem>
                      )} />
                    </div>

                    <div className="sticky bottom-0 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-4 pb-[max(0.25rem,env(safe-area-inset-bottom))] flex flex-col-reverse sm:flex-row sm:justify-end gap-2 bg-card/95 backdrop-blur border-t border-border/50">
                      <Button className="w-full sm:w-auto" type="button" variant="outline" onClick={() => setCameraDialogOpen(false)}>Annulla</Button>
                      <Button className="w-full sm:w-auto" type="submit" disabled={savingCamera}>
                        {savingCamera ? "Salvataggio..." : editingCamera ? "Salva modifiche" : "Aggiungi telecamera"}
                      </Button>
                    </div>
                  </form>
                </Form>
              </DialogContent>
            </Dialog>
          </TabsContent>
        </div>
      </Tabs>
    </div>
  )
}

