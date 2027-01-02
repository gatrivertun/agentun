import { AGENT_IDS, AGENT_PROFILES, type AgentId } from './types';
import { HOSTS, hostChoices, hostLabel, hostNote, hostOf, type HostId, type Team } from './team';
import { addressed, CALLNAME_MAX, callName, cleanName, nameChoices, saveCallName } from './callname';
import { lang, saveLang, t, type Lang } from './i18n';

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
    const state = { members: opts.firstRun ? [] : [...team.members], host: opts.firstRun ? null : team.host, step: opts.step as number, name: callName };
    /** 称呼只在第一次问，之后在设置里改 */
    const last = opts.firstRun ? 2 : 1;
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
      ${opts.firstRun ? `<div class="setup-lang" role="group" aria-label="Language">${(['zh', 'en'] as Lang[]).map((l) => `<button data-lang="${l}">${l === 'zh' ? '中文' : 'English'}</button>`).join('')}</div>` : ''}
      <div class="setup-say" aria-hidden="true" hidden></div>
      <div class="setup-sheet">
        <div class="setup-steps">${'<i></i>'.repeat(last + 1)}</div>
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
      const top = opts.firstRun ? 68 : 22; // 首次设置上方要放语言按钮和气泡
      const space = el.clientHeight - $('.setup-sheet').offsetHeight;
      room.style.transform = `translateY(${space - 10 - 800 * fit}px) scale(${fit})`;
      $('.setup-desks').style.transform = `scale(${Math.min(1, (space / fit - top) / 345)})`;
    };

    const draw = () => {
      for (const id of AGENT_IDS) $(`[data-desk="${id}"]`).classList.toggle('out', !state.members.includes(id));
      el.querySelectorAll('.setup-steps i').forEach((bar, i) => bar.classList.toggle('on', i <= state.step));
      el.querySelectorAll<HTMLElement>('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
      $('.setup-say').hidden = state.step !== 2;
      const langs = el.querySelector<HTMLElement>('.setup-lang');
      if (langs) langs.hidden = state.step !== 0;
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
      } else if (state.step === 2) {
        drawName();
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
          <button class="setup-go" data-go="${last === 2 ? 'next' : 'done'}">${last === 2 ? t('下一步', 'Next') : t('进入工作室', 'Enter the studio')}</button>`;
      }
      body.scrollTop = top;
      place();
    };

    const preview = () => {
      const id = state.members[0];
      const [x, y, w] = DESKS[id];
      const say = $('.setup-say');
      say.textContent = addressed(id === 'deepseek' ? t('主人好，随时可以开工 🐳', 'Ready when you are, boss 🐳') : t('收到，老大！马上开工 ✨', 'On it, boss! ✨'), id, cleanName(state.name));
      // 气泡放在她头顶，量的是缩放后的实际位置
      const desk = $(`[data-desk="${id}"]`).getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const half = say.offsetWidth / 2;
      const center = desk.width ? desk.left - box.left + desk.width * 0.4 : x + w * 0.4;
      say.style.left = `${Math.max(half + 12, Math.min(el.clientWidth - half - 12, center))}px`;
      say.style.top = `${Math.max(8, (desk.width ? desk.top - box.top : y) - say.offsetHeight + 4)}px`;
    };

    const drawName = () => {
      const custom = state.name !== '' && !nameChoices().some((c) => c.value === state.name);
      $('h2').textContent = t('她们怎么称呼你？', 'What should they call you?');
      $('.setup-sub').textContent = t('以后在设置里随时能改', 'You can change this later in Settings');
      body.innerHTML = `<div class="setup-names">${nameChoices()
        .map((c) => `<button data-name="${c.value}" aria-pressed="${c.value === state.name}">${c.label}</button>`)
        .join('')}</div>
        <input class="set-url" id="setup-name" type="text" maxlength="${CALLNAME_MAX}" autocomplete="off" aria-label="${t('自己写一个', 'Or type your own')}" placeholder="${t('自己写一个', 'Or type your own')}">`;
      const input = $<HTMLInputElement>('#setup-name');
      if (custom) input.value = state.name; // 用属性赋值，名字里有引号也不会破坏页面
      input.addEventListener('input', () => {
        state.name = input.value;
        body.querySelectorAll('[data-name]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-name') === cleanName(input.value))));
        preview();
      });
      $('.setup-foot').innerHTML = `
        <button class="setup-ghost" data-go="back">${t('上一步', 'Back')}</button>
        <button class="setup-go" data-go="done">${t('进入工作室', 'Enter the studio')}</button>`;
      requestAnimationFrame(preview);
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
      if (state.step > opts.step) {
        state.step -= 1;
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
      const { who, host, go, name, lang: nextLang } = b.dataset;
      if (nextLang) {
        // 换语言后，原来语言里的预设称呼就不合适了；自己写的保留
        if (nextLang !== lang && nameChoices().some((c) => c.value === state.name)) state.name = '';
        saveLang(nextLang as Lang);
      } else if (name !== undefined) state.name = name;
      else if (who) {
        const id = who as AgentId;
        state.members = AGENT_IDS.filter((x) => (x === id ? !state.members.includes(id) : state.members.includes(x)));
      } else if (host) state.host = host as HostId;
      else if (go === 'leave' || go === 'back') return back();
      else if (go === 'next') {
        state.step += 1;
        body.scrollTop = 0;
      } else if (go === 'done') {
        if (opts.firstRun) saveCallName(state.name);
        return close({ members: state.members, host: hostOf(current()), skipped: false });
      }
      draw();
      // 重画后把焦点还给刚才按的按钮，读屏和键盘用户不会迷路
      const again = who ? `[data-who="${who}"]` : host ? `[data-host="${host}"]` : nextLang ? `[data-lang="${nextLang}"]` : name !== undefined ? `[data-name="${name}"]` : '.setup-go';
      el.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
    });
    addEventListener('resize', place);
    document.addEventListener('agentun-back', onBack);
    draw();
  });
}
