# ReChord Hi-Res FLAC — Cloudflare Worker

An original HTTP add-on starter for ReChord. It exposes `/manifest.json`, `/search?q=...`, and `/stream/{id}`.

## Sources

- Personal FLAC library in a **private Cloudflare R2 bucket** (optional).
- Internet Archive audio records only when the record declares a Creative Commons or public-domain license URL.

This does not bypass DRM, access paid services, or convert lossy files into FLAC.

## Deploy to Cloudflare

1. Create a GitHub repository named `rechord-hires-flac`.
2. Upload `src/worker.js`, `wrangler.toml`, and `README.md`.
3. In Cloudflare Dashboard, open **Workers & Pages** and create a Worker named `rechord-hires-flac`.
4. Paste the contents of `src/worker.js` into the Worker editor and deploy.
5. Test `https://YOUR-WORKER.workers.dev/health` and `/manifest.json`.
6. Add the Worker URL (or its `/manifest.json` URL) in ReChord → Settings → Sources → Add custom addon.

The public Internet Archive search does not need R2.

## Optional private R2 library

1. Create an R2 bucket, e.g. `rechord-flac-library`. Keep it private.
2. In Worker Settings → Bindings, add an R2 bucket binding named `MUSIC`.
3. Upload your own FLAC files. Example key: `music/artist/album/track.flac`.
4. Upload `catalog.json` to the bucket root. Start from `catalog.example.json`.

Example catalog:

```json
{
  "tracks": [{
    "key": "music/artist/album/track.flac",
    "title": "Track title",
    "artist": "Artist",
    "album": "Album",
    "duration": 245,
    "sampleRate": 96000,
    "bitDepth": 24
  }]
}
```

Use accurate metadata read from the actual file. Do not label a track Hi-Res based on an upscaled or transcoded lossy file. Only upload recordings you own or have permission to store and stream.

## Quality and limitations

- `LOSSLESS` means a FLAC file is served; it does not guarantee studio-master provenance.
- `HI_RES_LOSSLESS` is assigned to personal-library entries only when the catalog reports a sample rate above 48 kHz or bit depth above 16. Verify those values from the source file.
- Public Archive results are reported as lossless FLAC, not automatically as Hi-Res.
- This starter does not yet implement HTTP byte-range proxying for R2 files; seeking may need a follow-up improvement.
- Test against your installed ReChord version. Add-on behavior can change between app releases.
