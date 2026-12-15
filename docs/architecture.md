# Architecture and verification / 架构与验证

[English](../README.md) · [简体中文](../README.zh-CN.md) · [Demo / 演示](demo.md)

## What runs where

- [CLI](../cli.mjs) checks the integrity module and the SHA-256 of [the input manifest](../inputs.json) before loading the controller. The manifest covers runtime, local settings assets and the isolated rehearsal. It normalizes CRLF to LF. Git attributes preserve binary media and Windows batch endings. The CLI is the trust anchor. Verify the checkout separately. Local checks detect accidental edits and stale builds. They cannot authenticate a malicious replacement of the entire checkout.
- [Settings](../settings.mjs) validates user options. [Assembly](../engine/index.mjs) generates the Host and Worker in memory. The engine identifier binds the scene, adapter, settings, CSS and Worker. Both color modes use one renderer. An exact-zero gradient selects the plain shader. Continuous desktop states animate the ruler without displacing final image samples.
- [Windows](../desktop/official.mjs) checks the Store, Authenticode, listener and unique page. [Archive inspection](../desktop/scan.mjs) compares bounded members against [the catalog](../desktop/profiles.json). An unknown contract, same-version drift or an ambiguous instance blocks activation. The supported installation family is OpenAI.Codex_2p2nqsd0c76g0. The executable may be named ChatGPT.exe.
- [Foreground selection](../engine/desktop/foreground.mjs) only identifies the visible local thread using structural markers. [Native events](../engine/desktop/native-source.mjs) supply the state. Switching threads releases existing leases. Signals from an earlier selection are rejected. A disconnect turns the display neutral. A completely silent upstream failure may remain undetected. The adapter is unofficial and can break after updates.
- [Transactions](../transaction.mjs) verify the actual loaded Worker script, its origin time, the page, receipt, render size, layer, beam density, subscriptions and options. A page timer protects a pending switch for 45 seconds. A current document can restore a proven prior configuration or remove its own layer. No persistent reload hook or previous application archive is required.
- [Storage](../store.mjs) writes a flushed temporary file and renames it in the same directory. The receipt binds the installation, options, release, hardware trial and generated digests. Each undo record also binds the client and document. The controller reconstructs code from checked inputs. It never runs files from the user data directory. Set preferences through the manager or CLI. Do not edit the manifest or state file.
- [Settings server](../server.mjs) serves three static assets. Commands require an exact loopback origin and a per-launch ticket. The preview is limited to a local inline frame. The server closes on page exit or after 90 seconds without a heartbeat. It does not remain open to drive the client.

## Reproduce the checks

Run `npm run check`, `npm run build`, `npm test` and `npm run selftest` in order. No dependency install is required. The self-test uses isolated Chrome profiles and dynamic ports. It neither needs a signed-in account nor attaches to a desktop client. Allow about a minute. The isolated host emulates the desktop shell, active thread, manager transport and focus. The renderer, browser callbacks, GPU, subscription logic, readbacks and transaction code are real. A missing graphics extension is reported as untested.

## Measurements for preview.1 / preview.1 实测

Windows 11 x64 · Node 24.19.0 · Chrome 158.0.8127.109 headless · RTX 5080 · ANGLE D3D11 · 1920×1080 CSS · DPR 2. The 4K/120 run used a synthetic TOOL_EXEC state. New installations of preview.2 use adaptive resolution and a 60 FPS cap. P95/P99/max are Worker draw intervals in milliseconds, using the rAF timestamps of callbacks that actually drew. No samples were discarded.

| Mode | Buffer | Seconds | Callback Hz | Draw FPS | P95 | P99 | Max |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4K / 120 | 3840×2160 | 300.184 | 119.946 | 119.946 | 8.4 | 8.5 | 91.6 |
| 4K / 60 | 3840×2160 | 5.18 | 119.997 | 59.999 | 16.8 | 16.8 | 16.8 |
| 1440p / 120 | 2560×1440 | 5.19 | 119.995 | 119.995 | 8.4 | 8.5 | 8.5 |
| 1440p / 60 | 2560×1440 | 5.17 | 119.994 | 59.997 | 16.8 | 16.8 | 16.8 |
| 1080p / 120 | 1920×1080 | 5.18 | 119.998 | 119.998 | 8.4 | 8.5 | 8.5 |
| 1080p / 60 | 1920×1080 | 5.17 | 119.996 | 59.998 | 16.8 | 16.8 | 16.9 |
| Adaptive / 120 | 3840×2160 | 5.18 | 119.996 | 119.996 | 8.4 | 8.4 | 8.5 |
| Adaptive / 60 | 3840×2160 | 5.17 | 119.996 | 59.997 | 16.7 | 16.8 | 16.8 |

No unplanned Worker restarts, fallbacks or context losses were observed. A 91.6 ms frame interval near 228 seconds coincided with a 92.7 ms gap in callback entry times. All 36,007 callbacks in that run drew. The cause of the gap is unknown. A separate fault test exercised WebGL restoration and Canvas2D fallback. All eight modes were also checked at a 3:2 viewport and DPR 1.25, including DOM fullscreen and return. Frequencies other than the measured callback cadence are covered by offline replay. Physical presentation, other GPUs, monitor swaps and a live official-window deployment have not been validated for this release.

在项目根目录依次执行以上四条命令。自测使用独立 Chrome 用户目录和随机端口，约需一分钟，无需登录。真实渲染器接收合成事件，桌面界面与前台焦点由宿主模拟。上表是 Worker 绘制数据，间隔单位为毫秒。preview.1 的 4K/120 长测共 36,007 个回调，每次回调都有绘制。preview.2 新安装默认跟随窗口，上限 60 FPS。约第 228 秒出现一次 91.6 毫秒间隔，同时回调入口相隔 92.7 毫秒，具体原因未明。八档均无意外重启、回退或上下文丢失。另在隔离宿主验证了非 16:9 窗口、全屏切换、上下文恢复与 Canvas2D 回退。其他刷新率采用离线重放。没有验证本发行版在正式客户端的写入、物理呈现、跨屏移动或其他 GPU 表现。

完整性入口为 CLI 和输入清单。选项、用户收据与临时状态独立存储，不会在校验过程中重签源码。校验防止误改和过期候选，无法抵御整套工程同时被恶意替换。客户端升级出现未知契约时，请等待已复核版本。前台属性仅用于识别本地会话，六态来自原生事件。完全静默的上游故障可能无法及时发现。
