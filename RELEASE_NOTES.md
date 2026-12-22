# Chromatic 0.3.0

- New `chromatic` command, so scripts and AI agents can list, view, create, edit, delete and launch profiles. The installer adds it to your user PATH; open a new terminal after installing and run `chromatic help`. Add `--json` for structured output. See **Command line** in the README.
- The command line leaves hidden profiles out and never prints proxy passwords. Deleting a profile keeps its browser data on disk.
- If a profile changes while you have it open in the editor, Chromatic now asks you to reopen it instead of overwriting the newer settings.
- A Windows sign-in start no longer opens the manager when Chromatic is already running.

## Install

Download `Chromatic.Setup.0.3.0.exe` and optionally verify it against `SHA256SUMS.txt`. Install over the existing version; settings, profile references, and browser data remain in place.

The build is unsigned and has no automatic updater. Keep Chromatic running while using its proxy forwarding. See `VERIFICATION.md` for test results and limitations.
