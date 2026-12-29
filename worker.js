const MANIFEST = {
  id: "org.lastfency.rechord.hires",
  name: "ReChord Hi-Res FLAC",
  version: "1.0.0",
  description: "Your private FLAC library and openly licensed public recordings.",
  resources: ["search", "stream"],
  allowDownloads: 0,
  settings: [
    { key: "quality", type: "select", label: "Preferred quality", default: "LOSSLESS",
      options: [
        { label: "Lossless FLAC", value: "LOSSLESS" },
        { label: "Hi-Res when verified", value: "HI_RES_LOSSLESS" }
      ] },
    { key: "includeArchive", type: "toggle", label: "Search openly licensed Internet Archive audio", default: "true" },
    { key: "includePersonal", type: "toggle", label: "Search my private FLAC library", default: "true" },
    { key: "includeJamendo", type: "toggle",
  label: "Search Jamendo music", default: "true" },
{ key: "includeMetadata", type: "toggle",
  label: "Search Apple and worldwide music catalogues", default: "true" }
  ]
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*", "cache-control": "no-store" }
});

function enc(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function dec(s) {
  const x = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(x + "=".repeat((4 - x.length % 4) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
function licenseAllowed(value) {
  const s = String(value || "").toLowerCase();
  return s.includes("creativecommons.org/licenses/") ||
         s.includes("creativecommons.org/publicdomain/");
}
function quality(rate, bits) {
  return Number(bits) > 16 || Number(rate) > 48000 ? "HI_RES_LOSSLESS" : "LOSSLESS";
}

async function personalSearch(env, q, limit) {
  if (!env.MUSIC) return [];
  const obj = await env.MUSIC.get("catalog.json");
  if (!obj) return [];
  let catalog;
  try { catalog = await obj.json(); } catch { return []; }
  const needle = q.toLowerCase();
  return (catalog.tracks || []).filter(t =>
    [t.title, t.artist, t.album].join(" ").toLowerCase().includes(needle)
  ).slice(0, limit).map(t => ({
    id: "r2:" + enc(String(t.key)),
    title: String(t.title || "Untitled"),
    artist: String(t.artist || "Unknown Artist"),
    album: String(t.album || ""),
    duration: Number(t.duration || 0),
    artworkURL: t.artworkURL || undefined,
    format: "flac",
    audioQuality: quality(t.sampleRate, t.bitDepth),
    source: "Personal FLAC library",
    sampleRate: Number(t.sampleRate || 0) || undefined,
    bitDepth: Number(t.bitDepth || 0) || undefined
  }));
}

async function archiveSearch(q, limit) {
  if (!q.trim()) return [];
  const query = `mediatype:audio AND format:FLAC AND (title:("${q}") OR creator:("${q}"))`;
  const api = new URL("https://archive.org/advancedsearch.php");
  api.searchParams.set("q", query);
  for (const field of ["identifier", "title", "creator"]) api.searchParams.append("fl[]", field);
  api.searchParams.set("rows", String(Math.min(limit * 3, 24)));
  api.searchParams.set("output", "json");
  const response = await fetch(api);
  if (!response.ok) return [];
  const docs = (await response.json())?.response?.docs || [];
  const results = [];
  for (const doc of docs) {
    if (results.length >= limit) break;
if (!doc.identifier) continue;
    try {
      const mr = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`);
      if (!mr.ok) continue;
      const meta = await mr.json();
      const license = meta?.metadata?.licenseurl || meta?.metadata?.rights || "";
      if (!licenseAllowed(license)) continue;
const files = (meta.files || []).filter(f =>
  String(f.name || "").toLowerCase().endsWith(".flac") &&
  String(f.format || "").toLowerCase().includes("flac") &&
  !f.private &&
  f.source !== "metadata"
).sort((a, b) => Number(b.size || 0) - Number(a.size || 0));

if (!files.length) continue;

// Use the exact filename returned by Archive.org metadata.
const file = files.find(f =>
  f.name === "20120420_Chopin_Nocturne_op9-2_amplified.flac"
) || files[0];
      results.push({
        id: "ia:" + enc(doc.identifier + "|" + file.name),
        title: String(doc.title || doc.identifier),
        artist: Array.isArray(doc.creator) ? doc.creator.join(", ") : String(doc.creator || "Unknown Artist"),
        album: String(doc.identifier),
        duration: Number(file.length || 0),
        artworkURL: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
        format: "flac", audioQuality: "UNVERIFIED",
        source: "Internet Archive (declared open license)", licenseURL: String(license)
      });
    } catch {}
  }
  return results;
}
async function jamendoSearch(env, q, limit) {
  if (!env.JAMENDO_CLIENT_ID || !q.trim()) return [];

  try {
    const api = new URL("https://api.jamendo.com/v3.0/tracks/");
    api.searchParams.set("client_id", env.JAMENDO_CLIENT_ID);
    api.searchParams.set("format", "json");
    api.searchParams.set("search", q);
    api.searchParams.set("limit", String(Math.min(limit, 20)));
    api.searchParams.set("audioformat", "flac");
    api.searchParams.set("include", "licenses");

    const response = await fetch(api);
    if (!response.ok) return [];

    const data = await response.json();
    if (data?.headers?.status !== "success") return [];

    return (data.results || []).map(t => ({
      id: "jm:" + String(t.id),
      title: String(t.name || "Untitled"),
      artist: String(t.artist_name || "Unknown Artist"),
      album: String(t.album_name || ""),
      duration: Number(t.duration || 0),
      artworkURL: t.album_image || t.image || undefined,
      format: "unknown",
      audioQuality: "UNKNOWN",
      source: "Jamendo",
      licenseURL: t.license_ccurl || "",
      playable: Boolean(t.audio)
    }));
  } catch {
    return [];
  }
}

async function appleSearch(q, limit) {
  if (!q.trim()) return [];

  const api = new URL("https://itunes.apple.com/search");
  api.searchParams.set("term", q);
  api.searchParams.set("country", "ph");
  api.searchParams.set("entity", "song");
  api.searchParams.set("limit", String(Math.min(limit, 30)));

  const response = await fetch(api, {
    headers: { "Accept": "application/json" }
  });

  if (!response.ok) {
    throw new Error(`Apple API HTTP ${response.status}`);
  }

  const data = await response.json();

  return (data.results || []).map(t => ({
    id: "apple:" + String(t.trackId),
    title: String(t.trackName || "Unknown Track"),
    artist: String(t.artistName || "Unknown Artist"),
    album: String(t.collectionName || ""),
    duration: Number(t.trackTimeMillis || 0) / 1000,
    artworkURL: t.artworkUrl100 || undefined,
    format: "metadata",
    audioQuality: "METADATA",
    source: "Apple Music Catalogue",
    trackURL: t.trackViewUrl || "",
    playable: false
  }));
}

async function musicBrainzSearch(q, limit) {
  if (!q.trim()) return [];

  const api = new URL("https://musicbrainz.org/ws/2/recording/");
  api.searchParams.set("query", q);
  api.searchParams.set("fmt", "json");
  api.searchParams.set("limit", String(Math.min(limit, 20)));

  const response = await fetch(api, {
    headers: {
      "User-Agent": "ReChordHiResFLAC/1.1 (https://github.com/bliphat)",
      "Accept": "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(`MusicBrainz HTTP ${response.status}`);
  }

  const data = await response.json();

  return (data.recordings || []).map(t => ({
    id: "mb:" + String(t.id),
    title: String(t.title || "Unknown Recording"),
    artist: (t["artist-credit"] || [])
      .map(a => a.name || a.artist?.name || "")
      .filter(Boolean)
      .join(""),
    album: t.releases?.[0]?.title || "",
    duration: Number(t.length || 0) / 1000,
    format: "metadata",
    audioQuality: "METADATA",
    source: "MusicBrainz",
    playable: false
  }));
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: {
      "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS"
    }});
    if (url.pathname === "/" || url.pathname === "/health")
      return json({ status: "ok", service: MANIFEST.name, personalLibrary: Boolean(env.MUSIC) });
    if (url.pathname === "/manifest.json") return json(MANIFEST);

    if (url.pathname === "/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return json({ tracks: [], total: 0 });
      const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit") || 20), 30));

const tasks = [];
if (url.searchParams.get("includePersonal") !== "false") {
  tasks.push({
    source: "Personal",
    promise: personalSearch(env, q, limit)
  });
}

// Apple and MusicBrainz temporarily paused.
// Keep metadata settings for future reactivation.

if (url.searchParams.get("includeArchive") !== "false") {
  tasks.push({ source: "Archive", promise: archiveSearch(q, limit) });
}

if (url.searchParams.get("includeJamendo") !== "false") {
  tasks.push({ source: "Jamendo", promise: jamendoSearch(env, q, limit) });
}


const results = await Promise.allSettled(
  tasks.map(task => task.promise)
);

let tracks = [];
const errors = [];

results.forEach((result, index) => {
  if (result.status === "fulfilled") {
    tracks.push(...result.value);
  } else {
    errors.push({
      source: tasks[index].source,
      error: String(result.reason)
    });
  }
});

const recordingMap = new Map();

for (const track of tracks) {
  const cleanTitle = String(track.title || "")
    .toLowerCase()
    .replace(/\s*\(\d+:\d+\)\s*$/, "")
    .replace(/[^a-z0-9]/g, "");

  const artist = String(track.artist || "")
    .toLowerCase()
    .trim();

  const key = `${artist}|${cleanTitle}`;

  const existing = recordingMap.get(key);

  if (!existing || (track.duration || 0) > (existing.duration || 0)) {
    recordingMap.set(key, track);
  }
}

const unique = [...recordingMap.values()];

// Exclude very short excerpts.
const fullLength = unique.filter(t =>
  !t.duration || t.duration >= 120
);

function relevance(track) {
  const normalize = value => String(value || "")
    .toLowerCase()
    .replace(/\(\d+:\d+\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const query = normalize(q);
  const title = normalize(track.title);
  const artist = normalize(track.artist);
  const album = normalize(track.album);

  if (!query) return 0;

  const words = query.split(" ").filter(Boolean);
  const allInTitle = words.every(w => title.includes(w));
  const allInArtist = words.every(w => artist.includes(w));
  const allInAlbum = words.every(w => album.includes(w));

  const combined = `${title} ${artist} ${album}`;

  if (words.some(w => !combined.includes(w))) {
    return -1;
  }

  // Exact matches receive the highest scores.
  if (title === query) return 120;
  if (artist === query) return 115;

  // Complete phrase matches.
  if (title.includes(query)) return 105;
  if (artist.includes(query)) return 95;

  // All search terms appear in the song title.
  if (allInTitle) return 90;

  // All search terms appear in the artist.
  if (allInArtist) return 80;

  // Song title and artist together contain all search terms.
  if (words.every(w =>
    title.includes(w) || artist.includes(w)
  )) return 70;

  // Album-only matches are less relevant.
  if (allInAlbum) return 35;

  return 10;
}

const relevant = fullLength.filter(t => relevance(t) >= 0);

relevant.sort((a, b) => {
  const aPlayable = a.playable !== false && a.format !== "metadata";
  const bPlayable = b.playable !== false && b.format !== "metadata";

  if (aPlayable !== bPlayable) return aPlayable ? -1 : 1;
  return relevance(b) - relevance(a);
});

const playableTracks = unique.filter(t =>
  t.playable !== false && t.format !== "metadata"
);

const metadataTracks = unique.filter(t =>
  t.playable === false || t.format === "metadata"
);

return json({
  tracks: relevant.slice(0, limit),
  total: relevant.length,
  errors
});
    }

    if (url.pathname.startsWith("/stream/")) {
      const id = decodeURIComponent(url.pathname.slice(8));
      try {
if (id.startsWith("jm:")) {
  if (!env.JAMENDO_CLIENT_ID)
    return json({ error: "Jamendo is not configured" }, 503);

  const trackId = id.slice(3);

  const api = new URL("https://api.jamendo.com/v3.0/tracks/");
  api.searchParams.set("client_id", env.JAMENDO_CLIENT_ID);
  api.searchParams.set("format", "json");
  api.searchParams.set("id", trackId);
  api.searchParams.set("audioformat", "flac");

  const response = await fetch(api);
  if (!response.ok)
    return json({ error: "Jamendo stream lookup failed" }, 502);

  const data = await response.json();
  const track = data.results?.[0];

  if (!track?.audio)
    return json({ error: "No playable audio available" }, 404);

  return json({
    url: track.audio,
    format: "unknown",
    codec: "unknown",
    mimeType: "audio/mpeg",
    manifest: "none",
    encrypted: false,
    quality: "UNKNOWN"
  });
}

if (id.startsWith("ia:")) {
  const [identifier, filename] = dec(id.slice(3)).split("|");

  if (!identifier || !filename || !filename.toLowerCase().endsWith(".flac"))
    return json({ error: "Invalid track ID" }, 400);

  const path = filename.split("/").map(encodeURIComponent).join("/");
  const downloadUrl =
    `https://archive.org/download/${encodeURIComponent(identifier)}/${path}`;

let verifiedFlac = false;
let archiveStatus = 0;
let archiveContentType = "";
let archiveContentRange = "";

  try {
    const check = await fetch(downloadUrl, {
      headers: { Range: "bytes=0-3" },
      redirect: "follow"
    });
archiveStatus = check.status;
archiveContentType = check.headers.get("content-type") || "";
archiveContentRange = check.headers.get("content-range") || "";
if (check.ok && check.body) {
  const reader = check.body.getReader();
  const firstBytes = [];

  try {
    while (firstBytes.length < 4) {
      const { value, done } = await reader.read();
      if (done) break;

      for (const byte of value) {
        firstBytes.push(byte);
        if (firstBytes.length === 4) break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  verifiedFlac =
    firstBytes.length === 4 &&
    firstBytes[0] === 0x66 &&
    firstBytes[1] === 0x4C &&
    firstBytes[2] === 0x61 &&
    firstBytes[3] === 0x43;
}
  } catch {}

  return json({
    url: downloadUrl,
    format: verifiedFlac ? "flac" : "unknown",
    codec: verifiedFlac ? "FLAC" : "unknown",
    mimeType: verifiedFlac ? "audio/flac" : "application/octet-stream",
    manifest: "none",
    encrypted: false,
quality: "UNVERIFIED",
verified: verifiedFlac,
diagnostics: {
  status: archiveStatus,
  contentType: archiveContentType,
  contentRange: archiveContentRange
}
  });
        }
        if (id.startsWith("r2:") && env.MUSIC) {
          const key = dec(id.slice(3));
          if (!key.toLowerCase().endsWith(".flac") || key.includes("..") || key.startsWith("/"))
            return json({ error: "Invalid library key" }, 400);
          if (!await env.MUSIC.head(key)) return json({ error: "Track not found" }, 404);
          return json({
  url: `${url.origin}/library/${encodeURIComponent(id.slice(3))}`,
  format: "flac",
  codec: "FLAC",
  mimeType: "audio/flac",
  manifest: "none",
  encrypted: false,
  quality: "UNVERIFIED"
});
        }
      } catch {}
      return json({ error: "Track not found" }, 404);
    }

    if (url.pathname.startsWith("/library/")) {
      if (!env.MUSIC) return json({ error: "Private library not configured" }, 503);
      try {
        const key = dec(decodeURIComponent(url.pathname.slice(9)));
        if (!key.toLowerCase().endsWith(".flac") || key.includes("..") || key.startsWith("/"))
          return json({ error: "Invalid library key" }, 400);
        const obj = await env.MUSIC.get(key);
        if (!obj) return json({ error: "File not found" }, 404);
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        headers.set("content-type", "audio/flac");
        headers.set("cache-control", "private, max-age=60");
        return new Response(obj.body, { headers });
      } catch { return json({ error: "Invalid file key" }, 400); }
    }
    return json({ error: "Not found" }, 404);
  }
};
