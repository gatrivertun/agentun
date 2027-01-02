# agentun AI 工作室接口契约

## 1. 系统拓扑

```text
手机 APK (Capacitor + Vite + PixiJS)
   ⇄ WSS (Bearer/Query Token: MOBILE_TOKEN)
Cloudflare Worker + Durable Object (relay/)
   ⇄ WSS (Bearer/Query Token: AGENT_TOKEN)
电脑本地 Node 代理 (desktop-agent/)
   ├── 只读巡查：Claude / Codex / Gemini 日志尾部 + Antigravity ConversationService
   └── 远程控制：Antigravity ConversationService/CreateConversation
```

## 2. 数据模型

### AgentId
`"gemini" | "claude" | "gpt" | "deepseek"`

### AgentStatus
`"unknown" | "working" | "waiting_approval" | "done" | "slacking" | "sleeping" | "stuck" | "quota_exhausted"`

### AgentAction
`"auto" | "typing" | "coffee" | "phone" | "gaming" | "sleeping" | "stretching" | "fainted" | "waiting" | "stuck"`

### AgentSnapshot
```ts
export interface AgentSnapshot {
  id: AgentId;
  name: string;
  status: AgentStatus;
  summary: string;          // 脱敏短摘要，如 "tunsagent · 正在修改场景骨骼"
  project: string;          // 项目名或会话标识
  updatedAt: string | null; // ISO8601 时间戳
  confidence: "high" | "medium" | "low";
  evidence: string;         // 判定依据简述
  activeSessions?: number;  // 活跃会话数
  quota?: AgentQuota;       // 订阅额度，未接入时缺省
  balance?: { currency: string; total: number; enough: boolean; capturedAt: string }; // 按量付费的余额
}

export interface AgentQuota {
  windows: {
    key: "five_hour" | "weekly";
    usedPercent: number;      // 0-100，已用
    resetsAt: string | null;  // ISO8601；null 表示已重置
    windowMinutes: number;    // 300 或 10080
  }[];
  capturedAt: string;         // 数据采集时间
  earlyResetAt?: string;      // 官方提前清零的时间，只保留 24 小时
}
```

### PatrolLogEntry
```ts
export interface PatrolLogEntry {
  id: string;
  timestamp: string; // ISO8601
  type: "patrol" | "command" | "system";
  message: string;
}
```

### MonitorState
```ts
export interface MonitorState {
  desktopOnline: boolean;
  desktopLastSeen: string | null;
  lastPatrolAt: string | null;
  agents: Record<AgentId, AgentSnapshot>;
  captains: Record<"claude-code" | "codex", { available: boolean }>; // 电脑上装了哪些能在手机上对话的软件
  logs: PatrolLogEntry[]; // 最多保留最近 30 条
}
```

## 3. WebSocket 消息协议（JSON）

### 3.1 手机 → 中转 → 电脑
1. **发起巡查**
```json
{ "type": "patrol_request", "requestId": "uuid", "expiresAt": 1735400000000 }
```
2. **向 Antigravity 主控发指令**
```json
{
  "type": "antigravity_command",
  "requestId": "uuid",
  "prompt": "帮我检查一下 tunsagent 的构建状态",
  "title": "手机远程指令"
}
```
3. **团队设置**：`{ "type": "set_team", "team": { "lang": "zh", "callName": "老大", "members": ["claude"], "tools": { "claude": "claude-code" } } }`
4. **主控对话**（`host` 为 `claude-code` 或 `codex`）
   - `chat_list` `{ host }`：对话列表，以及可以开始新对话的项目
   - `chat_open` `{ host, conversationId }`：打开一段对话
   - `chat_send` `{ host, conversationId, cwd, text, requestId }`：派活；`conversationId` 为空表示新对话，`cwd` 只能是列表里给出的项目
   - `chat_approve` `{ approvalId, allow }`：同意或拒绝一次操作，只能用一次
   - `chat_stop` `{ host, conversationId }`
5. **心跳**
```json
{ "type": "ping", "ts": 1735400000000 }
```

### 3.2 电脑 → 中转 → 手机
1. **状态同步 / 巡查结果**
```json
{
  "type": "state_update",
  "requestId": "uuid-or-null",
  "state": { "...MonitorState..." }
}
```
2. **指令回执**
```json
{
  "type": "command_result",
  "requestId": "uuid",
  "ok": true,
  "conversationId": "conv-xxx",
  "message": "已提交给 Antigravity 主控执行"
}
```
3. **主控对话**
   - `chat_list_result` `{ host, conversations, projects }`
   - `chat_update` `{ chat: { host, conversationId, requestId, messages, live, running, approvals, error } }`：每次都是这段对话的完整状态，手机直接替换显示
   - `chat_error` `{ requestId, message }`
4. **错误通知**
```json
{ "type": "error", "requestId": "uuid-or-null", "code": "DESKTOP_OFFLINE", "message": "电脑当前离线" }
```

## 4. 安全约束
- 中转服务校验 `MOBILE_TOKEN`（手机端连接 `/ws/mobile?token=...`）与 `AGENT_TOKEN`（电脑端连接 `/ws/desktop?token=...`）。
- 中转和电脑端只接受上面列出的指令，不执行手机直接传来的 shell 命令。
- 手机给 Claude Code / Codex 派的活在电脑上运行。启动时固定用“先问再做”的模式，不继承用户在电脑上设置的“全部放行”；改文件、跑命令逐次发到手机批准，10 分钟没人回应就拒绝。用户在 Claude Code 里单独允许过的规则、以及只读操作仍会直接执行。
- `MOBILE_TOKEN` 等同于“可以在这台电脑上派活并批准”的权限，泄露后要立刻更换。
- 中转密钥、`DEEPSEEK_API_KEY` 不会传给 AI 子进程。
- 日志读取只读尾部（最多 64KB），丢弃不完整末行，仅提取脱敏摘要，不上传日志原文。
- 额度耗尽只识别结构化错误/限额字段，不全文本匹配 `"rate limit"`。
