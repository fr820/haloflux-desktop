# HALOFLUX Desktop · Codex Edition

[English](README.md) · **非官方社区预览版** · Windows x64 · [下载 preview.2 ZIP](https://github.com/fr820/haloflux-desktop/archive/refs/heads/main.zip) · [发行记录](https://github.com/fr820/haloflux-desktop/releases)

为 Codex Desktop 添加实时 WebGL2 背景。选中的本地会话进入思考、工具执行、输出或等待审批时，光环随之变色。可以先在独立预览里试遍全部状态。

基于 HALOFLUX 修改 · Modified from HALOFLUX

HALOFLUX by Ryder191 (RYDER CODE / Ms MAIKEBAIs CAT) · https://github.com/Ryder191/haloflux

采用 [PolyForm Noncommercial 1.0.0](LICENSE)，仅限非商业使用。与 OpenAI 无隶属关系。

https://github.com/user-attachments/assets/8751fc87-6d1f-47fd-a4e7-eb573b56889f

27 秒模拟演示 · [下载 1080p 原片](https://raw.githubusercontent.com/fr820/haloflux-desktop/dbc5b54a40b0fceb6455338bdf381f83e9714c9d/docs/demo.mp4) · [演示说明](docs/demo.md)

## 快速开始

**preview.2 默认设置** · 首次安装和恢复默认时，渲染分辨率跟随窗口与系统缩放，绘制上限为 60 FPS。升级会保留已保存的设置。选择 **3840 × 2160** 和 **120 FPS** 可以复现演示开头的效果。高分屏上若想进一步降低渲染负担，可选 **1920 × 1080** 和 **60 FPS**。

1. 使用支持硬件加速的 Windows x64 电脑，安装 [Node.js 22.4+ x64](https://nodejs.org/) 和位于 Program Files 的[全用户版 Chrome x64](https://www.google.com/chrome/)。真实联动需要 Microsoft Store 签名版 [Codex Desktop](https://learn.chatgpt.com/docs/windows/windows-app)。本工具无需安装 npm 包、管理员权限或 API 密钥。
2. 下载 [Windows x64 ZIP](https://github.com/fr820/haloflux-desktop/archive/refs/heads/main.zip) 并解压，或执行 `git clone --depth 1 https://github.com/fr820/haloflux-desktop.git`。双击 **HALOFLUX.cmd**，保留控制台窗口。点击状态或“轮播”即可预览。此页始终使用合成事件。“仅保存”不会改动客户端。
3. 要启用真实联动，先自行停用其他背景守护并完全退出客户端。在“连接与恢复”中选择“以调试模式启动客户端”。展开侧栏并选中一个本地会话。点“应用并启用”，17 秒内切回唯一的客户端主窗口，保持可见直到验证完成。用“只读诊断”核对结果。

**调试端口允许本机程序控制已登录的客户端。** 请只在可信电脑使用，切勿转发 9222。停用背景、关闭设置页或卸载工具后，调试端口可能仍在监听。请完全退出客户端再正常启动。工具不会强制关闭程序、修改应用包、登录态、自启、执行策略或 Windows 显示模式。

## 日常操作

- 设置页使用临时回环服务。关闭标签页会释放服务，关闭或刷新后可双击入口重新打开。“取消更改”恢复已保存值。“恢复默认”先改表单，保存后才会持久化。
- 在客户端按 **Ctrl + Alt + Shift + R** 开始或取消模拟轮播，结束后恢复最近的真实源。IDLE 空闲为中性，THINKING 思考为紫色，TOOL_EXEC 工具为绿色，STREAMING 输出为蓝色，WAITING_APPROVAL 待审批为琥珀色，ERROR 错误为红色。UNKNOWN 表示证据不足，也显示中性。折叠侧栏、会话不唯一或断联都可能触发 UNKNOWN。颜色只作提示，审批和错误以客户端本身为准。
- 背景与限时恢复逻辑只驻留在当前页面。启用后可以关闭设置页。没有系统常驻服务。页面重载后先诊断，再重新启用。客户端重启后需再次开启调试并应用保存的设置。
- “撤回上一步”只恢复同一文档的上一个配置或无背景状态，限一次。“停用背景”移除本工具的画布。两种操作都要在 17 秒内切回主窗口。切换中请勿换窗或运行预览。试挂失败后保持页面存活，最多等待 45 秒再诊断。无法确认归属时工具停止操作。页面被销毁或挂起可能导致恢复失败。
- 先停用再卸载。如果客户端升级后无法核验，请完全退出客户端再卸载。卸载只清理本工具可确认归属的用户状态，解压目录可自行移除。恢复动画会重新开始，不能还原此前的运动相位。

## 命令行

在解压目录按需执行单条命令。下表中的操作包含可选项和撤销操作。系统允许执行脚本时也可用 `./HALOFLUX.ps1 doctor --json`。受限环境请使用 Node 入口及获准的 PowerShell 宿主进行系统查询。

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

`settings` 和 `preview` 打开同一管理页，首次自动初始化存储。`start` 只开启调试。`prepare` 在独立硬件加速 Chrome 中试挂所选配置。`verify [id]` 重建并核验本地凭证。`activate [id]` 可按需准备候选。表单直接启用时，验证成功后才保存应用值。`doctor` 只读。末尾添加 `--json` 可供脚本使用。

将以下默认值另存为项目目录外的 UTF-8 JSON，执行 `node cli.mjs save "my-settings.json"`。缺项使用默认值。`node cli.mjs defaults` 将已存设置重置为默认。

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

| 选项 | 实际行为 |
| --- | --- |
| `4k`、`2.5k`（别名 `2k`）、`1080p` | 普通窗口固定为 3840×2160、2560×1440、1920×1080。全屏按窗口比例和当前缩放计算，两边均不超过所选上限。 |
| `off` | 普通与全屏都跟随 CSS 尺寸和设备像素比，DPR 最大为 2，向下取整。窗口尺寸和缩放变化会更新缓冲。 |
| `fps` | 可选 60 或 120。目标、回调频率与实测 Draw FPS 分开显示。60 Hz 回调下即使选择 120 也只能约绘制 60 FPS。240 或 360 Hz 显示器仍以 120 FPS 为最高上限。 |
| 画面 | WALLPAPER_MINE 或节奏更快的 LAB_MINE。不透明度、强度均为 0 到 1。关闭渐变或强度为 0 时走普通六态着色器。半分辨率柔光，GPU 计时关闭。不透明度为 0 仍会绘制。 |
| 跟随 | 关闭后不订阅真实会话，背景保持中性，仍可预览。隐藏页面休眠。保留 Canvas2D 回退，首次启用要求 WebGL2 正常。 |

## 兼容、隐私与排查

升级本工具前，请先用旧版停用背景。新版会拒绝过期凭证。如果已经升级，请完全退出客户端，再打开新窗口启用。命令报错且含 `committed: true` 时，页面已切换但最终确认未完成，请先诊断，再决定是否撤回。

适配器检查 Store 注册、签名、进程创建时间、唯一回环监听归属、文档身份、关键资源、实际 Worker 和配置。只读检查安装归档的指定条目，不在 Node 里执行其中代码。内部版本 **26.1209.41427** 有完整参考档案。**26.1201.41126** 和 **26.1209.22210** 使用历史精确匹配档案，本次仅用夹具验证。更新版本须证明核心契约和布局索引仍匹配，仅允许严格核实的资源同步改名。版本号接近不足以放行。升级前尽量先停用，升级后重新执行 doctor、prepare、verify。

| 退出码 | 处理 |
| --- | --- |
| 0 | 请看具体结果。离线构建或准备成功不能证明客户端在线。 |
| 2 | 检查命令及选项取值。 |
| 10 | NEEDS_REVIEW。保持现状，等待已审核的兼容档案。 |
| 20 | 检查查询权限、其他守护、端口归属与唯一可见的本地会话。不要绕过身份校验。 |
| 30 | 运行 `npm test`，核对 Chrome 硬件加速，再运行 `npm run selftest`。 |

管理页仅绑定 127.0.0.1，检查来源和临时会话。设置、构建凭证和绑定文档的撤回记录存放在 `%LOCALAPPDATA%\HALOFLUX-Desktop\state.json`。会话和请求标识仅在内存中用于关联事件。不保存聊天正文、提示词或凭据，无遥测或上传。请只运行可信来源的代码。[架构与验收](docs/architecture.md) · [演示说明](docs/demo.md)
