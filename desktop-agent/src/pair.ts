import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import qrcode from 'qrcode-generator';

// 在电脑浏览器里显示配对二维码。网页只在本机能打开，地址随机，10 分钟后打不开；但码里的密钥长期有效。

const LIFETIME_MS = 10 * 60_000;

export function pairingCode(desktopUrl: string, mobileToken: string): string {
  const u = desktopUrl.trim().replace(/\/ws\/desktop\/?$/, '/ws/mobile');
  return `agentun://pair?c=${Buffer.from(JSON.stringify({ u, t: mobileToken.trim() })).toString('base64url')}`;
}

export function pairingPage(code: string): string {
  const qr = qrcode(0, 'L');
  qr.addData(code);
  qr.make();
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Agentun 手机配对</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#123f31;color:#fff8ee;font:17px/1.7 'Microsoft YaHei','PingFang SC',system-ui,sans-serif}
main{padding:32px;text-align:center}h1{margin:0 0 4px;font-size:28px}p{margin:0}.qr{width:min(360px,78vw);margin:24px auto;padding:14px;border-radius:24px;background:#fff}.qr svg{display:block;width:100%;height:auto}
small{display:block;margin-top:14px;color:#d9e8dd;font-size:15px}button{margin-top:16px;min-height:44px;padding:0 20px;border:1.5px solid #fff8ee88;border-radius:22px;background:none;color:inherit;font:inherit;cursor:pointer}</style>
<main><h1>用手机扫一扫</h1><p>打开 Agentun → 点“连接电脑” → “扫码连接”</p><div class="qr">${qr.createSvgTag({ scalable: true, margin: 2 })}</div>
<button id="copy">扫不了？复制配对码</button>
<small>扫到这个码的手机能在这台电脑上派活，而且一直有效，<br>别截图发给别人。连上后就可以关掉本页。</small></main>
<script>const c=${JSON.stringify(code)};copy.onclick=async()=>{await navigator.clipboard.writeText(c);copy.textContent='已复制，粘贴到手机的配对码框里'}</script></html>`;
}

export function servePairing(code: string): Promise<{ url: string; server: http.Server }> {
  const secret = `/${randomBytes(18).toString('base64url')}`;
  const html = pairingPage(code);
  const server = http.createServer((req, res) => {
    // 核对 Host，防止外部网页借域名解析指到本机来读取
    const { port } = server.address() as { port: number };
    if (req.url !== secret || req.headers.host !== `127.0.0.1:${port}`) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}${secret}`, server }));
  });
}

/** PowerShell 5.1 写的文件开头带 BOM，不去掉会认不出第一行 */
export function readEnv(file: string): Record<string, string | undefined> {
  return fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** 换掉或补上一项，其余内容原样保留 */
export function saveEnvValue(file: string, key: string, value: string): void {
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const kept = lines.filter((line) => line.split('=', 1)[0].trim() !== key);
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  fs.writeFileSync(file, [...kept, `${key}=${value}`, ''].join('\r\n'));
}

export interface KeyTools {
  confirm: () => Promise<boolean>;
  /** 把新密钥写进 Cloudflare，成功才返回 true */
  upload: (key: string) => boolean;
}

/** 早期版本没把手机密钥存在电脑上。补一把新的：先传到云端，成功后才改本机文件，失败时什么都不变。 */
export async function createMobileKey(envFile: string, tools: KeyTools): Promise<string | null> {
  if (!(await tools.confirm())) return null;
  const key = `agm_${randomBytes(16).toString('hex')}`;
  if (!tools.upload(key)) return null;
  saveEnvValue(envFile, 'MOBILE_TOKEN', key);
  return key;
}

const wranglerTools: KeyTools = {
  async confirm() {
    console.log('这台电脑上没有存手机密钥，需要生成一把新的。\n以前连过的手机要重新扫一次码，电脑端不受影响。');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('按回车继续，输入 n 取消：');
    rl.close();
    return !/^n/i.test(answer.trim());
  },
  upload(key) {
    const cwd = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'relay');
    // 命令都是写死的，没有拼接外部内容；Windows 上的 npx 是批处理，必须经过 shell
    const run = (command: string, input?: string) =>
      spawnSync(command, { cwd, shell: true, encoding: 'utf8', input, stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] }).status === 0;
    if (!fs.existsSync(path.join(cwd, 'node_modules')) && !run('npm install --no-audit --no-fund')) return false;
    const who = spawnSync('npx wrangler whoami', { cwd, shell: true, encoding: 'utf8' });
    if ((who.status !== 0 || /not authenticated/i.test(`${who.stdout}${who.stderr}`)) && !run('npx wrangler login')) return false;
    return run('npx wrangler secret put MOBILE_TOKEN', `${key}\n`);
  },
};

async function main(): Promise<void> {
  const env = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
  const { RELAY_WS_URL = '', MOBILE_TOKEN = '' } = readEnv(env);
  if (!RELAY_WS_URL) {
    console.error('这台电脑还没装好，请先双击“一键安装.bat”。');
    process.exitCode = 1;
    return;
  }
  const key = MOBILE_TOKEN || (await createMobileKey(env, wranglerTools));
  if (!key) {
    console.error('没有生成新密钥，什么都没改。');
    process.exitCode = 1;
    return;
  }
  const { url } = await servePairing(pairingCode(RELAY_WS_URL, key));
  openBrowser(url);
  console.log(`二维码已在浏览器打开，用手机上的 Agentun 扫码。\n没有自动弹出的话，手动打开：${url}\n10 分钟后自动关闭。`);
  setTimeout(() => process.exit(0), LIFETIME_MS);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
