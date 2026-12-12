import type { Camera, NvrConfig } from "../store/json-store";

function cleanHost(host: string): string {
  return host.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function addCredentials(rawUrl: string, username?: string, password?: string): string {
  if (!username || !rawUrl) return rawUrl;
  try {
    const url = new URL(rawUrl);
    if (!url.username) url.username = username;
    if (!url.password && password) url.password = password;
    return url.toString();
  } catch {
    return rawUrl;
  }
}

export function cameraRtspUrl(
  camera: Camera,
  config: NvrConfig,
  quality: "main" | "sub" | "autotrack" = "main",
): string {
  if (camera.sourceType === "standalone" || camera.rtspUrl) {
    const selected = quality === "sub" && camera.subStreamUrl
      ? camera.subStreamUrl
      : camera.rtspUrl;
    return addCredentials(selected || "", camera.username, camera.password);
  }

  return cameraRtspUrls(camera, config, quality)[0] || "";
}

export function cameraRtspUrls(
  camera: Camera,
  config: NvrConfig,
  quality: "main" | "sub" | "autotrack" = "main",
): string[] {
  if (camera.sourceType === "standalone" || camera.rtspUrl) {
    const selected = quality === "sub" && camera.subStreamUrl
      ? camera.subStreamUrl
      : camera.rtspUrl;
    const url = addCredentials(selected || "", camera.username, camera.password);
    return url ? [url] : [];
  }

  if (!config.host || !config.username || !config.password) return [];
  const username = encodeURIComponent(config.username);
  const password = encodeURIComponent(config.password);
  const channel = String(camera.channel).padStart(2, "0");
  const prefix = `rtsp://${username}:${password}@${cleanHost(config.host)}:${config.rtspPort}`;

  // Lente zoom letta direttamente dalla telecamera (TrackMix e simili): molti
  // NVR Reolink non la espongono in RTSP o restituiscono un altro canale.
  if (quality === "autotrack" && camera.telephotoHost?.trim()) {
    const user = encodeURIComponent(camera.telephotoUsername || config.username);
    const pass = encodeURIComponent(camera.telephotoPassword || config.password);
    const host = cleanHost(camera.telephotoHost).replace(/:\d+$/, "");
    const direct = `rtsp://${user}:${pass}@${host}:554`;
    return [
      `${direct}/Preview_01_autotrack`,
      `${direct}/h264Preview_01_autotrack`,
      `${direct}/h265Preview_01_autotrack`,
      `${direct}/Preview_02_main`,
      `${direct}/h264Preview_02_main`,
    ];
  }

  // Manteniamo entrambi i percorsi Reolink, per flussi principali e secondari.
  if (quality === "autotrack") return [
    `${prefix}/Preview_${channel}_autotrack`,
    `${prefix}/h265Preview_${channel}_autotrack`,
    `${prefix}/h264Preview_${channel}_autotrack`,
  ];
  const advertised = quality === "main" ? camera.mainRtspPath : camera.subRtspPath;
  return [...new Set([
    ...(advertised?.startsWith("/") ? [`${prefix}${advertised}`] : []),
    `${prefix}/h264Preview_${channel}_${quality}`,
    `${prefix}/Preview_${channel}_${quality}`,
  ])];
}

export function publicRtspUrl(rawUrl?: string): string {
  if (!rawUrl) return "";
  try {
    const url = new URL(rawUrl);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return rawUrl.replace(/rtsp:\/\/[^@\s]+@/gi, "rtsp://");
  }
}

