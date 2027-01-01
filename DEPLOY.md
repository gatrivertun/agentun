# agentun AI 工作室 · 2 分钟上线与 APK 打包指南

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

## 2. 启动电脑本地代理（读取各 CLI 日志 + 接收手机端 Antigravity 指令）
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

## 4. 锁屏推送（Firebase FCM v1）
1. 在 [Firebase 控制台](https://console.firebase.google.com/) 新建项目并添加 Android 应用，包名填 `com.tunsagent.agentun`，把下载的 `google-services.json` 放到 `app/google-services.json`。
2. 在「项目设置 → 服务账号」生成私钥 JSON，用 `npx.cmd wrangler secret put` 在 `relay/` 下分别设置 `FCM_PROJECT_ID`、`FCM_CLIENT_EMAIL`、`FCM_PRIVATE_KEY`。私钥 JSON 不要提交到仓库。
3. 手机首次打开 App 并允许通知后，会自动向中转注册推送 Token。

## 5. 固定 APK 签名（换了签名就无法覆盖安装）
签名 keystore 目前只在 GitHub Actions 缓存里，超过 7 天没有构建就会被清掉。请转存到仓库 Secret：
1. 仓库 Settings → Secrets and variables → Actions，新建 `KEYSTORE_EXPORT_PASSWORD`（16 位以上随机密码，自己记住）。
2. Actions → **Export Signing Keystore** → Run workflow，下载 `encrypted-keystore` 并解压出 `keystore.enc`。
3. 在该目录打开 PowerShell（使用 Git for Windows 自带的 openssl，会提示输入上面的密码）：
   ```powershell
   & "C:\Program Files\Git\usr\bin\openssl.exe" enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in keystore.enc -out debug.keystore
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\debug.keystore")) | Set-Clipboard
   ```
4. 新建 Secret `DEBUG_KEYSTORE_B64`，粘贴剪贴板内容；再把 `debug.keystore` 备份到安全的地方，并删除 `KEYSTORE_EXPORT_PASSWORD`。
