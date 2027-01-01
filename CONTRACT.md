# 三兄弟监视面板（Antigravity Monitor）接口契约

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
`"gemini" | "claude" | "gpt"`

### AgentStatus
`"unknown" | "working" | "waiting_approval" | "done" | "slacking" | "sleeping" | "stuck" | "quota_exhausted"`

### AgentAction
`"auto" | "typing" | "coffee" | "phone" | "gaming" | "sleeping" | "stretching" | "fainted" | "waiting" | "stuck"`

### AgentSnapshot
```ts
export interface AgentSnapshot {
  id: "gemini" | "claude" | "gpt";
  name: string;
  status: AgentStatus;
  summary: string;          // 脱敏短摘要，如 "tunsagent · 正在修改场景骨骼"
  project: string;          // 项目名或会话标识
  updatedAt: string | null; // ISO8601 时间戳
  confidence: "high" | "medium" | "low";
  evidence: string;         // 判定依据简述
  activeSessions?: number;  // 活跃会话数
  quota?: AgentQuota;       // 订阅额度，未接入时缺省
}

export interface AgentQuota {
  windows: {
    key: "five_hour" | "weekly";
    usedPercent: number;      // 0-100，已用
    resetsAt: string | null;  // ISO8601；null 表示已重置
    windowMinutes: number;    // 300 或 10080
  }[];
  capturedAt: string;         // 数据采集时间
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
  agents: Record<"gemini" | "claude" | "gpt", AgentSnapshot>;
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
3. **心跳**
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
3. **错误通知**
```json
{ "type": "error", "requestId": "uuid-or-null", "code": "DESKTOP_OFFLINE", "message": "电脑当前离线" }
```

## 4. 安全约束
- 中转服务校验 `MOBILE_TOKEN`（手机端连接 `/ws/mobile?token=...`）与 `AGENT_TOKEN`（电脑端连接 `/ws/desktop?token=...`）。
- 电脑端代理只接受白名单指令 `patrol_request` 与 `antigravity_command`，绝不执行任意 shell 命令。
- 日志读取只读尾部（最多 64KB），丢弃不完整末行，仅提取脱敏摘要，不上传日志原文。
- 额度耗尽只识别结构化错误/限额字段，不全文本匹配 `"rate limit"`。
