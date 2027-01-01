# Ponder

Private, local-first match tracking and analytics for **MTG Arena** on macOS.

Ponder reads the log file Arena already writes on your Mac, turns it into a
local database of your matches, decks, drafts, and economy, and gives you a
native app to explore it, plus an in-game overlay that tracks your library
while you play. Nothing is uploaded and you don't need an account.

## Features

- **Overview**: rank progress for Constructed and Limited, recent form,
  streaks, an activity calendar, and your most-played decks. **Season
  details** breaks down win rates by tier and season.
- **Matches**: full match history with game-by-game results, the opponent's
  revealed cards, and a turn-by-turn **visual replay** of every game you play
  while Ponder is tracking. Tag or bookmark matches and filter by date.
- **Decks**: per-deck records, play/draw splits, mulligan and opening-hand
  stats, card performance, matchups by opponent colors and archetype, deck
  version history, and one-click export back to Arena.
- **Drafts**: every pick, the full pack contents, and a pack-by-pack replay,
  annotated with **17Lands** card ratings (GIH WR, ATA, and more). You also
  get draft performance and set matchups across all your Limited play.
- **Cards**: a page for each card with your record, the decks you've played it
  in, and its printings with Scryfall prices.
- **Economy**: gold, gems, wildcards, and vault progress, a balance history
  chart, and entry costs against prizes for each event you play.
- **In-game overlay**: shows your remaining deck and the opponent's revealed
  cards during a match, and 17Lands ratings for the current pack during a
  draft, with card previews on hover.
- **Search**: press **⌘K** to jump to any page, card, deck, draft, or match.
- **Menu bar status**: start or stop tracking and see the current match at a
  glance, even with the window closed.

## Install

**Requirements:** macOS 15 Sequoia or later, on Apple Silicon, with
MTG Arena installed.

There's no public release yet. Until the first one is published, you can
[build Ponder from source](#building-the-app). Once it's out:

1. Download the latest `Ponder.dmg` from
   [GitHub Releases](https://github.com/solean/ponder/releases).
2. Open it and drag **Ponder** into your **Applications** folder.
3. Launch Ponder from Applications or Spotlight.

Ponder checks GitHub for new versions once a day. You can turn that off or
check right away under **Settings → App and data**. To install an update,
replace the app in Applications with the new download. Your data stays where
it is.

## Getting started

The first time you open Ponder, a checklist on the Overview page walks you
through this setup and shows what's still missing.

### 1. Turn on Detailed Logs in Arena

Ponder needs Arena's detailed logs to see match, deck, and draft data. In
Arena, open **Options → Account**, check **Detailed Logs (Plugin Support)**,
then restart Arena. Wizards'
[log file instructions](https://mtgarena-support.wizards.com/hc/en-us/articles/360000726823-Creating-Log-Files-on-PC-Mac-Steam)
have more detail.

### 2. Open Ponder and play

Tracking starts automatically. On launch, Ponder imports everything still in
Arena's current and previous logs. After that it records new activity as it
happens. Arena only keeps its last two sessions of logs, so leave Ponder
running while you play. Matches played with Ponder closed can't be recovered
once Arena overwrites those logs.

Ponder reads logs from `~/Library/Logs/Wizards Of The Coast/MTGA/`. You can
point it at a different file under **Settings → Tracking → Advanced**. If you
use more than one Arena account, choose which one to show under **Settings →
Tracking**. This filters your history, including replays and deck notes.
The overlay always follows the match or draft you’re playing in Arena.

### 3. Leave it running

- Closing the window hides Ponder but keeps tracking. Reopen it from the Dock
  or the menu bar, and quit with **⌘Q**.
- The **menu bar icon** has a Live Tracking switch and shows the opponent,
  game, turn, and deck during a match. Filled orbs mean tracking is on,
  hollow orbs mean it's off, and an exclamation mark means something needs
  attention.
- Turn on **Settings → App and data → Open Ponder at login** to have it ready
  whenever you start your Mac. **Start hidden in the menu bar** keeps the
  window closed when it does.

## The in-game overlay

During a live match, Ponder shows two panels flush with the top edges of
Arena's window. Your side lists the cards left in your library, and the
opponent's side lists the cards they've revealed. Both are sorted by mana
value, with lands last. The orange marks beside each card show how many copies
are left. Larger stacks show the remaining and starting counts as a fraction.
Hover **Lands** or **Sideboard** to open that list, or hover a row to see the card.

A compact strip beneath your battlefield lands shows lands you control, estimated available
mana, floating mana, and available mana by color. It counts untapped lands and
other fixed-output mana sources, including mana rocks and ready mana creatures.
Color counts overlap for flexible sources: a dual land counts toward both of its
colors but only once in the total. Conditional abilities, spending restrictions,
and unknown sources are flagged; replacement effects and combos are not modeled.
You can hide this panel separately in **Settings → Overlay**.

During a draft, the overlay lists the cards in the current pack with their
17Lands ratings. It can also show ratings on the cards themselves. That part is
experimental: it assumes Arena's default card order. You can turn it off under
**Settings → Overlay**.

The overlay only appears while Arena is the frontmost app and a match or draft
is in progress. Apart from the button in its top-left corner, it never captures
clicks or scrolling, so everything passes through to Arena.

Click that button to hide the overlay. It turns into Ponder's orbs; click again
in the same spot to bring the overlay back. You can also press **⌘⇧O** in Arena
while the overlay is available (the rest of the time, Ponder leaves that shortcut
to other apps), or use the **Game Overlay** switch in the menu bar. Hiding lasts
until you show the overlay again or restart Ponder. You can change the shortcut,
panel size, opacity, and card previews under **Settings → Overlay**.

## 17Lands draft ratings

The draft overlay and reports show 17Lands card ratings for Premier,
Traditional, Quick, and Pick Two drafts. Powered Cube supports Premier and
Traditional ratings. Under **Settings → Draft ratings** you can limit ratings to
17Lands' top, middle, or bottom player group, or pin a single event type for
every draft. Ratings are fetched at most once a day per set and format and
then cached, so they still show when you're offline.

17Lands provides this data for use on 17lands.com. Ponder's integration is
intended for personal use.

## Privacy

Your match history, decks, drafts, and settings live only on your Mac. Ponder
has no accounts, sync, or telemetry. It makes these outbound requests:

| Service | What for |
| --- | --- |
| [Scryfall](https://scryfall.com) | Card names, images, prices, and set symbols |
| [17Lands](https://www.17lands.com) | Draft card ratings |
| GitHub | Checking for new Ponder releases, daily unless you turn it off |

## Your data

Everything is stored in `~/Library/Application Support/ponder/`:

- `ponder.db` is the SQLite database with all your tracked history.
- `config.json` holds your settings.
- `backups/` holds copies of `ponder.db` that Ponder makes automatically: one
  from just before the last update that changed its format, and one each from
  before your last restore and last delete. To roll back an update, quit
  Ponder and copy the first one over `ponder.db`.

**Settings → App and data** shows where the database and settings are. It also
lets you:

- **Back up** all your data to a file, and **restore** from one later.
- **Export** matches, draft picks, or economy history as CSV or JSON.
  Exports include data and account IDs from all Arena accounts, even if you
  selected a single account in Settings.
- **Delete all data** to start fresh. Your settings stay.

Ponder writes its own logs to `~/Library/Logs/Ponder/ponder.log`. When the
file reaches 5 MB, it moves to `ponder.log.1` and a new file starts.

To report a problem, open an
[issue on GitHub](https://github.com/solean/ponder/issues/new) and paste in the
output of **Copy diagnostics**, which leaves out your account name, custom log
folder and match data. Attach the logs too if they help. **Settings → App and
data** has buttons for both.

GitHub issues are public, so read the logs before you attach them. Ponder removes
your account name and drive names from paths, but other folder names and error
details can remain. Crash reports are only cleaned the next time Ponder starts,
so after a crash, reopen it before you copy the logs.

### Uninstalling

1. If you turned on launch at login, turn it off in Ponder's Settings first.
   Otherwise Ponder stays listed in System Settings → General → Login Items
   until you empty the Trash.
2. Quit Ponder and drag it from Applications to the Trash.
3. To remove your data too, delete `~/Library/Application Support/ponder/`.
4. To remove Ponder's logs, delete `~/Library/Logs/Ponder/`.
5. Versions before launch at login moved to a system login item wrote
   `~/Library/LaunchAgents/dev.ixianlabs.ponder.plist`. Delete it if it is
   still there.

---

## Development

Ponder is a [Wails v3](https://v3.wails.io) desktop app. The Go backend
parses Arena logs into SQLite and serves a JSON API, and the React frontend
(Vite, TypeScript, Tailwind) is embedded in the app.

### Prerequisites

- Go 1.26.12+
- [Bun](https://bun.sh) 1.3+
- Xcode Command Line Tools (`xcode-select --install`)
- The Wails CLI:

  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
  ```

Install frontend dependencies once:

```bash
cd web && bun install
```

### Run the desktop app in development

```bash
./scripts/start-desktop.sh
```

This runs `wails3 dev` against `data/ponder.db` in the repo instead of your
real Application Support database. Edits in `web/src` hot-reload in place, and
Go changes rebuild and relaunch the app. Running `wails3 dev` without the
script uses the normal Application Support database.

To see the app as a new user would, quit Ponder and run
`./scripts/start-desktop-fresh.sh`. It uses a temporary home folder, so it
starts with an empty database and leaves your real data alone.

Only run one process that ingests into a database at a time. Stop
`start-backend*.sh` before starting the desktop app, and vice versa.

### Run in a browser instead

```bash
./scripts/start-backend-dev.sh   # API on 127.0.0.1:8080, hot reload via air
./scripts/start-web.sh           # Vite on 127.0.0.1:5173, proxies /api to 8080
```

`start-backend-dev.sh` needs [air](https://github.com/air-verse/air)
(`go install github.com/air-verse/air@latest`).
`start-backend.sh` runs the same server without hot reload.

### Building the app

```bash
wails3 package       # bin/Ponder.app for Apple Silicon, ad-hoc signed
wails3 task release  # signed, notarized and stapled bin/Ponder.app and bin/Ponder.dmg
```

`wails3 package` builds are ad-hoc signed, so macOS only runs them on the Mac
that built them. `wails3 task release` signs with the Ixian Labs Developer ID
and the hardened runtime, then notarizes and staples the app and the DMG. It
needs the Developer ID certificate in your keychain and a notarytool profile
named `ponder-notary` (`xcrun notarytool store-credentials ponder-notary`).
`wails3 task darwin:sign` signs without notarizing, which is quicker for local
testing. Launch at login only works in builds signed with a Developer ID. See
`scripts/sign-macos.sh`.

Product metadata (name, bundle ID, version) lives in `build/config.yml`. To
release a new version, change `info.version` there and nowhere else. The build
stamps it into the binary, the bundle's `Info.plist`, and the User-Agent for
Scryfall and 17Lands requests. Then it checks that the binary and the plist
agree before signing. Builds that skip the Taskfile (`go run`, the air dev
server) report version `0.0.0-dev`.

### Command-line tool

The `ponder` CLI runs the same ingestion and API without the desktop shell.
It's useful for debugging the parser against real logs:

```bash
go run ./cmd/ponder parse -db data/ponder.db               # import Player-prev.log + Player.log
go run ./cmd/ponder parse -db data/ponder.db -resume=false # re-import from scratch
go run ./cmd/ponder tail  -db data/ponder.db -interval=2s  # follow Player.log live
go run ./cmd/ponder serve -db data/ponder.db               # API (and web/dist if built) on :8080
go run ./cmd/ponder compact -db data/ponder.db             # compress stored replays
```

Pass `-log /path/to/Player.log` to read a specific file. The `scripts/start-*.sh`
wrappers forward extra arguments to these commands.

The API binds to `127.0.0.1` and rejects cross-origin browser requests. It has
no authentication, so think twice before passing a non-loopback `-addr`. In
the packaged app the API runs inside the Wails asset server and opens no port
at all.

### Tests

```bash
go test ./...           # works in a clean checkout, without building the frontend
wails3 task fmt:check   # fails if any Go file needs gofmt
cd web && bun install && bun test && bun run typecheck
```

The browser tests in `web/e2e` run the real server and frontend together. They
need Node.js as well as Bun, because Playwright doesn't run under Bun:

```bash
cd web
bunx playwright install chromium   # once
bun run test:e2e
bun run test:e2e decks -g notes    # one file, tests matching "notes"
```

Each test starts its own server on a copy of a database built by
`web/e2e/seed`, with a temporary home folder and no internet access, so your
own data, settings, and Arena logs are never touched. Set `E2E_REUSE_BUILD=1`
to skip rebuilding the app when only the tests changed. The HTML report is
written to `web/e2e/.tmp/report`.

The packaged app runs in WebKit and leaves out developer-only features such as
AI reviews. To test that combination:

```bash
cd web
bunx playwright install webkit     # once
E2E_BROWSER=webkit E2E_PRODUCTION=1 bun run test:e2e
```

To check that a packaged app starts, quit Ponder and run
`scripts/smoke-test-app.sh bin/Ponder.app`. It uses a temporary home folder.

GitHub Actions checks every pull request on Linux: formatting, `go vet`, the Go
tests with the race detector, the web checks and the Chromium browser tests. See
`.github/workflows/ci.yml`.

The checks that need a Mac run after each push to `master`: all the Go tests, the
WebKit browser tests and `wails3 package`. See `.github/workflows/mac.yml`. Run
that workflow on a branch from the Actions tab to check it before merging.
Neither workflow publishes anything.

### Project layout

| Path | Contents |
| --- | --- |
| `main.go`, `app.go`, `menu_bar*`, `overlay_native*`, `overlay_button*` | Desktop shell: windows, menu bar, native overlay |
| `cmd/ponder` | CLI entry point |
| `internal/ingest` | Arena log parser |
| `internal/db` | SQLite schema, migrations, and queries |
| `internal/api` | HTTP API, plus Scryfall, 17Lands, and update-check clients |
| `internal/appstate` | Runtime config, live tracking, launch at login |
| `web` | React frontend |
| `build` | Wails build config, app icon, macOS packaging |

Ponder is built and tested on macOS only, so the repo carries no Windows,
Linux, or iOS build files.

## License

Ponder is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version. See [LICENSE](LICENSE).

The bundled fonts and Wizards of the Coast material are not covered by that
license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists them with
their own licenses and terms.

## Disclaimer

Ponder is unofficial Fan Content permitted under the Wizards of the Coast Fan
Content Policy. It is not approved or endorsed by Wizards. Portions of the
materials used are property of Wizards of the Coast. ©Wizards of the Coast
LLC. Card data and images are provided by Scryfall, and draft ratings by
17Lands.
