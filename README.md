# 🐾 agentun — 二次元治愈风多 AI 工作室监控与远程主控 App

> **把你电脑后台默默干活的 Claude Code、Codex (GPT) 和 Antigravity (Gemini)，变成住在阳光工作室里的二次元 AI 伙伴！**

不管你是在通勤、出门逛街还是跨国出差，打开手机上的 **`agentun`**，就能随时推开工作室的门：
- **实时状态驱动动画**：当前开箱支持 **Antigravity（主控）+ Claude Code / Codex (GPT) / Antigravity (Gemini)**，谁在电脑上敲代码、谁干完活去接咖啡、谁闲着在打游戏/看书/躺沙发/上跑步机/撸橘猫，全由真实本地日志驱动，0 额外大模型 Token 消耗；
- **系统级锁屏强提醒（Firebase FCM v1）**：支持 Antigravity 整轮完工主动调 `POST /notify` 触发 **Firebase FCM 最高优先级推送**（带响铃、震动、顶部横幅，App 切后台/锁屏也能 1 秒必达）；
- **一键滑出官方 Antigravity 主控**：点右下角 **`⚡ 主控`** 通过深森林绿顶栏 Chrome Custom Tabs 无缝滑出官方 `antigravity.google.com`，共享手机登录态，100% 支持续聊、传图片附件、切模型与 Review 代码；
- **手机上直接派活**：主控选 **Claude Code** 或 **Codex**，就能在手机上接着聊、派新活；它改文件、跑命令前都会先发到手机等你批准，也可以让它去叫别的 AI 帮忙；
- **自己挑团队**：第一次打开先选你在用的 AI，只有选中的角色会来上班，额度也只显示她们的；支持中文和英文；
- **插件式多工具扩展**：可通过 Hook 实验性接入 **Cursor / VS Code Copilot / Windsurf / Kiro / Cline**（见下方状态表），后续可扩展 **Gemini CLI / OpenCode / Aider** 等 AI 工具。

---

## 🚀 10 秒傻瓜式一键打通（推荐！）

1. **电脑端**：直接双击仓库根目录的 **`一键安装.bat`**（会自动装依赖、部署免费 Cloudflare 中转、生成安全密钥、自动检测并挂载 Cursor / VS Code / Windsurf / Kiro 的 Hook，最后打印一行 **「一键配对码 (`agentun://pair?...`)」** 并启动守护进程）；
2. **手机端**：安装最新 APK 后打开 **`agentun`** → 点左上角 **`⚙️`** → 点 **`扫码连接`**，扫电脑上弹出的二维码，变绿即全部打通！二维码关掉了就双击 **`手机配对.bat`** 再显示一次；不方便扫码也可以粘贴配对码。**二维码和配对码别发给别人**，拿到的人能在你电脑上派活。

---

### 更新到新版本

双击仓库根目录的 **`一键更新.bat`**，再安装新的 APK。密钥和配对都会保留。手机聊天需要电脑端、中转、APK 三个都是新版。

### 显示 DeepSeek 余额（可选）

在 `desktop-agent/.env` 里填上 `DEEPSEEK_API_KEY`，重启电脑端。密钥只在你电脑上用来查官方余额接口，不会发给中转和手机。

> agentun 是爱好者做的非官方开源项目，与 Anthropic、OpenAI、Google、DeepSeek、腾讯等公司无关，角色形象均为原创拟人。

---

## 🤖 给你的 AI 的一键接入教程（直接复制发给你的 AI 即可！）

如果你不想自己敲命令，**直接把下面这段话复制发给你的 AI 助手（Antigravity / Claude Code / Codex / Cursor）**，它读完本仓库后会自动帮你把中转、电脑守护进程和手机 APK 全部配通：

```text
请帮我部署并跑通当前这个 agentun 开源项目，让我手机能远程监控这台电脑上的 AI 并使用 App：
1. 阅读仓库根目录的 README.md、CONTRACT.md 和 DEPLOY.md，了解 relay/、desktop-agent/ 和 app/ 的三端结构；
2. 帮我在 relay/ 目录下安装依赖并登录/部署 Cloudflare Worker 免费版中转（wrangler.toml 已配置 new_sqlite_classes，适配免费套餐）；
3. 自动生成两把随机密钥 MOBILE_TOKEN 和 AGENT_TOKEN，分别通过 wrangler secret put 写入 Cloudflare Worker；
4. 在 desktop-agent/ 目录下生成 .env（写入 RELAY_WS_URL=wss://<你的worker域名>/ws/desktop 和 AGENT_TOKEN），安装依赖并启动 desktop-agent 守护进程，确认控制台打印「已上线并连接中转服务」；
5. 如需**锁屏强提醒推送（Firebase FCM v1）**：引导我在免费 Firebase 控制台创建 Android 应用（包名 `com.tunsagent.agentun`），下载 `google-services.json` 放进 `app/`，并把服务账号私钥 JSON 里的 `project_id` / `client_email` / `private_key` 分别写入 Cloudflare Secrets（`FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY`，注意私钥换行转成单行 `\n`）；
6. 检查 `.github/workflows/build-apk.yml`，推送到我自己的 GitHub 仓库触发 Actions 云端打包，下载 `agentun-android-apk` 里的 `app-debug.apk`；
7. 最后把手机端需要填写的【中转地址 (`wss://.../ws/mobile`)】和【安全密钥 (`MOBILE_TOKEN`)】发给我，填进 App 左上角 ⚙️ 即可连上；并用 `POST https://<你的worker域名>/notify?token=<AGENT_TOKEN>` 帮我实测一发锁屏推送！
```

---

## 🧩 支持的 AI 工具与扩展说明

- **当前开箱支持**：
  - 手机聊天、派活：**Claude Code**、**Codex**；**Antigravity** 一键打开官方移动端
  - 实时状态监控：**Claude Code**、**Codex**、**Antigravity (Gemini)**、**DeepSeek**（DSH 或 Claude Code 里用 DeepSeek 模型，测试版）
- **IDE Hook 接入（实验性）**：Cursor / VS Code Copilot / Windsurf / Kiro / WorkBuddy / Cline，见下方状态表
- **如何接入你自己的其他 AI 工具（如 Gemini CLI / OpenCode / Aider）**：
  - 只需在 `desktop-agent/src/logScanner.ts` 中新增对应工具的本地日志目录扫描逻辑，即可无缝复用整套 Cloudflare 中转、窥屏、工作室动画与 FCM 锁屏推送！

### 多工作台支持状态

状态分三档：**已实机验证**（真实 IDE 触发，手机收到）/ **仅模拟**（只有模拟载荷的自动化测试，真实 IDE 未验证）/ **计划中或暂不支持**。

| 工作台 | 接入方式 | 状态 | 说明 |
| --- | --- | --- | --- |
| Antigravity / Claude Code / Codex | 本地日志扫描 | 原有功能 | 不依赖 Hook；可用 `src/selfCheck.ts` 在本机自查 |
| Cursor | `~/.cursor/hooks.json` | 仅模拟 | 开工、完成、中止、出错 |
| VS Code Copilot | `~/.copilot/hooks/tunsagent.json` | 仅模拟 | 开工、完成 |
| Windsurf | `~/.codeium/windsurf/hooks.json` | 仅模拟 ⚠️ | 开工、完成 |
| Kiro | IDE：`<项目>/.kiro/hooks/`；CLI：agent 配置文件 | 仅模拟 ⚠️ | 开工、完成；需按项目或 agent 安装 |
| DSH（DeepSeek Harness） | 本地会话日志 | 仅模拟 | 开工、完成、等批准、出错；需要 Node 22.15 以上 |
| WorkBuddy | `~/.workbuddy/settings.json` | 仅模拟 ⚠️ | 开工、等批准、完成 |
| Cline | `文档\Cline\Hooks\<事件名>.ps1` | 仅模拟 ⚠️ | 开工、完成、取消；需确认你的 Cline 版本支持 Windows Hook |
| Trae | — | 暂不支持 / 待核实 | 尚未核实其是否提供可用的生命周期 Hook |

- ⚠️ 表示配置路径和字段格式尚未与官方文档核对，可能随 IDE 版本变化，请先用 `-WhatIf` 预览。
- 目前没有任何一家 IDE Hook 达到「已实机验证」。这些软件默认由 Gemini（WorkBuddy 由 DeepSeek）来演，可以在手机「设置 → 我的团队」里改；除 WorkBuddy 外都还不支持「等待批准」提醒。

### 安装 / 卸载 IDE Hook（Windows）

在仓库根目录运行，并保持 `desktop-agent` 处于启动状态：

```powershell
$hook = '.\desktop-agent\hooks\install-hooks.ps1'
powershell -ExecutionPolicy Bypass -File $hook -WhatIf      # 检测已装 IDE 并预览，不写任何文件
powershell -ExecutionPolicy Bypass -File $hook              # 安装到检测到的 Cursor / VS Code / Windsurf
powershell -ExecutionPolicy Bypass -File $hook -Target Kiro -KiroWorkspace 'D:\你的项目'
powershell -ExecutionPolicy Bypass -File $hook -Target Cline
powershell -ExecutionPolicy Bypass -File $hook -Uninstall   # 卸载；Kiro 需另带 -Target Kiro 和安装时的路径参数
```

原有 Hook 会保留，改动已有文件前会在同目录生成 `.bak-时间戳` 备份；配置文件不是合法 JSON 时不会改动它。Hook 不转发提示词或回复正文。

---

## 🏗️ 架构一览（三端解耦，极低开销）

```text
[你家里的电脑]                                  [免费云端中转]                    [你的手机 APK]
Claude / Codex / Antigravity 本地日志           Cloudflare Worker                agentun (Capacitor + PixiJS)
        │ (每15秒轻量只读末尾64KB, 0 token)       + Durable Object                       │
        ▼                                               │                                │
  desktop-agent ────────── WSS (/ws/desktop) ──────────▶│◀──────── WSS (/ws/mobile) ─────┤
                                                        │                                │
                                                        └──── 状态变更 / 额度 / 完成提醒 ──┘
```

- `app/`：手机端前端与 Capacitor Android 工程（Vite + TypeScript + PixiJS + `@capacitor/browser` + `@capacitor/local-notifications`）
- `relay/`：Cloudflare Worker + Durable Object WebSocket 双向中转（免费套餐即可跑）
- `desktop-agent/`：运行在电脑后台的轻量日志扫描与 Antigravity 本地服务桥接守护进程
- `.github/workflows/build-apk.yml`：GitHub Actions 云端自动打包 Android APK（电脑本地无需安装 Java / Android SDK）

---

## 🛠️ 手动部署速查（适合开发者 / AI 分步执行）

### 1. 部署免费 Cloudflare 中转（约 1 分钟）
```bash
cd relay
npm install
npx wrangler login
npx wrangler deploy
```
部署后会得到你的专属域名，例如 `https://tunsagent-relay.<你的子域>.workers.dev`。接着写入两把自定义密钥：
```bash
npx wrangler secret put MOBILE_TOKEN
npx wrangler secret put AGENT_TOKEN
```

### 2. 启动家里电脑的 `desktop-agent`
在 `desktop-agent/.env` 中填入：
```env
RELAY_WS_URL=wss://tunsagent-relay.<你的子域>.workers.dev/ws/desktop
AGENT_TOKEN=<你刚才设置的 AGENT_TOKEN>
```
然后启动守护进程：
```bash
cd desktop-agent
npm install
npm start
```
看到 **`[desktop-agent] 已上线并连接中转服务`** 即表示电脑端已就绪。

### 3. 云端打包并安装手机 APK（约 2 分钟）
1. Fork 或推送本仓库到你自己的 GitHub 仓库（`main` 分支）；
2. 打开仓库顶部的 **Actions → Build Android APK**，等待绿灯完成；
3. 在页面最下方 **Artifacts** 下载 **`agentun-android-apk`**，解压得到 `app-debug.apk` 发到手机安装；
4. 打开手机上的 **`agentun`** → 点左上角 **`⚙️`** → 填入：
   - **中转地址**：`wss://tunsagent-relay.<你的子域>.workers.dev/ws/mobile`
   - **安全密钥**：你设置的 `MOBILE_TOKEN`
5. 点击电源键 **`⏻`** 连接，变绿即大功告成！

---

## 📚 延伸文档
- 接口与数据契约：[CONTRACT.md](./CONTRACT.md)
- 详细部署与排错指南：[DEPLOY.md](./DEPLOY.md)
