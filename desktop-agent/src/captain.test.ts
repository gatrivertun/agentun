import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { CaptainHub, childEnv, describeTool, parseClaudeTranscript, type ChatView } from './captain.ts';
import { DshTurnWatcher, dshSnapshot, parseDshSession, readFrames, scanDsh } from './dshLog.ts';
import { parseBalance } from './balance.ts';
import { modelOwner } from './logScanner.ts';
import { TeamStore, parseTeam } from './team.ts';

const posix = { skip: process.platform === 'win32' ? '假的命令行脚本只在 Linux/macOS 上能直接运行' : false };

// 按真实 Claude Code 2.1 的输出格式写的替身：要求批准一条命令，再把结果说出来
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs=require('fs'),path=require('path');const args=process.argv.slice(2);
const i=args.indexOf('--resume');const sid=i>=0?args[i+1]:'new-session';
const out=o=>process.stdout.write(JSON.stringify({session_id:sid,...o})+'\\n');let text='';
require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
 if(m.type==='user'){text=m.message.content;out({type:'system',subtype:'init',cwd:process.cwd()});
  if(text==='crash'){process.stderr.write('boom');process.exit(3)}
  if(text==='hang')return;
  if(text==='env'){out({type:'assistant',message:{content:[{type:'text',text:args.join(' ')}]}});return out({type:'result',subtype:'success',is_error:false})}
  out({type:'assistant',message:{content:[{type:'tool_use',id:'t',name:'Bash',input:{command:'npm test'}}]}});
  out({type:'control_request',request_id:'r1',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'npm test'}}});}
 if(m.type==='control_request'&&m.request.subtype==='interrupt')out({type:'result',subtype:'error_during_execution',is_error:true});
 if(m.type==='control_response'){out({type:'assistant',message:{content:[{type:'text',text:'decision='+JSON.stringify(m.response.response)}]}});out({type:'result',subtype:'success',is_error:false});}
}).on('close',()=>process.exit(0));`;

const FAKE_CODEX = `
const out=o=>process.stdout.write(JSON.stringify(o)+'\\n');const T='thread-1';
require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
 if(m.method==='initialize')out({id:m.id,result:{}});
 if(m.method==='thread/list')out({id:m.id,result:{data:[{id:T,preview:'old chat',cwd:process.env.FAKE_CWD,updatedAt:1798000000}]}});
 if(m.method==='thread/read')out({id:m.id,result:{thread:{turns:[{items:[{type:'userMessage',content:[{type:'text',text:'hi'}]},{type:'agentMessage',text:'hello'}]}]}}});
 if(m.method==='thread/resume'||m.method==='thread/start'){globalThis.p=m.params;out({id:m.id,result:{thread:{id:T}}})}
 if(m.method==='turn/start'){out({id:m.id,result:{}});out({method:'turn/started',params:{threadId:T,turn:{id:'u1'}}});
  const item={type:'fileChange',id:'f1',changes:[{path:'a.txt',diff:'+hi'}]};
  out({method:'item/started',params:{threadId:T,item}});out({id:77,method:'item/fileChange/requestApproval',params:{threadId:T,turnId:'u1',itemId:'f1'}});}
 if(m.id===77){out({method:'item/completed',params:{threadId:T,item:{type:'agentMessage',id:'a1',text:m.result.decision+' '+globalThis.p.approvalPolicy}}});
  out({method:'turn/completed',params:{threadId:T,turn:{id:'u1',status:'completed',error:null}}});}
});`;

function setup(approvalTimeoutMs?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-'));
  const project = path.join(dir, 'my-app');
  const logs = path.join(dir, 'projects', 'x');
  fs.mkdirSync(project);
  fs.mkdirSync(logs, { recursive: true });
  const claudeBin = path.join(dir, 'claude');
  const codexJs = path.join(dir, 'codex.cjs');
  fs.writeFileSync(claudeBin, FAKE_CLAUDE, { mode: 0o755 });
  fs.writeFileSync(codexJs, FAKE_CODEX);
  const line = (o: object) => JSON.stringify({ cwd: project, timestamp: '2027-01-01T00:00:00Z', ...o });
  fs.writeFileSync(
    path.join(logs, 'old-session.jsonl'),
    [
      line({ type: 'user', message: { role: 'user', content: '修一下登录页' } }),
      line({ type: 'assistant', message: { role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: '修好了' }] } }),
    ].join('\n')
  );
  const views: ChatView[] = [];
  const hub = new CaptainHub(
    { claudeBin, codexJs, claudeDir: path.join(dir, 'projects'), approvalTimeoutMs, env: { ...process.env, FAKE_CWD: project } },
    (v) => views.push(structuredClone(v))
  );
  const until = async (ok: (v: ChatView) => boolean): Promise<ChatView> => {
    for (let i = 0; i < 400; i++) {
      const hit = views.find(ok);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout: ${JSON.stringify(views.at(-1))}`);
  };
  return { hub, views, until, project, dir };
}

test('claude: lists chats, asks the phone before running, and resumes the same chat', posix, async () => {
  const { hub, until, project } = setup();
  const [conv] = await hub.list('claude-code');
  assert.deepEqual([conv.id, conv.title, conv.cwd], ['old-session', '修一下登录页', project]);

  await hub.send('claude-code', { conversationId: conv.id, text: '跑测试', requestId: 'q1' });
  const asking = await until((v) => v.approvals.length === 1);
  assert.equal(asking.approvals[0].detail, 'npm test');
  assert.equal(asking.messages[1].text, '修好了');
  assert.equal(hub.active('claude-code')?.waiting?.tool, 'Bash');
  await assert.rejects(hub.send('claude-code', { conversationId: conv.id, text: '再来' }), /还在忙/);

  const id = asking.approvals[0].id;
  assert.equal(hub.answer(id, true), true);
  assert.equal(hub.answer(id, true), false, '同一条批准不能用第二次');
  const done = await until((v) => !v.running);
  assert.match(done.live.at(-1)!.text, /"behavior":"allow"/);
  assert.equal(done.error, null);
  assert.equal(hub.active('claude-code'), null);
});

test('claude: no answer means no', posix, async () => {
  const { hub, until } = setup(60);
  await hub.send('claude-code', { text: '跑测试' });
  const done = await until((v) => !v.running);
  assert.equal(done.conversationId, 'new-session');
  assert.match(done.live.at(-1)!.text, /"behavior":"deny"/);
});

test('claude: crash and stop both end the turn', posix, async () => {
  const a = setup();
  await a.hub.send('claude-code', { text: 'crash' }).catch(() => {});
  assert.match((await a.until((v) => !v.running)).error ?? '', /boom/);

  const b = setup();
  const view = await b.hub.send('claude-code', { text: 'hang' });
  b.hub.stop('claude-code', view.conversationId);
  assert.equal((await b.until((v) => !v.running)).error, null);
});

test('claude: always starts in ask-first mode', posix, async () => {
  const { hub, until } = setup();
  await hub.send('claude-code', { text: 'env' });
  const said = (await until((v) => !v.running)).live.at(-1)!.text;
  assert.match(said, /--permission-mode default/);
  assert.doesNotMatch(said, /dangerously|bypass/);
});

test('the phone can only pick folders the tool already used', posix, async () => {
  const { hub, until, project } = setup();
  await hub.send('claude-code', { text: 'env', cwd: '/etc' });
  await until((v) => !v.running);
  // 不认识的目录会退回到最近用过的项目
  assert.equal((await hub.list('claude-code'))[0].cwd, project);
  assert.deepEqual((await hub.projects('codex')).map((p) => p.cwd), [project], '没在 Codex 里用过的项目也能选');
  await assert.rejects(hub.send('claude-code', { conversationId: '../../etc/passwd', text: 'x' }), /找不到/);
  hub.dispose();
});

test('codex: asks before editing and declines when told to', posix, async () => {
  const { hub, until } = setup();
  const [conv] = await hub.list('codex');
  assert.equal((await hub.open('codex', conv.id)).messages[1].text, 'hello');
  await hub.send('codex', { conversationId: conv.id, text: '改一下' });
  const asking = await until((v) => v.approvals.length === 1);
  assert.match(asking.approvals[0].detail, /a\.txt\n\+hi/);
  hub.answer(asking.approvals[0].id, false);
  const done = await until((v) => !v.running);
  assert.equal(done.live.at(-1)!.text, 'decline untrusted');
  hub.dispose();
});

test('daemon secrets never reach the AI process', () => {
  const env = childEnv({ PATH: '/bin', AGENT_TOKEN: 'a', MOBILE_TOKEN: 'b', DEEPSEEK_API_KEY: 'c', Relay_Ws_Url: 'd' });
  assert.deepEqual(env, { PATH: '/bin' });
});

test('transcript keeps what people said and drops the plumbing', () => {
  const msgs = parseClaudeTranscript([
    { type: 'user', isMeta: true, message: { content: 'meta' } },
    { type: 'user', message: { content: '<system-reminder>x</system-reminder>你好' } },
    { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'big output' }] } },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: '在' }] } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'sub' }] } },
  ]);
  assert.deepEqual(msgs.map((m) => m.text), ['你好', '在']);
  assert.equal(describeTool('Write', { file_path: '/a.txt', content: 'hi' }), '/a.txt\nhi');
});

const dshLines = (...evs: object[]) =>
  [{ type: 'session', version: 4, id: 's1', cwd: '/home/me/shop', delegationDepth: 0 }, ...evs].map((e) => JSON.stringify(e)).join('\n') + '\n';

test('dsh: working, waiting, done and failed come from turn events', () => {
  const now = Date.now();
  const start = { type: 'turn/start', time: now - 9000, data: { turn: 1 } };
  const ask = { type: 'approval/asked', time: now - 8000, data: {} };
  const end = (kind: string) => ({ type: 'turn/end', time: now - 1000, data: { turn: 1, reason: { kind } } });
  const status = (...evs: object[]) => dshSnapshot([parseDshSession(dshLines(...evs))!], now)?.status;
  assert.equal(status(start), 'working');
  assert.equal(status(start, ask), 'waiting_approval');
  assert.equal(status(start, ask, { type: 'approval/decided', time: now, data: {} }), 'working');
  assert.equal(status(start, end('completed')), 'done');
  assert.equal(status(start, end('error')), 'stuck');
  assert.equal(status({ ...start, time: now - 3600_000 * 2 }), 'sleeping', '程序被直接关掉时不能一直显示在干活');
  assert.equal(parseDshSession(dshLines().replace('"delegationDepth":0', '"delegationDepth":1')), null);
});

const zstd = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;
test('dsh: reads appended compressed logs and ignores a half-written tail', { skip: !zstd && '当前 Node 没有 zstd' }, () => {
  const now = Date.now();
  const a = zstd!(Buffer.from(dshLines({ type: 'turn/start', time: now, data: { turn: 1 } })));
  const b = zstd!(Buffer.from(JSON.stringify({ type: 'turn/end', time: now, data: { turn: 1, reason: { kind: 'completed' } } }) + '\n'));
  assert.equal(parseDshSession(readFrames(Buffer.concat([a, b.subarray(0, b.length - 5)])))?.open, true);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-'));
  const dir = path.join(home, 'sessions', '--shop--', 's1');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, a);
  const watcher = new DshTurnWatcher();
  assert.deepEqual(watcher.finished(scanDsh(home)), []);
  fs.writeFileSync(file, Buffer.concat([a, b]));
  const done = scanDsh(home);
  assert.equal(done[0].project, 'shop');
  assert.equal(watcher.finished(done).length, 1);
  assert.equal(watcher.finished(done).length, 0, '同一轮只提醒一次');
});

test('balance: official response shape, and an empty account', () => {
  const raw = { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '0.00' }, { currency: 'CNY', total_balance: '110.00' }] };
  assert.deepEqual(parseBalance(raw, 'now'), { currency: 'CNY', total: 110, enough: true, capturedAt: 'now' });
  assert.equal(parseBalance({ ...raw, is_available: false }, 'now')?.enough, false);
  assert.equal(parseBalance({ error: {} }, 'now'), null);
});

test('claude code sessions belong to the model that really answers', () => {
  const say = (model: string) => ({ type: 'assistant', message: { model } });
  assert.equal(modelOwner([say('claude-opus'), say('deepseek-chat'), { type: 'user' }]), 'deepseek');
  assert.equal(modelOwner([say('claude-opus'), say('<synthetic>')]), 'claude');
  assert.equal(modelOwner([say('glm-5')]), 'other');
  assert.equal(modelOwner([]), 'claude');
});

test('team: bad input falls back, and shared apps follow the chosen character', () => {
  assert.equal(parseTeam({ members: ['hacker'], lang: 'fr' }).members.length, 4);
  assert.equal(parseTeam({ callName: ' 船\n长"<b>` 一二三四五六七八九十 ' }).callName, '船长b 一二三四五六七八');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), 'd', 'team.json');
  const store = new TeamStore(file);
  store.update({ lang: 'zh', members: ['claude', 'deepseek'], tools: { claude: 'workbuddy', deepseek: 'rm -rf' } });
  assert.equal(new TeamStore(file).ownerOf('workbuddy', 'deepseek'), 'claude');
  assert.equal(store.ownerOf('cursor', 'gemini'), 'gemini');
  assert.equal(store.team.tools.deepseek, undefined);
});
