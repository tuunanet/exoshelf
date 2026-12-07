# Brand logos

ExoShelf ships two logo arts. Both are 1254×1254 RGBA with a transparent
background, so the art sits naturally on dark and light surfaces alike.

- `exoshelf.png` — the mascot master. Backs the website copy
  (`site/img/logo.png`) and the About page's logo
  (`frontend/src/assets/exoshelf-logo.png`).
- `app-icon.png` — the app-icon master: the EXO wordmark over a book.
  Backs everything launcher-shaped: the desktop icon set in `build/icons/`,
  the `.ico` bundle, and the library sidebar's icon.
- `exoshelf.ico` — multi-size `.ico` bundle of the app-icon art, kept for
  Windows-style consumers (shortcut icons, external tools). Nothing in the
  Linux-only build reads it; `build/icons/` carries the PNGs electron-builder
  and the window icon actually consume.

All are original artwork created for this project and are licensed under the
same license as the rest of ExoShelf: **GNU GPL v3** (see `LICENSE.md` at the
repository root).

Copyright © 2026 Tuomo Tuunanen.

The website uses a size-optimized copy of the mascot master at
`site/img/logo.png`; regenerate it after editing the mascot art:

```sh
python3 -c "from PIL import Image; im = Image.open('brand/exoshelf.png'); im.thumbnail((480, 480), Image.LANCZOS); im.save('site/img/logo.png', optimize=True)"
```

The About page imports a 192px mascot copy bundled by Vite from
`frontend/src/assets/exoshelf-logo.png`; regenerate it the same way after
editing the mascot art. The library sidebar imports the app-icon art the
same way from `frontend/src/assets/app-icon.png`:

```sh
python3 -c "from PIL import Image; im = Image.open('brand/app-icon.png'); im.thumbnail((192, 192), Image.LANCZOS); im.save('frontend/src/assets/app-icon.png', optimize=True)"
```

The desktop app icons are rendered from the transparent square master
`scripts/icon-source.png` (same art as `brand/app-icon.png`; kept as a
separate copy because the packaging pipeline pins that path). The packaging
icons live in `build/icons/` (consumed by electron-builder, see
`electron-builder.yml`); regenerate them after editing the source art:

```sh
python3 - <<'EOF'
from PIL import Image
src = Image.open("scripts/icon-source.png")
for size in (32, 64, 128, 256, 512):
    im = src.copy()
    im.thumbnail((size, size), Image.LANCZOS)
    im.save(f"build/icons/{size}x{size}.png", optimize=True)
src.resize((512, 512), Image.LANCZOS).save("build/icons/icon.png", optimize=True)
EOF
```

If a packaged upgrade ships new icon art and the Ubuntu dock still shows
the old version, the payload is not at fault: GNOME Shell renders the
desktop app's icon once per session and keeps that copy. Verified after
the v0.2.6 refresh: the installed snap's `meta/gui/icon.png` was already
byte-identical to `build/icons/512x512.png` while the dock still showed
the previous art. Logging out and back in picks up the new art; on
Wayland that is the only option, since the shell cannot be restarted in
place (on X11 a shell restart works too).

Dev launches behave the same way: Electron derives the Wayland app_id
from `package.json`'s `name`, so a `just dev` window announces itself
as `exoshelf` on the Wayland protocol (captured with WAYLAND_DEBUG=1),
and the dock matches it to the installed snap's desktop entry and shows
the snap payload's icon, never the checkout's `build/icons`. To see new
art in the launcher before a release, add a user-local
`~/.local/share/applications/exoshelf.desktop` with the same identity
and point its `Icon=` at the new PNG.
