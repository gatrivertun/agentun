import { AGENT_IDS, AGENT_PROFILES, type AgentId } from './types';
import { HOSTS, hostChoices, hostLabel, hostNote, hostOf, type HostId, type Team } from './team';
import { t } from './i18n';

const IMG = './assets/setup';
/** 插画里每张工位的位置（以 390×844 的画面为准） */
const DESKS: Record<AgentId, [number, number, number]> = {
  gemini: [22, 446, 166],
  claude: [206, 478, 168],
  gpt: [32, 612, 166],
  deepseek: [206, 636, 172],
};

export interface SetupResult {
  members: AgentId[];
  host: HostId | null;
  /** 点了“先逛逛”，还没真正选过 */
  skipped: boolean;
}

/** 首次设置，也用来调整团队。cancel 为 true 时可以直接返回不改。 */
export function runSetup(root: HTMLElement, team: Team, opts: { step: 0 | 1; firstRun: boolean }): Promise<SetupResult | null> {
  return new Promise((resolve) => {
    const state = { members: opts.firstRun ? [] : [...team.members], host: opts.firstRun ? null : team.host, step: opts.step };
    const el = document.createElement('section');
    el.className = 'setup';
    el.setAttribute('aria-label', t('设置团队', 'Set up your team'));
    el.innerHTML = `
      <div class="setup-room">
        <div class="setup-desks">${AGENT_IDS.map((id) => {
          const [x, y, w] = DESKS[id];
          return `<img data-desk="${id}" src="${IMG}/desk-${id}.webp" alt="" style="left:${x}px;top:${y}px;width:${w}px">`;
        }).join('')}</div>
      </div>
      <div class="setup-sheet">
        <div class="setup-steps"><i></i><i></i></div>
        <h2></h2><p class="setup-sub"></p>
        <div class="setup-body"></div>
        <div class="setup-foot"></div>
      </div>`;
    root.appendChild(el);
    const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
    const body = $('.setup-body');

    const current = (): Team => ({ ...team, members: state.members, host: state.host });

    const place = () => {
      // 画面按屏幕宽度缩放，镜头停在工位区；矮屏再缩小一点，四张桌子都要露出来
      const room = $('.setup-room');
      const fit = el.clientWidth / 390;
      const space = el.clientHeight - $('.setup-sheet').offsetHeight;
      room.style.transform = `translateY(${space - 10 - 800 * fit}px) scale(${fit})`;
      $('.setup-desks').style.transform = `scale(${Math.min(1, (space / fit - 22) / 345)})`;
    };

    const draw = () => {
      for (const id of AGENT_IDS) $(`[data-desk="${id}"]`).classList.toggle('out', !state.members.includes(id));
      el.querySelectorAll('.setup-steps i').forEach((bar, i) => bar.classList.toggle('on', i <= state.step));
      const top = body.scrollTop;
      if (state.step === 0) {
        $('h2').textContent = t('你在用哪些 AI？', 'Which AIs do you use?');
        $('.setup-sub').textContent = t('选中谁，谁就来工作室上班', 'Pick one and she moves into the studio');
        body.innerHTML = `
          <div class="setup-grid">${AGENT_IDS.map(
            (id) => `<button class="setup-who" data-who="${id}" aria-pressed="${state.members.includes(id)}">
              <img src="${IMG}/${id}.webp" alt=""><b>${AGENT_PROFILES[id].displayName}</b><span class="setup-tick"></span></button>`
          ).join('')}</div>
          <p class="setup-soon">${t('Qwen、Kimi、GLM 正在赶来，形象做好后会出现在这里。', 'Qwen, Kimi and GLM are on their way.')}</p>`;
        const n = state.members.length;
        $('.setup-foot').innerHTML = `
          <button class="setup-ghost" data-go="leave">${opts.firstRun ? t('先逛逛', 'Just looking') : t('取消', 'Cancel')}</button>
          <button class="setup-go" data-go="next" ${n ? '' : 'disabled'}>${n ? t(`就这 ${n} 位`, n === 1 ? 'Just her' : `These ${n}`) : t('至少选一位', 'Pick at least one')}</button>`;
      } else {
        const host = hostOf(current());
        $('h2').textContent = t('你平时在哪个软件里指挥 AI？', 'Where do you talk to your AI?');
        $('.setup-sub').textContent = t('它就是主控，右下角的按钮会通向它', 'The button in the studio will lead there');
        body.innerHTML = `<div class="setup-grid">${hostChoices(current())
          .map(
            (h) => `<button class="setup-host" data-host="${h}" aria-pressed="${h === host}">
              <span><b>${hostLabel(h)}</b>${HOSTS[h].by ? `<em>${HOSTS[h].by!()}</em>` : ''}</span><small>${hostNote(h)}</small></button>`
          )
          .join('')}</div>`;
        $('.setup-foot').innerHTML = `
          <button class="setup-ghost" data-go="back">${opts.step === 1 ? t('取消', 'Cancel') : t('上一步', 'Back')}</button>
          <button class="setup-go" data-go="done">${t('进入工作室', 'Enter the studio')}</button>`;
      }
      body.scrollTop = top;
      place();
    };

    const close = (result: SetupResult | null) => {
      removeEventListener('resize', place);
      document.removeEventListener('agentun-back', onBack);
      el.classList.add('leaving');
      el.inert = true;
      window.setTimeout(() => el.remove(), 420);
      resolve(result);
    };
    const back = () => {
      if (state.step === 1 && opts.step === 0) {
        state.step = 0;
        body.scrollTop = 0;
        draw();
      } else close(opts.firstRun ? { members: [...AGENT_IDS], host: null, skipped: true } : null);
    };
    const onBack = (e: Event) => {
      e.preventDefault();
      back();
    };

    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!b) return;
      const { who, host, go } = b.dataset;
      if (who) {
        const id = who as AgentId;
        state.members = AGENT_IDS.filter((x) => (x === id ? !state.members.includes(id) : state.members.includes(x)));
      } else if (host) state.host = host as HostId;
      else if (go === 'leave' || go === 'back') return back();
      else if (go === 'next') {
        state.step = 1;
        body.scrollTop = 0;
      } else if (go === 'done') return close({ members: state.members, host: hostOf(current()), skipped: false });
      draw();
      // 重画后把焦点还给刚才按的按钮，读屏和键盘用户不会迷路
      const again = who ? `[data-who="${who}"]` : host ? `[data-host="${host}"]` : '.setup-go';
      el.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
    });
    addEventListener('resize', place);
    document.addEventListener('agentun-back', onBack);
    draw();
  });
}
