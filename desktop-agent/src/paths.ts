import os from 'node:os';
import path from 'node:path';

const home = os.homedir();

// 用 || 而不是 ??：.env 里留空的项也应回退到默认目录
export const CLAUDE_PROJECTS_DIR = process.env.CLAUDE_PROJECTS_DIR || path.join(home, '.claude', 'projects');
export const CODEX_SESSIONS_DIR = process.env.CODEX_SESSIONS_DIR || path.join(home, '.codex', 'sessions');
export const GEMINI_AGY_DIR = process.env.GEMINI_AGY_DIR || path.join(home, '.gemini', 'antigravity');
