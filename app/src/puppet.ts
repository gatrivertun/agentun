import * as PIXI from 'pixi.js';
import { Assets, Container, Sprite, Texture } from 'pixi.js';
import { rigbyPixi, type RigbySkeleton as Skeleton } from '@rigby2d/pixi-js';

/**
 * 骨骼动画角色。场景逻辑照旧给 rig.sprite 换“贴图”，但这里的贴图只是写着动作名的空白标记；
 * 每帧读出标记，播放对应的骨骼动画，所以走位、摸鱼、戳一戳等规则不用另写一份。
 */

export const PUPPET_STATES = [
  'typing', 'coffee', 'slack', 'gaming', 'reading', 'phone', 'snack', 'music', 'angry', 'sleep', 'special',
  'walk', 'walkCoffee', 'walkBook', 'sofa', 'window', 'petcat', 'visit', 'poke',
] as const;
export type PuppetState = (typeof PUPPET_STATES)[number];

/** special 的四格含义与逐帧角色一致：等批准、卡住、等批准、昏倒 */
const SPECIAL = ['waiting', 'stuck', 'waiting', 'fainted'];

export function puppetMarkers(): Record<PuppetState, Texture[]> {
  const mark = (label: string) => new Texture({ source: Texture.EMPTY.source, label });
  const out = {} as Record<PuppetState, Texture[]>;
  for (const s of PUPPET_STATES) {
    const label = s === 'slack' ? 'gaming' : s;
    out[s] = s === 'special' ? SPECIAL.map(mark) : Array.from({ length: s === 'poke' ? 5 : 8 }, () => mark(label));
  }
  return out;
}

/** 离开工位时用哪套骨骼、播哪段动画；不在表里的都是坐在桌前的动作 */
const ROAM: Record<string, [pose: 'walk' | 'sofa' | 'crouch', clip: string]> = {
  walk: ['walk', 'walk'],
  walkCoffee: ['walk', 'walk_coffee'],
  walkBook: ['walk', 'walk_book'],
  window: ['walk', 'stand'],
  visit: ['walk', 'stand'],
  sofa: ['sofa', 'sofa'],
  petcat: ['crouch', 'petcat'],
};

/** 拿在手里的东西，桌上那一份要先收起来 */
const TAKEN: Record<string, 'cup' | 'boba' | 'phones'> = { coffee: 'cup', walkCoffee: 'cup', snack: 'boba', music: 'phones' };

// 以下是 workstation.jpg（1536×1024）里的坐标
const DESK = { left: 268, top: 114, width: 987, height: 839 };
const DESK_ORIGIN = { x: DESK.left + DESK.width / 2, y: DESK.top + DESK.height * 0.88 };
/** 与场景里空桌子的显示大小一致：贴图缩到 1/3，再放大 1.12 */
const DESK_SCALE = 1.12 / 3;
const ROAM_SCALE = 0.235;
const ROAM_FEET = 38;

export class Puppet {
  /** 工位：桌子、坐着的她、椅背 */
  readonly station = new Container();
  /** 离开工位时的她 */
  readonly roamer = new Container();
  private clip = '';
  private elapsed = 0;

  private constructor(
    private seat: Skeleton,
    private poses: Record<'walk' | 'sofa' | 'crouch', Skeleton>,
    private chair: Sprite,
    private faint: Sprite,
    private items: Record<'cup' | 'boba' | 'phones', Sprite>,
    desk: Sprite
  ) {
    const room = new Container();
    room.position.set(-DESK_ORIGIN.x * DESK_SCALE, -DESK_ORIGIN.y * DESK_SCALE);
    room.scale.set(DESK_SCALE);
    seat.position.set(588, 852);
    seat.scale.set(0.6);
    const place = (s: Sprite, x: number, y: number, h: number) => {
      s.anchor.set(0.5, 1);
      s.position.set(x, y);
      s.scale.set(h / s.texture.height);
    };
    for (const s of [desk, chair]) {
      s.position.set(DESK.left, DESK.top);
      s.setSize(DESK.width, DESK.height);
    }
    place(items.phones, 1188, 470, 98);
    place(items.boba, 1098, 478, 118);
    place(items.cup, 1052, 530, 78);
    place(faint, 640, 985, 330);
    room.addChild(desk, items.phones, items.boba, items.cup, seat, chair, faint);
    this.station.addChild(room);
    for (const p of Object.values(poses)) {
      p.position.set(0, ROAM_FEET);
      p.scale.set(ROAM_SCALE);
      this.roamer.addChild(p);
    }
    // 独立渲染组：换动作时只重排她自己
    this.station.isRenderGroup = true;
    this.roamer.isRenderGroup = true;
  }

  static async load(dir: string): Promise<Puppet> {
    const { loadRigby, RigbySkeleton } = rigbyPixi(PIXI);
    const skeleton = async (name: string) => new RigbySkeleton(await loadRigby(`${dir}/${name}.json`, `${dir}/${name}.atlas`), { autoUpdate: false });
    const sprite = async (name: string) => new Sprite(await Assets.load<Texture>(`${dir}/${name}.webp`));
    const [seat, walk, sofa, crouch, desk, chair, faint, cup, boba, phones] = await Promise.all([
      skeleton('seat'), skeleton('walk'), skeleton('sofa'), skeleton('crouch'),
      sprite('desk'), sprite('chair'), sprite('faint'), sprite('cup'), sprite('boba'), sprite('phones'),
    ]);
    return new Puppet(seat, { walk, sofa, crouch }, chair, faint, { cup, boba, phones }, desk);
  }

  update(action: string, dt: number): void {
    this.elapsed += dt;
    const roam = ROAM[action];
    const fainted = action === 'fainted';
    const atDesk = !roam && !fainted;
    this.roamer.visible = !!roam;
    this.seat.visible = atDesk;
    this.faint.visible = fainted;
    for (const [name, s] of Object.entries(this.items)) s.visible = TAKEN[action] !== name;
    for (const [name, p] of Object.entries(this.poses)) p.visible = roam?.[0] === name;

    if (fainted) {
      const k = 330 / this.faint.texture.height;
      this.faint.scale.set(k, k * (1 + 0.012 * Math.sin(this.elapsed * 2.2)));
    } else {
      const active = roam ? this.poses[roam[0]] : this.seat;
      const clip = roam ? roam[1] : action;
      if (this.clip !== action) active.play(active.hasAnimation(clip) ? clip : 'typing', true, active.isPlaying() ? 0.25 : 0);
      active.update(dt);
      // 零件换了、总顶点数却没变时，PixiJS 会沿用旧的三角形排列而花屏，所以每帧要求重排
      const group = active.parentRenderGroup;
      if (group) group.structureDidChange = true;
    }
    this.clip = action;
  }
}
