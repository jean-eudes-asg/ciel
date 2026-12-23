# Adding a pet

A pet draws the compact island. Ciel handles window placement, pointer input, dragging, throws, walks, notifications, permissions and timers. Contribute a pet through a pull request. The [cloud](../src/pets/cloud/) is a working example.

## Files and registration

1. Create `src/pets/<id>/`. Pick a unique lowercase id that starts with a letter and contains only letters, numbers and hyphens. **Never rename the id.** It lives in saved preferences. The empty string means no pet. Reserve `daily` for Pet of the day.
2. In `index.ts`, export a [PetDefinition](../src/pets/types.ts). Give it a name, a fixed `size` in logical pixels, optional controls, a pure `preview(options)` function that returns a fresh canvas, and a lazy loader such as `load: () => import("./draw")`.
3. In `draw.ts`, import your local CSS and export `create(): Pet`. Build one DOM tree and return its root as `el` alongside `step(dt, frame)`. Keep all drawing, CSS and animation state inside the pet folder.
4. Import the definition in [the registry](../src/pets/index.ts) and append it to the list. Keep the definition free of side effects. Settings keeps your preview still on hover. The separate pet window fits the same static preview into the body without stretching it. Only the island loads your live drawing and its stylesheet.
5. Add the same id to `PET_IDS` in [settings.rs](../src-tauri/src/settings.rs). Rust only enables floating mode for known pets. The [registry test](../tests/pets.test.mjs) checks that both lists agree.

Draw original art in code. Do not add images, fonts or sounds from elsewhere. Keep proper names as written. Mark descriptive names like Cloud and new labels with `N_("...")`, including choice labels. Check [strings.json](../src/i18n/strings.json) for an existing English key. For each missing key, add translations for the nine languages besides English in [extra.json](../src/i18n/extra.json), plus Turkish in [tr.json](../src/i18n/tr.json). English is the key.

## What a frame contains

`step` receives elapsed seconds and a plain [PetFrame](../src/pets/types.ts). Treat all inputs as read-only.

- `now` is the clock time, refreshed on the minute. `count` is the unread count and `notifying` means a card is open. `weather` is a sky and day flag, or null for missing or stale weather. Its optional `feels` is the apparent temperature in degrees Celsius.
- `playing` may be true with no audio data. `bands` is empty or holds nine levels from 0 to 1, bass first. Draw a still fallback with no levels.
- `attention` includes approval and question states. Show `status` as plain text. When `timer` is true, leave room for Ciel's clickable timer centered horizontally, starting 12 pixels below the vertical midpoint.
- `growth` is the fraction of the focus period completed, from 0 to 1. It holds still on pause and returns to 0 on a break. Use `frame.growth ?? 0` to start small, like Sprout.
- `velocity` is in physical pixels per second, positive right and down. `dragging`, `flying` and `strolling` describe motion. `landed` lasts one frame.
- `look` ranges from -1 to 1 on each axis, positive right and up. A distant pointer can change it. Use `hovered` for reactions that only happen over the pet.
- `moment` is a short reaction. Draw its `kind` at `progress` from 0 up to 1. Ciel supplies frames until the moment ends. Return to the resting pose when it disappears, even if interrupted before 1.
- `devicePixelRatio` is the display's pixel ratio. Draw canvases at it for a sharp pet.
- `reduced` requests a still pose. Stop motion immediately, including any wake or spring. Gate CSS motion with `prefers-reduced-motion: no-preference`.
- `options` contains just this pet's values. Each control needs a stable key, a translated label and a default. A `choice` maps stored values to translated labels. Set `pictures: true` to preview each value. A `range` has a minimum, maximum and optional unit. A `color` uses the palette and a `toggle` stores a boolean. A `text` control stores a trimmed string of up to 24 characters.

Ciel draws its pin button over the top-left corner of the pet's box, 36 pixels square. Keep the face and anything the user needs to see clear of it.

New options live under `petOptions[id]`. The cloud retains `cloudShape`, `cloudOpacity` and `pillColors.floating_cloud` for compatibility. Ciel owns the behavior switches.

The registry adds five shared controls. Leave these keys free.

- `nickname` replaces the display name when set. Draw `eyes` (`original`, `blue`, `green`, `amber`, `violet`) and `accessory` (`none`, `scarf`, `hat`, `phones`, `winter` for hat and scarf, `cozy` for headphones and scarf) in both preview and live drawing.
- `personality` (`calm`, `balanced`, `playful`) sets how often Ciel starts an idle reaction. With `habits` off, Ciel skips `habit`, `glance`, `rain`, `snow`, `cold`, `hot`, `dawn` and `dusk`. A stroke or tickle can still trigger `pet` or `tickle`. Ciel cancels reactions when hidden or interrupted. Respect reduced motion and leave scheduling to the host.

## Shared drawing helpers

- [pets/widgets](../src/pets/widgets.ts) provides `petWidgets("friend")` for the sky, badge, clock and status. Supply two canvases with `decorate(badgeBody, clockBody)` and call `sync(el, frame, react)` in `step`. Use `react` to start a short reaction when the data changes.
- [pets/accessories](../src/pets/accessories.ts) provides `adorn(ctx, options, mic, width, y, phones)` for a scarf, hat and optional microphone. Draw headphones yourself and pass `true` for `phones` to leave the hat off.

The island caches drawings. When it drops one from the cache it calls the optional `Pet.dispose()`. Use it to release resources. If you use the widgets, return `dispose: ui.dispose` to clean up their clock.

## Safety and idle cost

The island window can approve agent requests. A pet only updates its own drawing. Never read or change other DOM, add interactive controls, handle clicks, contact the network, play audio, use storage or call native APIs. Never import Tauri, `core/bridge`, `core/state` or action handlers.

The host sets `data-pet="<id>"` on your root. Start every selector, including each selector in a comma-separated list, with `[data-pet="<id>"]`. Prefix every keyframe name with `<id>-`, as in `@keyframes cloud-blink`. Keep styles inside the root. You can use `el.querySelector()` to find your own descendants. Do not walk up to the host or across to its other children.

Import only from your own folder, `../types` and the explicitly allowed drawing, animation and translation helpers in [the import test](../tests/pet-imports.test.mjs). This includes `core/anim`, `cloud/render-cloud`, `h` and `t`. Use literal relative paths. The checks help reviewers catch mistakes. They do not isolate a module from the rest of the window.

Return `true` only while the drawing needs another frame. Return `false` when it settles, even if music, a notification or an approval stays active. The host wakes the drawing for data and motion changes. Use finite CSS and Web Animations only. No repeating timers, polling, private frame loops or infinite animations. A resting pet should use zero CPU.

## Preview and tests

From the repository root, run `npx vite` and open [the pet preview](http://127.0.0.1:1420/dev/pets.html) in a browser. It uses simulated state and audio levels. Try each option, move the pointer, switch motion to flying and click Land. Check that the loop goes to sleep and that reduced motion stops it immediately.

Run the focused checks with

```sh
node --import ./tests/setup.mjs --test tests/pet-imports.test.mjs tests/pets.test.mjs tests/cloud-shapes.test.mjs tests/floating-island.test.mjs
```

The fake DOM runs every registered pet, checks that it settles within 300 frames at 60 Hz after movement stops, and checks reduced motion. The import test also checks every pet stylesheet for endless animation. Before submitting, run the full [contributing checks](../README.md#contributing).
