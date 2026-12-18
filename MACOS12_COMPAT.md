# DeepSeek Harness — macOS 12 Monterey (Intel x86_64) 兼容版指南

本分支（`macos-12-intel`）基于官方 [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) 源码改造，专门适配 **Intel 芯片 + macOS Monterey 12.7.6**（如 MacBook Pro 13-inch 2018），同时支持 **桌面端 App（含 Computer Use 自动电脑操作）** 与 **CLI / Web UI（`dsh web`）**。

## 相比官方版的主要兼容改造

1. **桌面端 Electron 降级到 `43.10.1`**（[`apps/desktop/package.json`](apps/desktop/package.json)）：
   - 官方使用 Electron 44（Chromium 152），已移除 macOS 12 支持（最低要求 macOS 13）。
   - Electron `43.10.1`（Chromium 150 + 内置 Node 24.24.0）是最后一个官方支持 macOS 12 的版本，且保留桌面端所需的 `sharedTexture.subtle` 等 API。
2. **Node.js 22 LTS 兼容**（[`package.json`](package.json)、[`apps/cli/package.json`](apps/cli/package.json)、[`scripts/primary-runtime/lock.json`](scripts/primary-runtime/lock.json)）：
   - 官方 Node.js 24 macOS 二进制编译目标为 `macOS 13.5+`，无法在 macOS 12 上运行。
   - 本分支放宽引擎要求至 `Node >= 22.22.0`，并将桌面端 `mac-x64` 内置 `primary-runtime` 的独立 Node 切换为 **Node.js `22.24.0` LTS**（`MACOSX_DEPLOYMENT_TARGET=11.0`）。
3. **Computer Use 原生模块移植到 macOS 12.3+**（[`cua-macos`](packages/computer-use/cua-macos/native)、[`app-cast`](packages/computer-use/app-cast/native)、[`cua-animations`](packages/computer-use/cua-animations/native)）：
   - 将 SwiftPM 最低系统目标和 `Info.plist` 从 macOS 14.0 下调至 macOS 12.0 / 12.3。
   - 新增 `MonotonicClock` / `MonotonicDuration` / `monotonicSleep`，替代 macOS 13+ 才引入的 `ContinuousClock` / `Duration` / `Task.sleep(for:)`。
   - `WindowCapture.swift` 在 macOS 12/13 上自动回退到原生 `CGWindowListCreateImage`（macOS 14+ 保持 `SCScreenshotManager`）。
   - `app-cast` 的 `SCStreamConfiguration` 与 `pointPixelScale` 加上 `#available` 保护，macOS 12.3+ 使用 CoreGraphics 显示器缩放比 + `ScreenCaptureKit` 12.3 API。
   - `cua-animations` 在 macOS 12/13 上将 macOS 14 新增的 `CADisplayLink` 回退为 60Hz `RunLoop` `Timer`，并移除 macOS 13+ `loadUnaligned`。
   - `frame-forwarding`（Computer Use 实时窗口预览）在 Electron `< 44` 上改用主线程 `<canvas>` 2D 绘制，绕过 Electron 43.10.1 中 `ImportedSharedTexture` 在 `VideoFrameCompositor` 线程析构导致的渲染进程崩溃（上游于 Electron 44 PR #53968 修复）。
4. **原生 N-API 插件 macOS 12 重编与校验**（[`scripts/macos12/rebuild-require-builtin.ts`](scripts/macos12/rebuild-require-builtin.ts)、[`scripts/macos12/audit-macos12-bundle.py`](scripts/macos12/audit-macos12-bundle.py)）：
   - 官方 npm 包 `node-addon-require-builtin-darwin-x64@0.1.10` 的预编译 `.node` 带有 `minos=15.0.0` 且未登记 Electron `43.10.1` 指纹；本分支用 `-mmacosx-version-min=11.0` 重编并加入 Electron `43.x` 指纹支持。
   - 打包阶段对 `DeepSeek Harness.app` 内的每一个 `Info.plist` 和 Mach-O 二进制执行自动化审计，确保全部满足 `x86_64` 且 `minos <= 12.7.6`。

---

## 一、安装桌面端 App（推荐，免本地编译）

1. 前往本仓库的 **Releases** 或 **Actions → Build macOS 12 Intel (Monterey x64)** 下载：
   - `deepseek-harness-*-mac-x64-unsigned.dmg`（或 `.zip`）
2. 打开 `.dmg`，将 `DeepSeek Harness.app` 拖入「应用程序（`/Applications`）」。
3. **首次启动解除隔离属性**（因未使用付费 Apple Developer ID 公证，macOS 可能会提示“已损坏”或“无法验证开发者”）：
   在终端执行一次：
   ```sh
   xattr -cr "/Applications/DeepSeek Harness.app"
   ```
4. 打开 `DeepSeek Harness.app` 即可使用！
5. **开启 Computer Use（自动电脑操作）权限**：
   - 在应用内开启 Computer Use 后，到 **系统偏好设置 → 安全性与隐私 → 隐私**：
     - 勾选 **辅助功能（Accessibility）** 中的 `DSH Computer Use`
     - 勾选 **屏幕录制（Screen Recording）** 中的 `DSH Computer Use`

---

## 二、在 macOS 12.7.6 上本地运行 CLI / Web UI（`dsh web`）

1. 安装 **Node.js 22 LTS（Intel x64）**（例如 `v22.24.0`，最低支持 macOS 11）：
   - 官方下载地址：`https://nodejs.org/dist/v22.24.0/node-v22.24.0.pkg`
   - 安装后运行 `node -v` 确认版本为 `v22.22.0` 或更高（注意：**不要安装 Node 24**，Node 24 官方二进制要求 macOS 13.5+）。
2. 克隆本分支并运行一键准备脚本：
   ```sh
   git clone -b macos-12-intel https://github.com/daat3agb/deepseek-harness.git
   cd deepseek-harness
   ```
   - 如果你已从本仓库 Release 下载了 `node-addon-require-builtin-darwin-x64-napi-v9-macos12.node`（推荐，无需本地 Xcode）：
     ```sh
     DSH_MACOS12_REQUIRE_BUILTIN_PATH=/path/to/node-addon-require-builtin-darwin-x64-napi-v9-macos12.node \
       bash scripts/macos12/setup-cli-macos12.sh
     ```
   - 如果本机已装 Xcode Command Line Tools，也可以直接运行（会自动本地编译该 `.node`）：
     ```sh
     bash scripts/macos12/setup-cli-macos12.sh
     ```
3. 启动 Web UI：
   ```sh
   pnpm dsh web
   ```
   浏览器打开 `http://127.0.0.1:3080` 即可使用。
