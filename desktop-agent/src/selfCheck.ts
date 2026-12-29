import { scanAllAgents } from './logScanner.ts';
import { listAntigravityConversations } from './antigravityClient.ts';

async function main() {
  console.log('=== 1. 三边 CLI 日志实时扫描测试 ===');
  const agents = scanAllAgents({
    claudeDir: process.env.CLAUDE_PROJECTS_DIR ?? 'C:\\Users\\59808\\.claude\\projects',
    codexDir: process.env.CODEX_SESSIONS_DIR ?? 'C:\\Users\\59808\\.codex\\sessions',
    geminiDir: process.env.GEMINI_AGY_DIR ?? 'C:\\Users\\59808\\.gemini\\antigravity',
  });
  for (const [id, snap] of Object.entries(agents)) {
    console.log(`- ${id.toUpperCase()}: [${snap.status}] ${snap.summary} (依据: ${snap.evidence})`);
  }

  console.log('\n=== 2. Antigravity 本地 ConversationService 直连测试 ===');
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddress || !csrfToken) {
    console.log('未检测到 ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN（需在 Antigravity 内置终端启动代理即可自动注入）');
    return;
  }
  const convs = await listAntigravityConversations({ lsAddress, csrfToken }, 5);
  if (!convs) {
    console.log(`⚠️ 连接 ${lsAddress} 失败（若在沙箱内被拦截，沙箱外运行即可直连）`);
    return;
  }
  console.log(`✅ 成功直连 Antigravity！最近 ${convs.length} 条对话：`);
  for (const c of convs) {
    console.log(`  · [${c.running ? '运行中' : '空闲'}] ${c.title} (${c.id.slice(0, 8)}...)`);
  }
}

main();
