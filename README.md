# HALOFLUX Desktop · Codex Edition

[简体中文](README.zh-CN.md) · **Unofficial community preview** · Windows x64 · [Download preview.2 ZIP](https://github.com/fr820/haloflux-desktop/archive/refs/heads/main.zip) · [Releases](https://github.com/fr820/haloflux-desktop/releases)

A live WebGL2 background for Codex Desktop. The halo changes color as your selected local thread moves between reasoning, tools, output and approval. Try every state before connecting a client.

基于 HALOFLUX 修改 · Modified from HALOFLUX

HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT) · https://github.com/Ryder191/haloflux

[PolyForm Noncommercial 1.0.0](LICENSE) · Noncommercial use only. Unaffiliated with OpenAI.

https://github.com/user-attachments/assets/8751fc87-6d1f-47fd-a4e7-eb573b56889f

27-second simulated preview · [Download the original 1080p video](https://raw.githubusercontent.com/fr820/haloflux-desktop/dbc5b54a40b0fceb6455338bdf381f83e9714c9d/docs/demo.mp4) · [Demo notes](docs/demo.md)

## Quick start

**New in preview.2** · Fresh installs and resets follow the window size and display scale at up to 60 FPS. Existing profiles keep their settings. Select **3840 × 2160** and **120 FPS** to match the start of the demo. For a smaller buffer on a high-DPI display, try **1920 × 1080** at **60 FPS**.

1. Install [Node.js 22.4+ x64](https://nodejs.org/) and [Chrome x64](https://www.google.com/chrome/) for all users under Program Files. Use Windows x64 with hardware acceleration. For live mode, install the signed [Codex Desktop app](https://learn.chatgpt.com/docs/windows/windows-app) from the Microsoft Store. No npm packages, administrator privileges or API keys are required.
2. Download and extract the [Windows x64 ZIP](https://github.com/fr820/haloflux-desktop/archive/refs/heads/main.zip), or run `git clone --depth 1 https://github.com/fr820/haloflux-desktop.git`. Double-click **HALOFLUX.cmd** in the extracted folder. Choose **EN** for English. Keep the console open. Try the state buttons or **Play all**. The local preview uses synthetic events even when following is enabled. **Save only** persists preferences without changing a client.
3. To go live, first disable any other background controller and fully quit the client yourself. In **Connect & restore**, choose **Start client in debug mode**. Open the sidebar and select one local thread. Choose **Apply & enable** and return to the single client window within 17 seconds. Keep it visible until verification completes. Check **Run diagnostics** for the result.

**Debugging gives local programs control of your signed-in client.** Only use it on a trusted machine. Never forward port 9222. Disabling the background, closing settings or uninstalling can leave debugging active. Fully quit the client and launch it normally to close the port. This tool never forces a quit or changes the app package, sign-in, startup tasks, execution policy or display mode.

## Daily use

- The settings tab uses a temporary loopback service. Close the tab to release it. Reopen with the same launcher after closing or refreshing. Discard returns to the saved values. Reset loads defaults into the form until saved.
- In the client, **Ctrl + Alt + Shift + R** runs or cancels a simulated cycle. It returns to the latest source. IDLE is neutral, THINKING purple, TOOL_EXEC green, STREAMING blue, WAITING_APPROVAL amber and ERROR red. UNKNOWN is neutral and indicates insufficient evidence. A hidden sidebar, an ambiguous thread or a dropped source may produce UNKNOWN. Treat colors as visual hints. Always check the client itself for approvals and errors.
- The page owns the background and its transaction watchdog. Close settings after activation if desired. There is no system daemon or automatic reconnection on reload. After a reload, run diagnostics and reapply. After a restart, start in debug mode again and reapply saved settings.
- **Undo last change** restores the previous configuration or empty background in this same document, once. **Disable** removes this tool's layer. Return to the client within 17 seconds for either operation. Do not change windows or run the preview during a switch. On a failed trial, keep the page alive for up to 45 seconds and run diagnostics. If ownership is uncertain the controller stops. A destroyed or suspended page cannot guarantee recovery.
- Disable before **Uninstall**. If the client has changed and cannot be verified, fully quit it first. Uninstall removes the owned user state only. You can then remove your extracted folder. A previous animation phase cannot be resumed.

## Command line

Run individual commands from the extracted directory. The list includes alternatives and undo operations. Windows PowerShell can also use `./HALOFLUX.ps1 doctor --json` where local policy permits. If scripts are restricted, use the Node entry and an approved PowerShell host for system queries.

```powershell
node cli.mjs help
node cli.mjs check
node cli.mjs build
node cli.mjs install
node cli.mjs settings
node cli.mjs preview
node cli.mjs doctor --json
node cli.mjs start
node cli.mjs prepare
node cli.mjs verify
node cli.mjs activate
node cli.mjs rollback
node cli.mjs disable
node cli.mjs uninstall
```

`settings` and `preview` open the same manager and initialize storage if needed. `start` only starts debugging. `prepare` exercises the requested settings in a disposable hardware-accelerated Chrome instance. `verify [id]` rebuilds and validates the local receipt. `activate [id]` can prepare on demand. Only a verified activation saves the applied form. `doctor` is read-only. Append `--json` for automation.

Save the following defaults as a UTF-8 JSON file outside this folder and run `node cli.mjs save "my-settings.json"`. Missing fields use defaults. Use `node cli.mjs defaults` to reset saved values.

```json
{
  "resolution": "off",
  "fps": 60,
  "sceneProfile": "WALLPAPER_MINE",
  "opacity": 0.48,
  "gradient": true,
  "strength": 1,
  "followCodex": true
}
```

| Option | Behavior |
| --- | --- |
| `4k`, `2.5k` (alias `2k`), `1080p` | Fixed 3840×2160, 2560×1440 or 1920×1080 buffer in a normal window. Fullscreen fits the window proportionally within that limit and the current device scale. |
| `off` | Adaptive in both modes. CSS size × device pixel ratio, capped at 2 and rounded down. Resize and DPR changes update the buffer. |
| `fps` | 60 or 120. The target, callback rate and measured Draw FPS are separate. A 60 Hz callback cannot supply 120 draws per second. A 240 or 360 Hz display still has a 120 FPS maximum. |
| Appearance | WALLPAPER_MINE or faster LAB_MINE. Opacity and gradient strength range from 0 to 1. Turning off gradients or setting strength to 0 uses the plain six-state shader. Half-resolution blur, GPU timers off. Zero opacity still draws. |
| Following | Turn off to keep a neutral background without native subscriptions. Preview remains available. Hidden pages sleep. Canvas2D is a fallback. Activation requires a clean WebGL2 trial. |

## Compatibility and privacy

Before updating this tool, disable the background with the old version. A newer tool refuses a stale receipt. If you already upgraded, fully quit the client and open a new document before enabling. If a command reports `committed: true` with an error, the page changed but final confirmation failed. Run diagnostics before attempting undo.

The Windows adapter checks Store registration, signatures, process start time, the unique 127.0.0.1 listener, document identity, selected assets, actual Worker code and settings. It reads selected installed archive entries without executing those files in Node. Internal **26.1209.41427** has a full reference profile. **26.1201.41126** and **26.1209.22210** have historical exact profiles tested with fixtures. A newer build must match the core contracts and layout index, with narrowly checked asset renaming allowed. A similar version number alone cannot pass. After an update, disable before switching versions if possible, then run doctor, prepare and verify again.

| Exit | Action |
| --- | --- |
| 0 | Inspect the result. An offline build or preparation says nothing about a running client. |
| 2 | Check syntax or option values. |
| 10 | NEEDS_REVIEW. Keep the current setup. Wait for a reviewed profile. |
| 20 | Check access, conflicting controllers, port ownership and the single visible local thread. Never bypass identity checks. |
| 30 | Run `npm test`, check Chrome acceleration and rerun `npm run selftest`. |

The local manager binds only to 127.0.0.1 with a short-lived session and checks the origin. Settings, build receipts and document-bound undo records live in `%LOCALAPPDATA%\HALOFLUX-Desktop\state.json`. Thread and request identifiers are processed in memory for event correlation. No chat transcript, prompt or credential is saved. There is no analytics service or upload. Use only a trusted checkout. [Architecture and validation](docs/architecture.md) · [Demo credits](docs/demo.md)
