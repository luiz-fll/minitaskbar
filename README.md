# MiniTaskbar
<p align="center">
  <img width="425" height="240" alt="image" src="https://github.com/user-attachments/assets/eee65a4b-8a09-49cf-a44c-6c686ece41e8" />
</p>

A mini taskbar integrated into GNOME's top panel, inspired by the Windows 7
taskbar. Each eligible open window gets its own taskbar item; the focused window
is shown with an expandable pill containing its icon and title.

- Repository: <https://github.com/luiz-fll/minitaskbar>
- Extension UUID: `minitaskbar@luiz-fll.github.io`
- Target platform: **GNOME Shell 51** (GJS / ES Modules)

See `SPECIFICATION.md` for the functional specification and
`IMPLEMENTATION_PLAN.md` for the phased implementation roadmap.

## Status

Phases 0–11 are complete. The extension discovers and tracks eligible windows
across workspaces, maintains one authoritative ordered window array, renders
taskbar items with an animated focused pill, scrolling edge-faded title, hover
tooltip, click actions, keyboard accessibility, drag-and-drop reordering, and a
context menu. The layout dynamically distributes items between the taskbar and
an overflow menu, expanding the focused pill leftward with persistent array
reordering when needed. Open, close, pill, reorder, and overflow transitions
are animated and cancel safely on rapid changes. Standard context-menu labels
reuse GNOME Shell's translations and workspace names reuse Mutter's. User
ordering is persisted in GSettings so it survives the lock screen. A robustness
pass covers same- and different-application windows, multiple workspaces,
minimized and maximized states, dynamic titles, rapid lifecycle changes,
panel-width changes, and repeated enable/disable reloads. Monitor hotplug
remains unverified in the headless harness.

Documentation:

- `docs/ARCHITECTURE.md` — component overview, data flow, panel integration.
- `docs/WINDOW_TRACKING.md` — window filtering policy, tracker API and events.
- `docs/WINDOW_ORDERING.md` — the authoritative ordering model and persistence.
- `docs/TASKBAR_RENDERING.md` — pill, marquee, tooltip, interaction, overflow,
  animations, accessibility, and test coverage.
- `docs/ENVIRONMENT.md` — isolated test environments and their limitations.
- `docs/RELEASE.md` — packaging, release automation, and release checklist.
- Generated API reference: <https://luiz-fll.github.io/minitaskbar/> (expected
  URL; requires GitHub Pages to be enabled with GitHub Actions as its source,
  see `docs/RELEASE.md`).

## Project structure

```
.
├── .github/workflows/     Release packaging and GitHub Pages deployment
├── docs/                  Architecture, tracking, environment, release docs
├── schemas/               GSettings schema (window order persistence)
├── scripts/               Isolated test helpers
├── src/                   Extension source modules (packed into the extension)
├── tests/automation/      GNOME Shell automation test scripts
├── tests/support/         Isolated test client helpers
├── IMPLEMENTATION_PLAN.md
├── LICENSE
├── SPECIFICATION.md
└── README.md
```

## Requirements

Observed versions on the development host:

- GNOME Shell 51.2
- Mutter 51.2
- GJS 1.90.2
- `dbus-run-session`
- `gnome-shell-test-tool`
- `gnome-extensions`
- Node.js 20+ and npm (API documentation only)

## Development and testing

**Never test in the host's active GNOME session.** Do not restart the host
shell, enable development extensions in it, or modify its settings.

Run the headless test-environment smoke test (session/configuration
isolation, not a security sandbox):

```sh
./scripts/run-headless-test.sh tests/automation/smoke.js
```

The wrapper starts a headless GNOME Shell inside a private D-Bus session with a
temporary `HOME` and private `XDG_RUNTIME_DIR`, then cleans up on exit.

Pack the extension and run the automated phase tests
(`tests/automation/phase1.js` … `phase10.js`):

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase1.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase2.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase3.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase4.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase5.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase6.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase7.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase8.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase9.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase10.js
```

Localization is exercised in both target locales:

```sh
LANGUAGE=pt_BR ./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/localization.js
LANGUAGE=en ./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/localization.js
```

Additional automation scripts can be loaded the same way:

```sh
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/<script>.js
```

For interactive visual inspection, run the isolated nested GNOME Shell devkit:

```sh
./scripts/run-devkit-shell.sh
```

Optionally load an extension package inside it:

```sh
./scripts/run-devkit-shell.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip
```

See `docs/ENVIRONMENT.md` for environment details and known limitations.

## API documentation

JSDoc generates a browsable HTML API site from the source comments. It
complements the hand-written documents under `docs/`; it does not replace them.
The site is deployed to GitHub Pages on every push to `main` and is expected
at <https://luiz-fll.github.io/minitaskbar/> once Pages is configured.

Requirements: Node.js 20 or newer and npm.

```sh
npm install        # installs the pinned jsdoc/docdash dev dependencies
npm run docs       # or: ./scripts/generate-docs.sh
```

The generated site is written to `docs/api/index.html`. Configuration lives in
`jsdoc.json` and covers `extension.js` plus every JavaScript module under
`src/`. Generated documentation and `node_modules/` are gitignored and are not
included in the extension package. The Pages deployment publishes only
`docs/api`.

## Release

The extension is packaged with:

```sh
mkdir -p dist
gnome-extensions pack -f -o dist --extra-source=src .
```

The resulting
`dist/minitaskbar@luiz-fll.github.io.shell-extension.zip` contains only
`metadata.json`, `extension.js`, `stylesheet.css`, the GSettings schema, and the
JavaScript modules in `src/`. Documentation, tests, scripts, and the
specification are not shipped. `gnome-extensions install` compiles the schema.
See `docs/RELEASE.md` for the verified contents, the automated release
workflow, and the release checklist.

Install into a GNOME Shell 51 session (never the host session during
development) with:

```sh
gnome-extensions install --force \
    dist/minitaskbar@luiz-fll.github.io.shell-extension.zip
```

### Upgrading from the pre-rename build

The extension UUID and GSettings schema changed with the rename
(`gnome-minitaskbar@local` → `minitaskbar@luiz-fll.github.io`, and
`org.gnome.shell.extensions.gnome-minitaskbar` →
`org.gnome.shell.extensions.minitaskbar`). GNOME treats them as a different
extension and a different settings namespace: disable/remove the old build,
install the new one, and expect the persisted window order from the old schema
path not to be read. See `docs/RELEASE.md` for details.

## License

MiniTaskbar is distributed under the MIT License. See [LICENSE](LICENSE).

Copyright (c) 2026 Luiz F. L. L.
