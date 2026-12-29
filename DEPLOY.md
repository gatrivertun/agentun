# 三姐妹二次元工作室 · 2 分钟上线与 APK 打包指南

## 1. 部署 Cloudflare Worker 远程中转（英国直连，免费）
```powershell
cd D:\项目\tunsagent\relay
npm.cmd install
npx.cmd wrangler login
npx.cmd wrangler secret put MOBILE_TOKEN   # 自定义一个手机端连接密钥
npx.cmd wrangler secret put AGENT_TOKEN    # 自定义一个电脑端连接密钥
npx.cmd wrangler deploy
```
部署后会得到你的专属地址：`wss://tunsagent-relay.<你的子域名>.workers.dev`

## 2. 启动电脑本地代理（读取三边 CLI 日志 + 接收手机端 Antigravity 指令）
```powershell
cd D:\项目\tunsagent\desktop-agent
npm.cmd install
$env:RELAY_WS_URL="wss://tunsagent-relay.<你的子域名>.workers.dev/ws/desktop"
$env:AGENT_TOKEN="<刚才设置的 AGENT_TOKEN>"
npm.cmd start
```
> 若要支持手机端直接新建 Antigravity 对话，在 Antigravity 终端内启动本代理即可自动继承 `ANTIGRAVITY_LS_ADDRESS` 和 `ANTIGRAVITY_CSRF_TOKEN`。

## 3. GitHub Actions 云端自动出安卓 APK（本机免装 Android SDK）
1. 在 GitHub 创建一个**私有仓库**，把 `D:\项目\tunsagent` 推送到 `main` 分支。
2. 打开仓库的 **Actions → Build Android APK**，等待约 2 分钟构建完成。
3. 在 Artifacts 里直接下载 `tunsagent-android-apk`，传到安卓手机安装即可！
4. 打开手机 App → 点右下角 **「⚡ 主控」→「⚙️ Cloudflare 中转连接设置」**，填入 `wss://tunsagent-relay.<你的子域名>.workers.dev/ws/mobile` 和你的 `MOBILE_TOKEN` 即可远程监视与发指令！

## 4. 开启 APK 独立杀后台推送（Firebase FCM，无需另装其他 App）
1. 打开 [Firebase 控制台](https://console.firebase.google.com/) 免费新建项目 → 添加 Android 应用（包名填 `com.tunsagent.monitor`）→ 下载 `google-services.json` 放入 `D:\项目\tunsagent\app\android\app\google-services.json`。
2. 在 Cloudflare Worker 配置 FCM 推送地址与密钥（`FCM_SERVER_URL` / `FCM_BEARER_TOKEN`）。
3. 手机装好 APK 首次打开会自动注册设备推送 Token 到中转；以后只要家里电脑干完活、等批准或额度耗尽，**由你自己的 APK 独立响铃弹窗提醒！**
