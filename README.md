# 🐾 agentun — 二次元治愈风多 AI 工作室监控与远程主控 App

> **把你电脑后台默默干活的 Claude Code、Codex (GPT) 和 Antigravity (Gemini)，变成住在阳光工作室里的三位二次元姐妹！**

不管你是在通勤、出门逛街还是跨国出差，打开手机上的 **`agentun`**，就能随时推开工作室的门：
- **实时状态驱动动画**：谁在电脑上敲代码、谁干完活去接咖啡、谁闲着在打游戏/看书/躺沙发/上跑步机/撸橘猫，全由你电脑上真实的 CLI 日志驱动，0 额外大模型 Token 消耗；
- **双热区交互**：轻点**电脑显示器**直接实时窥屏（查看当前项目与工作摘要），轻点**人物/空工位**手动切换姿势或派她起身去玩；
- **130+ 条中文人设内心戏 & 互怼小剧场**：高冷傲娇白龙娘（GPT）、优雅大小姐（Claude）、活力星空猫娘（Gemini）头顶淡色气泡随走动实时跟随；
- **零谷歌框架依赖的原生通知**：干活完成、等待审批、5 小时限额耗尽/恢复，全部支持 Android 原生系统通知栏提醒（国内无 GMS 手机与海外手机 100% 通用）；
- **一键滑出官方 Antigravity 主控**：点右下角 **`⚡ 主控`** 通过深森林绿顶栏 Chrome Custom Tabs 无缝滑出官方 `antigravity.google.com`，共享手机登录态，100% 支持续聊、传图片附件、切模型与 Review 代码。

---

## 🤖 给你的 AI 的一键接入教程（直接复制发给你的 AI 即可！）

如果你不想自己敲命令，**直接把下面这段话复制发给你的 AI 助手（Antigravity / Claude Code / Codex / Cursor）**，它读完本仓库后会自动帮你把中转、电脑守护进程和手机 APK 全部配通：

```text
请帮我部署并跑通当前这个 agentun 开源项目，让我手机能远程监控这台电脑上的 AI 并使用 App：
1. 阅读仓库根目录的 README.md、CONTRACT.md 和 DEPLOY.md，了解 relay/、desktop-agent/ 和 app/ 的三端结构；
2. 帮我在 relay/ 目录下安装依赖并登录/部署 Cloudflare Worker 免费版中转（wrangler.toml 已配置 new_sqlite_classes，适配免费套餐）；
3. 自动生成两把随机密钥 MOBILE_TOKEN 和 AGENT_TOKEN，分别通过 wrangler secret put 写入 Cloudflare Worker；
4. 在 desktop-agent/ 目录下生成 .env（写入 RELAY_WS_URL=wss://<你的worker域名>/ws/desktop 和 AGENT_TOKEN），安装依赖并启动 desktop-agent 守护进程，确认控制台打印「已上线并连接中转服务」；
5. 检查 .github/workflows/build-apk.yml，提醒我推送到自己的 GitHub 仓库触发 Actions 云端打包，拿到 agentun-android-apk 里的 app-debug.apk；
6. 最后把手机端需要填写的【中转地址 (wss://.../ws/mobile)】和【安全密钥 (MOBILE_TOKEN)】整理成两行发给我，我直接填进 App 左上角 ⚙️ 即可连上使用！
```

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
