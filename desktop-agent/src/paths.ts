import os from 'node:os';
import path from 'node:path';

const home = os.homedir();

// 用 || 而不是 ??：.env 里留空的项也应回退到默认目录
export const CLAUDE_PROJECTS_DIR = process.env.CLAUDE_PROJECTS_DIR || path.join(home, '.claude', 'projects');
export const CODEX_SESSIONS_DIR = process.env.CODEX_SESSIONS_DIR || path.join(home, '.codex', 'sessions');
export const GEMINI_AGY_DIR = process.env.GEMINI_AGY_DIR || path.join(home, '.gemini', 'antigravity');

const isWindows = process.platform === 'win32';
const npmGlobal = isWindows
  ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules')
  : '/usr/local/lib/node_modules';

// 额度查询用的官方命令行程序
export const CLAUDE_BIN = process.env.CLAUDE_BIN || path.join(home, '.local', 'bin', isWindows ? 'claude.exe' : 'claude');
export const CODEX_JS = process.env.CODEX_JS || path.join(npmGlobal, '@openai', 'codex', 'bin', 'codex.js');
