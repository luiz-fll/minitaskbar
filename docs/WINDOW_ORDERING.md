# Authoritative window ordering

Last verified against GNOME Shell 51.2 and Mutter 51.2 on 2026-12-20.

## Purpose

`WindowOrder` (`src/windowOrder.js`) owns the single authoritative ordered array
of eligible windows for the taskbar. The main taskbar, overflow menu, layout
calculations, and future animations consume this model instead of maintaining a
separate logical or visual ordering.

The model tracks window membership and order only. It does not know which
entries fit in the main taskbar, which are in overflow, or how focus pills are
rendered; those decisions belong to layout and visual components.

## Initial ordering

`Meta.Display.list_all_windows()` is used for discovery but is explicitly
documented as returning windows in no particular order.
`Meta.Display.get_tab_list()` is most-recently-used order, not creation order,
and is not used.

`WindowOrder` therefore seeds its initial order once from `tracker.entries`
sorted by:

1. `Meta.Window.get_stable_sequence()` ascending;
2. `id` ascending as a deterministic tie-breaker.

Mutter assigns `stable_sequence` as a monotonically increasing unique integer
when each `MetaWindow` is constructed, before it is managed or emitted through
`window-created`. It is unaffected by focus, title, workspace, or stacking
changes. Sequence gaps are expected because every Mutter window consumes a
sequence, including ineligible and override-redirect windows.

The order is sorted **only during initial seeding**. Re-sorting later would
discard drag-and-drop, overflow activation, and leftward pill expansion
operations. A previously ineligible window that later becomes eligible is
appended at that time rather than inserted by its old creation sequence.

On extension re-enable, a fresh `WindowOrder` is created. It seeds from the
current tracker snapshot in stable-sequence order and then applies the
persisted order (see below).

## Persistence across session-mode transitions

GNOME Shell switches to the `unlock-dialog` session mode when the screen locks
and disables extensions that do not declare that mode in `session-modes`
(`js/ui/extensionSystem.js` `_extensionSupportsSessionMode`). The extension is
therefore destroyed on lock and re-created on unlock, which would discard an
in-memory order. Instead of keeping the extension running on the lock screen,
`WindowOrder` persists explicit ordering changes.

- Schema: `org.gnome.shell.extensions.minitaskbar`, key `window-order`
  (`as`, default `[]`), from `schemas/*.gschema.xml`. The schema ID changed
  with the project rename; settings under the previous
  `org.gnome.shell.extensions.gnome-minitaskbar` ID are not read (see
  `docs/RELEASE.md`).
- The extension passes `this.getSettings()` into `WindowOrder`. A missing or
  broken schema only disables persistence; the taskbar still works.
- Values are `Meta.Window.get_id()` strings. Ids are stable for the lifetime of
  a window within one login session, which is exactly the lock/unlock
  lifetime. They are not meaningful after logout.
- On restore, unknown, stale, and duplicate ids are ignored. Saved entries that
  exist keep their saved relative order; all other entries follow in
  stable-sequence order. Stale values are dropped the next time the order is
  saved.
- Saves are debounced (250 ms) so drag updates do not write per frame, and a
  pending save is flushed synchronously in `destroy()` (lock or disable).

## Initialization and lifecycle contract

`WindowOrder` connects its tracker `window-added` and `window-removed`
listeners before synchronously reading `tracker.entries`. Because GJS is
single-threaded, no tracker event can interleave between subscribing and the
snapshot read. Initial seed entries do not emit `window-added`; consumers
attach to the ordering model and synchronously seed from `order.entries`.

The extension creates resources in dependency order and destroys them in
reverse order:

1. `WindowTracker`
2. `WindowOrder`
3. visual taskbar components (in later phases)

`WindowOrder.destroy()` unsubscribes from the tracker, clears its ordered
entries, and is idempotent. `WindowTracker.destroy()` is intentionally silent,
so dependent components must be explicitly destroyed before the tracker.

## Ordering rules and operations

- A newly eligible window is appended to the end.
- A closed or newly ineligible window is removed; remaining entries shift to
  fill the gap.
- Focus changes do not alter order.
- `moveToFront(id)` moves an entry to index 0. It implements activation from the
  overflow menu and is a no-op when the entry is already first.
- `moveToIndex(id, targetIndex)` moves an entry to an explicit final position
  for drag-and-drop reordering. The pointer drag gesture lives in
  `WindowButton`/`Taskbar` (Phase 6) and commits through this method, so the
  model remains the only ordering source. Unknown ids, non-integer or
  out-of-range indices, and same-index moves are rejected without mutation.
- `displaceForLeftExpansion(focusedId, precedingCount)` performs the persistent
  operation required when the focused pill must expand to the left. The taskbar
  layout decides the count and calls it; the model performs the reordering.

### Leftward pill expansion

Given a focused entry at index `i` and a count `k` of immediately preceding
entries to displace (clamped to `0..i`):

1. Split the preceding entries into the remaining prefix and the `k` displaced
   entries, preserving both relative orders.
2. Keep the entries following the focused entry as the suffix.
3. The new order is:

   `prefix + [focused] + suffix + displaced`

For `A B C D` with `C` focused:

- Displace one item: `A C D B`.
- Displace two items: `C D A B`.

The operation is a real mutation of the authoritative array and persists after
the pill retracts. A zero count or a focused entry already at index 0 is a
no-op.

## API

Getters:

- `active` — whether the model is active and not destroyed.
- `entries` — a shallow copy of the current ordered `WindowEntry[]`.
- `length` — number of ordered entries.

Lookups:

- `indexOf(id)` — current zero-based position, or `-1`.
- `getEntryById(id)` — `WindowEntry` or `null`.

Operations:

- `moveToFront(id)` → `boolean`.
- `moveToIndex(id, targetIndex)` → `boolean`.
- `displaceForLeftExpansion(focusedId, precedingCount)` → `boolean`.
- `destroy()` — idempotent teardown.

All mutations and the array returned by `entries` are owned by the model.
Consumers must not mutate the returned array or themselves call tracker methods
to simulate ordering.

Events:

- `window-added(entry, index)` — a newly eligible entry was appended.
- `window-removed(entry, oldIndex)` — an entry was removed.
- `window-moved(entry, oldIndex, newIndex)` — one entry moved by
  `moveToFront` or `moveToIndex`.
- `left-expansion-applied(focusedEntry, oldIndex, newIndex, displacedEntries)`
  — the persistent left-expansion operation ran. `displacedEntries` lists the
  displaced entries in their preserved relative order.

No-op and rejected operations emit no events. Duplicate `window-added`
notifications for an id already present are ignored, and unknown removals are
ignored, keeping membership by stable window id idempotent.

## Tests

`tests/automation/phase3.js` runs inside the isolated headless GNOME Shell:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase3.js
```

It covers:

- initial seeding of pre-existing windows in `stableSequence` order;
- appending a newly opened window and removing/shifting a closed window;
- preserving order across focus changes;
- overflow-style activation moving a window to the front;
- drag-and-drop movement and rejected/no-op operations;
- leftward expansion with one, multiple, and clamped displacement counts,
  including preservation of displaced relative order;
- event payloads and no events for rejected operations;
- teardown on disable, restoration of the persisted order on re-enable, and
  reconciliation of stale/duplicate persisted ids.
