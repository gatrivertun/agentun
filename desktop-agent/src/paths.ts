import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();

// 用 || 而不是 ??：.env 里留空的项也应回退到默认目录
export const CLAUDE_PROJECTS_DIR = process.env.CLAUDE_PROJECTS_DIR || path.join(home, '.claude', 'projects');
export const CODEX_SESSIONS_DIR = process.env.CODEX_SESSIONS_DIR || path.join(home, '.codex', 'sessions');
export const GEMINI_AGY_DIR = process.env.GEMINI_AGY_DIR || path.join(home, '.gemini', 'antigravity');

export const DSH_HOME = process.env.DSH_HOME || path.join(home, '.dsh');

const isWindows = process.platform === 'win32';
const npmGlobal = isWindows
  ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules')
  : '/usr/local/lib/node_modules';

// 额度查询用的官方命令行程序
function findClaude(): string {
  const exe = isWindows ? 'claude.exe' : 'claude';
  // 官方安装脚本放在 .local/bin，npm 安装的在全局包目录里
  const candidates = [path.join(home, '.local', 'bin', exe), path.join(npmGlobal, '@anthropic-ai', 'claude-code', 'bin', exe)];
  return candidates.find((file) => fs.existsSync(file)) ?? candidates[0];
}
export const CLAUDE_BIN = process.env.CLAUDE_BIN || findClaude();
export const CODEX_JS = process.env.CODEX_JS || path.join(npmGlobal, '@openai', 'codex', 'bin', 'codex.js');

/** winget 装的 agy 在带后缀的目录里，也不一定进了 PATH，所以逐个位置找。 */
function findAgy(): string {
  if (!isWindows) return path.join(home, '.local', 'bin', 'agy');
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const winget = path.join(local, 'Microsoft', 'WinGet');
  const candidates = [path.join(local, 'agy', 'bin', 'agy.exe'), path.join(winget, 'Links', 'agy.exe')];
  try {
    for (const name of fs.readdirSync(path.join(winget, 'Packages'))) {
      if (name.startsWith('Google.AntigravityCLI')) candidates.push(path.join(winget, 'Packages', name, 'agy.exe'));
    }
  } catch {
    // 没有用 winget 装过便携程序
  }
  return candidates.find((file) => fs.existsSync(file)) ?? candidates[0];
}

export const AGY_BIN = process.env.AGY_BIN || findAgy();
