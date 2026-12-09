# ADR 0024: Snap data lives in `$SNAP_USER_COMMON`; startup heals stale

# cover paths before the artwork sweep

Status: accepted
Date: 2026-12-09
Decides: the snap launcher pins `XDG_DATA_HOME` to `$SNAP_USER_COMMON/data`
and moves an existing revision-local data dir into it before exec, and the
sidecar startup rewrites stale `cover_path` rows into the current covers dir
before the sweep, on every platform
Relates to: ADR 0022, ADR 0023 (strict snap, launcher), bd tuxbooks-osvs

## Context

Snap confinement defaults `XDG_DATA_HOME` to the per-revision
`$SNAP_USER_DATA`, so every snap refresh relocates the data dir. snapd copies
the old revision's data forward, but absolute paths stored inside that data
do not move: on 2026-12-09 a refresh from revision 5 to 6 delivered the
SQLite catalog with all 41 `cover_path` values still pointing at
`~/snap/exoshelf/5/...` while the files sat in revision 6's covers dir. The
sidecar's startup sweep (`sweep_unreferenced_covers`) compares each file's
resolved path in the current covers dir against the stored strings exactly,
matched nothing, and deleted all 41 covers seconds after first launch; the
grid fell back to letter placeholders permanently. A second user reproduced
the same loss on the 0.2.7 refresh. The covers are regenerable on import, but
nothing re-extracts a missing cover, so relaunching never repairs it; the
reported workaround (clearing app state) forces a re-import.

The affected install was repaired out-of-band by copying the files forward
and rewriting the stored prefix; that repair does not reach other users and
does not survive the next refresh.

## Decisions

### D1. `XDG_DATA_HOME` pins to `$SNAP_USER_COMMON/data` in the launcher

The snap launcher exports `XDG_DATA_HOME="$SNAP_USER_COMMON/data"`
unconditionally, before exec. `$SNAP_USER_COMMON` is revision-independent, so
refreshes stop relocating the catalog and artwork cache at all. Electron's
`appDataDir()` already prefers `XDG_DATA_HOME`, so no application code
changes. The Chromium profile (`app.getPath("userData")`) stays
revision-local; it is regenerable cache and snapd copies it forward anyway.

### D2. The launcher migrates a revision-local data dir once

If the per-revision data dir holds a `com.exoshelf.app` directory and common
does not yet, the launcher moves it into common before exec — before the app
can sweep the relocated covers. Common wins if both exist, so a rollback
revision's stale copy never overwrites the live data. The move is a same-
filesystem rename; an interrupted run simply re-attempts on next launch.

### D3. Startup relocates stale cover references before the sweep

A new pass (`repository::cover_refs`, called from the startup task ahead of
`sweep_unreferenced_covers`) rewrites every `cover_path` row whose file name
exists in the current covers dir and whose stored path differs, across all
four carrying tables (`books`, `book_records`, `book_source_metadata`,
`book_metadata_overrides`; overrides feed `recompute_effective` and would
resurrect a stale path). Only rows whose parent directory is a `covers` dir
are rewritten — external custom paths are never stolen — and the healed
string is built exactly as the sweep builds its comparison side. This heals
not just the snap case but any data-dir relocation (manual moves, restored
backups) on every platform.

## Consequences

- Snap refreshes no longer relocate the catalog; the DB, covers, and sync
  state live in `~/snap/exoshelf/common/data` from the first launch after
  this ships.
- Existing snap installs migrate on their next launch: the launcher moves
  the revision-local data into common, and D3 heals whatever stale prefixes
  the DB carried, so the first startup after migration no longer destroys
  covers.
- Non-snap formats (deb, AppImage, flatpak) already see stable XDG dirs;
  D3 is inert for them until a directory actually moves.
- The sweep's semantics are unchanged: it still deletes exactly the files no
  row references. Relocation only fixes what the rows reference.
- A pre-0.2.9 refresh (the bug shipping) still destroys covers before this
  lands; affected users recover by re-importing, or by copying their old
  revision's `covers/` forward (file names are content-addressed, so names
  match what the rows expect once D3 heals the prefix).
