const MANIFEST = {
  id: "org.lastfency.rechord.hires",
  name: "ReChord Hi-Res FLAC",
  version: "1.0.0",
  description:
    "Your private FLAC library and openly licensed public recordings.",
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
        { label: "Hi-Res when verified", value: "HI_RES_LOSSLESS" },
      ],
    },
    {
      key: "includeArchive",
      type: "toggle",
      label: "Search openly licensed Internet Archive audio",
      default: "true",
    },
    {
      key: "includePersonal",
      type: "toggle",
      label: "Search my private FLAC library",
      default: "true",
    },
  ],
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=60",
    },
  });

function enc(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function dec(s) {
  const x = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(x + "=".repeat((4 - (x.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function licenseAllowed(value) {
  const s = String(value || "").toLowerCase();
  return (
    s.includes("creativecommons.org/licenses/") ||
    s.includes("creativecommons.org/publicdomain/")
  );
}
function quality(rate, bits) {
  return Number(bits) > 16 || Number(rate) > 48000
    ? "HI_RES_LOSSLESS"
    : "LOSSLESS";
}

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
  const needle = q.toLowerCase();
  return (catalog.tracks || [])
    .filter((t) =>
      [t.title, t.artist, t.album].join(" ").toLowerCase().includes(needle)
    )
    .slice(0, limit)
    .map((t) => ({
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
      bitDepth: Number(t.bitDepth || 0) || undefined,
    }));
}

async function archiveSearch(q, limit) {
  if (!q.trim()) return [];

  const clean = q
    .trim()
    .replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) return [];

  const terms = clean.split(" ").filter(Boolean);
  const fields = ["title", "creator", "subject", "description"];

  // Try exact phrase first, then a broader all-words search.
  const queries = [
    `mediatype:audio AND (${fields
      .map((field) => `${field}:"${clean}"`)
      .join(" OR ")})`,
    `mediatype:audio AND (${fields
      .map((field) => `${field}:(${terms.join(" AND ")})`)
      .join(" OR ")})`,
  ];

  const documents = new Map();

  for (const query of queries) {
    try {
      const api = new URL("https://archive.org/advancedsearch.php");
      api.searchParams.set("q", query);

      for (const field of ["identifier", "title", "creator"])
        api.searchParams.append("fl[]", field);

      api.searchParams.set("rows", String(Math.min(limit * 8, 100)));
      api.searchParams.set("output", "json");

      const response = await fetch(api);
      if (!response.ok) continue;

      const docs = (await response.json())?.response?.docs || [];

      for (const doc of docs) {
        if (doc.identifier)
          documents.set(doc.identifier, doc);
      }
    } catch {}
  }

  const results = [];

  for (const doc of documents.values()) {
    if (results.length >= limit) break;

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
        .filter((f) => {
          const name = String(f.name || "").toLowerCase();

          return (
            name.endsWith(".flac") &&
            String(f.private).toLowerCase() !== "true" &&
            f.source !== "metadata"
          );
        })
        .sort((a, b) => Number(b.size || 0) - Number(a.size || 0));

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
        artworkURL: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
        format: "flac",
        audioQuality: "LOSSLESS",
        source: "Internet Archive (declared open license)",
        licenseURL: String(license),
      });
    } catch {}
  }

  return results;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS")
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
        },
      });
    if (url.pathname === "/" || url.pathname === "/health")
      return json({
        status: "ok",
        service: MANIFEST.name,
        personalLibrary: Boolean(env.MUSIC),
      });
    if (url.pathname === "/manifest.json") return json(MANIFEST);

    if (url.pathname === "/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return json({ tracks: [], total: 0 });
      const limit = Math.max(
        1,
        Math.min(Number(url.searchParams.get("limit") || 20), 30)
      );
      let tracks = [];
      if (url.searchParams.get("includePersonal") !== "false")
        tracks.push(...(await personalSearch(env, q, limit)));
      if (
        url.searchParams.get("includeArchive") !== "false" &&
        tracks.length < limit
      )
        tracks.push(...(await archiveSearch(q, limit - tracks.length)));
      return json({
        tracks: tracks.slice(0, limit),
        total: Math.min(tracks.length, limit),
      });
    }

    if (url.pathname.startsWith("/stream/")) {
      const id = decodeURIComponent(url.pathname.slice(8));
      try {
        if (id.startsWith("ia:")) {
          const [identifier, filename] = dec(id.slice(3)).split("|");
          if (
            !identifier ||
            !filename ||
            !filename.toLowerCase().endsWith(".flac")
          )
            return json({ error: "Invalid track ID" }, 400);
          const path = filename.split("/").map(encodeURIComponent).join("/");
          return json({
            url: `https://archive.org/download/${encodeURIComponent( identifier )}/${path}`,
            format: "flac",
            codec: "FLAC",
            mimeType: "audio/flac",
            manifest: "none",
            encrypted: false,
            quality: "LOSSLESS",
          });
        }
        if (id.startsWith("r2:") && env.MUSIC) {
          const key = dec(id.slice(3));
          if (
            !key.toLowerCase().endsWith(".flac") ||
            key.includes("..") ||
            key.startsWith("/")
          )
            return json({ error: "Invalid library key" }, 400);
          if (!(await env.MUSIC.head(key)))
            return json({ error: "Track not found" }, 404);
          return json({
            url: `${url.origin}/library/${encodeURIComponent(id.slice(3))}`,
            format: "flac",
            codec: "FLAC",
            mimeType: "audio/flac",
            manifest: "none",
            encrypted: false,
            quality: "LOSSLESS",
          });
        }
      } catch {}
      return json({ error: "Track not found" }, 404);
    }

    if (url.pathname.startsWith("/library/")) {
      if (!env.MUSIC)
        return json({ error: "Private library not configured" }, 503);
      try {
        const key = dec(decodeURIComponent(url.pathname.slice(9)));
        if (
          !key.toLowerCase().endsWith(".flac") ||
          key.includes("..") ||
          key.startsWith("/")
        )
          return json({ error: "Invalid library key" }, 400);
        const obj = await env.MUSIC.get(key);
        if (!obj) return json({ error: "File not found" }, 404);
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
  },
};