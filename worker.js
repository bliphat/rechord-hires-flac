
const MANIFEST = {
  id: "org.lastfency.rechord.hires",
  name: "ReChord Hi-Res FLAC",
  version: "2.0.0",
  description: "Worldwide music discovery, private FLAC library and openly licensed recordings.",
  resources: ["search", "stream"],
  allowDownloads: 0,
  settings: [
    {
      key: "quality",
      type: "select",
      label: "Preferred quality",
      default: "LOSSLESS",
      options: [
        { label: "Lossless FLAC", value: "LOSSLESS" },
        { label: "Hi-Res when verified", value: "HI_RES_LOSSLESS" }
      ]
    },
    {
      key: "includeArchive",
      type: "toggle",
      label: "Search Internet Archive",
      default: "true"
    },
    {
      key: "includePersonal",
      type: "toggle",
      label: "Search my private FLAC library",
      default: "true"
    },
    {
      key: "includeJamendo",
      type: "toggle",
      label: "Search Jamendo music",
      default: "true"
    },
    {
      key: "includeMetadata",
      type: "toggle",
      label: "Search Apple and worldwide music catalogues",
      default: "true"
    }
  ]
};

const APPLE_STOREFRONTS = [
  "ph", "us", "gb", "jp", "kr",
  "au", "ca", "in", "br", "de"
];

const json = (data, status = 200) => new Response(
  JSON.stringify(data),
  {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store"
    }
  }
);

function enc(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";

  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }

  return btoa(bin)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function dec(s) {
  const x = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(x + "=".repeat((4 - x.length % 4) % 4));

  return new TextDecoder().decode(
    Uint8Array.from(bin, c => c.charCodeAt(0))
  );
}

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/\(\d+:\d+\)/g, " ")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function licenseAllowed(value) {
  const s = String(value || "").toLowerCase();

  return (
    s.includes("creativecommons.org/licenses/") ||
    s.includes("creativecommons.org/publicdomain/") ||
    s.includes("public domain")
  );
}

function quality(rate, bits) {
  const sampleRate = Number(rate || 0);
  const bitDepth = Number(bits || 0);

  if (!sampleRate || !bitDepth) {
    return "UNVERIFIED";
  }

  if (bitDepth > 16 || sampleRate > 48000) {
    return "HI_RES_LOSSLESS";
  }

  return "LOSSLESS";
}

function artistName(track) {
  const credits = track["artist-credit"] || [];

  return credits.map(item => {
    if (typeof item === "string") return item;

    return item.name || item.artist?.name || "";
  }).filter(Boolean).join("");
}

// --------------------------------------------------
// PRIVATE R2 FLAC LIBRARY
// --------------------------------------------------

async function personalSearch(env, q, limit) {
  if (!env.MUSIC) return [];

  const obj = await env.MUSIC.get("catalog.json");
  if (!obj) return [];

  let catalog;

  try {
    catalog = await obj.json();
  } catch {
    return [];
  }

  const needle = normalize(q);

  return (catalog.tracks || [])
    .filter(t =>
      normalize([t.title, t.artist, t.album].join(" "))
        .includes(needle)
    )
    .slice(0, limit)
    .map(t => ({
      id: "r2:" + enc(String(t.key)),
      title: String(t.title || "Untitled"),
      artist: String(t.artist || "Unknown Artist"),
      album: String(t.album || ""),
      duration: Number(t.duration || 0),
      artworkURL: t.artworkURL || undefined,
      format: "flac",
      audioQuality: quality(t.sampleRate, t.bitDepth),
      source: "Personal FLAC library",
      playable: true,
      sampleRate: Number(t.sampleRate || 0) || undefined,
      bitDepth: Number(t.bitDepth || 0) || undefined
    }));
}

// --------------------------------------------------
// INTERNET ARCHIVE
// --------------------------------------------------

async function archiveSearch(q, limit) {
  if (!q.trim()) return [];

  const escaped = q.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

  const query =
    `mediatype:audio AND format:FLAC AND ` +
    `(title:("${escaped}") OR creator:("${escaped}"))`;

  const api = new URL("https://archive.org/advancedsearch.php");

  api.searchParams.set("q", query);

  for (const field of ["identifier", "title", "creator"]) {
    api.searchParams.append("fl[]", field);
  }

  api.searchParams.set("rows", String(Math.min(limit * 3, 30)));
  api.searchParams.set("output", "json");

  const response = await fetch(api);

  if (!response.ok) {
    throw new Error(`Internet Archive HTTP ${response.status}`);
  }

  const docs = (await response.json())?.response?.docs || [];
  const results = [];

  for (const doc of docs) {
    if (results.length >= limit) break;
    if (!doc.identifier) continue;

    try {
      const mr = await fetch(
        `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`
      );

      if (!mr.ok) continue;

      const meta = await mr.json();

      const license =
        meta?.metadata?.licenseurl ||
        meta?.metadata?.rights ||
        "";

      if (!licenseAllowed(license)) continue;

      const files = (meta.files || [])
        .filter(f =>
          String(f.name || "").toLowerCase().endsWith(".flac") &&
          String(f.format || "").toLowerCase().includes("flac") &&
          !f.private &&
          f.source !== "metadata"
        )
        .sort((a, b) =>
          Number(b.size || 0) - Number(a.size || 0)
        );

      if (!files.length) continue;

      const file = files[0];

      results.push({
        id: "ia:" + enc(doc.identifier + "|" + file.name),
        title: String(doc.title || doc.identifier),
        artist: Array.isArray(doc.creator)
          ? doc.creator.join(", ")
          : String(doc.creator || "Unknown Artist"),
        album: String(doc.identifier),
        duration: Number(file.length || 0),
        artworkURL:
          `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
        format: "flac",
        audioQuality: "UNVERIFIED",
        source: "Internet Archive",
        licenseURL: String(license),
        playable: true
      });

    } catch {}
  }

  return results;
}

// --------------------------------------------------
// JAMENDO
// --------------------------------------------------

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

    if (!response.ok) {
      throw new Error(`Jamendo HTTP ${response.status}`);
    }

    const data = await response.json();

    if (data?.headers?.status !== "success") {
      return [];
    }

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

  } catch (error) {
    throw error;
  }
}

// --------------------------------------------------
// APPLE MUSIC / ITUNES CATALOGUE
// Searches multiple country storefronts.
// Metadata only: this does not provide playable audio.
// --------------------------------------------------

async function appleSearch(q, limit) {
  if (!q.trim()) return [];

  const searches = APPLE_STOREFRONTS.map(async country => {
    const api = new URL("https://itunes.apple.com/search");

    api.searchParams.set("term", q);
    api.searchParams.set("country", country);
    api.searchParams.set("entity", "song");
    api.searchParams.set("limit", String(Math.min(limit, 30)));

    const response = await fetch(api, {
      headers: { "Accept": "application/json" }
    });

    if (!response.ok) {
      throw new Error(`Apple ${country} HTTP ${response.status}`);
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
      source: `Apple Music Catalogue (${country.toUpperCase()})`,
      trackURL: t.trackViewUrl || "",
      playable: false
    }));
  });

  const results = await Promise.allSettled(searches);

  let tracks = [];
  const errors = [];

  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      tracks.push(...result.value);
    } else {
      errors.push({
        source: `Apple ${APPLE_STOREFRONTS[index]}`,
        error: String(result.reason)
      });
    }
  });

  return { tracks, errors };
}

// --------------------------------------------------
// MUSICBRAINZ WORLDWIDE RECORDING CATALOGUE
// Metadata only: this does not provide playable audio.
// --------------------------------------------------

async function musicBrainzSearch(q, limit) {
  if (!q.trim()) return [];

  const api = new URL("https://musicbrainz.org/ws/2/recording/");

  api.searchParams.set("query", q);
  api.searchParams.set("fmt", "json");
  api.searchParams.set("limit", String(Math.min(limit, 20)));

  const response = await fetch(api, {
    headers: {
      "User-Agent": "ReChordHiResFLAC/2.0 (https://github.com/bliphat/rechord-hires-flac)",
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
    artist: artistName(t) || "Unknown Artist",
    album: t.releases?.[0]?.title || "",
    duration: Number(t.length || 0) / 1000,
    format: "metadata",
    audioQuality: "METADATA",
    source: "MusicBrainz",
    playable: false
  }));
}

// --------------------------------------------------
// SEARCH RANKING AND DEDUPLICATION
// --------------------------------------------------

function relevance(track, q) {
  const query = normalize(q);
  const title = normalize(track.title);
  const artist = normalize(track.artist);
  const album = normalize(track.album);

  if (!query) return 0;

  const words = query.split(" ").filter(Boolean);
  const combined = `${title} ${artist} ${album}`;

  if (!words.every(w => combined.includes(w))) {
    return -1;
  }

  if (title === query) return 120;
  if (artist === query) return 115;

  if (title.includes(query)) return 105;
  if (artist.includes(query)) return 95;

  if (words.every(w => title.includes(w))) return 90;
  if (words.every(w => artist.includes(w))) return 80;

  if (words.every(w =>
    title.includes(w) || artist.includes(w)
  )) return 70;

  if (words.every(w => album.includes(w))) return 35;

  return 10;
}

function isPlayable(track) {
  return track.playable !== false &&
    track.format !== "metadata";
}

function formatRank(track) {
  if (track.format === "flac") return 3;
  if (track.format === "unknown" && isPlayable(track)) return 2;
  if (isPlayable(track)) return 1;
  return 0;
}

function deduplicate(tracks) {
  const map = new Map();

  for (const track of tracks) {
    const title = normalize(track.title);
    const artist = normalize(track.artist);

    const key = `${artist}|${title}`;

    const existing = map.get(key);

    if (!existing) {
      map.set(key, track);
      continue;
    }

    const currentScore =
      Number(isPlayable(track)) * 100 +
      formatRank(track) * 10 +
      Number(track.duration || 0) / 100000;

    const existingScore =
      Number(isPlayable(existing)) * 100 +
      formatRank(existing) * 10 +
      Number(existing.duration || 0) / 100000;

    if (currentScore > existingScore) {
      map.set(key, track);
    }
  }

  return [...map.values()];
}

// --------------------------------------------------
// MAIN WORKER
// --------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "Content-Type"
        }
      });
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({
        status: "ok",
        service: MANIFEST.name,
        version: MANIFEST.version,
        personalLibrary: Boolean(env.MUSIC),
        jamendoConfigured: Boolean(env.JAMENDO_CLIENT_ID),
        sources: [
          "Internet Archive",
          "Jamendo",
          "Apple Music Catalogue",
          "MusicBrainz",
          "Personal FLAC Library"
        ]
      });
    }

    if (url.pathname === "/manifest.json") {
      return json(MANIFEST);
    }

    // ------------------------------------------------
    // SEARCH
    // ------------------------------------------------

    if (url.pathname === "/search") {
      const q = (url.searchParams.get("q") || "").trim();

      if (!q) {
        return json({ tracks: [], total: 0, errors: [] });
      }

      if (q.length > 200) {
        return json({ error: "Search query too long" }, 400);
      }

      const limit = Math.max(
        1,
        Math.min(Number(url.searchParams.get("limit") || 20), 30)
      );

      const tasks = [];

      if (url.searchParams.get("includePersonal") !== "false") {
        tasks.push({
          source: "Personal",
          promise: personalSearch(env, q, limit)
        });
      }

      if (url.searchParams.get("includeArchive") !== "false") {
        tasks.push({
          source: "Internet Archive",
          promise: archiveSearch(q, limit)
        });
      }

      if (url.searchParams.get("includeJamendo") !== "false") {
        tasks.push({
          source: "Jamendo",
          promise: jamendoSearch(env, q, limit)
        });
      }

      if (url.searchParams.get("includeMetadata") !== "false") {
        tasks.push({
          source: "Apple Music",
          promise: appleSearch(q, limit)
        });

        tasks.push({
          source: "MusicBrainz",
          promise: musicBrainzSearch(q, limit)
        });
      }

      const results = await Promise.allSettled(
        tasks.map(task => task.promise)
      );

      let tracks = [];
      const errors = [];

      results.forEach((result, index) => {
        if (result.status === "rejected") {
          errors.push({
            source: tasks[index].source,
            error: String(result.reason)
          });

          return;
        }

        const value = result.value;

        // Apple returns tracks plus individual storefront errors.
        if (value && !Array.isArray(value) && Array.isArray(value.tracks)) {
          tracks.push(...value.tracks);
          errors.push(...(value.errors || []));
        } else if (Array.isArray(value)) {
          tracks.push(...value);
        }
      });

      const unique = deduplicate(tracks);

      const relevant = unique
        .map(track => ({
          track,
          score: relevance(track, q)
        }))
        .filter(item => item.score >= 0);

      relevant.sort((a, b) => {
        const aPlayable = isPlayable(a.track);
        const bPlayable = isPlayable(b.track);

        if (aPlayable !== bPlayable) {
          return aPlayable ? -1 : 1;
        }

        if (a.score !== b.score) {
          return b.score - a.score;
        }

        return formatRank(b.track) - formatRank(a.track);
      });

      const finalTracks = relevant
        .slice(0, limit)
        .map(item => item.track);

      return json({
        tracks: finalTracks,
        total: relevant.length,
        playableCount: finalTracks.filter(isPlayable).length,
        metadataCount: finalTracks.filter(t => !isPlayable(t)).length,
        errors
      });
    }

    // ------------------------------------------------
    // STREAM LOOKUP
    // ------------------------------------------------

    if (url.pathname.startsWith("/stream/")) {
      let id;

      try {
        id = decodeURIComponent(url.pathname.slice(8));
      } catch {
        return json({ error: "Invalid track ID" }, 400);
      }

      try {
        // JAMENDO STREAM
        if (id.startsWith("jm:")) {
          if (!env.JAMENDO_CLIENT_ID) {
            return json({ error: "Jamendo is not configured" }, 503);
          }

          const trackId = id.slice(3);

          const api = new URL("https://api.jamendo.com/v3.0/tracks/");

          api.searchParams.set("client_id", env.JAMENDO_CLIENT_ID);
          api.searchParams.set("format", "json");
          api.searchParams.set("id", trackId);
          api.searchParams.set("audioformat", "flac");

          const response = await fetch(api);

          if (!response.ok) {
            return json({ error: "Jamendo stream lookup failed" }, 502);
          }

          const data = await response.json();
          const track = data.results?.[0];

          if (!track?.audio) {
            return json({ error: "No playable audio available" }, 404);
          }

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

        // INTERNET ARCHIVE FLAC STREAM
        if (id.startsWith("ia:")) {
          const [identifier, filename] = dec(id.slice(3)).split("|");

          if (
            !identifier ||
            !filename ||
            !filename.toLowerCase().endsWith(".flac")
          ) {
            return json({ error: "Invalid track ID" }, 400);
          }

          const path = filename
            .split("/")
            .map(encodeURIComponent)
            .join("/");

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
            archiveContentType =
              check.headers.get("content-type") || "";
            archiveContentRange =
              check.headers.get("content-range") || "";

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
            mimeType: verifiedFlac
              ? "audio/flac"
              : "application/octet-stream",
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

        // PRIVATE R2 FLAC STREAM
        if (id.startsWith("r2:") && env.MUSIC) {
          const key = dec(id.slice(3));

          if (
            !key.toLowerCase().endsWith(".flac") ||
            key.includes("..") ||
            key.startsWith("/")
          ) {
            return json({ error: "Invalid library key" }, 400);
          }

          if (!await env.MUSIC.head(key)) {
            return json({ error: "Track not found" }, 404);
          }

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

      } catch {
        return json({ error: "Stream lookup failed" }, 502);
      }

      return json({
        error: "Track not found or metadata-only result"
      }, 404);
    }

    // ------------------------------------------------
    // PRIVATE LIBRARY AUDIO DELIVERY
    // ------------------------------------------------

    if (url.pathname.startsWith("/library/")) {
      if (!env.MUSIC) {
        return json({ error: "Private library not configured" }, 503);
      }

      try {
        const key = dec(
          decodeURIComponent(url.pathname.slice(9))
        );

        if (
          !key.toLowerCase().endsWith(".flac") ||
          key.includes("..") ||
          key.startsWith("/")
        ) {
          return json({ error: "Invalid library key" }, 400);
        }

        const obj = await env.MUSIC.get(key);

        if (!obj) {
          return json({ error: "File not found" }, 404);
        }

        const headers = new Headers();

        obj.writeHttpMetadata(headers);
        headers.set("content-type", "audio/flac");
        headers.set("cache-control", "private, max-age=60");

        return new Response(obj.body, { headers });

      } catch {
        return json({ error: "Invalid file key" }, 400);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
