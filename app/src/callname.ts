import { lang, t } from './i18n';

const KEY = 'agentun_callname_v1';
export const CALLNAME_MAX = 12;

/** 去掉换行和多余空格；太长的名字气泡里放不下 */
export const cleanName = (raw: string): string => Array.from(raw.replace(/\s+/g, ' ').trim()).slice(0, CALLNAME_MAX).join('');

function load(): string {
  try {
    return cleanName(localStorage.getItem(KEY) ?? '');
  } catch {
    return '';
  }
}

/** 空字符串表示各叫各的：大家叫老大，DeepSeek 叫主人 */
export let callName = load();

export function saveCallName(raw: string): void {
  callName = cleanName(raw);
  try {
    localStorage.setItem(KEY, callName);
  } catch {
    // 存储不可用
  }
}

export const nameChoices = (): { label: string; value: string }[] => [
  { label: t('随她们叫', 'Up to them'), value: '' },
  ...(lang === 'en' ? ['Boss', 'Captain', 'Chief'] : ['老大', '老板', '主人']).map((x) => ({ label: x, value: x })),
];

/** 把台词里的称呼换成用户选的。用函数当替换值，名字里有 $ 也不会出错 */
export function addressed(line: string, speaker?: string, name = callName): string {
  // 没指定称呼时，女仆对谁都叫主人；公用台词里写的是老大
  if (!name) return speaker === 'deepseek' && lang === 'zh' ? line.replace(/老大/g, '主人') : line;
  return lang === 'en' ? line.replace(/\bboss\b/gi, () => name) : line.replace(/老大|主人/g, () => name);
}
