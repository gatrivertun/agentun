/** 场景地面上的寻路：网格 A* 找路，再拉直成几段直线。坐标都是脚底位置。 */

export interface Point {
  x: number;
  y: number;
}

/** 占地矩形，不是图片的外框 */
export interface Block {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const CELL = 12;
/** 能走但不想走的地方（家具背后，人会被挡住），按几倍路程算 */
const AVOID_COST = 4;

const inside = (b: Block, x: number, y: number) => x > b.left && x < b.right && y > b.top && y < b.bottom;

/**
 * 返回从 from 走到 to 依次要经过的点（不含起点，最后一个就是 to）。
 * 起点或终点落在障碍里（比如要站上跑步机）时，只在那一小段直走，其余路程照样绕开。
 */
export function findPath(from: Point, to: Point, blocks: Block[], avoid: Block[], area: Block): Point[] {
  const weight = (x: number, y: number) => (avoid.some((b) => inside(b, x, y)) ? AVOID_COST : 1);
  const cols = Math.floor((area.right - area.left) / CELL) + 1;
  const rows = Math.floor((area.bottom - area.top) / CELL) + 1;
  const at = (i: number): Point => ({ x: area.left + (i % cols) * CELL, y: area.top + Math.floor(i / cols) * CELL });
  const free = new Uint8Array(cols * rows);
  const price = new Float64Array(cols * rows);
  for (let i = 0; i < free.length; i++) {
    const p = at(i);
    free[i] = blocks.some((b) => inside(b, p.x, p.y)) ? 0 : 1;
    price[i] = weight(p.x, p.y);
  }

  const nearestFree = (p: Point): number => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < free.length; i++) {
      if (!free[i]) continue;
      const q = at(i);
      const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };
  const start = nearestFree(from);
  const goal = nearestFree(to);
  if (start < 0 || goal < 0) return [to];

  const cost = new Float64Array(free.length).fill(Infinity);
  const prev = new Int32Array(free.length).fill(-1);
  const closed = new Uint8Array(free.length);
  const target = at(goal);
  const left = (i: number) => Math.hypot(at(i).x - target.x, at(i).y - target.y);
  const open = new Map<number, number>([[start, left(start)]]);
  cost[start] = 0;
  while (open.size > 0) {
    let cur = -1;
    let low = Infinity;
    for (const [i, f] of open) {
      if (f < low) {
        low = f;
        cur = i;
      }
    }
    if (cur === goal) break;
    open.delete(cur);
    closed[cur] = 1;
    const cx = cur % cols;
    const cy = Math.floor(cur / cols);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = ny * cols + nx;
        // 斜着走时两侧都要空，避免蹭过桌角
        if (!free[n] || closed[n] || !free[cy * cols + nx] || !free[ny * cols + cx]) continue;
        const c = cost[cur] + CELL * Math.hypot(dx, dy) * price[n];
        if (c < cost[n]) {
          cost[n] = c;
          prev[n] = cur;
          open.set(n, c + left(n));
        }
      }
    }
  }
  if (goal !== start && prev[goal] < 0) return [to];

  const cells: Point[] = [];
  for (let i = goal; i >= 0; i = prev[i]) cells.unshift(at(i));

  /** 直线走过去的代价；撞到障碍就是无穷大 */
  const straight = (a: Point, b: Point): number => {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(length / 4));
    let sum = 0;
    for (let k = 0; k <= steps; k++) {
      const x = a.x + ((b.x - a.x) * k) / steps;
      const y = a.y + ((b.y - a.y) * k) / steps;
      if (blocks.some((r) => inside(r, x, y))) return Infinity;
      if (k > 0) sum += weight(x, y);
    }
    return (sum * length) / steps;
  };
  const points = blocks.some((b) => inside(b, from.x, from.y)) ? cells : [from, ...cells.slice(1)];
  if (!blocks.some((b) => inside(b, to.x, to.y)) && straight(points[points.length - 1], to) < Infinity) points.push(to);
  // 每个点到起点的累计代价：拉直后不比原路线差才拉
  const spent = [0];
  for (let k = 1; k < points.length; k++) spent.push(spent[k - 1] + straight(points[k - 1], points[k]));
  const out: Point[] = [];
  let i = 0;
  if (points[0] !== from) out.push(points[0]);
  while (i < points.length - 1) {
    let j = points.length - 1;
    while (j > i + 1 && straight(points[i], points[j]) > spent[j] - spent[i] + 2) j--;
    out.push(points[j]);
    i = j;
  }
  if (out[out.length - 1] !== to) out.push(to);
  return out;
}
