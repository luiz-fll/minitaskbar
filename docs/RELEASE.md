# Release preparation

Last verified on 2026-12-20 against GNOME Shell 51.2 and Mutter 51.2.

## Metadata

`metadata.json`:

```json
{
  "uuid": "gnome-minitaskbar@local",
  "name": "Mini Taskbar",
  "description": "A mini taskbar integrated into GNOME's top panel that represents individual windows.",
  "shell-version": ["51"],
  "version": 1,
  "version-name": "0.1.0"
}
```

Required fields are present and valid JSON; `shell-version` targets GNOME Shell
51. The `@local` UUID is appropriate for a local development release. A public
submission would need a globally unique id and would also update the UUID used
by the tests and documentation.

## Build

```sh
mkdir -p dist
gnome-extensions pack -f -o dist --extra-source=src .
```

Output: `dist/gnome-minitaskbar@local.shell-extension.zip` (gitignored).

## Verified package contents

The package contains only runtime files:

```
metadata.json
extension.js
stylesheet.css
schemas/org.gnome.shell.extensions.gnome-minitaskbar.gschema.xml
src/animations.js
src/marqueeLabel.js
src/overflowMenu.js
src/taskbar.js
src/taskbarIndicator.js
src/windowButton.js
src/windowContextMenu.js
src/windowOrder.js
src/windowTracker.js
```

`gnome-extensions install` compiles the schema into
`schemas/gschemas.compiled` inside the installed extension directory; the
compiled file is not part of the source tree or the package.

Not shipped: `docs/`, `tests/`, `scripts/`, `SPECIFICATION.md`,
`IMPLEMENTATION_PLAN.md`, `README.md`, `dist/`, logs, or any build artifact.

Verify with:

```sh
unzip -l dist/gnome-minitaskbar@local.shell-extension.zip
```

Every entry must be `metadata.json`, `extension.js`, `stylesheet.css`, or a
`.js` file under `src/`.

## Install (isolated or user session only)

```sh
gnome-extensions install --force \
    dist/gnome-minitaskbar@local.shell-extension.zip
```

Never install development builds into the host's active GNOME session during
development; use `scripts/run-devkit-shell.sh` instead.

## Test matrix

All automated tests run through `scripts/run-headless-test.sh` (isolated
headless GNOME Shell, private D-Bus, temporary HOME and runtime directory):

| Script | Area |
|---|---|
| `smoke.js` | Environment sanity |
| `phase1.js` | Extension lifecycle and panel placement |
| `phase2.js` | Window discovery, tracking, eligibility |
| `phase3.js` | Authoritative ordering model |
| `phase4.js` | Basic taskbar rendering |
| `phase5.js` | Focus pill, marquee, tooltip |
| `phase6.js` | Clicks, context menu, workspaces, drag |
| `phase7.js` | Overflow menu |
| `phase8.js` | Dynamic layout and pill expansion |
| `phase9.js` | Coordinated animations |
| `phase10.js` | Robustness and reload cycles |

Interactive visual inspection is done with `scripts/run-devkit-shell.sh`.
Pointer gesture delivery and monitor hotplug cannot be automated in the headless
harness; see `docs/ENVIRONMENT.md` and `docs/ARCHITECTURE.md` for the complete
limitation list.

## Release checklist

- [x] Metadata valid and targets GNOME Shell 51.
- [x] All documented phases implemented.
- [x] Architecture, filtering, ordering, rendering, environment, and release
  documentation written.
- [x] Known limitations documented.
- [x] Package contains only runtime files.
- [x] Automated phase tests pass in the isolated environment.
- [x] No development-only files in the package.
- [ ] Optional: interactive visual pass in the Mutter Devkit.
- [ ] Optional: tag/version bump for a public release (and unique UUID).
