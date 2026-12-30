# 🐾 agentun — 二次元治愈风多 AI 工作室监控与远程主控 App

> **把你电脑后台默默干活的 Claude Code、Codex (GPT) 和 Antigravity (Gemini)，变成住在阳光工作室里的三位二次元姐妹！**

不管你是在通勤、出门逛街还是跨国出差，打开手机上的 **`agentun`**，就能随时推开工作室的门：
- **实时状态驱动动画**：当前开箱支持 **Antigravity（主控）+ Claude Code / Codex (GPT) / Antigravity (Gemini)**，谁在电脑上敲代码、谁干完活去接咖啡、谁闲着在打游戏/看书/躺沙发/上跑步机/撸橘猫，全由真实本地日志驱动，0 额外大模型 Token 消耗；
- **系统级锁屏强提醒（Firebase FCM v1）**：支持 Antigravity 整轮完工主动调 `POST /notify` 触发 **Firebase FCM 最高优先级推送**（带响铃、震动、顶部横幅，App 切后台/锁屏也能 1 秒必达）；
- **一键滑出官方 Antigravity 主控**：点右下角 **`⚡ 主控`** 通过深森林绿顶栏 Chrome Custom Tabs 无缝滑出官方 `antigravity.google.com`，共享手机登录态，100% 支持续聊、传图片附件、切模型与 Review 代码；
- **插件式多工具扩展**：后续可轻松扩展接入 **Cursor / Windsurf / Gemini CLI / OpenCode / Aider** 等任意 AI 工具。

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
  - 顶层主控：**Antigravity**（手机端一键内嵌官方移动端）
  - 实时状态监控：**Claude Code CLI**、**OpenAI Codex CLI**、**Antigravity (Gemini)**
- **如何接入你自己的其他 AI 工具（如 Cursor / Gemini CLI / OpenCode / Aider）**：
  - 只需在 `desktop-agent/src/logScanner.ts` 中新增对应工具的本地日志目录扫描逻辑，即可无缝复用整套 Cloudflare 中转、窥屏、工作室动画与 FCM 锁屏推送！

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
