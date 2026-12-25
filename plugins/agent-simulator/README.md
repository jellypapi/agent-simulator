# Agent Simulator

A self-contained [Agent Plugins 1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md) package for **local** iOS Simulator, Android Emulator and trusted APK previews. No Pi runtime or npm install required. [Pi Roam is also supported natively](https://github.com/klaroworks/agent-simulator#pi-roam-네이티브), with a conversation side pane and draft attachments.

## Setup

Use Apple Silicon macOS, Node.js 24.12 or newer, Xcode with an iPhone runtime, Android SDK with an arm64 AVD, Homebrew jpeg-turbo and the GitHub CLI. AXe is optional for iOS orientation. Review the scripts before running `bash native/install-native.sh` once from this folder. The scripts install pinned external tools and compile the local helpers, including the optional AppKit viewer. To rebuild just the helpers, run `bash native/build-encoder.sh`.

Follow the [host installation instructions](https://github.com/klaroworks/agent-simulator#설치) for Codex or Cursor. If your host supports folder imports, select **this folder** (not the Pi repository root). It includes the complete engine, native helper sources, MIT license and notices. It uses no symlinks or imports into a parent checkout.

- `plugin.json`, `mcp.json` and `skills/device-test/SKILL.md` are the portable interface. The server uses stdio. No HTTP listener or persistent daemon is needed.
- `.mcp.json` is an alternate entry point for clients that only recognize the older layout. Do not register a second copy of the same tools.
- The package uses the common 1.0 interface rather than assuming every host implements 1.1 hooks. End each task with `release`, even on failure. Keep credentials, user data and unrelated devices out of tests.

## Device workflow

1. Ask for `list`. Check the reported missing tools and pick a dedicated virtual device. Build first; do not select a device in another task.
2. Call `connect` with its exact `id`. To boot, add `start: "standard"` for fidelity or `"light"` for a disposable UI check. To show the optional local window add `viewer: true`. **Take control** blocks agent input and screen capture. **Hand back** returns control. Closing or hiding the viewer stops its feed.
3. Keep the returned `id` and `lease` for this task. Only a real simulator or emulator returns a `serial`. Use that serial, not a default device, for your own app's build/install tools.
4. Send `act` with the pair and a `gesture`, for example `{"kind":"tap","x":0.5,"y":0.75}`. Coordinates are normalized to the upright screen. `swipe` also takes `to:{x,y}` and `ms` (50–2000). Other gestures are `button`, `key` and `text`. Use `capture` with the pair for a single PNG sent to the model. Never poll it. Live frames go only to the local viewer.
5. Call `release` with that pair. Reconnect for each new task. A stale lease cannot drive or release a later task. The host process also cleans up on disconnection. A lease expires after three minutes without a device action; a host may keep the stdio process alive across prompts. A manual viewer can keep control; an unattended review window closes after 15 seconds.

The engine uses a per-device lock across local processes. One stdio connection holds one task at a time. Plugin-started devices stay reserved during warm reuse (up to 90 seconds for iOS or 120 seconds for Android after the last viewer and lease leave, less under memory pressure). A task-started Android guest can pause its CPU while idle; this does not free RAM. Only this process's own devices are shut down. Independent adb or simctl commands cannot be fenced by the plugin.

## APK preview is not Android validation

Only open an explicit, trusted, single APK that you built in this project. Use `connect` with `apk` and `ownBuild: true` instead of a device id. The host must supply a local project via MCP roots, or the user must provide an absolute `AGENT_SIMULATOR_PROJECT` in the server's launch environment. This is not a tool argument. Use a relative file in a single root, or an absolute path in exactly one reported root. If no trusted root is available the request is rejected. Never run a downloaded app.

An APK executes code locally. It cannot use adb or Play services. WebView is disabled unless explicitly requested with `webView: true`. That mode uses macOS WebKit, not Chromium, and permits localhost access. Do not use it without permission. The preview is session-private and kept warm for at most 30 seconds after use. Verify real behavior on a standard emulator.

[MIT license](LICENSE) · [Third-party tools and notices](THIRD_PARTY_NOTICES.md)
