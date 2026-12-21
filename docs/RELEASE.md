# Release preparation

Last verified on 2026-12-21 against GNOME Shell 51.2 and Mutter 51.2.

## Identity

| Item | Value |
|---|---|
| Repository | `minitaskbar` |
| GitHub | <https://github.com/luiz-fll/minitaskbar> |
| Extension UUID | `minitaskbar@luiz-fll.github.io` |
| Display name | MiniTaskbar |
| GSettings schema | `org.gnome.shell.extensions.minitaskbar` |
| Package | `minitaskbar@luiz-fll.github.io.shell-extension.zip` |

## Metadata

`metadata.json`:

```json
{
  "uuid": "minitaskbar@luiz-fll.github.io",
  "name": "MiniTaskbar",
  "description": "A mini taskbar integrated into GNOME's top panel that represents individual windows.",
  "url": "https://github.com/luiz-fll/minitaskbar",
  "shell-version": ["51"],
  "settings-schema": "org.gnome.shell.extensions.minitaskbar",
  "version": 1,
  "version-name": "0.1.0"
}
```

Required fields are present and valid JSON; `shell-version` targets GNOME Shell
51. The UUID is a globally unique id in `name@domain` form, so the package name
is derived from it.

## Build

```sh
mkdir -p dist
gnome-extensions pack -f -o dist --extra-source=src .
```

Output: `dist/minitaskbar@luiz-fll.github.io.shell-extension.zip`
(gitignored).

`gnome-extensions pack` automatically finds `schemas/*.gschema.xml` in the
source directory and includes it in the package; the schema is not compiled at
pack time.

## Verified package contents

The package contains only runtime files:

```
metadata.json
extension.js
stylesheet.css
schemas/org.gnome.shell.extensions.minitaskbar.gschema.xml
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

Not shipped: `docs/`, `tests/`, `scripts/`, `.github/`, `SPECIFICATION.md`,
`IMPLEMENTATION_PLAN.md`, `README.md`, `LICENSE`, `dist/`, logs, or any build
artifact.

Verify with:

```sh
unzip -l dist/minitaskbar@luiz-fll.github.io.shell-extension.zip
```

Every entry must be `metadata.json`, `extension.js`, `stylesheet.css`, the
schema XML under `schemas/`, or a `.js` file under `src/`.

## Install (isolated or user session only)

```sh
gnome-extensions install --force \
    dist/minitaskbar@luiz-fll.github.io.shell-extension.zip
```

Never install development builds into the host's active GNOME session during
development; use `scripts/run-devkit-shell.sh` instead.

## Automated release workflow

`.github/workflows/release.yml` runs when a GitHub Release is **published**
(`release: types: [published]`). It does not create a release.

1. Create and push a version tag, for example:

   ```sh
   git tag -a v0.1.0 -m "MiniTaskbar 0.1.0"
   git push origin v0.1.0
   ```

2. Create a GitHub Release associated with that tag in the repository UI
   (or with `gh release create v0.1.0 --title ... --notes ...`).
3. Publish the release.
4. The workflow checks out the release tag, installs the build dependencies,
   validates the schema, runs the packaging command above, validates the ZIP
   (required files, metadata UUID/schema, no development files), and attaches
   the ZIP to the triggering release with `gh release upload`.
5. Download the generated ZIP from the release assets.

The workflow needs only `contents: write`, which it uses through
`GITHUB_TOKEN` to upload the asset. A failed build or validation fails the
workflow before anything is uploaded.

## Documentation deployment

`.github/workflows/deploy-docs.yml` is independent of releases. It runs on
every push to `main` and can also be started manually (`workflow_dispatch`).
It installs Node.js 20 with `npm ci`, runs `npm run docs`, uploads `docs/api`
as a Pages artifact, and deploys it with the official Pages actions
(`actions/upload-pages-artifact` and `actions/deploy-pages`).

Manual GitHub configuration required once: in **Settings → Pages**, set
**Source** to **GitHub Actions**. The expected site URL is
<https://luiz-fll.github.io/minitaskbar/> (project Pages sites use
`https://<owner>.github.io/<repository>/`).

## Settings migration

The schema ID changed from `org.gnome.shell.extensions.gnome-minitaskbar`
(path `/org/gnome/shell/extensions/gnome-minitaskbar/`) to
`org.gnome.shell.extensions.minitaskbar` (path
`/org/gnome/shell/extensions/minitaskbar/`). This is a new settings namespace:
values stored under the old schema/path are **not** read automatically.

No migration code is provided. The only setting is the persisted window order,
whose values are `Meta.Window` ids that are only meaningful within one login
session, so there is nothing durable worth migrating. Users upgrading from the
old build start with an empty saved order and a deterministic stable-sequence
order. The extension UUID also changed, so GNOME treats the new build as a
different extension: disable/remove the old one before installing the new one.

## Test matrix

All automated tests run through `scripts/run-headless-test.sh` (isolated
headless GNOME Shell, private D-Bus, temporary HOME and runtime directory):

| Script | Area |
|---|---|
| `smoke.js` | Environment sanity |
| `phase1.js` | Extension lifecycle and panel placement |
| `phase2.js` | Window discovery, tracking, eligibility |
| `phase3.js` | Authoritative ordering model and persistence |
| `phase4.js` | Basic taskbar rendering, accessibility, icon size |
| `phase5.js` | Focus pill, marquee, tooltip |
| `phase6.js` | Clicks, context menu, workspaces, drag |
| `phase7.js` | Overflow menu |
| `phase8.js` | Dynamic layout and pill expansion |
| `phase9.js` | Coordinated animations |
| `phase10.js` | Robustness and reload cycles |
| `localization.js` | Context-menu labels in `en` and `pt_BR` |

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
- [x] MIT LICENSE present and linked from the README.
- [x] Release and documentation workflows defined.
- [ ] Enable GitHub Pages with **GitHub Actions** as the source.
- [ ] Rename the GitHub repository to `minitaskbar` and update the local
  `origin` remote URL if it still points at the old name.
- [ ] Optional: interactive visual pass in the Mutter Devkit.
- [ ] Optional: tag/version bump for a public release.
