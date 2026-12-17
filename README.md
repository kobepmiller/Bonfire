# Bonfire

Watch your local Claude Code and Codex sessions feed a campfire in the terminal or a 3D browser scene. The fire responds to current spend. Follow the coins and bills from each labeled session, or click a lantern to open that session beside the fire in the same tab.

![Bonfire at full heat: four labeled sessions throw coins and bills into a campfire by a lake at night, with the session table open](images/fire.jpg)

## Start on a Mac

Unzip the Apple silicon build and open **Bonfire Web.command** for the 3D browser scene or **Bonfire.app** for the terminal on macOS 13.5 or later. The terminal build opens a new Ghostty window if installed, or uses Terminal. The download includes its own Node runtime. The local development build uses an ad hoc signature and has no Apple notarization. macOS may block a downloaded copy.

You can also run the bundled command from the folder containing the app.

```sh
./Bonfire.app/Contents/Resources/Bonfire.command
```

## Start from source

With Node 18 or later installed, open this folder in a terminal and run one of these commands. Viewing the fire needs no additional packages. Opening sessions also uses tmux and the corresponding Claude Code or Codex CLI.

```sh
node bonfire.mjs
node bonfire.mjs --demo
node bonfire.mjs --summary
node bonfire.mjs --window 6h
node bonfire.mjs --session YOUR_SESSION_ID
```

To install the CLI from the release archive, run `npm install -g ./bonfire-0.10.0.tgz`, then `bonfire`. The terminal opens by default. Noninteractive output produces a summary. The 3D browser view is available with `bonfire --web` and runs on localhost. Add `--no-open` to print its private URL without opening it.

## Start a new session

Run `bonfire` in Ghostty or kitty, then press **n** or click the **+** lantern. Use **← →** to choose Claude or Codex, **↑ ↓** to pick a folder and **Enter** to start. Bonfire docks the new session on the right and puts the keyboard there. **Esc** cancels. The chooser lists up to five distinct folders where sessions started, ordered by the latest activity in those sessions across all spend windows. Folders that no longer exist are skipped.

## Open a session beside the fire

1. Run `bonfire` in a local Ghostty or kitty tab. Bonfire sets up the side panel automatically. If tmux is missing, install it with `brew install tmux` and run `bonfire` again.
2. Hover over a lantern or a row in **s** for 400 ms to read the session. The card opens at the latest message. Scroll anywhere on it, including the header and border. The card closes 300 ms after you leave it or the lantern. Hovering leaves keyboard focus where it is.
3. Press **r** or click **Write a reply** to type on the card. **Enter** sends, **Shift+Enter** adds a line and **Esc** cancels. The card stays open while you type. Click the lantern itself to open or swap the full session beside the fire.
4. Click empty space in the fire to give it keyboard focus, then press **x** to hide the panel. Click the lantern again to bring the session back. From the source folder, `node split.mjs close` also hides the panel.

![A session card over the fire: a Claude session waiting for a reply shows its recent prompts and answers, with quick keys and Write a reply at the bottom](images/session-card.jpg)

Every card shows the last 30 prompts and replies from the session’s own transcript, oldest first. Prompts are dimmed and wrap under the first word. Assistant messages wrap in full. Consecutive tool calls share a single dim line with their names and counts. When you scroll up, the border tracks your position and **new below** appears if more messages arrive. Press **End** over the card to follow the latest messages again.

In the 3D terminal stream, the card uses your terminal’s font. Press **v** to switch to the picture version if your terminal draws the scene over the text.

To open a quiet session, press **s** in the fire and click a row, or use the arrow keys and **Enter**. A message confirms the result for six seconds. If Bonfire says a session is open in another tab, finish or close it there before clicking again. Bonfire checks for open Codex logs with `lsof` and uses the job ID from the Claude registry to attach to background Claude jobs. A failed command stays visible until you press **Enter**.

The browser’s active cards and **Quiet** list have the same controls. Sample sessions, custom feeds and replay cards cannot send replies.

| Session | What you can do on the card |
| --- | --- |
| Docked or hidden in Bonfire | Reply directly or click **1**, **2**, **3**, **Enter** or **Esc** to send a single key. A numbered prompt stays pinned above the quick keys and replaces the reply action. |
| Background Claude job | Sending a reply attaches the job in a hidden pane and waits up to eight seconds for an input prompt. |
| Codex in another tab | Send through `codex queue`. |
| Interactive Claude in another tab | An idle session offers **Move here**. A busy session stays in its original tab. |

**Move here** asks once before closing the idle Claude process in the other tab. Bonfire checks its identity and idle status again, then waits up to five seconds for the process to exit. If it stays alive, Bonfire stops the move. To inspect the process ID and resume command without sending a signal or contacting tmux, run `node split.mjs move --tool claude --id YOUR_SESSION_ID --dry-run` from the source folder. Add `--confirm-pid PID` to the dry run to verify that the same process is still eligible.

The reply limit is 4,000 characters. Bonfire removes control characters except tabs and line breaks. If a card’s destination changes before you send, reopen the card to check the session.

Bonfire uses a dedicated tmux socket and session named `bonfire`. Run `bonfire --no-panel` for a standalone terminal view. Automatic hosting also stays off inside another multiplexer, over SSH, in still mode and with explicit pixel graphics. Pressing **q** detaches the most recently active client. The fire exits when the last client leaves. Coding sessions keep running. Run `bonfire` again to bring the fire back.

From the source folder, `node split.mjs open --tool claude --id YOUR_SESSION_ID --dry-run` previews the command without contacting tmux. **Save your work before using `node split.mjs stop`**. It ends the Bonfire server and every coding session it is holding.

## Replay your own history

Run these from the source directory or use the installed `bonfire` command. The same flags work with `./Bonfire.command` on Mac.

```sh
node bonfire.mjs --replay busiest
node bonfire.mjs --web --replay busiest --speed 60
node bonfire.mjs --replay --speed 10
node bonfire.mjs --web --replay --from "$(node -p 'new Date(Date.now()-2*3600000).toISOString()')" --speed 30
node bonfire.mjs --replay busiest --summary
```

By default, replay covers the last hour at 30× speed, so an hour takes two minutes. The busiest option finds the highest-spend rolling hour in the preceding seven days. Use `--from` with an ISO timestamp in that period to play from a particular instant through the time of the scan. Include a timezone offset or Z for UTC, or omit the offset to use local time. The last example prints the selected interval and its spend.

Playback runs on a historical clock. Press **s** in the terminal to see the local replay time and speed. It starts with heat and fractional cents from preceding log entries and throws only charges that occur during playback. The counter always shows the selected rolling window ending at the playback time. The final frame stays open until you quit. The browser starts reading history when its first viewer connects. Replay uses your local logs. No recording is packaged with Bonfire.

## Use it

The terminal opens with the campfire filling the window. Click **1h**, **6h** or **24h** at the top right or press **1**, **2** or **3**. The highlighted button selects the time window. The in-scene counter shows the window total, even when you focus on one session. Press **s** for the session table or **?** for the controls. Press the same key again or Escape to close the overlay. Both overlays leave the scene and its animation in place.

The fire tracks what your sessions spend right now, not the window total. With one session spending $0.20 a minute, it burns down to embers.

![The same scene with one session spending $0.20 a minute: the fire has burned down to glowing logs and a single flame](images/ember.jpg)

| Key | Action |
| --- | --- |
| n or the + lantern | Start a new Claude or Codex session |
| s | Toggle the session table |
| ↑ ↓ or j k | Select a session, even with the table closed |
| Hover or p | Read the selected session |
| Wheel, Page Up / Down, Home / End over a card | Scroll three wrapped lines per notch, one page, or to the start or end |
| r in a preview | Write a reply on the card |
| v | Switch streamed cards between terminal text and the picture. Start with `BONFIRE_CARD=picture bonfire` if your terminal cannot layer text over the fire. |
| Enter, Shift+Enter, Esc while writing | Send, add a line, cancel |
| Escape | Dismiss the preview or close the current overlay |
| Click a lantern, label or row | Open or switch to that coding session |
| Enter in the sessions list | Open the selected session beside the fire |
| x in the fire | Hide the side panel and keep its session running |
| f or Enter with the list closed | Focus one session in the fire or return to the full view |
| 1 2 3 or ← → | Switch between one hour, six hours and a day |
| c | Copy the selected session's resume command |
| h | Hide or show lantern names and previews |
| m | Pause or resume animation while totals keep updating |
| d | Switch between sample and live data |
| g | Cycle the graphics mode |
| ? | Toggle help |
| q or Control-C | Detach this tab |

### 3D in the terminal

In Ghostty or kitty, Bonfire can render the browser scene using a headless installation of Chrome, Chromium, Edge or Brave. Each frame travels to the terminal through the [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/). The renderer uses an isolated temporary profile and a private pipe. Bonfire removes its temporary directory on exit.

With the side panel enabled, the launcher measures the terminal cells before tmux takes over. The renderer skips the file probe, places each frame at the fire pane's current corner and resizes it as the panel opens and closes. If the stream fails, the fire switches to text blocks and retries up to five times. Set `BONFIRE_LOG` to a writable file path to record stream failures. In standalone mode, Bonfire checks that the terminal can read an image file before starting the renderer.

The stream fits the image to whole terminal cells and leaves at least 4% of the height below the counter and its caption. It targets 22 frames per second, with a 30 fps rendering ceiling. It adjusts the resolution toward 1,280 KiB per PNG, starting at up to 1,450,000 pixels. Press **q** to quit. To measure a replay, run the following command in Ghostty or kitty. After you quit, the terminal prints the delivery rate, average PNG size, resolution and, when Chromium provides process timing, approximate CPU cores used by the browser.

```sh
BONFIRE_STATS=1 node bonfire.mjs --replay busiest --speed 30
```

When the standalone file probe, browser or WebGL is unavailable, Bonfire uses the pixel scene. Use `--graphics kitty` to force the pixel scene in an image-capable terminal or `--graphics hd` to request the 3D stream explicitly. Other terminals, remote shells and multiplexers default to two vertical pixels per cell. Use `--graphics ansi` for true color, `--graphics 256` for older terminals or `--still` for reduced motion. A 116 by 36 window works well. The fire needs 48 columns and 15 rows. A wider tab leaves more room for the coding session.

## Spend and turn alerts

Run `bonfire --alert 50` to save a $50 rolling hourly limit in `~/.bonfire/config.json` and exit. A live fire checks the setting every two seconds. Alerts are off until you set a limit. Use `bonfire --alert 0` to turn them off.

A notification and a toast appear when estimated spend across sessions reaches the limit from below, or when a session changes to **your turn**. The calculation always uses the last 60 minutes, including while you view six or 24 hours. Each session can generate one alert of each kind every five minutes. The initial scan, demos and replays stay quiet. macOS uses local desktop notifications. Other terminals use OSC 9 if supported.

## Local data

Bonfire looks for usage in `~/.codex/sessions` and `~/.claude/projects`. It uses the Codex session index and Claude session registry for titles and status. It respects `CODEX_HOME` and `CLAUDE_CONFIG_DIR` when set in the launching shell. You can append charges to `~/.bonfire/feed.jsonl` as one JSON object per line.

```json
{"ts":"2026-12-11T20:00:00Z","usd":0.42,"session":"nightly-eval","label":"Nightly eval"}
```

Live previews read backwards through at most 32 MiB of the main local transcript. Bonfire skips subagent logs and large attachment records. While the card is open, it checks for changes every two seconds and reads only the new bytes when a log grows. Only a numbered prompt can appear from a hosted pane’s live screen. Tool arguments and results are excluded from the transcript view. Messages may contain private text, so use demo mode for recordings. During replay, the preview follows the playback clock.

**Your turn** appears on a slowly pulsing lantern when a session with spend in the selected window has finished. Bonfire checks the Claude registry, the local `claude agents --json` listing and Codex task events. A new charge, an answer or 30 minutes ends the waiting state. An old listing by itself never lights a lantern.

The terminal shows four lanterns at most. Sessions with a priced charge in the last 120 seconds come first by spend rate, followed by the most recent turns waiting for you. Additional sessions share the **+N** marker. Colors and numbers match the rows in the sessions overlay. Quiet and unpriced sessions have no lantern.

Lantern names have room for up to 22 characters and an ellipsis marks a shortened name. The **s** overlay docks at the lower left and shows up to six sessions at once. Use the arrow keys to scroll, then press **Enter** to open the session or **f** to focus the fire and see its token count. Press **f** again to return to the full view. In the browser, active sessions have cards. Open **Quiet** for the compact list of other sessions.

**Money** flies only when a new charge arrives. Each session carries its own fractions of a cent. Bonfire makes change using $10, $5 and $1 bills, quarters, dimes, nickels and pennies. A 12¢ charge sends a dime and two pennies. If change would exceed 12 moving pieces, identical denominations travel in stacks. The scene limits moving money to 40 pieces. During spikes, it combines incoming change separately for each source and carries any remaining cents forward until space opens. Totals and heat update immediately. Activity with unknown prices contributes tokens only.

**Fire size** follows recent estimated spend. Each charge adds its cost to heat, which decays exponentially with a 75-second time constant. Dividing that heat by 1.25 gives the displayed dollars per minute. A logarithmic scale reaches its maximum at $12/min. Cold ashes are gray with a wisp of smoke. At $0.22/min the coals glow with an occasional brief lick of flame. At $0.75/min a small fire starts, and at $9/min the fire reaches inferno. A separate bed of coals decays with a ten-minute time constant.

**The counter** shows the estimated spend in the selected hour, six hours or day. The fire keeps the same heat across window changes. Bonfire scans the newest files first and follows new entries. Repeated responses in Claude transcript forks count once, attributed to the earliest created log containing that message ID.


Dollar totals are estimates at standard API list prices. Subscription plans, discounts and special processing tiers can change actual charges. The bundled rate table lives in `usage.mjs`. See [OpenAI pricing](https://developers.openai.com/api/docs/pricing) and [GPT-6.3 Astra pricing](https://developers.openai.com/api/docs/models/gpt-6.3-astra). Unknown models still appear with token counts. A star marks a partial estimate. Unpriced calls are excluded from dollars.

## Render review frames

The pictures in this README are review frames of sample sessions, made with `node tools/render-review.mjs --sessions --size=1504x867 inferno ember` and `node tools/render-review.mjs --cards --size=1504x867 hosted-card`, then saved as JPEG.

On macOS with Xcode Command Line Tools, run `node tools/render-review.mjs` from the project folder. It uses synthetic sessions, the app’s WebGL draw calls and the terminal overlay. It translates those calls for an offscreen OpenGL 4.1 software framebuffer and Core Graphics. No browser, window, local session data or network access is needed. The native renderer can take several minutes. Font rasterization and shading can vary slightly in Chromium.

Run `node tools/render-review.mjs --cards` to render `hosted-card.png`, `not-hosted-card.png`, `reply.png`, `quick-keys.png` and `scrolled.png`. The 1504 × 867 frames go in `dist/review/`, with the smaller frames in `905x680/` and `752x867/` below it. The compositor in `tools/composite-cells.mjs` draws the terminal cell runs in Menlo at the pane’s cell size. Actual terminal fonts and layering may vary. Add `--picture` to render the fallback instead.

Run `node tools/render-review.mjs --phase2` to include `your-turn.png`, `chooser.png`, `move-confirmation.png` and `tool-activity.png` at the two full-window sizes.

Run `node tools/render-review.mjs --phase1` for the five session review frames at both sizes. The files are `your-turn.png`, `hosted-card.png`, `not-hosted-card.png`, `reply.png` and `quick-keys.png`.

To check the hosted card beside a docked session, run `node tools/render-review.mjs --phase2 --size=752x867 hosted-card`. The image goes to `dist/review/752x867/hosted-card.png`.

The default run writes six 1504 × 867 PNGs to `dist/review/` and six 905 × 680 PNGs to `dist/review/905x680/`. Use `--size=905x680` or `--size=1504x867` to render just one size. The files are `cold.png`, `ember.png`, `campfire.png`, `inferno.png`, `five-dollar.png` and `tier-change.png`. Pass one or more names without extensions to render only those frames. Add `--quick` for half-size previews in `dist/proofs/`. Use `--sessions` to check the docked table and long lantern names in the same proofs folder.

```sh
node tools/render-review.mjs campfire five-dollar
node tools/render-review.mjs --quick ember inferno
node tools/render-review.mjs --sessions campfire
node tools/render-review.mjs --interaction campfire
node tools/render-review.mjs --preview campfire
```

## Build and test

Run `node tools/browser-preview.mjs && CHECK_PREVIEW=1 node --test` for reader, layout, offline demo and simulated streaming tests. Session tests use dummy commands and isolated sockets. Real tmux tests skip when tmux or local sockets are unavailable. For move tests, the test socket name starts with `bonfire-test-` and `BONFIRE_TEST_MOVE_PID` pins the one disposable child the test may signal. Run `python3 tools/terminal-check.py` on macOS or Linux for pseudo-terminal tests. Set `BONFIRE_CHECK_LIVE=1` to include local activity. Run `npm pack --pack-destination dist` after creating the dist directory to make the CLI archive.

The Mac build needs Xcode Command Line Tools, a build-time Node version with zlib.crc32, and a standalone Apple silicon Node runtime with its license. Set `NODE_RUNTIME` and `NODE_LICENSE` to the respective paths and run `tools/package-mac.sh`. The script creates an ad hoc development build. Use a Developer ID signing and notarization process for public distribution.

MIT. The bundled runtime has separate license notices in NODE-LICENSE.
