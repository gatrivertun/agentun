export type Lang = 'zh' | 'en';

const KEY = 'agentun_lang_v1';

function detect(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    // 存储不可用
  }
  return /^zh\b/i.test(navigator.language || 'zh') ? 'zh' : 'en';
}

export let lang: Lang = detect();

export function saveLang(next: Lang): void {
  lang = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // 存储不可用
  }
}

/** 中英文写在一起，改文案时不会漏掉另一种语言。 */
export const t = (zh: string, en: string): string => (lang === 'en' ? en : zh);
