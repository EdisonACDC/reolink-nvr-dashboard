import { reolinkPtz, PtzError, type PtzTarget } from "../lib/reolink-ptz";
import { Router, type IRouter } from "express";
import { spawn } from "node:child_process";
import { jsonStore } from "../store/json-store";
import { logger } from "../lib/logger";
import { cameraRtspUrl, cameraRtspUrls, publicRtspUrl } from "../lib/camera-source";
import {
  getStorageStatus,
  listRecordedFiles,
  listStorageLocations,
  recorderCameraError, recorderTelephotoStatus, recorderTelephotoError,
  recorderCameraStatus,
  recordingFilePath,
  updateStorageConfig,
} from "../lib/nvr-recorder";
import {
  pollReolinkLive,
} from "../lib/reolink-stream";
import {
  GetNvrConfigResponse,
  UpdateNvrConfigBody,
  UpdateNvrConfigResponse,
  GetCamerasResponse,
  CreateCameraBody,
  UpdateCameraParams,
  UpdateCameraBody,
  UpdateCameraResponse,
  DeleteCameraParams,
  GetCameraSnapshotParams,
  GetCameraSnapshotResponse,
  GetNvrStatusResponse,
  GetRecordingsQueryParams,
  GetRecordingsResponse,
} from "@workspace/api-zod";

import { pollRecordingPlayback, releaseRecordingPlayback } from "../lib/recording-playback";
import { reolinkLogin, type ReolinkLoginResult } from "../lib/reolink-login";

const router: IRouter = Router();

interface CameraSourceFields {
  sourceType?: "standalone" | "reolink_nvr";
  rtspUrl?: string;
  subStreamUrl?: string;
  username?: string;
  password?: string;
  recordingMode?: "continuous" | "motion" | "off";
  retentionDays?: number | null;
  recordTelephoto?: boolean;
  telephotoHost?: string;
  telephotoUsername?: string;
  telephotoPassword?: string;
}

function cameraSourceFields(body: unknown): CameraSourceFields {
  if (!body || typeof body !== "object") return {};
  const value = body as Record<string, unknown>;
  const sourceType = value.sourceType === "reolink_nvr"
    ? "reolink_nvr"
    : value.sourceType === "standalone" ? "standalone" : undefined;
  const mode = value.recordingMode;
  const recordingMode = mode === "motion" || mode === "off" || mode === "continuous"
    ? mode
    : undefined;
  const retentionDays = value.retentionDays === null
    ? null
    : value.retentionDays === undefined
      ? undefined
      : Math.min(3650, Math.max(1, Number(value.retentionDays) || 7));
  return {
    sourceType,
    rtspUrl: typeof value.rtspUrl === "string" ? value.rtspUrl.trim() : undefined,
    subStreamUrl: typeof value.subStreamUrl === "string" ? value.subStreamUrl.trim() : undefined,
    username: typeof value.username === "string" ? value.username : undefined,
    password: typeof value.password === "string" ? value.password : undefined,
    recordingMode,
    retentionDays,
    recordTelephoto: typeof value.recordTelephoto === "boolean" ? value.recordTelephoto : undefined,
    telephotoHost: typeof value.telephotoHost === "string" ? value.telephotoHost.trim().replace(/^rtsps?:\/\//i, "").replace(/^https?:\/\//i, "").replace(/\/.*$/, "") : undefined,
    telephotoUsername: typeof value.telephotoUsername === "string" ? value.telephotoUsername.trim() : undefined,
    telephotoPassword: typeof value.telephotoPassword === "string" ? value.telephotoPassword : undefined,
  };
}

function cameraResponse(camera: ReturnType<typeof jsonStore.getCameraById>) {
  if (!camera) return null;
  return {
    id: camera.id,
    channel: camera.channel,
    name: camera.name,
    status: (camera.status || "unknown") as "online" | "offline" | "unknown",
    recordingEnabled: camera.recordingEnabled,
    recordingStatus: recorderCameraStatus(camera.id),
    motionDetection: camera.motionDetection,
    resolution: camera.resolution ?? undefined,
    nvrId: camera.nvrId,
    streamUrl: buildStreamUrl(camera.id),
    snapshotUrl: buildSnapshotProxyUrl(camera.id),
    sourceType: camera.sourceType || "reolink_nvr",
    rtspUrl: publicRtspUrl(camera.rtspUrl),
    subStreamUrl: publicRtspUrl(camera.subStreamUrl),
    username: camera.username || "",
    recordingMode: camera.recordingMode || (camera.recordingEnabled ? "continuous" : "off"),
    retentionDays: camera.retentionDays ?? null,
    lastError: recorderCameraError(camera.id),
    recordTelephoto: camera.recordTelephoto === true,
    telephotoHost: camera.telephotoHost || "",
    telephotoUsername: camera.telephotoUsername || "",
    hasTelephotoPassword: Boolean(camera.telephotoPassword),
    telephotoRecordingStatus: recorderTelephotoStatus(camera.id),
    telephotoError: recorderTelephotoError(camera.id),
  };
}

// ---------------------------------------------------------------------------
// Reolink NVR HTTP API helpers
// ---------------------------------------------------------------------------

/**
 * Ensure cameras for each NVR channel exist in the store and set their status.
 * Creates missing cameras and updates existing ones.
 */
function autoSyncCameras(
  config: { id: number; channelCount: number; nvrId?: number },
  result: ReolinkLoginResult,
): void {
  const existing = jsonStore.getCameras(config.id);
  if (result.rtspPort) jsonStore.updateNvrConfig(config.id, { rtspPort: result.rtspPort });
  if (result.channels) {
    for (const discovered of result.channels) {
      const ch = discovered.channel + 1;
      const cam = existing.find(c => c.channel === ch && c.sourceType !== "standalone" && !c.rtspUrl);
      const fields = { nvrOnline: discovered.online, status: discovered.online ? "online" : "offline",
        mainRtspPath: discovered.mainPath, subRtspPath: discovered.subPath };
      if (cam) jsonStore.updateCamera(cam.id, fields);
      else if (discovered.online) jsonStore.createCamera({
        nvrId: config.id, channel: ch, name: discovered.name || `Camera CH${ch}`,
        ...fields, sourceType: "reolink_nvr", recordingEnabled: true, motionDetection: true, resolution: null,
      });
    }
    for (const cam of existing) {
      if (cam.sourceType !== "standalone" && !cam.rtspUrl && !result.channels.some(ch => ch.channel + 1 === cam.channel))
        jsonStore.updateCamera(cam.id, { nvrOnline: false, status: "offline" });
    }
    return;
  }
  // Older devices without discovery still retain the configured channels.
  const count = Math.max(1, config.channelCount || 4);
  for (let ch = 1; ch <= count; ch++) {
    const cam = existing.find(c => c.channel === ch);
    if (!cam && result.online) jsonStore.createCamera({
      nvrId: config.id, channel: ch, name: `Camera CH${ch}`,
      status: "unknown", recordingEnabled: true, motionDetection: true, resolution: null,
    });
    // An API login is not proof that a camera is sending video.
  }
}

/**
 * Background polling — re-checks NVR connectivity every 30 s and updates camera statuses.
 */
setInterval(async () => {
  try {
    const config = jsonStore.getNvrConfig();
    if (!config || !config.host || !config.configured) return;
    const result = await reolinkLogin(config.host, config.port, config.username, config.password);
    autoSyncCameras(config, result);
  } catch {
    // ignore
  }
}, 30_000);

function getOrCreateNvrConfig() {
  const existing = jsonStore.getNvrConfig();
  if (existing) return existing;
  return jsonStore.createNvrConfig({
    name: "My NVR",
    host: "",
    port: 80,
    username: "admin",
    password: "",
    rtspPort: 554,
    httpPort: 80,
    channelCount: 4,
    configured: false,
    status: "unknown" as any,
  } as any);
}

function buildSnapshotProxyUrl(cameraId: number): string {
  return `./api/nvr/cameras/${cameraId}/snapshot/image`;
}

function buildStreamUrl(cameraId: number): string {
  return `./api/stream/camera/${cameraId}/index.m3u8`;
}

function cleanHost(host: string): string {
  return host.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function validateChannel(value: string, channelCount: number): number | null {
  const channel = Number.parseInt(value, 10);
  if (!Number.isInteger(channel) || channel < 1 || channel > channelCount) return null;
  return channel;
}

async function captureRtspSnapshot(sourceUrl: string): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-rtsp_transport", "tcp", "-timeout", "8000000",
      "-i", sourceUrl,
      "-frames:v", "1", "-f", "image2", "-vcodec", "mjpeg", "pipe:1",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let errorText = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 10_000);
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => {
      errorText = `${errorText}${chunk}`.replace(/rtsp:\/\/[^@\s]+@/gi, "rtsp://***@").slice(-1000);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const image = Buffer.concat(chunks);
      if (code === 0 && image.length > 0) resolve(image);
      else reject(new Error(errorText || `ffmpeg terminato con codice ${code}`));
    });
  });
}

router.get("/nvr/config", (req, res): void => {
  const config = getOrCreateNvrConfig();
  res.json(GetNvrConfigResponse.parse({
    id: config.id,
    host: config.host,
    port: config.port,
    username: config.username,
    rtspPort: config.rtspPort,
    httpPort: config.httpPort,
    channelCount: config.channelCount,
    name: config.name,
    configured: config.configured,
  }));
});

router.put("/nvr/config", (req, res): void => {
  const parsed = UpdateNvrConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const existing = getOrCreateNvrConfig();
  const updated = jsonStore.updateNvrConfig(existing.id, {
    name: parsed.data.name ?? existing.name,
    host: parsed.data.host,
    port: parsed.data.port ?? existing.port,
    username: parsed.data.username,
    password: parsed.data.password ?? existing.password,
    rtspPort: parsed.data.rtspPort ?? existing.rtspPort,
    httpPort: parsed.data.httpPort ?? existing.httpPort,
    channelCount: parsed.data.channelCount ?? existing.channelCount,
    configured: true,
  })!;
  res.json(UpdateNvrConfigResponse.parse({
    id: updated.id,
    host: updated.host,
    port: updated.port,
    username: updated.username,
    rtspPort: updated.rtspPort,
    httpPort: updated.httpPort,
    channelCount: updated.channelCount,
    name: updated.name,
    configured: updated.configured,
  }));

  // Non-blocking: attempt Reolink login and auto-create/update camera records
  const pwd = parsed.data.password ?? existing.password ?? "";
  reolinkLogin(updated.host, updated.port, updated.username, pwd)
    .then(result => autoSyncCameras(updated, result))
    .catch(() => {});
});

// ---------- Reset NVR config (clear credentials) ----------
router.delete("/nvr/config", (req, res): void => {
  const existing = jsonStore.getNvrConfig();
  if (existing) {
    // Delete all cameras first
    const cameras = jsonStore.getCameras(existing.id);
    for (const cam of cameras) {
      jsonStore.deleteCamera(cam.id);
    }
    // Reset config to defaults
    jsonStore.updateNvrConfig(existing.id, {
      name: "My NVR",
      host: "",
      port: 80,
      username: "admin",
      password: "",
      rtspPort: 554,
      httpPort: 80,
      channelCount: 4,
      configured: false,
    });
    logger.info("NVR config reset to defaults");
  }
  res.json({ ok: true });
});

router.get("/nvr/cameras", (req, res): void => {
  const config = getOrCreateNvrConfig();
  const cameras = jsonStore.getCameras(config.id);
  res.json(cameras.map((camera) => cameraResponse(camera)));
});

router.post("/nvr/cameras", (req, res): void => {
  const parsed = CreateCameraBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const source = cameraSourceFields(req.body);
  if ((source.sourceType ?? "standalone") === "standalone" && !source.rtspUrl) {
    res.status(400).json({ error: "Inserisci il flusso RTSP principale" });
    return;
  }
  const config = getOrCreateNvrConfig();
  const camera = jsonStore.createCamera({
    nvrId: config.id,
    channel: parsed.data.channel,
    name: parsed.data.name,
    status: "unknown",
    recordingEnabled: parsed.data.recordingEnabled ?? true,
    motionDetection: parsed.data.motionDetection ?? true,
    resolution: null,
    sourceType: source.sourceType ?? "standalone",
    rtspUrl: source.rtspUrl ?? "",
    subStreamUrl: source.subStreamUrl ?? "",
    username: source.username ?? "",
    password: source.password ?? "",
    recordingMode: source.recordingMode ?? "continuous",
    retentionDays: source.retentionDays ?? null,
    recordTelephoto: source.recordTelephoto ?? false,
    telephotoHost: source.telephotoHost ?? "",
    telephotoUsername: source.telephotoUsername ?? "",
    telephotoPassword: source.telephotoPassword ?? "",
  });
  res.status(201).json(cameraResponse(camera));
});

router.put("/nvr/cameras/:id", (req, res): void => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = UpdateCameraParams.safeParse({ id: parseInt(rawId, 10) });
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const parsed = UpdateCameraBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const source = cameraSourceFields(req.body);
  const config = getOrCreateNvrConfig();
  const camera = jsonStore.updateCamera(params.data.id, {
    channel: parsed.data.channel,
    name: parsed.data.name,
    recordingEnabled: parsed.data.recordingEnabled,
    motionDetection: parsed.data.motionDetection,
    sourceType: source.sourceType,
    rtspUrl: source.rtspUrl,
    subStreamUrl: source.subStreamUrl,
    username: source.username,
    password: source.password || undefined,
    recordingMode: source.recordingMode,
    retentionDays: source.retentionDays,
    recordTelephoto: source.recordTelephoto,
    telephotoHost: source.telephotoHost,
    telephotoUsername: source.telephotoUsername,
    // Vuoto = mantieni la password salvata (non viene mai restituita al browser).
    telephotoPassword: source.telephotoPassword || undefined,
  });
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }
  res.json(cameraResponse(camera));
});

router.delete("/nvr/cameras/:id", (req, res): void => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = DeleteCameraParams.safeParse({ id: parseInt(rawId, 10) });
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const deleted = jsonStore.deleteCamera(params.data.id);
  if (!deleted) { res.status(404).json({ error: "Camera not found" }); return; }
  res.sendStatus(204);
});

function ptzTarget(rawId: unknown): PtzTarget {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id < 1) throw new PtzError("Telecamera non valida.", 400);
  const camera = jsonStore.getCameraById(id);
  const config = jsonStore.getNvrConfig();
  if (!camera || !config) throw new PtzError("Telecamera non trovata.", 404);
  if (camera.sourceType === "standalone" || camera.rtspUrl) throw new PtzError("Questi comandi richiedono una telecamera collegata al NVR Reolink configurato.", 422);
  if (camera.nvrOnline === false) throw new PtzError("Telecamera non collegata al NVR.", 422);
  return { host: config.host, port: config.port, username: config.username, password: config.password, channel: camera.channel - 1 };
}
router.get("/nvr/cameras/:id/ptz", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await reolinkPtz.capabilities(ptzTarget(req.params.id))); }
  catch (error) { res.status(error instanceof PtzError ? error.status : 500).json({ error: error instanceof PtzError ? error.message : "Controllo telecamera non disponibile." }); }
});
router.post("/nvr/cameras/:id/ptz", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (typeof req.body?.action !== "string") throw new PtzError("Comando mancante.", 400);
    const result = await reolinkPtz.command(ptzTarget(req.params.id), req.body.action, req.body.speed ?? 16, req.body.durationMs ?? 1000);
    res.json({ ok: true, ...result });
  } catch (error) { res.status(error instanceof PtzError ? error.status : 500).json({ error: error instanceof PtzError ? error.message : "Comando non riuscito." }); }
});

router.get("/nvr/cameras/:id/snapshot", (req, res): void => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = GetCameraSnapshotParams.safeParse({ id: parseInt(rawId, 10) });
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const camera = jsonStore.getCameraById(params.data.id);
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }
  res.json(GetCameraSnapshotResponse.parse({
    cameraId: camera.id,
    url: buildSnapshotProxyUrl(camera.id),
    timestamp: new Date().toISOString(),
  }));
});

// Proxy dello snapshot: le credenziali del NVR restano nel backend e non
// vengono mai inviate al browser.
router.get("/nvr/cameras/:id/snapshot/image", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const cameraId = Number.parseInt(rawId, 10);
  const camera = jsonStore.getCameraById(cameraId);
  const config = getOrCreateNvrConfig();
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }

  if (camera.sourceType === "standalone" || camera.rtspUrl) {
    const sourceUrl = cameraRtspUrl(camera, config, "sub");
    if (!sourceUrl) { res.status(503).json({ error: "Flusso RTSP non configurato" }); return; }
    try {
      const image = await captureRtspSnapshot(sourceUrl);
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "no-store");
      res.send(image);
    } catch (error: any) {
      logger.warn({ cameraId, error: error?.message }, "Snapshot RTSP non disponibile");
      res.status(502).json({ error: "Snapshot RTSP non disponibile" });
    }
    return;
  }

  if (!config.host || !config.username) {
    res.status(503).json({ error: "NVR non configurato" });
    return;
  }

  const scheme = config.httpPort === 443 ? "https" : "http";
  const params = new URLSearchParams({
    cmd: "Snap",
    channel: String(Math.max(0, camera.channel - 1)),
    rs: String(Date.now()),
    user: config.username,
    password: config.password,
  });
  const url = `${scheme}://${cleanHost(config.host)}:${config.httpPort}/cgi-bin/api.cgi?${params}`;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      res.status(502).json({ error: `Snapshot NVR: HTTP ${response.status}` });
      return;
    }
    const contentType = response.headers.get("content-type") || "image/jpeg";
    const image = Buffer.from(await response.arrayBuffer());
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "no-store");
    res.send(image);
  } catch (error: any) {
    logger.warn({ cameraId, error: error?.message }, "Snapshot Reolink non disponibile");
    res.status(502).json({ error: "Snapshot Reolink non disponibile" });
  }
});

// Il sub-stream viene normalizzato in H.264/HLS per i lettori mobili.
router.get(["/stream/camera/:channel/:filename", "/stream/telephoto/:channel/:filename"], async (req, res): Promise<void> => {
  const config = getOrCreateNvrConfig();
  const rawChannel = Array.isArray(req.params.channel) ? req.params.channel[0] : req.params.channel;
  const rawFilename = Array.isArray(req.params.filename) ? req.params.filename[0] : req.params.filename;
  const cameraId = Number.parseInt(rawChannel, 10);
  const camera = jsonStore.getCameraById(cameraId);
  const filename = rawFilename || "";

  if (!camera || !/^(index\.m3u8|segment-\d{6}\.ts)$/.test(filename)) {
    res.status(400).json({ error: "Canale o file HLS non valido" });
    return;
  }
  if (camera.nvrOnline === false && camera.sourceType !== "standalone" && !camera.rtspUrl) {
    res.status(503).json({ error: "Nessuna telecamera collegata a questo canale NVR. Premi Sincronizza nelle impostazioni dopo averla collegata." });
    return;
  }
  const telephoto = req.path.startsWith("/stream/telephoto/");
  const sources = cameraRtspUrls(camera, config, telephoto ? "autotrack" : "sub");
  if (sources.length === 0) {
    res.status(503).json({ error: "Configura il flusso RTSP della telecamera" });
    return;
  }

  const stream = pollReolinkLive(sources, telephoto ? -camera.id : camera.id, filename);
  res.setHeader("Cache-Control", "no-store");
  if (stream.status === "starting") {
    res.setHeader("Retry-After", "1");
    res.status(202).json({ status: "starting", message: `Avvio video: tentativo ${stream.attempt}/${stream.attempts}…` });
    return;
  }
  if (stream.status === "ready" && stream.filePath) {
    res.setHeader("Content-Type", filename.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t");
    res.sendFile(stream.filePath);
    return;
  }
  if (stream.status === "missing") {
    res.status(404).json({ error: "Segmento video non più disponibile" });
    return;
  }
  res.status(503).json({
    error: "Non è stato possibile avviare il video RTSP. Apri i dettagli o consulta il registro dell’add-on.",
    detail: stream.detail,
  });
});

router.get("/nvr/status", (req, res): void => {
  const config = getOrCreateNvrConfig();
  const cameras = jsonStore.getCameras(config.id);
  const online = cameras.filter((c) => c.status === "online").length;
  const storage = getStorageStatus();
  res.json(GetNvrStatusResponse.parse({
    connected: cameras.length > 0 && online > 0,
    diskUsage: storage.recordingsBytes / (1024 ** 3),
    diskTotal: storage.totalBytes / (1024 ** 3),
    uptime: `${Math.floor(process.uptime() / 86400)}d ${Math.floor(process.uptime() % 86400 / 3600)}h`,
    camerasOnline: online,
    camerasTotal: cameras.length,
    recordingActive: storage.recordingProcesses > 0,
  }));
});

router.get("/nvr/storage", (_req, res): void => {
  try {
    res.json({ ...getStorageStatus(), locations: listStorageLocations() });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Archivio non disponibile" });
  }
});

router.put("/nvr/storage", (req, res): void => {
  const body = req.body as Record<string, unknown>;
  if (!body || typeof body.path !== "string" || !body.path.trim()) {
    res.status(400).json({ error: "Percorso archivio mancante" });
    return;
  }
  try {
    res.json(updateStorageConfig({
      path: body.path,
      retentionMode: body.retentionMode === "days" ? "days" : "auto",
      retentionDays: Number(body.retentionDays),
      reservePercent: Number(body.reservePercent),
      reserveGb: Number(body.reserveGb),
    }));
  } catch (error: any) {
    res.status(400).json({ error: error?.message || "Configurazione archivio non valida" });
  }
});

// Manual camera sync / connection test endpoint
router.post("/nvr/sync", async (req, res): Promise<void> => {
  const config = getOrCreateNvrConfig();
  if (!config.configured || !config.host) {
    res.status(400).json({
      error: "NVR non ancora configurato: inserisci IP e credenziali, poi premi Salva e collega.",
    });
    return;
  }
  const result = await reolinkLogin(
    config.host,
    config.port,
    config.username,
    config.password,
  );
  const { online, reason } = result;
  autoSyncCameras(config, result);
  logger.info({ host: config.host, port: config.port, online, reason }, "nvr/sync eseguito");
  res.json({ success: true, online, reason, camerasCount: result.channels?.filter(channel => channel.online).length ?? config.channelCount });
});

// "<file>.mp4@<secondi>" = riproduci a partire da quell'istante del file.
function parseRecordingParam(raw: string): { name: string; start: number } {
  const match = raw.match(/^(.+\.mp4)(?:@(\d{1,5}))?$/);
  return match ? { name: match[1], start: Number(match[2] || 0) } : { name: raw, start: 0 };
}

router.get("/recordings/stream/:cameraId/:recording/:filename", (req, res): void => {
  const cameraId = Number(req.params.cameraId);
  const { name: recording, start } = parseRecordingParam(String(req.params.recording));
  const filename = String(req.params.filename);
  if (!Number.isInteger(cameraId) || cameraId < 1 || !/^(index\.m3u8|segment-\d{6}\.ts)$/.test(filename)) {
    res.status(400).json({ error: "Filmato non valido" }); return;
  }
  const input = recordingFilePath(cameraId, recording);
  if (!input) { res.status(404).json({ error: "Registrazione non trovata o ancora in scrittura" }); return; }
  const result = pollRecordingPlayback(input, filename, start);
  res.setHeader("Cache-Control", "no-store");
  if (result.status === "ready" && result.filePath) {
    res.type(filename.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t");
    res.sendFile(result.filePath); return;
  }
  if (result.status === "starting") {
    res.setHeader("Retry-After", "1");
    res.status(202).json({ message: "Preparazione filmato compatibile…" }); return;
  }
  if (result.status === "busy") {
    // Both slots are in use by viewers that are still watching: let the
    // player wait (202) instead of failing; a slot frees within seconds once
    // the other viewer closes.
    res.setHeader("Retry-After", "2");
    res.status(202).json({ message: "Un altro filmato è in riproduzione: attendo che si liberi…" }); return;
  }
  res.status(result.status === "missing" ? 404 : 503).json({
    error: "Impossibile riprodurre il filmato. Puoi scaricare l’originale.",
  });
});

router.delete("/recordings/stream/:cameraId/:recording", (req, res): void => {
  const cameraId = Number(req.params.cameraId);
  const { name, start } = parseRecordingParam(String(req.params.recording));
  const input = Number.isInteger(cameraId) && cameraId > 0 ? recordingFilePath(cameraId, name) : null;
  if (input) releaseRecordingPlayback(input, start);
  res.status(204).end();
});

router.get("/recordings/play/:cameraId", (req, res): void => {
  const rawId = Array.isArray(req.params.cameraId) ? req.params.cameraId[0] : req.params.cameraId;
  const rawFile = typeof req.query.file === "string" ? req.query.file : "";
  const filePath = recordingFilePath(Number.parseInt(rawId, 10), rawFile);
  if (!filePath) { res.status(404).json({ error: "Registrazione non trovata" }); return; }
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(filePath);
});

router.get("/recordings", async (req, res): Promise<void> => {
  const queryParsed = GetRecordingsQueryParams.safeParse(req.query);
  if (!queryParsed.success) { res.status(400).json({ error: queryParsed.error.message }); return; }
  const { cameraId, date } = queryParsed.data;
  res.json(GetRecordingsResponse.parse(await listRecordedFiles(cameraId, date)));
});

export default router;

