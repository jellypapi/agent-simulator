# Agent Simulator

Test mobile apps with your coding agent on an Apple Silicon Mac. Watch the app run in iOS Simulator or Android Emulator, take control when you need to, then hand it back to the agent.

**Pi Roam has native support.** The simulator opens beside your conversation. Codex and Cursor use the same [Agent Plugins 1.0 package](plugins/agent-simulator/) with an optional Mac viewer. Neither requires Pi Roam.

## Installation

### Prepare your Mac

Install Xcode, [GitHub CLI](https://cli.github.com/) and Homebrew's `jpeg-turbo`. For iOS, add an iPhone simulator runtime. For Android, install the Android SDK with Emulator and Platform Tools, then create an arm64 virtual device. Codex and Cursor also need Node.js 24.12 or later on their `PATH`.

```sh
git clone https://github.com/klaroworks/agent-simulator.git
cd agent-simulator
bash install-native.sh
```

Review the [installer](plugins/agent-simulator/native/install-native.sh) before running it. It verifies pinned downloads and builds the local helpers and viewer. Run it once, then follow the instructions for your host from the repository root.

### Pi Roam

Start Pi Roam and install the **repository root** as a native plugin:

```sh
pi-roam plugin install "$PWD"
```

Open the simulator from **+ → Plugins** in a conversation, or press **⌘K**. Use the camera to save a full-resolution PNG or the paperclip to attach it to your draft without sending it.

Already using `ruah.simulator`? Update your existing source instead of installing a second copy.

### Codex

Add the [local marketplace](.agents/plugins/marketplace.json) and install the plugin:

```sh
codex plugin marketplace add "$PWD"
codex plugin add agent-simulator@klaro-simulator
```

Start a new session. The plugin registers the `device-test` skill and five tools. No separate MCP configuration is needed.

### Cursor

If [local plugins](https://cursor.com/docs/plugins#test-plugins-locally) are enabled, copy **only the portable package** and reload Cursor:

```sh
mkdir -p "$HOME/.cursor/plugins/local"
dest="$HOME/.cursor/plugins/local/agent-simulator"
test ! -e "$dest" && cp -R plugins/agent-simulator "$dest"
```

This leaves an existing installation untouched. Teams can also use the [Cursor marketplace catalog](.cursor-plugin/marketplace.json). The package follows the Agent Plugins specification, but we haven't tested it in Cursor desktop yet.

## Try it

> Run my app on a dedicated iPhone simulator. Show me the screen, tap Sign in, and capture the next screen. Stop before entering credentials, then release the device.

While you have control, the plugin blocks agent input and screenshots. The live feed stays out of the conversation. A screenshot requested by the agent goes to the model.

## Choose a test mode

| Mode | Best for | What to expect |
| --- | --- | --- |
| Light | Layout, taps and scrolling | Uses a separate, reusable iPhone profile or a read-only Android session. Android changes disappear on shutdown. |
| Standard | Installed apps, system services and final checks | Uses the selected simulator or emulator with its normal system services. |
| APK preview | Inspecting a trusted build without booting Android | Runs the APK locally on macOS. No adb or Google Play services. |

For a powered-off iPhone, the Pi pane preselects **Light** when SimSlim and iOS 18.5 or later are available. Check the mode before starting. The separate phone doesn't inherit your installed apps or data. Explicit standard requests never switch to light.

**Only preview APKs you built and trust.** Preview runs app code on your Mac. It does not verify Android behavior. Use a standard emulator for final checks.

The plugin only shuts down devices it started. After the last viewer and agent leave, a light iPhone stays available for up to three minutes, a standard iPhone for 90 seconds, Android for two minutes and an APK preview for 30 seconds. Reusing a warm device avoids another boot. Memory pressure can shorten these windows.

See the [portable plugin guide](plugins/agent-simulator/README.md) for tool calls and the [reference](docs/reference.md) for Pi Roam controls, device ownership, safety and development.

## License

[MIT](LICENSE). External tools and SDKs have [their own licenses](THIRD_PARTY_NOTICES.md).
