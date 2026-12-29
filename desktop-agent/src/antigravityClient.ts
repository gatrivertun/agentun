import fs from 'node:fs';
import path from 'node:path';

export interface AntigravityConfig {
  lsAddress?: string;
  csrfToken?: string;
  projectId?: string;
}

export interface CommandDispatchResult {
  ok: boolean;
  conversationId?: string;
  message: string;
}

export interface AntigravityConversationSummary {
  id: string;
  title: string;
  updatedAt: string | null;
  running: boolean;
}

export async function listAntigravityConversations(
  cfg: AntigravityConfig,
  pageSize = 5
): Promise<AntigravityConversationSummary[] | null> {
  if (!cfg.lsAddress || !cfg.csrfToken) return null;
  const url = `http://${cfg.lsAddress}/product.v1.ConversationService/ListConversations`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': cfg.csrfToken,
      },
      body: JSON.stringify({ pageSize, includeArchived: false }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      conversations?: Array<{
        id?: string;
        metadata?: { title?: string };
        state?: { summary?: string; running?: boolean };
        updatedAt?: string;
      }>;
    };
    return (data.conversations ?? []).map((c) => ({
      id: c.id ?? '',
      title: c.metadata?.title || c.state?.summary || 'Antigravity 对话',
      updatedAt: c.updatedAt ?? null,
      running: Boolean(c.state?.running),
    }));
  } catch {
    return null;
  }
}

export interface TranscriptMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

/**
 * Reads recent readable user/assistant messages from Antigravity's local transcript.jsonl
 * so the mobile app can browse past conversation history just like an official mobile client.
 */
export function readLocalTranscript(
  conversationId: string,
  brainRoot = 'C:\\Users\\59808\\.gemini\\antigravity\\brain',
  maxMessages = 30
): TranscriptMessage[] {
  if (!conversationId || /[\\/]/.test(conversationId)) return [];
  const filePath = path.join(brainRoot, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!fs.existsSync(filePath)) return [];

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const msgs: TranscriptMessage[] = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const roleRaw = String(obj.role ?? obj.type ?? '').toLowerCase();
        const text = String(obj.text ?? obj.content ?? obj.message ?? '').trim();
        if (!text) continue;
        if (roleRaw.includes('user')) {
          msgs.push({ role: 'user', text: text.slice(0, 600), timestamp: obj.timestamp as string | undefined });
        } else if (roleRaw.includes('model') || roleRaw.includes('assistant')) {
          msgs.push({ role: 'assistant', text: text.slice(0, 600), timestamp: obj.timestamp as string | undefined });
        }
      } catch {
        // skip malformed line
      }
    }
    return msgs.slice(-maxMessages);
  } catch {
    return [];
  }
}

export async function dispatchToAntigravity(
  cfg: AntigravityConfig,
  prompt: string,
  title = '手机远程指令'
): Promise<CommandDispatchResult> {
  if (!cfg.lsAddress || !cfg.csrfToken) {
    return {
      ok: false,
      message: '未配置 ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN，无法直连本地 Antigravity',
    };
  }

  const url = `http://${cfg.lsAddress}/product.v1.ConversationService/CreateConversation`;
  const body: Record<string, unknown> = {
    title,
    model: 'flash',
    tags: ['mobile-remote'],
    prompt: [{ text: prompt }],
  };
  if (cfg.projectId) {
    body.projectId = cfg.projectId;
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': cfg.csrfToken,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      return {
        ok: false,
        message: `Antigravity 返回 HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as { conversation?: { id?: string } };
    return {
      ok: true,
      conversationId: data.conversation?.id,
      message: '已成功提交给 Antigravity 主控执行',
    };
  } catch (err) {
    return {
      ok: false,
      message: `连接 Antigravity 失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
