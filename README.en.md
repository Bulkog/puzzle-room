# Puzzle Room

[Русский](README.md) · **English** · [Changelog (Russian)](CHANGELOG.md)

Desktop jigsaw puzzle application for turning your own images into puzzles, solo or cooperatively over LAN, virtual LAN (Tailscale, ZeroTier, Radmin VPN), or Cloudflare Tunnel.

Current version: **0.10.1**. Ready-made builds for Windows, Linux and Android are in [Releases](https://github.com/Bulkog/puzzle-room/releases); on macOS run it from source.

**Languages:** English (default), Ukrainian, Russian. Switchable live in Settings -> General without restarting.

## Features

### Puzzles & Cut Engine
- **Custom images and exact piece counts.** Enter the desired piece count and the engine picks a grid and crop aspect ratio automatically, upscaling small images so pieces stay crisp.
- **Continuous chaos slider:** smooth interpolation from Uniform through Classic, Lively, Chaotic, Wild, up to Absurd. Neighboring tabs never overlap even at maximum chaos because the untangler shrinks and shifts colliding tabs deterministically.
- **Video puzzles.** Use an mp4 or webm clip: the picture on the pieces keeps moving.
- **Two-sided puzzles.** Attach a second image for the back side, with independent fit modes (`pad`, `crop`, `stretch`) and 90-degree rotation.
- **Modes:** random 90-degree rotation, random face-down flipping, and **Fair Light** (isotropic edge shading so players cannot deduce orientation from directional highlights).
- **Fair snapping.** Pieces snap only to true neighbors, never to a fixed board coordinate. Stacking protection blocks snapping inside piles of 5+ overlapping pieces while allowing 1-2 casual overlaps. Snap strength is configurable.

### Randomizer & Image Analysis
- **Custom or Randomize.** Pick an exact piece count, or let the game roll the puzzle within a range using `Chill`, `Balanced`, or `Spicy` intensity.
- **Roll anything that affects gameplay:** piece count, cut style and chaos, rotation, face-down pieces, table layout or Box Mode, and the helper preset. Each dimension can be toggled separately.
- **Mystery mode:** the rolled setup stays hidden until the room is created.
- **Smart image balance:** a local analyzer measures detail and flat/solid-colour areas (for example large white backgrounds) and caps the piece count so a random roll never gives you 1000 pieces of plain white.
- **Random picture pool:** select several images in the Gallery and one of them is picked at random when the room is created.

### Helpers, Presets & Locked Rules
- **Helper presets:** `Fair play` (no preview, ghost, highlights, or auto-sorting), `Normal`, `Assisted`, and `All helpers`. The default preset for new rooms is set in Settings -> General (`All helpers` by default).
- **Lock rules for this room:** enabled automatically with `Fair play`. Once locked, disabled helpers and challenge modes (rotation, face-down pieces, pile protection, Fair Light, snap strength) cannot be relaxed mid-game, enforced by the host.

### Gallery & Image Packs
- **Personal image gallery** per profile, separate from your puzzle rooms. Import single files, whole folders as named packs, drag and drop, paste from the clipboard, or add a picture by its link.
- **No duplicates:** every image is deduplicated by SHA-256.
- **Automatic tags:** `meta:animated`, `meta:highres`, `meta:wide` and more from the image header, tags from file names and `.txt` / `.json` sidecar files.
- **Find art:** background downloads by tags or artist from four safe-for-work art boards (Safebooru, e926, the safe Danbooru mirror, Konachan.net), and tag lookup by file hash. Only posts that the board itself rates as safe are used. This is enforced in code (`src/shared/booru.js`) and has no off switch; boards with adult content are not supported.
- **Tag search** (`tag`, `-exclude`, `~or`, `mask*`), pack and rating filters, and a "not puzzled yet" filter that hides images you already used (on by default).
- The gallery and packs are included in `.prprofile` profile export/import.

### Table & Workspace
- **Large workspace:** 3.6x the image size on each side with a central assembly guide and configurable initial layout order (from Chaos to Neat).
- **Optional Box Mode:** animated box lid and translucent bag containing real pieces scaled to the current zoom. Click the box to open, click the bag to pour all pieces, or right-click / press `H` to pour a handful.
- **Nested mini-tables:** unlimited hierarchy of sub-tables with floating resizable windows and a collapsible tree sidebar.
- **Pocket (`K`):** personal mini-table docked at the bottom, visible across all tables and protected from other players.
- **Minimap (`M`) & Magnifier (`V`):** full-table overview with click/drag navigation and a hold-to-zoom lens under the cursor.
- **Auto-sorting & optimal arranging:** sort by edges/middle, dominant color (k-means in Lab space), or tab count. Press `Space` to arrange selected pieces/clusters with 2D bin packing and minimum-travel assignment; `Shift+Space` to pack; `Alt+Space` or `Shift+Wheel` to relax and spread piles.
- **Movable HUD panels:** drag any floating bar by its left grip; double-click to reset. Each panel can be hidden in Settings, and the compact top-right bar keeps less used actions in a **More** menu.
- **Zen mode (`F2`):** hides the whole interface so only the table remains.
- **Selection & assembly frame styles:** 6 selection box styles (`Classic`, `Marching`, `Neon`, `Corners`, `Glass`, `Blueprint`), assembly guide sized exactly to the puzzle or slightly larger, several frame styles or none, and an optional "snap locked clusters to centre" helper for perfectionists.

### Look & Feel
- **Seam styles:** `Classic`, `Clean`, `Seamless`, `Groove`, `Cardboard`. Cut lines disappear automatically when the puzzle is complete (can be turned off).
- **Highlights:** selection and drag highlight as one outer contour, every piece, or off. Hover highlight is off by default.
- **No surprises while playing:** held pieces keep their size by default (optional enlarge), locked pieces keep their true colours (optional dimming), and loose pieces stay visible above large assembled sections.
- **Table texture resolution:** `Auto` adds finer detail as you zoom in so the table never looks pixelated, or pick a fixed 512 / 1024 / 2048.
- 9 theme presets and full colour, font, and UI scale customization.

### Profiles, Friends & Library
- **Profiles:** isolated rooms and galleries, name, color, avatar, bio, XP and levels, 69 achievements, frames, banners, titles, and `.prprofile` binary archive export/import.
- **Seasonal events:** 8 holidays (Winter Holidays, International Puzzle Day, Valentine's Days, Spring Bloom / Easter, April Fools' Day, Summer Solstice, Halloween, Friday the 13th) with bonus XP, a dismissible lobby banner, festive victory effects, and exclusive achievements and cosmetics.
- **Mode achievements:** rewards for Fair play (including locked rules), rotation, flipping, double-sided puzzles, Mystery rolls, Box Mode, Zen mode, high chaos, speed, and co-op.
- **Serverless friends:** exchange friend cards via `PR1:...` codes or send friend requests directly inside a multiplayer room.
- **Lobby library:** folders, statuses (`Planned`, `Playing`, `On Hold`, `Completed`, `Dropped`), pinning, notes, tag search (`tag`, `-exclude`, `~or`, `mask*`), content ratings (`SFW`/`NSFW`/`NSFL`) with safe mode (`Alt+H`), grid/compact/list views, sorting, grouping, and batch edits.

### Audio, Jukebox & Video Export
- **Procedural sound effects:** 20+ WebAudio voices per action (pick, drop, snap, rotate, flip, chat, complete) plus presets, reverb, pitch variation, and stereo panning.
- **Generative background music:** 6 WebAudio styles synthesized on the fly.
- **Points & Room Jukebox:** earn points with streak combos on snaps and spend them to queue local audio files (up to 40 MB, streamed to peers) or direct audio/radio URLs.
- **Timelapse video export:** records only active moves and renders MP4 or WebM locally via WebCodecs (`VideoEncoder`) up to 4K 60 FPS with selectable camera modes.

### Rendering & Performance
- **WebGL2 GPU piece renderer (default):** renders all pieces directly from the single source image texture (+ optional back texture) with hardware mipmaps and analytic quadratic Bezier evaluation in the fragment shader - dramatically reducing RAM usage compared to baked sprite atlases while providing infinite zoom sharpness, analytic antialiasing, bevels, outlines, and shadows.
- **Canvas 2D fallback:** selectable in Settings -> Performance for systems with problematic GPU drivers.
- **O(1) spatial hash picking:** fast grid-accelerated hit-testing and box selection even on multi-thousand-piece boards.

### Multiplayer, Rules & Security
- **Authoritative host architecture:** the room always runs as a local WebSocket server (`RoomHost`) inside the host process. The host's UI connects via `127.0.0.1` using a per-session secret `localKey`; peers connect over LAN/VPN or Cloudflare Tunnel.
- **Coalesced 50 Hz networking & backpressure:** high-frequency drags and cursors are coalesced at 50 Hz with per-client socket backpressure and targeted race recovery. The room's picture and jukebox tracks are streamed in 48 KB binary chunks between moves, so a slow connection shows a progress bar instead of timing out.
- **Room rules & player permissions:** helper presets or individual helper toggles ("cheats") for everyone in the room, optional rule locking, and per-player permissions (move, lock, flip, tables, pour, rules, chat, music) kicking players, and undoing a player's moves of the last 30 seconds.
- **Security:** Chromium `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, text-only DOM insertion for user strings, message size and flood limits, SHA-256 verification for `cloudflared`, and downloads that never touch private network addresses.

## Default Controls

| Action | Input |
|---|---|
| Move piece / cluster | LMB + drag |
| Box selection | LMB on empty table (`Shift` to add) |
| Pan table | RMB or MMB + drag |
| Pan while holding pieces | Hold LMB on piece + drag with RMB / MMB |
| Drop held pieces & open menu | RMB click while holding |
| Arrange held pieces in grid / back | `Space` / `Shift+Space` while holding |
| Context menu | RMB click |
| Add/remove selection | `Shift+Click` |
| Lock / unlock | `Ctrl+Click` or `L` |
| Flip | Click face-down piece, `Alt+Click`, or `F` |
| Rotate 90 deg CCW / CW | LMB / RMB click on piece, or `Left` / `Right` |
| Zoom | Mouse wheel (also while dragging), `+` / `-` |
| Relax / tighten pile | `Shift+Wheel` |
| Spread / tighten selection | `Ctrl+Wheel` |
| Align / gather / scatter selection | `Space` / `Shift+Space` / `Alt+Space` |
| Select all / clear selection | `Ctrl+A` / `Esc` |
| Undo | `Ctrl+Z` |
| Fit board / fit all pieces | `Home` / `End` |
| Jump to 9 table zones | `Q W E / A S D / Z X C` |
| Preview / edges-only / ghost | `R` (or `P`) / `B` / `O` |
| Minimap / magnifier (hold) / pocket | `M` / `V` / `K` |
| Tables panel / new table / parent table | `Tab` / `N` / `Backspace` |
| Switch table / open window / send to table | `0..9` / `Shift+1..9` / `Alt+0..9` |
| Pour handful from box | `H` |
| Chat / clear chat | `Enter` / `Delete` |
| Zen mode (hide UI) | `F2` |
| Help | `F1` |

All bindings can be customized in **Settings -> Keys**. Settings -> Controls has one-click schemes: Classic (the table above), WASD camera with `Q` / `E` rotation, and Laptop / Trackpad.

## Multiplayer Setup

### LAN / Virtual LAN
1. Open a room -> click **Invite** (Wi-Fi icon) -> **Open to network**.
2. Copy one of the listed addresses (for example `26.12.34.56:47800`) and send it to a friend.
3. Your friend clicks **Join a friend** in the lobby and pastes the address.

For players outside the same local network, use Tailscale, ZeroTier, or Radmin VPN so both machines share a virtual LAN. Both players must run the same version.

### Internet via Cloudflare Tunnel
1. Open a room -> **Invite** -> **Open via link** (or **Create link**).
2. Share the generated `https://....trycloudflare.com` URL with your friend.
3. Your friend pastes the full URL into **Join a friend**.

The link remains active only while the room and tunnel stay open. Treat the link as private and stop the tunnel after playing.

## Data Storage

| Launch mode | Data directory |
|---|---|
| Windows portable (`portable.txt` next to exe) | `PuzzleRoom\data\` |
| Windows standard | `%APPDATA%\Puzzle Room\` |
| macOS | `~/Library/Application Support/Puzzle Room/` |
| Linux | `~/.config/Puzzle Room/` |

Each profile has isolated storage under `profiles/<profileId>/`:

- `rooms/<roomId>/` contains `state.json`, `image.*`, `thumb.jpg`, optional `back.jpg`, and `timeline.jsonl`.
- `gallery/` contains `index.json` (tags, packs, ratings, used history), `files/`, and `thumbs/`.

Open the data folder with the **data folder** link at the bottom of the lobby.

## Running From Source

Requires Node.js 20+.

```bash
npm install
npm start
```

## Nix / NixOS

Supports `x86_64-linux`, `aarch64-linux`, and `aarch64-darwin`.

```bash
nix develop
npm test
electron .
```

To build or run straight from a working tree that contains new files not yet tracked by git, use the `path:` form so Nix sees them:

```bash
nix run path:.
nix build path:. --no-link   # also runs the unit tests
```

The flake exposes `packages.<system>.default`, `devShells.<system>.default`, `overlays.default`, and `nixosModules.default` (`programs.puzzle-room.enable` / `openFirewall`).

## Building Releases

```bash
npm run dist:win     # Windows portable .zip (dist/)
npm run dist:mac     # macOS .dmg
npm run dist:linux   # Linux .AppImage
scripts/build-android.sh   # Android .apk, inside `nix develop path:.#android`
```

On macOS, unsigned local builds may require clearing the quarantine attribute once:

```bash
xattr -cr "/Applications/Puzzle Room.app"
```

## Testing

```bash
npm test                                                                     # unit tests: logic, art downloads, a real room server with several players
xvfb-run ./node_modules/.bin/electron --no-sandbox test/e2e.mjs <img> <dir>  # the whole desktop app, with screenshots
xvfb-run ./node_modules/.bin/electron --no-sandbox test/web.mjs <img> <dir>  # the Android / browser version (add --phone for a phone-sized window)
```

## Project Layout

```text
src/shared/     Pure JS logic shared by all platforms (geometry, room rules and protocol, library, gallery, art boards, profiles, holidays, image analysis)
src/main/       Electron main process (window, IPC, room/profile/gallery storage, RoomHost WebSocket server, jukebox, tunnel)
src/renderer/   Browser renderer (lobby, gallery, WebGL2 + Canvas 2D views, spatial grid, sorting, audio, video, UI)
android/        Android wrapper (WebView)
test/           Unit and end-to-end tests
```
