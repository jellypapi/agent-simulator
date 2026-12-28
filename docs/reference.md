# Agent Simulator reference

Pi Roam and the portable plugin share the same device engine. They differ in how they display the screen, authorize access and end a task.

## Pi Roam controls

Open the simulator from the conversation's **+** menu or the command palette. Select iOS or Android, then choose a device. Selecting a running device opens its feed. A powered-off device waits for you to start it.

- **Input:** Tap, hold, drag, scroll or type. If the agent is driving, take control first. For text input, focus a field on the device and use the keyboard button. This may use the device clipboard. Press **Esc** to hand control back.
- **Screenshots:** The camera saves a full-resolution PNG. The paperclip adds it to the current draft without sending it. Attachments require file upload permission for that session.
- **Display:** The overflow menu lets you pause the stream, refresh the device list, toggle the frame, switch apps or wake Android. Closing or hiding the pane stops its feed. Multiple viewers of the same device share one stream.
- **End of a run:** Pi returns the agent's control on completion, failure or cancellation. A pane the agent opened stays live for 15 seconds, then pauses unless you keep watching or take control. A pane you opened yourself stays active.

## Agent tools

In Pi Roam, enable the `ruah__simulator__tools` tools for a session working on the Mac. The browser requires owner access, and each agent request must come from the session's own worker with Work permission on that Mac.

1. Build the app before connecting. Call `list({})` and choose a dedicated device.
2. Use `connect({id})` for your running device. For a cold iPhone UI check, prefer `start: "light"` on the selected template (SimSlim, iOS 18.5+). Install on the returned `serial` and use the returned `id`, **not** the template, for input and reconnection. For existing apps or final validation, request `start: "standard"` on the original.
3. Send a gesture, for example `act({id, gesture: {kind: "tap", x: 0.5, y: 0.3}})`. Confirm the result with `capture({id})`. A successful input call confirms a helper acknowledgement, not the app’s response. Check before repeating an action.
4. Call `release({id})` as soon as testing ends. Pi tracks runs separately, including subagents, so a late release cannot affect the next run.

[Portable tools](../plugins/agent-simulator/README.md) also require the `lease` from `connect` for input, capture and release. Their local viewer uses private pipes. The portable plugin does not assume the host sends a notification when an answer ends.

### iPhone input and Device Hub

Use the simulator pane instead of opening Xcode’s Device Hub during a test. For Exact, run with `EXACT_SHOW_SIMULATOR=0`. On Xcode 27, Device Hub can take over a simulator’s input even when its window is hidden. The helper may still acknowledge gestures that the app never receives.

On a fresh boot started by this plugin, it checks for the conflict before handing out the device. Only then, under the original boot’s ownership lock, it can run Baguette’s repair. This restarts SpringBoard. On an already running phone the plugin **never** runs that repair automatically: it leaves the screen available and reports the conflict on input. Save any work and restart only your own affected simulator from the pane. Do not quit Device Hub globally or restart someone else’s device.

## Device ownership and cleanup

Local processes use OS locks to prevent simultaneous control. A device stays reserved while warm. Reconnecting through the same process cancels shutdown. To use it from a different host, wait for shutdown. The locks cannot block independent `adb` or `simctl` commands. Always name a specific device and respect human takeover.

- The engine starts at most one virtual device per platform at a time and allows up to three private APK previews. It defers startup under memory pressure or heavy system load.
- After the last viewer and lease leave, normal idle limits are 30 seconds for an APK preview, 180 seconds for either iPhone mode and 120 seconds for Android. A lost worker's lease expires after three minutes of inactivity without adding another full warm period.
- During short rebuilds, release control and reconnect to the same booted iPhone by its returned ID. This avoids repeating startup work, including system snapshot writes. The idle window keeps the device in memory, not a live agent lease. Shutdown does not erase apps, sign-ins or device caches.
- For a final pass, the same agent session can explicitly start the original iPhone after releasing its light copy. The copy must be idle and unwatched. This ends its warm period, not its stored profile. A person taking control or a different session using the copy cancels this shortcut. Never switch by shutting down other devices.
- On supported SDKs, an Android emulator booted by the agent pauses its virtual CPU after three idle seconds. Pausing saves CPU time, not RAM. The engine wakes it before reuse and never pauses an externally started emulator.
- Shutdown targets only devices the plugin started. The engine checks process identity and start time. Memory figures estimate macOS process footprint, including compressed or swapped memory, not a change in physical RAM.

## Light mode

**iOS:** The Pi pane preselects Light for supported iPhones that are off. Selecting Standard uses the original phone. Light creates a separate, reusable iPhone profile with the same device type and runtime. It does not copy apps or data. SimSlim reduces background services, so use standard mode to verify notifications, synchronization, search or background behavior. Shutdown keeps the profile. Remove only the matching `Roam · …` device in Device Hub if you no longer need it.

**Android:** The emulator opens the AVD read-only at its original resolution. It requests two CPU cores, 1,280 MiB of memory and 30 Hz, with cameras disabled. Apps installed during the session and other changes disappear at shutdown. Both Android modes run without an emulator window or audio.

## APK safety

Use the Android preview picker in Pi Roam or supply `apk` and `ownBuild: true` to `connect`. The agent can only open its own trusted build inside the session's project. The picker requires confirmation before running a selected file. The limit is one APK up to 512 MiB. App bundles, split APKs and x86-only native libraries are unsupported.

[apksim](https://github.com/aglose/apksim/releases/tag/v0.105.0) runs app code locally. Its sandbox and file checks do not make untrusted downloads safe. Preview disables external networking and autofill. WebView is off by default. Opting in uses WebKit rather than Android Chromium and allows access to localhost. There is no adb serial or Google Play services. Screen dimensions can differ. See [preview limitations](https://apksim.dev/latest/limitations/).

Use a standard emulator to verify sign-in, notifications, browser behavior or pixel accuracy. Closing a preview removes its temporary copy and state, not saved screenshots or draft attachments.

## Development

- The native Pi entry point lives at the repository root. The [portable entry point](../plugins/agent-simulator/server.ts), [device engine](../plugins/agent-simulator/core/) and [native sources](../plugins/agent-simulator/native/) ship together in the portable package.
- The root scripts install helpers under `~/.local/share/pi-roam-simulator`. Run `bash build-encoder.sh` to rebuild them without downloading external tools. AXe is optional for iOS rotation detection. After Xcode updates, check for [Device Hub input conflicts](https://github.com/tddworks/baguette/issues/77).
- For development, use Node.js 26.15.1 or later and the matching Pi Roam 1.10.0 development packages. If the version is unavailable on npm, follow the [local release guide](https://github.com/earendil-works/pi/blob/00c9e926bd51bcc1143cad579d745a812913dd27/apps/roam/docs/writing-plugins.md). Run `npm run check` and `npm test` once dependencies are available.
- Test with an isolated Pi and dedicated devices. `RUAH_SIMULATOR_HOME` overrides the Mac home directory for tests. `RUAH_SIMULATOR_DEVICES` filters standard devices by comma-separated UDIDs and AVD names. Leave both unset for normal use.
