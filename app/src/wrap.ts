/** 字宽，以一个汉字为 1 */
const width = (s: string): number =>
  Array.from(s).reduce((w, c) => w + (c === '\ufe0f' || c === '\u200d' ? 0 : /[\u0000-\u02ff]/.test(c) ? 0.62 : 1), 0);

/**
 * 中文气泡断行。排版引擎遇到“GPT 写的”会在空格处提前换行，句尾的！和）会单独掉到下一行。
 * 这里让标点和表情跟着前一个字走，英文单词不拆开，并让各行长短接近。
 */
export function wrapZh(line: string, max = 12): string {
  const words = line.match(/[（“「《【]*(?:[A-Za-z0-9.%+<>/_-]+|[^\s])(?:\s*[\p{Extended_Pictographic}\ufe0f\u200d]+|[，。！？、：；…—~）”」》】!?,:;)'"]+)*\s*/gu) ?? [line];
  const fill = (limit: number): string[] => {
    const rows = [''];
    for (const w of words) {
      const row = rows[rows.length - 1];
      if (row && width(row + w.trimEnd()) > limit) rows.push(w);
      else rows[rows.length - 1] = row + w;
    }
    return rows.map((r) => r.trimEnd());
  };
  let best = fill(max);
  // 行数不变的前提下尽量收窄，最后一行就不会只剩一两个字
  for (let limit = max - 0.5; limit >= 5; limit -= 0.5) {
    const rows = fill(limit);
    if (rows.length > best.length) break;
    best = rows;
  }
  return best.join('\n');
}
