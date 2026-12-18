<p align="center">
  <img alt="ad3-vyu logo" src="assets/brand/icon.svg" width="200">
</p>

<h1 align="center">ad3-vyu</h1>

<p align="center"><b>Live view for agent and QA testing.</b></p>

A lightweight desktop app for testing Android devices over USB or Wi-Fi, on Windows, with macOS and Linux builds in preview. It gives you one tab per device, with a clickable live mirror of the main screen, the customer screen when one is detected, and a filtered logcat panel. It also runs Maestro flows on your devices and Playwright tests in desktop browsers, with the results and live output in the app.

Built with Tauri 2 (Rust and React/TypeScript). It talks to the adb server that is already running on `127.0.0.1:5037`, and it mirrors screens with scrcpy-server 5.0.1.

**Where it's heading:** agent and QA testing across Android, iOS and web. Today it works with Android devices and emulators, and runs web tests in desktop browsers.

## Features

- **Device tabs.** One tab per connected device or emulator, with a live mirror you can click, type and scroll in, plus Back, Home, Recents, power, volume and rotate buttons. A rotation lock keeps the device in portrait or landscape, even in apps that ask for the other orientation (Android 10 and later), until you switch auto-rotate back on.
- **Customer screen.** A second (presentation) display is detected and mirrored next to the main screen, view-only.
- **All devices.** Every device as a tile on one board. Drag a tile by its header, resize it from any side, drag the divider between its two screens, hide the devices you don't need there, and record the whole board as one MP4.
- **Logcat.** Live, filtered by level, tag, text or regex, and by the app you pick.
- **Capture.** Screenshots (saved and copied to the clipboard) and MP4 recordings of any screen, or of a device's main and customer screens side by side in one video.
- **Files.** A tree of the device's files with upload, download, new folder and delete, including app data of debuggable apps.
- **Apps.** Drop an `.apk` on a screen to install it; restart, force-stop or clear the data of the selected app.
- **Terminal.** A device shell, or a terminal in a project folder that already targets the device (`ANDROID_SERIAL` is set and the SDK's adb comes first on `PATH`). On Windows choose PowerShell, Git Bash or Command Prompt; on macOS and Linux it opens your `$SHELL`. React Native and Expo projects start building right away.
- **Emulators.** Create emulators (phone, tablet and POS terminal profiles or a custom screen, optionally with a customer screen as a second display), then quick boot, cold boot, wipe, stop or delete them. Download, update and remove the Android system images they run on without opening Android Studio, after you accept each image's license. Emulators run without a window and open as tabs like devices.
- **Tests (Maestro).** Each device has a Tests panel that runs Maestro flows from a folder you pick: all of them or the ones you check. You can add test data as `KEY=value` lines; the flows get them as variables, and ad3-vyu keeps them in memory only, until it closes. Each run shows its passed and failed flows, failure messages, screenshots and live output, and you can run it again with one click.
    - While Maestro drives a device, your clicks on its mirror are blocked; one click on the banner lets them through.
    - Logcat marks where each run starts and ends.
    - Before a run, ad3-vyu checks the flows for steps that press power keys, change device settings, mock the location or clear another app's data, and lists them as warnings.
    - Maestro Studio opens from the same panel.
- **Run flows on every device.** From All devices, run the same flows on several devices at once. Each device runs every flow, and the run shows in each device's Tests panel.
- **Web tests (Playwright).** The Web tab runs a Playwright project's tests in desktop browsers. Pick the project folder, then the browsers (the projects in its `playwright.config`; Chrome and Edge come from projects with `channel: 'chrome'` or `'msedge'`), the spec files and a test-name filter, and choose whether to show the browser windows. Each browser gets its own run with results and output.
    - Open a run's HTML report.
    - Record a new test with Playwright's code generator.
    - Open Playwright's UI mode.

**Coming next:** web tests in anti-detect browsers, starting with [Camoufox](https://camoufox.com) (a Firefox build that controls its browser fingerprint).

## Install

1. Install the Android SDK platform-tools (they come with Android Studio). ad3-vyu uses the SDK's adb and never ships its own. It finds the SDK through `ANDROID_HOME`, `ANDROID_SDK_ROOT` or Android Studio's default folder: `%LOCALAPPDATA%\Android\Sdk` on Windows, `~/Library/Android/sdk` on macOS, `~/Android/Sdk` on Linux.
2. Download the build for your computer from the [Releases](https://github.com/rddolor27/ad3-vyu/releases) page:
    - **Windows:** `_x64-setup.exe` (or `_arm64-setup.exe`). It isn't code-signed, so SmartScreen may ask you to confirm: choose More info, then Run anyway.
    - **macOS:** `_aarch64.dmg` on Apple silicon, `_x64.dmg` on Intel. It isn't signed: if macOS won't open it, run `xattr -dr com.apple.quarantine /Applications/ad3-vyu.app` once.
    - **Linux:** `.deb` (Debian, Ubuntu), `.rpm` (Fedora, openSUSE) or `.AppImage`.
3. Turn on USB debugging on the device, connect it over USB and accept the debugging prompt. Leave USB tethering off: adb doesn't need it, and with it on, the computer can send its internet through the device, so airplane mode on the device takes the computer and its emulators offline too. ad3-vyu marks a tethering device with a warning.

Requires Windows 10 or 11 with the WebView2 Runtime (part of Windows 11; the installer downloads it on Windows 10 if it is missing). The macOS and Linux builds are new and not yet tested on real machines. The screen mirror decodes H.264 with the system web view (WebKit on macOS, WebKitGTK on Linux); on Linux that may need GStreamer's codecs, such as `gstreamer1.0-libav` on Debian and Ubuntu.

### For tests (optional)

- **Maestro flows** need the Maestro CLI and Java 17 or newer. Install Maestro from Git Bash on Windows, or a terminal on macOS and Linux:

    ```sh
    curl -fsSL "https://get.maestro.mobile.dev" | bash
    ```

    ad3-vyu looks for Maestro (`maestro.bat` on Windows) on `PATH` and in `.maestro/bin` in your home folder, and for Java in `JAVA_HOME` or Android Studio's bundled runtime. On macOS and Linux it reads `PATH`, `ANDROID_HOME` and `JAVA_HOME` from your shell profile too, so tools installed with Homebrew or nvm are found when the app starts from the Dock or a launcher.

- **Web tests** need Node.js, and a Playwright project with its packages installed (`pnpm install` or `npm install`) and its browsers downloaded (`npx playwright install`). ad3-vyu runs the project's own copy of Playwright.

## Build from source

You need Rust stable, Node.js 24, pnpm 10 and the Android SDK platform-tools, plus:

- **Windows 10/11:** the WebView2 Runtime, Visual Studio Build Tools 2022 ("Desktop development with C++") and the MSVC toolchain (`rustup default stable-msvc`).
- **macOS:** the Xcode Command Line Tools (`xcode-select --install`).
- **Linux (Debian, Ubuntu):** `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev`. Other distributions: see Tauri's [prerequisites](https://v2.tauri.app/start/prerequisites/).

### Develop

```sh
pnpm install
pnpm tauri dev
```

### Build

```sh
pnpm tauri build
```

The bundles are written to `src-tauri/target/release/bundle/`: `nsis/` on Windows, `macos/` and `dmg/` on macOS, `deb/`, `rpm/` and `appimage/` on Linux.

### Third-party notices

After you add, remove or update a dependency, regenerate [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) and commit it with the change:

```sh
pnpm notices
```

It reads the Rust crates compiled into the app (`cargo metadata`) and the npm packages its interface bundles (`node_modules`).

## License

ad3-vyu is licensed under the [Apache License 2.0](LICENSE). The installer ships `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.txt` next to the app.

## Third-party

### Shipped with ad3-vyu

- `src-tauri/resources/scrcpy-server-v5.0.1` is the unmodified server from [scrcpy](https://github.com/Genymobile/scrcpy) v5.0.1 (Copyright (C) 2018 Genymobile, Copyright (C) 2018-2026 Romain Vimont; Apache License 2.0). Its SHA-256 is `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`. See [NOTICE](NOTICE).
- The app is built from open-source libraries: Rust crates (mostly MIT or Apache-2.0), the Rust standard library, the Microsoft WebView2 loader, and JavaScript packages such as React and xterm.js. [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) lists each one with its license text. A few of the crates are under the Mozilla Public License 2.0; ad3-vyu uses them unmodified, and the notices file links to their source code.

### Used, not shipped

ad3-vyu starts these programs when you use the matching feature. You install them separately, and they keep their own licenses; ad3-vyu doesn't include or change them.

| Program                                                                         | Used for                            | License                                                             |
| ------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| [Android SDK](https://developer.android.com/studio) platform-tools and emulator | Devices and emulators               | Android Software Development Kit License Agreement                  |
| Android system images                                                           | Emulators                           | Their own license, which you accept in the app before each download |
| [Maestro](https://github.com/mobile-dev-inc/maestro)                            | Tests                               | Apache License 2.0                                                  |
| [Playwright](https://github.com/microsoft/playwright)                           | Web tests (your project's copy)     | Apache License 2.0                                                  |
| [Camoufox](https://github.com/daijro/camoufox) (coming next)                    | Web tests in an anti-detect browser | Browser: Mozilla Public License 2.0; Python package: MIT            |
