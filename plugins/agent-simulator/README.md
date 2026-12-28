# Agent Simulator

Use a local iOS simulator, Android emulator or trusted APK preview from Codex or Cursor. This folder is a self-contained [Agent Plugins 1.0 package](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md). It needs neither Pi Roam nor an npm install.

For **native Pi Roam support**, use the [repository root](https://github.com/klaroworks/agent-simulator#pi-roam) instead. The native plugin adds a conversation side pane and draft attachments.

## Setup

Use an Apple Silicon Mac with Xcode, GitHub CLI, Homebrew's `jpeg-turbo` and Node.js 24.12 or later. Install the simulator runtime or Android SDK and arm64 virtual device you plan to use.

If you have not already run the repository installer, review [the setup script](native/install-native.sh) and run it from this folder:

```sh
bash native/install-native.sh
```

Follow the [host installation instructions](https://github.com/klaroworks/agent-simulator#installation). For a folder import, select this directory. The host discovers `plugin.json`, `mcp.json` and the [device-test skill](skills/device-test/SKILL.md). The alternate `.mcp.json` supports older clients. Do not register both configurations.

## Run a test

Build the app first. One local stdio connection controls one task at a time.

| Tool | Usage |
| --- | --- |
| `list` | Check available virtual devices and missing helpers. Choose a dedicated device that isn't in use. |
| `connect` | Pass its exact `id`. Add `start: "standard"` or `start: "light"` only to boot it. Set `viewer: true` to open a Mac window. |
| `act` | Pass the returned `id` and `lease` with a `gesture`. Coordinates range from 0 to 1, measured from the top left of the upright screen. |
| `capture` | Pass `id` and `lease` for a single PNG sent to the model. Use the viewer for live observation instead of polling. |
| `release` | Return control with the same `id` and `lease` as soon as the test ends, including on failure. |

For example, to tap the center of the screen, pass this to `act` with the values from `connect`:

```json
{
  "id": "<device id>",
  "lease": "<task lease>",
  "gesture": { "kind": "tap", "x": 0.5, "y": 0.5 }
}
```

Other gestures include `swipe`, `button`, `key` and `text`. A swipe takes a starting `x` and `y`, a destination `to: {x, y}` and a duration of 50–2,000 ms. Use the returned `serial` for app installation, never a default device.

## Take control

Click **Take control** in the viewer to block agent input and screenshots. Click **Hand back** to resume. Hiding or closing the window stops the feed. After release, an unattended viewer closes after 15 seconds.

Reconnect for each task. If you used a light iPhone, reconnect with its returned ID and **no** `start` while it is warm (up to three minutes). The new lease replaces the old one. To verify an existing installation or system behavior, request `start: "standard"` on the original ID. This can end the idle wait for your own unwatched light copy when both tasks use the same server. A stale lease cannot control a new task. The host can keep the connection open across prompts, so always call `release`. The server also cleans up on disconnect, and a lease expires after three minutes of inactivity.

## Preview an APK

Only run a single APK you built and trust. Pass `apk` and `ownBuild: true` to `connect` instead of a device ID. Use a relative path under one MCP workspace root, or an absolute path that matches exactly one root. If the host provides no roots, set `AGENT_SIMULATOR_PROJECT` to an absolute project directory in the server's launch environment. The agent cannot set the root through a tool call.

Preview runs code on your Mac. It returns `preview: true` and no device serial. WebView is off by default. Only enable `webView: true` with explicit permission: it uses macOS WebKit and permits localhost access. Verify Android behavior on a standard emulator.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
