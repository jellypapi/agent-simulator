---
name: device-test
description: Test a mobile app in a local iPhone simulator or Android emulator, inspect a screenshot, or preview a trusted APK built in the current project. Use for UI checks on an Apple Silicon Mac.
---

Use this plugin's simulator tools. Do not control physical phones or access unrelated apps and user data.

1. Build the project first. Call `list` and choose the requested device. Avoid busy or unrelated devices. If the local helpers or SDKs are missing, show the setup instructions; never install or download anything silently.
2. Reconnect to your matching warm device by its exact `id` without `start`. For quick iPhone UI checks from a cold start, prefer `start: "light"` (iOS 18.5+ with SimSlim). This uses a separate profile. Install your build on the returned serial and keep the returned ID, not the original. Use `start: "standard"` on the original for existing apps, system services or final verification. Never silently substitute modes. Keep iOS headless: don't open Device Hub (set `EXACT_SHOW_SIMULATOR=0` when using Exact). If input is blocked, never restart a running app or another person's simulator to recover it. Use `viewer: true` only when a person wants to watch or take over on this Mac.
3. For an APK preview instead, require explicit user trust and a single APK **you built inside this project**. Never run a download. Use `connect` with `apk` and `ownBuild: true`, no device id. Never enable `webView` without the user's explicit permission: WebKit can reach localhost. Label this as **UI preview, not Android verification**. There is no adb serial. Never silently substitute it for a real test.
4. Keep the returned `id` and `lease` together for this task. Only real devices have a `serial`; use exactly that serial for project installation. Never use an implicit booted device, global shutdown or shared adb restart. Stop all input during human control, including shell commands.
5. Send one `act` at a time (`tap`, `swipe`, `button`, `key` or `text`). Coordinates use the upright screen from 0 to 1. Never enter credentials. An acknowledgement is not proof that the app responded. Confirm outcomes with an occasional `capture`, not a polling loop. Never replay an uncertain action blindly. Captured PNGs are visible to the model.
6. In a finally step, `release` with the same `id` and `lease` as soon as the check ends, including after errors. Never retain or reuse a lease across tasks. Report what you actually verified, which mode you used, and what remains untested.
