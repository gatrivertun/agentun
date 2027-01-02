// 电脑端发给手机的文字跟随手机语言；手机连上后会用 set_team 告诉我们。
export type Lang = 'zh' | 'en';
let current: Lang = 'zh';

export function setLang(lang: unknown): void {
  current = lang === 'en' ? 'en' : 'zh';
}

export function t(zh: string, en: string): string {
  return current === 'en' ? en : zh;
}
