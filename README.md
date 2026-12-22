# Chromatic

A browser profile manager and launcher for Windows. Keep separate Chrome, Edge, Brave and Chromium profiles for work, clients and personal browsing, and open any of them from a global hotkey. Each profile can have its own proxy, labels and startup pages. Hidden profiles are behind a PIN, and you can fork profiles and clean their caches safely. Built with Electron, TypeScript and React.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/manager-dark.png">
  <img src="docs/screenshots/manager.png" alt="Chromatic profile manager listing Chrome, Edge and Brave profiles with labels, favorites and launch buttons" width="820">
</picture>

Press **Ctrl+Alt+Space** anywhere to search and launch a profile:

<img src="docs/screenshots/launcher.png" alt="Chromatic quick launcher searching profiles by name and label" width="520">

## Install

Download the latest **Chromatic.Setup.<version>.exe** from the [releases page](https://github.com/imlokesh/chromatic/releases/latest). The per-user installer registers `.chromatic` references and their **Open** and **Edit profile** Explorer actions. On Windows 11, Edit profile may be under **Show more options**.

The build is unsigned; Windows may show an unknown publisher. Install new releases over the existing version. There is no automatic updater. Uninstalling preserves browser data and app settings.

Chromatic starts minimized to the tray when you sign in to Windows. Turn this off in **Settings → Launcher**.

## Everyday use

- **Ctrl+Alt+Space** opens the quick launcher. Search names, labels, or browsers; use arrows and Enter. Hidden profiles never appear here.
- Create an isolated profile or use **Find existing**. Manual Chromium folders use the **User Data root** plus a subfolder such as `Default` or `Profile 1`.
- A supported system-default browser is preferred; otherwise the first detected Chromium browser is preselected. Chrome, Edge, Brave, and Chromium are detected at standard Windows locations. Add custom Chromium executables in **Browsers**.
- Use multiple **labels**, filter by label, or group the manager by label. Profiles can appear in multiple groups; bulk actions count them once.
- **Duplicate** copies settings into a fresh, empty browser profile. **Fork** copies settings and persistent browser data to an independent folder, excluding disposable caches. Both let you name the result. Hidden profiles remain hidden; favorites and recent-use history reset.
- Fork requires the source browser closed, including background processes. It copies the selected profile and `Local State` encryption metadata, not sibling profile directories. Some browser-bound credentials or website sessions may require signing in again. Local extension folder references remain references.
- **Storage** measures profile sizes and disposable cache without changing files. Total profile size includes cache. Root-level shared files are counted once; shared subdirectories are excluded. Partial scans are identified. Sizes can change while browsers run.
- **Review cleanup** opens the cache preview. Close the relevant browser and explicitly confirm deletion. There is no automatic cleanup.
- Action menus also offer edit, favorite, hide, export, and slim. Exported `.chromatic` files contain a stable local ID, not browser data or credentials.

## Command line

The installer adds a `chromatic` command to your user PATH, so scripts and AI agents can manage profiles. Open a new terminal after installing.

```text
chromatic list --label work --json
chromatic view "Client A"
chromatic create --name "Client A" --browser "Google Chrome" --label work --url https://example.com
chromatic edit "Client A" --name "Client B" --flag=--mute-audio --proxy socks5://user@proxy.example:1080
chromatic launch "Client B"
chromatic delete "Client B"
chromatic browsers
chromatic help
```

- Name a profile by its ID or its full name. A name shared by several profiles is refused; use the ID.
- `--json` prints results as JSON, and errors as JSON on standard error. Exit codes are 0 for success, 1 for a failed command and 2 for a command line that was not understood.
- `edit` changes only the options you give. `--label`, `--url`, `--flag` and `--extension` replace the whole list; `--clear labels` empties one.
- `--input -` reads the fields as JSON from standard input. Always use it for values containing `&`, `|`, `%`, `^` or quotes, such as many URLs. Even inside quotes, PowerShell passes `&` to `.cmd` commands in a way that cuts the value short and runs the rest as a command. Windows PowerShell 5.1 replaces accents and other alphabets with `?` when it pipes text; run `$OutputEncoding = [Text.UTF8Encoding]::new($false)` first, or pass a file with `--input`.
- Proxy passwords are not accepted as arguments. Send them with `--proxy-password-stdin`, or as `proxyPassword` in JSON input. They are never printed back.
- `delete` removes the profile from Chromatic and prints where its browser data remains.
- `launch` succeeds once Windows has started the browser, before its window is ready.
- Hidden profiles are not available from the command line, even while they are unlocked in the manager. Creating a profile at a hidden profile's browser data location still fails, which can reveal that the location is in use.

Commands run inside the Chromatic app, which starts in the tray if it is not running. They reach it through a named pipe, and both sides check a secret kept in `%LOCALAPPDATA%\Chromatic\cli.json` before anything is sent. Any program running as your Windows user can use the command line, just as it can already read your settings file.

## Proxies

The editor supports HTTP/HTTPS proxies with Basic authentication and SOCKS5 with optional username/password. Passwords are protected for the current Windows account using Electron `safeStorage` and omitted from snapshots, exports, browser arguments, and logs. Leaving a saved password field blank keeps it; use **Remove saved password** to clear it.

Chromatic runs a loopback forwarding service for configured proxies. Keep it running in the tray while using proxied profiles. Quitting stops these connections; the app asks before doing so. Browser restart is required after settings change or interrupted forwarding. Profiles inside one shared User Data root cannot use conflicting proxy/launch settings in the same running instance; Duplicate creates an isolated alternative.

**Test proxy** requests `https://api.ipify.org?format=json` through the same forwarding implementation and displays public IP, elapsed request time, and timestamp. Tests are manual, cancellable, and time out after 15 seconds. Failed upstream connections do not fall back to direct forwarding. TLS verification stays enabled; SOCKS5 destination hostnames are resolved upstream.

This is a browser web proxy, not a system VPN. It does not promise to route every browser protocol or other applications' traffic. The loopback service is available to local processes while active. NTLM/Kerberos, PAC rules, and custom bypass lists are not included.

## Data and privacy

Settings live at `%LOCALAPPDATA%\Chromatic\settings.json`; managed profiles normally live under `%LOCALAPPDATA%\Chromatic\Profiles\<UUID>`. Existing profiles stay in place. Removing a registration never deletes browser data.

Upgrading from 0.1 preserves `settings.v1.backup.json`, migrates tags to labels, and archives Firefox registrations in `archived-firefox.json`. Firefox is no longer supported; its browser data is untouched. Unsupported old proxy strings are kept for review rather than silently changing routing.

Slimming only removes verified Chromium disk/code/GPU caches. Cookies, credentials, keys, sessions, bookmarks, history, extensions, preferences, local storage, IndexedDB, service workers, and offline site storage are preserved. Cleanup skips linked, changed, locked, or uncertain files. All processes matching the browser executable name must be closed. Caches rebuild; slimming does not guarantee better browsing speed or indefinite website sessions.

The PIN gates access **inside Chromatic**. Hidden profiles require unlocking for launch, editing, exporting, copying, labels, and storage operations. Locking cancels unfinished private operations and clears private UI state. The PIN does not encrypt browser data or prevent direct filesystem access by the same Windows user. There is no PIN recovery.

## Development and verification

Windows x64, Node.js 22+, npm, and Git are required.

```text
npm ci
npm test
npm run build
node scripts/smoke.cjs
node scripts/features-smoke.cjs
node scripts/cli-smoke.cjs
npm run test:performance
node scripts/launch-browser-smoke.cjs
node scripts/fork-browser-smoke.cjs
node scripts/proxy-live-smoke.cjs
npm run package
```

Electron/browser tests use disposable profiles, never real user data. The live proxy test contacts ipify through a local authenticated fixture; other proxy tests use local servers. `tests/localhost-{cert,key}.pem` are public self-signed localhost test fixtures, not production credentials. Screenshots go in ignored `artifacts/`. The README images in `docs/screenshots/` come from `node scripts/readme-screenshots.cjs`, which uses invented demo profiles. Close any running Chromatic first so its hotkey doesn't clash. Set `CHROMATIC_SMOKE_EXE` to an installed executable to test that package with the Electron smoke scripts.

The performance suite runs the development build with 1,000 profiles, delayed in-use checks, simulated browser failures, and a many-file fork. It measures launcher opening and dismissal, checks that long lists render in pages and still reach every profile, and exercises background launch recovery without starting real browsers. The launch browser test starts a real headless Chrome or Edge through Chromatic with a disposable profile to verify running-folder detection.

Launching decides whether a browser data folder is already in use from the lock file Chromium holds while running, which takes about a millisecond. Right after Chromatic starts a browser for the same folder, or when the lock cannot be read, it falls back to reading process command lines. Fork and cleanup confirm the browser is closed before starting, keep checking in the background while they work, and fork checks once more before publishing the copy.

After a build, `npm run cli -- list` runs the command line from the source tree. It talks to whichever Chromatic is running for your Windows account, including an installed one.

`npm run dev:app` builds and launches Electron; `npm run dev` serves only the renderer. Installers go under `release/`. Windows CI runs unit tests, builds, exercises the manager, feature and command line smoke scripts, and packages installer artifacts.

`electron/` owns validated IPC, persistence, Windows integration, copy/cleanup safety, proxy services, and diagnostics. `shared/` defines serializable interfaces and search. `src/` is a sandboxed React renderer with no Node access. New operations are cancellable and use profile IDs across IPC.

Releases contain the installer, blockmap, and SHA256 checksums. Signing, automatic updates, userscripts, managed browser downloads, cloud sync, workspaces, and backup/restore are not included. The SVG icon is original project artwork.
