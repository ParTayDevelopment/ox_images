# ox_images — FiveM static image host for ox_inventory (96×96) **with automatic cache invalidation**

Serve item icons over HTTP so `ox_inventory` starts fast. This version adds **automatic cache-busting**:
- Requests without `?v=<etag>` are **redirected** to a versioned URL (computed from file size and mtime).
- Versioned URLs get **1-year immutable** caching safely.
- When a file changes, its ETag changes → clients are redirected to the **new** URL and fetch the fresh asset.

## Install (Windows 11 / OVH VPS)

Place the folder in:
```
C:\FXServer\resources\[assets]\ox_images
```

Create a shared icon folder:
```
C:\fivem_assets\icons
```

In `server.cfg`:
```cfg
set ox_images_dir "C:/fivem_assets/icons"
set ox_images_fallback "default.png"
set ox_images_exts "webp,png,jpg,jpeg"
ensure ox_images
```

Open port TCP **30120** (or use a reverse proxy on 80/443).

## Usage in ox_inventory

```lua
Config.ItemImages = 'http://142.44.123.45:30120/ox_images/'
-- or with your domain:
-- Config.ItemImages = 'https://assets.myfivemserver.com/ox_images/'
```

You can request with or without extension:
- `http://142.44.123.45:30120/ox_images/water` → auto-resolves `.webp/.png/.jpg`
- `http://142.44.123.45:30120/ox_images/water.png`

**What you’ll see in the network tab**
1) First time: 302 redirect to `.../water.png?v=<etag>` (redirect not cached).
2) Then: 200 OK for versioned URL with `Cache-Control: max-age=31536000, immutable`.
3) If you replace `water.png`, the ETag changes. Next request to `/ox_images/water.png` gets a new 302 to `?v=<new-etag>` and the browser fetches the fresh file automatically.

## Add icons (96×96)
- Export icons at **96×96**.
- Prefer **.webp**; `.png`/`.jpg` also supported.
- Filenames match item names (or use the item `image` field).

## Pros
- ⚡ Fast `ox_inventory` startup
- 🔁 Drag-and-drop icon updates, no restart
- 🧠 **Automatic cache invalidation** (no `?v=2` needed)
- 🗂️ Clean separation of code and assets
- 🔒 Safe, CORS-enabled HTTP

## Cons
- 🌐 30120 must be reachable (or proxy)
- 🏷️ Filenames must match items

## Troubleshooting
- 404: watch server console for `[ox_images] 404 <name>` and check your icon folder / filename.
- Fallback not shown: ensure `default.png` exists in the images directory and `ox_images_fallback` matches.
- Redirect loop: ensure the `?v=` query isn’t stripped by any proxy; direct requests to port 30120 should work.
