## v0.8.7 (2027-01-01)

### New Features

- **Scene setup tools** (#137, #143) — build a battle scene from a map image without opening the scene config:
  - `manage-scene` with `action: "create"`: background image, size (defaults to the image size), grid type/size/distance/units, grid line colour and opacity, background offset, padding, token vision, darkness and global light, folder. Created inactive unless `activate` is true. The image path is checked before the scene is created; animated maps (.webm/.mp4) work too. `token_vision` must be chosen explicitly (on for battle maps, off for world maps and handouts), since Foundry's default can leave a battle map without vision.
  - `manage-scene` with `action: "update"`: change any of those settings, or the name, on an existing scene; only the fields passed change. When a scene with a map image changes size, padding or grid size, its tokens, walls, lights, drawings and tiles move with the map, as in Foundry's own scene settings.
  - A scene name that more than one scene has is refused with their ids, rather than the first match being changed. This also applies to `update-scene-music`.
  - Images must come from the world's own file storage: a path in the Data folder, the Foundry server itself, the configured S3 bucket or The Forge. Images from other websites are refused, since every player's browser would load them. An image that doesn't load within 8 seconds is reported as such.
  - A create that fails part-way removes the scene and any folder it made. New scenes on v14 get a navigation thumbnail.
  - On Foundry v14 both write the background image and colour to the scene's first Level (where v14 keeps them), on v13 to the Scene.
  - `add-scene-elements`: walls, lights, drawings and tiles in one call, any combination.
    - Walls and doors as polylines (`closed` outlines a shape), with types normal, terrain, invisible, ethereal, door and secret-door, and door states. Up to 1000 segments per call.
    - Ambient lights with bright/dim radius in grid distance units, colour, intensity and animation. Up to 200 per call.
    - Drawings (rectangles, ellipses, polygons, text labels) with fill, outline and label text, for buildings, marked areas and notes. Like the Drawing tools, they do not block movement or sight. Up to 200 per call.
    - Tiles: images placed on the map (a barricade, a cart, a bridge), by top-left corner, with width and height defaulting to the image's size (one side given scales proportionally), rotation, opacity, hidden and locked. The image path is checked first. Up to 100 per call; Foundry v14's centre anchoring is handled.
    - Coordinates are grid spaces from the map's top-left corner, or image pixels; scene padding is added automatically and points outside the map are refused. Hex-grid scenes take pixel coordinates only.
    - `clear_existing` replaces every existing element of each kind passed, including ones placed by hand or by other modules. The new elements are created first and the old ones deleted only once everything was created; if Foundry rejects anything (including documents it drops silently with only a console warning), the elements this call created are removed again and the scene is left as it was. If deleting the old elements then fails, the new ones are kept and the result says which kind still has both.
    - A call too large to reach Foundry in one message is refused with a request to split it.
  - Colours must be `#rrggbb` and light animation intensity 1–10; other values are refused before anything is sent to Foundry.
  - Both tools need Allow Write Operations.

- **`manage-actors` place: tokens at exact positions on any scene** (#140) — the `place` action takes `tokens`: each an existing world actor with x, y in grid spaces (or map pixels) from the map's top-left corner, plus an optional token name, token image and hidden flag. `scene` picks the scene (it need not be active, so a fight can be set up before the players get there). Only the placed token changes, not the actor, so one actor can be placed several times as numbered tokens. Actors, images and positions are checked before anything is created (token images follow the same world-storage rule as scene images, and hex-grid scenes take pixel coordinates); tokens Foundry silently rejects undo the whole call. `actorIds` with `placement` work as before.

- **Configurable listen address** (#136, #139) — set `FOUNDRY_BIND_ADDRESS` to choose the network interface the MCP server listens on, e.g. `127.0.0.1` so only the same machine can connect. Unset, it listens as before.

- **Starfinder 2e characters: `sf2e-character`** (#141) — Starfinder 2e player characters as JSON build plans, in one tool.
  - `action: "build"` builds a character from a plan (inline or a `.json` file) with the sf2e compendiums' own items and rules: ancestry, heritage, background, class, boosts, skills, feats, spells and equipment, with the answers to the sheet's questions taken from the plan instead of dialogs. The whole plan is checked before anything changes (`dry_run` runs the same checks), and an incomplete plan is refused with the list of problems; a feat slot the player has not chosen yet can be left open with `openSlots`. It fills an empty character, creates a new one, or rebuilds one with `replace` (which also needs the delete permission); a failed build deletes the new actor or restores the old one, and a GM-only backup copy is kept in the "sf2e builder backups" folder until the build is done.
  - `action: "export"` (read-only) turns an existing character into a plan (answers, boosts, feats, spells, equipment with upgrades, credits), skips what a build grants again, checks it with the build's dry run (a plan a build would refuse is still returned, with the reasons in `check`), and lists in `warnings` what a plan cannot carry (edited items, effects, portrait, loaded ammo, current pools). `fileName` also saves the plan in `Documents/Foundry MCP/sf2e-plans/`, and only there; an existing file is replaced only with `overwrite` and only if it already holds a plan.

### Fixes

- **Placed tokens ignored wildcard images and numbering** (#144) — `manage-actors` `place` built tokens straight from the actor's prototype token, so an actor set to random (wildcard) token images got the raw wildcard path, a broken image, and unlinked tokens set to append a number all got the same name. Tokens are now built the way Foundry builds them when an actor is dragged onto a scene, and several tokens of one actor placed in the same call get consecutive numbers.

- **Bridge port below 1024 was refused** (#142) — the module rejected a server port under 1024, which ruled out connecting through a TLS reverse proxy on port 443. Any port from 1 to 65535 is now accepted.

### Internal

- **`formatItemDetails` adapter hook** (#133, #135) — a system adapter can add system-specific fields to each item in `get-character`, such as skill ratings or weapon damage, so callers don't need a `get-character-entity` call per item. No built-in adapter uses it yet. An item's own id, name and type can't be overwritten, and an adapter error only drops that item's extra fields.

- **Windows installer build** (#134) — the bundled Node.js is now unpacked with Windows' built-in `tar`, after a GitHub runner image update broke `Expand-Archive` under Windows PowerShell 5.1.

## v0.8.6 (2026-11-04)

### New Features

- **`create-chat-message`** (#114) — speak an in-character line as an actor, or as a specific token when several share one actor: a speech bubble over the token (the default), a chat-log message, or a whisper to named players. Supports Polyglot languages when that module is active. The line is always plain text, every whisper target must match exactly one user, and it needs Allow Write Operations.

- **DSA5 character import from JSON** (#92) — `import-dsa5-actor-from-json` creates a DSA5 actor from a Dark Aid export, an Optolith-style or custom DSA5 JSON, or a raw Foundry actor export, passed inline or as a `.json` / `.tdc` file (10 MB limit). Re-importing with `updateExisting` updates the existing actor, its items and effects instead of creating a duplicate. Item matching against compendiums currently works in German-language worlds only. DSA5 worlds only.

### Fixes

- **`toggle-token-condition` and `get-available-conditions` in PF2e and dnd5e** (#88, fixed in #130) — PF2e replaces Foundry's status effect list with an object, so both tools threw in PF2e worlds; and even past that, adding a PF2e condition did nothing because PF2e conditions are Items. On dnd5e, removing a condition deleted any effect that merely included it, so removing Incapacitated also deleted a Paralyzed effect. Conditions are now added and removed through Foundry's own `toggleStatusEffect`, which each system implements correctly. DSA5 behaves as before.

- **Enhanced Creature Index skipped packs with non-Latin1 labels** (#127) — the pack checksum used `btoa()`, which throws on characters such as Cyrillic or CJK, so any Actor pack with a localized label (e.g. `# Чудовища том 1`) was silently left out of the index and the persisted index was never considered valid. The label is now UTF-8 encoded before hashing.

- **dnd5e `size` filter in `list-creatures-by-criteria` never matched** (#127) — the index stores dnd5e's short size keys (`sm`, `med`, `lg`, `grg`) while the tool accepts full words; both sides are now normalized before comparing. Results from the index also report the creature's real size instead of always `medium`.

- **Windows installer didn't configure Claude Desktop in third-party mode** (#124, fixed in #129) — Claude Desktop set up to use Claude through AWS Bedrock or Google Vertex AI reads its config from `%APPDATA%\Claude-3p\`, which the installer never wrote. It now also configures that folder when it exists; standard installs are unaffected.

## v0.8.5 (2026-10-17)

### New Features

- **`manage-world-items` gains `get`** (#116, fixed in #119) — read one world-level Item in full (description, system data, rules) by id or exact name. World items could previously be created, listed and updated but never read back. An ambiguous name is refused with the candidate ids rather than guessed.

- **`get-character` can read an unlinked token's own state** (#111, #113) — pass a token ID or token UUID to get that token's effective stats and effects, such as a summon or one copy of a shared NPC, rather than the base actor's

- **PF2e languages in `get-character`** (#112) — `stats.languages` lists the actor's language slugs plus the sheet's free-text note; omitted when the actor has none

### Fixes

- **Security: bridge queries are only accepted from GM users** (#121) — the GM check on the module's query handlers now applies to the user who sent the request, not only to the client running it. Updating is recommended.

- **PF2e rule elements and ActiveEffect changes were missing their `key`** (#119) — the data sanitizer stripped every field named `key`, so rule element types (such as `FlatModifier`) and effect change paths were absent from `get-character`, `get-character-entity` and `get-compendium-entry-full`

- **dnd5e Activity save configuration and Advancement data were dropped** from detailed item and compendium reads (#110)

### Docs

- **Manual install config instructions corrected** (#120) — add the `foundry-mcp` entry inside an existing `mcpServers` object rather than pasting a second top-level block, and `FOUNDRY_HOST` / `FOUNDRY_PORT` are no longer shown, since the host is unused and the port must match the bridge's

## v0.8.4 (2026-09-12)

### New Features

- **Scene music tools** (Closes #93)
  - `get-current-scene` and `list-scenes` now include each scene's music binding (`playlist` / `playlistSound` with ids + names)
  - `update-scene-music`: set or clear the binding by id or unique name; writes through `scene.update()` with the core `playlist` / `playlistSound` fields so it syncs to connected clients without a reload. Validates both ids exist before writing; a sound cannot be bound without its parent playlist.

- **Playlist management + playback tools**
  - `manage-playlists` (`create` | `update` | `delete` | `describe`): playlist CRUD on any system; `create` accepts sounds inline (`path` required, plus `name`, `volume`, `repeat`, `fade`); `update` patches playlist fields and/or individual sounds matched by exact id or unique path/name within the playlist; `delete` matches by exact id or name only, never partial; `describe` with no identifier lists all playlists compactly, with an identifier returns the full document including every sound
  - `control-playlist`: `play` (playAll), `stop` (stopAll), `cycle-mode` (sequential -> shuffle -> soundboard), plus per-sound `play-sound` / `stop-sound` - all through the client Playlist API so the server and every connected client stay in sync
  - Both are GM-only (same silent GM validation as every other bridge tool) and system-agnostic

- **ActiveEffect management** (#102)
  - `manage-effects` (`create` | `update` | `delete`): works on effects owned by an actor or by one of its items, with the parent scoped so an effect cannot be mutated through the wrong one
  - `search-character-items` with `type: "effect"` now covers item-owned effects as well as actor-owned ones, each tagged with `scope`, `parentItemId` and `parentItemName`
  - `get-character-entity` resolves items, actor-owned effects and item-owned effects, returning the complete document
  - Items are serialised from `item.toObject()`, so dnd5e Activity data is preserved rather than dropped

- **DSA5 system support** (#81)
  - DSA5 adapter with `normalizePayload` / `describeActorSchema`, plus system detection
  - New `replace-journal-page` tool

- **`manage-actors` gains `place`** (#85) — place existing world actors onto the current scene, rather than only newly created ones

- **Information notifications setting** (#99) — Foundry-side notifications can now be turned off; on by default

### Fixes

- **`use-item` failed outright on Foundry V13/V14** (#105) — it called `game.user.updateTokenTargets`, which is not a supported public API on those versions, so passing `targets` (including `"self"`) aborted the whole operation. Targeting now goes through `Token#setTarget()`, resolves token ids, token names and actor names, and no longer aborts item use when a target cannot be applied — the result reports what succeeded.

- **Windows installer could destroy an existing ComfyUI install on upgrade** (#103) — upgrades now detect a prior installation via `InstallLocation`, a legacy `UninstallString`, or the historical default path; reuse that directory; skip the directory page; and leave an existing ComfyUI directory untouched. `DisplayVersion` is derived from the build rather than hardcoded, and `UninstallString` is written quoted.

- **Large responses timed out over WebRTC** (#89, fixed in #101) — the data channel was created with `maxRetransmits`, making it only partially reliable, so a dropped chunk left the receiver waiting forever for something that would never arrive. The channel is now fully reliable, chunks are paced against the send buffer instead of being dumped into SCTP at once, and a failed reassembly now rejects the waiting query instead of surfacing as a generic timeout.

- **Five defects in `dnd5e-add-feature`** (#91) — stale skill and ability defaults among them

- **Journal page rename** (#95, fixed in #100)

- **`list-dsa5-archetypes` returned nothing** (#77, fixed in #83) — the tool called a `getPackIndex` query that was never registered on the module, and each failure was swallowed, so it reported success with an empty list

- **Scene background lost after `generate-map`** (#79)

- **Map job deduplication ignored the scene name** (#80, fixed in #84) — two jobs differing only by scene name collapsed into one

- **WebSocket loopback regression** (#74, fixed in #82) — `ws://` is used for loopback hosts even on HTTPS pages

- **Module settings CSS leaked** (#97) — `.form-footer` rules are now scoped to the module's own settings forms

### Internal

- Version consistency is now checked in CI across all five manifests (#72), guarding against the drift behind #69
- Release-notes tool count and system list corrected (#71)

## v0.8.3 (2026-08-09)

### New Features

- **Mongoose Traveller 2e (mgt2e) System Support**
  - `list-creatures-by-criteria` now works on mgt2e worlds: filters by hit points, psionics, creature type, and actor type; indexed metadata includes characteristic DMs (STR/DEX/etc.)
  - `search-compendium` extracts mgt2e-relevant stats (hits, behaviour, species, tonnage) from search results
  - `manage-world-items` gains a new `describe` action that returns a live enum reference for mgt2e item fields (weapon traits, scales, armour forms, hardware system discriminators, software classes, etc.) — call it before creating items to get valid keys

- **`manage-actors` — generic actor CRUD tool** (works on any game system)
  - `create`: create one or more actors of any type with arbitrary `system` data; mgt2e convenience: accepts skill shorthands (`{ pilot: 2 }`), lowercase characteristic keys, and `system.details` remapped to `system.sophont`
  - `update`: patch existing actors by ID; mgt2e skill shorthands normalised server-side (avoids Electron module-cache issue that prevented browser-side normalisation)
  - `delete`: delete actors by ID
  - `update-items`: update embedded items on an actor by item ID
  - `delete-items`: delete embedded items from an actor by item ID

### Fixes

- `getIndex()` now uses the return value rather than `pack.indexed` state, fixing compendium indexing on Foundry v13 where `pack.indexed` behaviour changed

---

## v0.8.2 (2026-06-07)

### New Features

- **D&D 5e NPC Creation Suite** (PR #41 by @LManfre)
  - `dnd5e-create-npc` — build a full NPC stat block from scratch (abilities, saves, skills, senses, AC/HP, CR)
  - `dnd5e-add-feature` — one tool with modes: `passive`, `save`, `attack`, `attack-with-save`, `aura`, `spellcasting`, `spells`
  - `dnd5e-add-features-from-compendium` — bulk-import features/spells from compendium packs
  - Targets the dnd5e activities data model (4.x/5.x)

- **WFRP4e (Warhammer Fantasy Roleplay 4e) System Support** (PR #53 by @nyoung)
  - Character extraction: 10 characteristics, wounds, fate/fortune, resilience/resolve, corruption, career/species/class, skills, and arcane/divine spellcasting
  - `get-character` / `list-characters` / `search-character-items` now work on WFRP4e worlds

### Fixes

- **macOS installer** (PR #54): the Claude Desktop config is now merged rather than overwritten, preserving any other configured MCP servers; more robust logged-in-user detection; postinstall scripts no longer abort on a non-critical failure; additional Foundry data-dir locations probed
- **Node 26 install failure** (Issue #51, reported by @frankyh75): removed the unused `better-sqlite3` dependency, which failed to build against Node 26's V8 ABI

---

## v0.6.2 (2025-12-03)

### New Features

- **Spellcasting Data Extraction** (Issue #14)
  - `get-character` now returns full spellcasting entries with spell lists
  - PF2e: Spellcasting entries with traditions, DC, attack, slots, prepared/expended status
  - D&D 5e: Class-based spellcasting with spell slots and prepared spells
  - DSA5: Zauber (spells), Liturgien, Zeremonien, Rituale with AsP/KaP tracking
  - **Spell Targeting Info**: Each spell now includes `range`, `target`, and `area` fields
    - D&D 5e: Range (Self/Touch/60 ft), target type (1 creature/self/area), area template
    - PF2e: Range, descriptive target, area type (emanation/cone/burst)
    - DSA5: Reichweite, Zielkategorie, Wirkungsbereich

- **Use Item Tool** (`use-item`)
  - Cast spells, use abilities, activate features, consume items
  - Works across systems: D&D 5e, PF2e, DSA5
  - Supports spell upcasting (D&D 5e)
  - Proper resource consumption (spell slots, charges, consumables)
  - GM-only with character targeting
  - **Target Selection**: Specify targets by name or use `["self"]` to target caster
    - Example: "Have Clark cast Magic Missile on the Goblin"
    - Example: "Have Vitch use a healing potion on himself"
    - Targets set via Foundry's targeting system before item use

- **Search Character Items Tool** (`search-character-items`)
  - Token-efficient item search within a character's inventory
  - Filter by type (weapon, spell, feat, equipment, etc.)
  - Filter by category (items, spells, features, all)
  - Text search across item names and descriptions
  - Returns compact results without full descriptions

---

## v0.6.1 (2025-12-03)

### New Features

- **DSA5 System Support** (PR #12 by @frankyh75)
  - Full SystemAdapter implementation for Das Schwarze Auge 5
  - Supports all 8 Eigenschaften (MU/KL/IN/CH/FF/GE/KO/KK)
  - LeP, AsP, KaP resource tracking
  - DSA5-specific filters: level, species, culture, size, hasSpells
  - DSA5IndexBuilder for creature compendium indexing
  - DSA5 character creation from archetypes

- **Token Manipulation Tools** (PR #13)
  - `move-token` - Move tokens with optional animation
  - `update-token` - Update visibility, disposition, size, rotation, elevation
  - `delete-tokens` - Bulk token deletion
  - `get-token-details` - Detailed token info with linked actor data
  - `toggle-token-condition` - Apply/remove status effects (prone, poisoned, etc.)
  - `get-available-conditions` - List system-specific status effects

- **Character API Optimization** (PR #9)
  - Lazy-loading: `get-character` now returns minimal item metadata (no descriptions)
  - New `get-character-entity` tool for on-demand full entity details
  - Removed 20-item limit - now returns ALL items
  - ~37% token reduction per character
  - PF2e: traits, rarity, level, actionType
  - D&D 5e: attunement status

### Improvements

- **Documentation** (PR #8)
  - Clarified search-compendium limitations (name-only search, heuristic filters)
  - Directed users to list-creatures-by-criteria for accurate filtering

---

## v0.4.17 (2025-09-09)

- Wrapper/backend architecture: convert MCP entry to a thin stdio wrapper that proxies to a singleton backend over `127.0.0.1:31414`.
- Backend singleton + lock: backend binds Foundry connector on `31415` and creates `%TEMP%\foundry-mcp-backend.lock`.
- Startup race fix: resolves Claude Desktop duplicate-start race by keeping wrappers alive and ensuring only one backend owns ports.
- Runtime stability: backend now bundled (`dist/backend.bundle.cjs`) and preferred by wrapper for reliable startup in installer environments.
- Shared package now emits JS + d.ts, ensuring runtime availability for both dev and installer.
- Logging: wrapper writes to `%TEMP%\foundry-mcp-server\wrapper.log`; backend logs to `%TEMP%\foundry-mcp-server\mcp-server.log`.
- Installer: enhanced staging to include full server `dist`, bundled wrapper `index.cjs`, bundled backend, and `node_modules/@foundry-mcp/shared`.
- Build scripts: added root convenience scripts (`build:release`, `bundle:server`, `installer:stage`); NSIS script accepts `--skip-download` and `--skip-nsis` for staging-only runs.

Notes

- No changes needed for CI; existing workflows continue to build bundles and the installer.
- Foundry MCP Bridge port remains `31415`. Control channel is `31414` (internal wrapper↔backend only).
