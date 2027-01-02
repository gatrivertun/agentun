import {
  Application,
  Container,
  Graphics,
  Sprite,
  Text,
  TextStyle,
  Texture,
  FederatedPointerEvent,
} from 'pixi.js';
import { AGENT_IDS, type AgentId } from './types';
import { addressed } from './callname';
import { lang, t } from './i18n';
import { PERSONA_CHATTER_SCRIPTS, PERSONA_DONE, PERSONA_THOUGHTS, SOUNDS_LIKE_REPORT } from './personaLines';
import { PERSONA_CHATTER_SCRIPTS_EN, PERSONA_DONE_EN, PERSONA_THOUGHTS_EN, SOUNDS_LIKE_REPORT_EN } from './personaLinesEn';
import { findPath, type Block, type Point } from './pathing';
import { Puppet, puppetMarkers } from './puppet';
import { wrapZh } from './wrap';

/** 有真实状态数据的角色；其余的只在场景里活动 */

/** 起身和坐回时站的位置：椅子左前方的空地，相对工位 */
const STAND = { x: -112, y: 54 };
/** 人有宽度，绕开家具时脚底要多留的余量 */
const BODY = { side: 42, back: 30, front: 12 };

export type SisterAnimState =
  | 'typing'
  | 'coffee'
  | 'slack'
  | 'gaming'
  | 'reading'
  | 'phone'
  | 'snack'
  | 'music'
  | 'angry'
  | 'sleep'
  | 'waiting'
  | 'stuck'
  | 'fainted'
  | 'walk';

export type WeatherMode = 'day' | 'sunset' | 'rain' | 'night';

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface GlassDrop {
  x: number;
  y: number;
  r: number;
  speed: number;
}

interface CloudPuff {
  gfx: Graphics;
  speed: number;
  baseY: number;
}

interface StarDot {
  gfx: Graphics;
  phase: number;
}

interface SisterAssets {
  typing: Texture[]; // 8 frames
  coffee: Texture[]; // 8 frames
  slack: Texture[]; // legacy fallback
  gaming: Texture[]; // 8 frames
  reading: Texture[]; // 8 frames
  phone: Texture[]; // 8 frames
  snack: Texture[]; // 8 frames
  music: Texture[]; // 8 frames
  angry: Texture[]; // 8 frames
  sleep: Texture[]; // 8 frames
  special: Texture[]; // 8 frames
  walk: Texture[]; // 8 frames
  walkCoffee: Texture[]; // 8 frames holding coffee cup!
  walkBook: Texture[]; // 8 frames holding book!
  sofa: Texture[]; // 8 frames lounging on sofa!
  window: Texture[]; // 8 frames gazing out window!
  petcat: Texture[]; // 8 frames petting the orange cat!
  visit: Texture[]; // 8 frames visiting coworker desk!
  poke: Texture[]; // 8 frames
}

interface SisterRig {
  id: AgentId;
  /** 骨骼动画角色才有；其余角色逐帧换图 */
  puppet?: Puppet;
  sprite: Sprite;
  fadeSprite: Sprite; // Cross-fade overlay for silky smooth frame transitions!
  fadeAlpha: number;
  emptyDeskSprite: Sprite; // Stays behind on the floor whenever she leaves her desk!
  /** 属于她的全部画面元素，不在团队里时一起隐藏 */
  parts: (Container & { agentunEvents?: Container['eventMode'] })[];
  speakHalo: Graphics; // Subtle glowing floor ring when she is speaking in the top dialogue bar!
  speakHaloTimer: number;
  shadow: Graphics;
  assets: SisterAssets;
  state: SisterAnimState;
  manualOverride: boolean;
  homeX: number;
  homeY: number;
  baseScale: number;
  frameIdx: number;
  frameTimer: number;
  pauseTimer: number;
  sipCount: number;
  // Autonomous mini-behavior: walk to coffee, bookshelf, sofa, window, petcat, trash, or treadmill!
  routine:
    | 'none'
    | 'to_coffee'
    | 'at_coffee'
    | 'return_coffee'
    | 'to_bookshelf'
    | 'at_bookshelf'
    | 'return_book'
    | 'to_sofa'
    | 'on_sofa'
    | 'to_window'
    | 'at_window'
    | 'to_petcat'
    | 'at_petcat'
    | 'to_trash'
    | 'at_trash'
    | 'to_treadmill'
    | 'on_treadmill'
    | 'returning';
  routineTimer: number;
  posX: number;
  posY: number;
  pokeActive: boolean;
  pokeFrame: number;
  pokeTimer: number;
  walkDir: number;
  walkOffset: number;
  /** 正在走的路线；换了目的地就重新找路 */
  path?: { to: Point; points: Point[] };
}

/** 气泡停留多久：短句 3.6 秒，长句按阅读速度加长 */
function readingTime(line: string): number {
  return Math.min(6.5, Math.max(3.6, Array.from(line).length * (lang === 'en' ? 0.07 : 0.14)));
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = url;
  });
}

/**
 * Chroma-key green (#00FF00) removal with clean despill, preserving exact sub-cell
 * bounding box so 2x2 animation frames stay rock-steady without jitter!
 */
function keyGreenRegion(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  tightCrop = false
): Texture {
  // Sweet spot: 512px keeps crisp anime lineart on 2K mobile screens while cutting RAM by ~60%!
  const MAX_DIM = 512;
  const scale = Math.min(1, MAX_DIM / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

  const imgData = ctx.getImageData(0, 0, dw, dh);
  const d = imgData.data;

  let minX = dw;
  let minY = dh;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const i = (y * dw + x) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const maxRB = Math.max(r, b);
      const greenDiff = g - maxRB;

      if (g > 125 && greenDiff > 48) {
        d[i + 3] = 0;
      } else if (g > 95 && greenDiff > 18) {
        const factor = Math.max(0, Math.min(1, (48 - greenDiff) / 30));
        d[i + 3] = Math.round(d[i + 3] * factor);
        d[i + 1] = maxRB;
      } else if (greenDiff > 8) {
        d[i + 1] = Math.min(g, maxRB + 8);
      }

      if (tightCrop && d[i + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  if (!tightCrop || maxX <= minX || maxY <= minY) {
    return Texture.from(canvas);
  }

  const pad = 2;
  const cx = Math.max(0, minX - pad);
  const cy = Math.max(0, minY - pad);
  const cw = Math.min(dw - cx, maxX - minX + 1 + pad * 2);
  const ch = Math.min(dh - cy, maxY - minY + 1 + pad * 2);

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  out.getContext('2d')!.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
  return Texture.from(out);
}

function sliceGrid2x2(img: HTMLImageElement, tightCrop = false): Texture[] {
  const hw = Math.floor(img.width / 2);
  const hh = Math.floor(img.height / 2);
  return [
    keyGreenRegion(img, 0, 0, hw, hh, tightCrop),
    keyGreenRegion(img, hw, 0, hw, hh, tightCrop),
    keyGreenRegion(img, 0, hh, hw, hh, tightCrop),
    keyGreenRegion(img, hw, hh, hw, hh, tightCrop),
  ];
}

function sliceRawGrid2x2(img: HTMLImageElement): Texture[] {
  const hw = Math.floor(img.width / 2);
  const hh = Math.floor(img.height / 2);
  const make = (sx: number, sy: number) => {
    const c = document.createElement('canvas');
    c.width = hw;
    c.height = hh;
    c.getContext('2d')!.drawImage(img, sx, sy, hw, hh, 0, 0, hw, hh);
    return Texture.from(c);
  };
  return [make(0, 0), make(hw, 0), make(0, hh), make(hw, hh)];
}

async function tryLoadGrid2x2(url: string, tightCrop = false): Promise<Texture[] | null> {
  try {
    const img = await loadHtmlImage(url);
    return sliceGrid2x2(img, tightCrop);
  } catch {
    return null;
  }
}

async function tryLoad8Frames(basePath: string, tightCrop = false): Promise<Texture[] | null> {
  const [a, b] = await Promise.all([
    tryLoadGrid2x2(`${basePath}-a.webp`, tightCrop),
    tryLoadGrid2x2(`${basePath}-b.webp`, tightCrop),
  ]);
  if (!a && !b) return null;
  return [...(a ?? []), ...(b ?? [])];
}

function keyMagentaWindow(img: HTMLImageElement): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    if (r > 155 && b > 155 && g < 130 && r - g > 45 && b - g > 45) {
      d[i + 3] = 0;
    } else if (r > 130 && b > 130 && Math.min(r, b) - g > 20) {
      d[i] = Math.min(r, g + 18);
      d[i + 2] = Math.min(b, g + 15);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return Texture.from(canvas);
}

export class OfficeScene {
  private app: Application;
  private world = new Container();
  private skyLayer = new Container();
  private skyBgSprite!: Sprite;
  private skyBgFadeSprite!: Sprite;
  private skyGradTex!: Record<WeatherMode, Texture>;
  private rainGfx = new Graphics();
  private glassDropGfx = new Graphics();
  private clouds: CloudPuff[] = [];
  private stars: StarDot[] = [];
  private moonContainer = new Container();
  private meteorGfx = new Graphics();
  private meteorTimer = 4;
  private meteorProgress = -1;
  private meteorStartX = 960;
  private meteorStartY = 120;
  private rainDrops: RainDrop[] = [];
  private glassDrops: GlassDrop[] = [];
  private weatherVideoSprite: Sprite | null = null;
  private weatherVideoEl: HTMLVideoElement | null = null;
  private gameScreenGfx = new Graphics();
  private gameVideoSprite: Sprite | null = null;
  private gameVideoEl: HTMLVideoElement | null = null;
  private roomSprite!: Sprite;
  private roomFadeSprite!: Sprite;
  private sunBeamGfx = new Graphics();
  private weatherFadeAlpha = 0;
  private autoWeatherCheckTimer = 45;
  private roomTextures!: Record<'day' | 'sunset' | 'night', Texture>;
  private emptyDeskTex!: Texture;

  // Interactive props
  private lampSprite!: Sprite;
  private lampTexOff!: Texture;
  private lampTexOn!: Texture;
  private lampOn = false;

  private trashSprite!: Sprite;
  private trashFrames: Texture[] = [];
  private trashAnimTimer = 0;

  private coffeeSprite!: Sprite;
  private coffeeFrames: Texture[] = [];
  private coffeeAnimTimer = 0;

  private treadmillSprite!: Sprite;
  private treadmillFrames: Texture[] = [];
  private treadmillRunning = false;
  private treadmillFrame = 0;
  private treadmillTimer = 0;

  // Studio orange pet cat (8-frame idle + 8-frame walk!)
  private catSprite: Sprite | null = null;
  private catIdleFrames: Texture[] = [];
  private catWalkFrames: Texture[] = [];
  private catState: 'idle' | 'walk' = 'idle';
  private catTimer = 4;
  private catFrame = 0;
  private catFrameTimer = 0;
  private catDir = 1;

  // Three sisters
  /** 在工作室里的角色 */
  private rigs = new Map<AgentId, SisterRig>();
  /** 加载过的全部角色；没被选进团队的只是藏起来 */
  private loaded = new Map<AgentId, SisterRig>();
  private loading = new Map<AgentId, Promise<void>>();
  private team = new Set<AgentId>();
  /** 还没连上电脑时没有真实状态，让大家自己找事做 */
  private demo = true;
  private activeMenuAgent: AgentId | null = null;
  private radialMenu = new Container();
  private bubble = new Container();
  private bubbleText!: Text;
  private bubbleTimer = 0;
  private bubbleOwnerId: AgentId | null = null;

  private weather: WeatherMode = 'day';
  private elapsed = 0;
  private freeRoamTimer = 24;
  private chatterCooldown = 14;
  private activeScript: { speaker: AgentId; text: string }[] = [];
  private scriptStepTimer = 0;
  private readonly ROOM_W = 1024;
  private readonly ROOM_H = 1408;
  private roomRenderH = 1408;
  private onPeekMonitor?: (id: AgentId) => void;
  private onInteractSister?: (id: AgentId) => void;
  private onDialogue?: (id: AgentId, text: string, priority?: 'high' | 'normal') => void;

  constructor(
    private host: HTMLElement,
    callbacks?: {
      onPeekMonitor?: (id: AgentId) => void;
      onInteractSister?: (id: AgentId) => void;
      onDialogue?: (id: AgentId, text: string, priority?: 'high' | 'normal') => void;
    }
  ) {
    this.app = new Application();
    this.onPeekMonitor = callbacks?.onPeekMonitor;
    this.onInteractSister = callbacks?.onInteractSister;
    this.onDialogue = callbacks?.onDialogue;
  }

  public async init(team: AgentId[]): Promise<void> {
    const rect = this.host.getBoundingClientRect();
    const viewW = Math.max(320, Math.floor(rect.width || window.innerWidth));
    const viewH = Math.max(560, Math.floor(rect.height || window.innerHeight));

    await this.app.init({
      width: viewW,
      height: viewH,
      backgroundColor: 0xf4e6d4,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2.5),
      autoDensity: true,
    });

    this.host.innerHTML = '';
    this.host.appendChild(this.app.canvas);

    // Fit FULL width aligned to top (0 top gap, 100% bookshelf + coffee machine visible!)
    // and seamlessly extend the bottom wooden floor to fill tall 9:19.5 phone screens!
    this.world.sortableChildren = true;
    const fitScale = viewW / this.ROOM_W;
    this.world.scale.set(fitScale);
    this.world.x = 0;
    this.world.y = 0;
    this.app.stage.addChild(this.world);

    this.app.stage.eventMode = 'static';
    this.app.stage.hitArea = this.app.screen;
    this.app.stage.on('pointertap', () => this.closeRadialMenu());

    // Load V4 Cinematic Studio Backgrounds (Day / Sunset / Night) + Empty Desk + Trash & Treadmill props
    const [dayImg, sunsetImg, nightImg, workImg, trashImg, treadmillImg] = await Promise.all([
      loadHtmlImage('./assets/v2/studio-v4-day.jpg'),
      loadHtmlImage('./assets/v2/studio-v4-sunset.jpg'),
      loadHtmlImage('./assets/v2/studio-v4-night.jpg'),
      loadHtmlImage('./assets/v2/workstation.jpg'),
      loadHtmlImage('./assets/v2/prop-trash.webp'),
      loadHtmlImage('./assets/v2/prop-treadmill.webp'),
    ]);
    this.emptyDeskTex = keyGreenRegion(workImg, 0, 0, workImg.width, workImg.height, true);

    this.roomTextures = {
      day: Texture.from(dayImg),
      sunset: Texture.from(sunsetImg),
      night: Texture.from(nightImg),
    };

    // 1. Cinematic Studio Background + 2.5s Smooth Cross-Fade Layer
    const neededH = Math.max(this.ROOM_H, Math.ceil(viewH / fitScale));
    this.roomRenderH = neededH;
    this.roomSprite = new Sprite(this.roomTextures.day);
    this.roomSprite.width = this.ROOM_W;
    this.roomSprite.height = neededH;
    this.roomSprite.zIndex = 2;
    this.roomFadeSprite = new Sprite(this.roomTextures.day);
    this.roomFadeSprite.width = this.ROOM_W;
    this.roomFadeSprite.height = neededH;
    this.roomFadeSprite.alpha = 0;
    this.roomFadeSprite.zIndex = 3;
    this.world.addChild(this.roomSprite, this.roomFadeSprite);

    // 1.5 Window-only live atmosphere overlay (rain streaks on window glass, breeze sunlit motes, night shooting star!)
    this.rainGfx.zIndex = 2400;
    this.glassDropGfx.zIndex = 2401;
    this.meteorGfx.zIndex = 2402;
    this.world.addChild(this.rainGfx, this.glassDropGfx, this.meteorGfx);
    for (let i = 0; i < 65; i++) {
      this.rainDrops.push({
        x: 90 + Math.random() * 760,
        y: Math.random() * (this.roomRenderH * 0.24),
        len: 12 + Math.random() * 14,
        speed: 380 + Math.random() * 160,
        alpha: 0.22 + Math.random() * 0.22,
      });
    }
    for (let i = 0; i < 20; i++) {
      this.glassDrops.push({
        x: 100 + Math.random() * 740,
        y: Math.random() * (this.roomRenderH * 0.22),
        r: 2 + Math.random() * 2.2,
        speed: 10 + Math.random() * 18,
      });
    }

    // 2. Invisible Interactive Hitboxes right over the painted Walnut Bookshelf, Sage Sofa & Red Espresso Machine!
    const addHitbox = (x: number, y: number, w: number, h: number, onTap: () => void) => {
      const hit = new Graphics();
      hit.rect(x, y, w, h).fill({ color: 0xffffff, alpha: 0.001 });
      hit.zIndex = 20;
      hit.eventMode = 'static';
      hit.cursor = 'pointer';
      hit.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        onTap();
      });
      this.world.addChild(hit);
    };

    // Bookshelf hitbox (top-left walnut cabinet) — randomly dispatches an idle sister!
    addHitbox(20, this.roomRenderH * 0.21, 420, this.roomRenderH * 0.16, () => {
      this.dispatchRandomIdle('to_bookshelf');
    });

    // Sage-green Sofa hitbox (top-center) — randomly dispatches an idle sister!
    addHitbox(485, this.roomRenderH * 0.21, 310, this.roomRenderH * 0.15, () => {
      this.dispatchRandomIdle('to_sofa');
    });

    // Red Espresso Coffee Machine hitbox (top-right) — randomly dispatches an idle sister!
    addHitbox(800, this.roomRenderH * 0.2, 215, this.roomRenderH * 0.19, () => {
      this.dispatchRandomIdle('to_coffee');
    });

    // Start in bright sunny day, then smoothly cycle through sunset -> night -> day every 45s!
    this.setWeather('day', true);

    // Keep lightweight interactive Trash Bin & Treadmill (placed cleanly out of the way)
    this.trashFrames = sliceGrid2x2(trashImg, false);
    this.treadmillFrames = sliceGrid2x2(treadmillImg, false);

    // Dummy hidden sprites for unused legacy refs so update() stays zero-branch clean
    this.lampSprite = new Sprite(Texture.EMPTY);
    this.coffeeSprite = new Sprite(Texture.EMPTY);
    this.coffeeFrames = [Texture.EMPTY];

    this.treadmillSprite = new Sprite(this.treadmillFrames[0]);
    this.treadmillSprite.anchor.set(0.5, 1);
    this.treadmillSprite.x = 845;
    this.treadmillSprite.y = 895;
    this.treadmillSprite.scale.set(0.4);
    this.treadmillSprite.eventMode = 'static';
    this.treadmillSprite.cursor = 'pointer';
    this.treadmillSprite.on('pointerdown', (e: FederatedPointerEvent) => {
      e.stopPropagation();
      const occupied = Array.from(this.rigs.values()).some(
        (r) => r.routine === 'to_treadmill' || r.routine === 'on_treadmill'
      );
      if (occupied) return;
      this.dispatchRandomIdle('to_treadmill');
    });
    this.world.addChild(this.treadmillSprite);

    this.trashSprite = new Sprite(this.trashFrames[0]);
    this.trashSprite.anchor.set(0.5, 1);
    this.trashSprite.x = 845;
    this.trashSprite.y = 1465;
    this.trashSprite.scale.set(0.22);
    this.trashSprite.eventMode = 'static';
    this.trashSprite.cursor = 'pointer';
    this.trashSprite.on('pointerdown', (e: FederatedPointerEvent) => {
      e.stopPropagation();
      this.trashAnimTimer = 1.0;
      this.dispatchRandomIdle('to_trash');
    });
    this.world.addChild(this.trashSprite);

    // 4. 团队里的角色 + 橘猫
    await this.setTeam(team);
    await this.loadStudioPetCat();

    // 4.5 Mini live game screen overlay (plays ./assets/v2/game.mp4 if present, else dynamic HUD!)
    this.world.addChild(this.gameScreenGfx);
    this.tryInitGameVideo();

    // 5. Floating reaction bubble & 6-pill radial menu (hidden until tapped!)
    this.buildBubbleAndRadialMenu();

    this.app.ticker.maxFPS = 45;
    this.app.ticker.add((ticker) => {
      const dt = Math.min(ticker.deltaMS / 1000, 0.05);
      this.update(dt);
    });
  }

  private advanceNextWeather(): void {
    const order: WeatherMode[] = ['day', 'rain', 'sunset', 'night'];
    const next = order[(order.indexOf(this.weather) + 1) % order.length];
    this.setWeather(next, false);
  }

  public setWeather(mode: WeatherMode, instant = false): void {
    const nextRoomTex =
      mode === 'sunset'
        ? this.roomTextures.sunset
        : mode === 'night'
          ? this.roomTextures.night
          : this.roomTextures.day;

    if (!instant && this.roomSprite) {
      this.roomFadeSprite.texture = this.roomSprite.texture;
      this.roomFadeSprite.alpha = 1;
      this.weatherFadeAlpha = 1;
    }

    this.weather = mode;
    if (this.roomSprite) {
      this.roomSprite.texture = nextRoomTex;
      // Subtle cool overcast tint during rain
      this.roomSprite.tint = mode === 'rain' ? 0xdbe6f2 : 0xffffff;
    }
  }

  private buildCozyRoomDecor(): void {
    const decor = new Graphics();
    decor.zIndex = 6;

    // 1) Pastel lavender-blue & cream rug in Upper Living Zone (pops nicely against warm wood floor!)
    decor.ellipse(785, 595, 220, 64).fill({ color: 0xe6e0f5, alpha: 0.9 });
    decor.ellipse(785, 595, 206, 56).stroke({ color: 0xfff8ee, width: 4 });
    decor.ellipse(785, 595, 178, 44).stroke({ color: 0xc5b8e8, width: 2 });
    // Cute golden star dots on rug
    for (const [sx, sy] of [[650, 595], [920, 595], [785, 556], [785, 634]]) {
      decor.circle(sx, sy, 4).fill(0xf7c96e);
    }

    // 2) Cute wooden wall clock on center pillar
    decor.circle(768, 222, 30).fill(0xfffdf8).stroke({ color: 0xc29568, width: 5 });
    decor.circle(768, 222, 3.5).fill(0x5c4330);
    decor.moveTo(768, 222).lineTo(768, 204).stroke({ color: 0x5c4330, width: 2.8, cap: 'round' });
    decor.moveTo(768, 222).lineTo(782, 222).stroke({ color: 0xe08238, width: 2.2, cap: 'round' });

    // 3) Warm corkboard with colorful pastel sticky notes on center pillar
    decor.roundRect(700, 274, 136, 90, 8).fill(0xdcb488).stroke({ color: 0xb68a5c, width: 4 });
    decor.roundRect(714, 288, 30, 26, 3).fill(0xfff4c2);
    decor.roundRect(752, 294, 34, 24, 3).fill(0xffdfd3);
    decor.roundRect(794, 286, 28, 30, 3).fill(0xdff2ff);
    decor.roundRect(728, 326, 42, 24, 3).fill(0xebe4ff);
    decor.roundRect(780, 328, 34, 22, 3).fill(0xdff7e8);

    // 4) Wooden wall floating shelf with trailing ivy plant above corkboard
    decor.roundRect(710, 158, 116, 10, 4).fill(0xc99c6e).stroke({ color: 0x9c7248, width: 2 });
    decor.roundRect(722, 136, 22, 22, 4).fill(0xe6a176);
    decor.circle(733, 130, 14).fill(0x6eb878);
    decor.circle(722, 146, 9).fill(0x5aa364);
    decor.circle(718, 162, 7).fill(0x6eb878);
    decor.circle(714, 176, 6).fill(0x7cc786);
    // Cute framed mini anime art on shelf
    decor.roundRect(764, 126, 46, 32, 3).fill(0xfffaf2).stroke({ color: 0xb68a5c, width: 2.5 });
    decor.circle(787, 142, 8).fill(0xffb8c6);

    // 5) Festive pastel bunting flags across top wall
    const flagColors = [0xffb8c6, 0xffe08a, 0xa8e6cf, 0xc7ceea, 0xffd3b6];
    decor.moveTo(670, 95).quadraticCurveTo(768, 122, 866, 95).stroke({ color: 0xb68a5c, width: 2 });
    for (let i = 0; i < 5; i++) {
      const fx = 695 + i * 36;
      const fy = 104 + Math.sin((i / 4) * Math.PI) * 8;
      decor.poly([fx - 12, fy, fx + 12, fy, fx, fy + 22]).fill(flagColors[i]);
    }

    this.world.addChild(decor);

    // 4) Soft diagonal sunlight / sunset / moonlight beams from the windows
    this.sunBeamGfx.zIndex = 2400;
    this.world.addChild(this.sunBeamGfx);
    this.redrawSunBeams('day');
  }

  private redrawSunBeams(mode: WeatherMode): void {
    this.sunBeamGfx.clear();
    if (mode === 'rain') return;
    const color = mode === 'sunset' ? 0xffb36b : mode === 'night' ? 0x9bb8ff : 0xfff5d6;
    const alpha = mode === 'sunset' ? 0.14 : mode === 'night' ? 0.08 : 0.11;
    // Left window beam
    this.sunBeamGfx.poly([510, 420, 675, 420, 765, 760, 520, 760]).fill({ color, alpha });
    // Right window beam
    this.sunBeamGfx.poly([900, 420, 1060, 420, 1020, 760, 810, 760]).fill({ color, alpha });
  }

  private createSkyGradientTexture(stops: [number, string][]): Texture {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 560;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 0, 560);
    for (const [offset, color] of stops) grad.addColorStop(offset, color);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 16, 560);
    return Texture.from(c);
  }

  private buildDynamicWeatherSky(): void {
    this.skyGradTex = {
      day: this.createSkyGradientTexture([
        [0, '#4ca3f5'],
        [0.45, '#8acbff'],
        [0.82, '#d8f0ff'],
        [1, '#fff6e8'],
      ]),
      sunset: this.createSkyGradientTexture([
        [0, '#6a5b9a'],
        [0.35, '#d97b78'],
        [0.72, '#f9b17a'],
        [1, '#ffe4b5'],
      ]),
      rain: this.createSkyGradientTexture([
        [0, '#495b70'],
        [0.5, '#6d8299'],
        [1, '#a4b5c6'],
      ]),
      night: this.createSkyGradientTexture([
        [0, '#0d152e'],
        [0.5, '#1a2750'],
        [1, '#2b3e72'],
      ]),
    };

    this.skyBgSprite = new Sprite(this.skyGradTex.day);
    this.skyBgSprite.width = this.ROOM_W;
    this.skyBgSprite.height = 560;
    this.skyBgFadeSprite = new Sprite(this.skyGradTex.day);
    this.skyBgFadeSprite.width = this.ROOM_W;
    this.skyBgFadeSprite.height = 560;
    this.skyBgFadeSprite.alpha = 0;
    this.skyLayer.addChild(this.skyBgSprite, this.skyBgFadeSprite);

    // Soft layered anime clouds (highlight + soft underside shadow, centered in mobile window!)
    const cloudSpecs = [
      { x: 520, y: 210, s: 1.05, speed: 11 },
      { x: 760, y: 255, s: 0.82, speed: 7 },
      { x: 960, y: 195, s: 1.15, speed: 14 },
      { x: 640, y: 315, s: 0.72, speed: 9 },
    ];
    for (const c of cloudSpecs) {
      const g = new Graphics();
      // Soft underside shadow
      g.roundRect(-26 * c.s, 12 * c.s, 124 * c.s, 22 * c.s, 11 * c.s).fill({ color: 0xc8dcf0, alpha: 0.55 });
      // Warm white fluffy puffs
      g.circle(0, 2, 30 * c.s).fill({ color: 0xffffff, alpha: 0.88 });
      g.circle(32 * c.s, -10 * c.s, 38 * c.s).fill({ color: 0xffffff, alpha: 0.92 });
      g.circle(68 * c.s, 2 * c.s, 28 * c.s).fill({ color: 0xffffff, alpha: 0.88 });
      g.roundRect(-22 * c.s, 4 * c.s, 114 * c.s, 22 * c.s, 11 * c.s).fill({ color: 0xffffff, alpha: 0.9 });
      g.x = c.x;
      g.y = c.y;
      this.skyLayer.addChild(g);
      this.clouds.push({ gfx: g, speed: c.speed, baseY: c.y });
    }

    // Glowing crescent moon positioned RIGHT INSIDE the mobile-visible window (x=885, y=195)!
    const moonHalo = new Graphics();
    moonHalo.circle(0, 0, 56).fill({ color: 0xfff3c4, alpha: 0.14 });
    moonHalo.circle(0, 0, 38).fill({ color: 0xfff3c4, alpha: 0.24 });
    moonHalo.circle(0, 0, 26).fill({ color: 0xfff6d2, alpha: 0.98 });
    moonHalo.circle(11, -8, 22).fill(0x162145);
    this.moonContainer.addChild(moonHalo);
    this.moonContainer.x = 885;
    this.moonContainer.y = 195;
    this.moonContainer.visible = false;
    this.skyLayer.addChild(this.moonContainer);

    // Crisp sparkling 4-point stars concentrated in the mobile-visible window band (x: 480..1080)
    for (let i = 0; i < 48; i++) {
      const g = new Graphics();
      const r = 2.0 + Math.random() * 2.6;
      g.circle(0, 0, r * 0.65).fill(0xfffbe6);
      // 4-point star sparkle rays
      g.moveTo(-r * 2.2, 0).lineTo(r * 2.2, 0).stroke({ color: 0xfffbe6, width: 1.1, alpha: 0.85 });
      g.moveTo(0, -r * 2.2).lineTo(0, r * 2.2).stroke({ color: 0xfffbe6, width: 1.1, alpha: 0.85 });
      g.x = 460 + Math.random() * 640;
      g.y = 110 + Math.random() * 290;
      g.visible = false;
      this.skyLayer.addChild(g);
      this.stars.push({ gfx: g, phase: Math.random() * Math.PI * 2 });
    }
    this.skyLayer.addChild(this.meteorGfx);

    // Subtle realistic misty rain drops + natural sliding glass droplets
    for (let i = 0; i < 110; i++) {
      const far = i % 3 !== 0;
      this.rainDrops.push({
        x: 420 + Math.random() * 720,
        y: 60 + Math.random() * 440,
        len: far ? 10 + Math.random() * 8 : 18 + Math.random() * 12,
        speed: far ? 360 + Math.random() * 100 : 540 + Math.random() * 140,
        alpha: far ? 0.16 : 0.34,
      });
    }
    for (let i = 0; i < 28; i++) {
      this.glassDrops.push({
        x: 440 + Math.random() * 680,
        y: 100 + Math.random() * 360,
        r: 2.2 + Math.random() * 2.5,
        speed: 14 + Math.random() * 26,
      });
    }

    this.skyLayer.addChild(this.rainGfx, this.glassDropGfx);
    this.redrawSkyBackdrop('day');
  }

  private redrawSkyBackdrop(mode: WeatherMode): void {
    this.skyBgSprite.texture = this.skyGradTex[mode];

    for (const c of this.clouds) {
      c.gfx.visible = mode === 'day' || mode === 'sunset' || mode === 'rain';
      c.gfx.tint = mode === 'sunset' ? 0xffd7ba : mode === 'rain' ? 0x8e9fb0 : 0xffffff;
    }
    for (const s of this.stars) {
      s.gfx.visible = mode === 'night';
    }
    this.moonContainer.visible = mode === 'night';
    this.meteorGfx.visible = mode === 'night';
    this.rainGfx.visible = mode === 'rain';
    this.glassDropGfx.visible = mode === 'rain';
  }

  private async tryInitGameVideo(): Promise<void> {
    const url = './assets/v2/game.mp4';
    try {
      const check = await fetch(url, { method: 'HEAD' });
      if (!check.ok) return;
      const video = document.createElement('video');
      video.src = url;
      video.loop = true;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      const sp = new Sprite(Texture.from(video));
      sp.width = 58;
      sp.height = 38;
      sp.skew.y = 0.22;
      sp.visible = false;
      this.world.addChild(sp);
      this.gameVideoEl = video;
      this.gameVideoSprite = sp;
    } catch {
      // Built-in mini dynamic game screen fallback will render automatically
    }
  }

  /**
   * Optional real looping video backdrop: drop day.mp4 / sunset.mp4 / rain.mp4 / night.mp4
   * into app/public/assets/v2/weather/ and it will automatically play behind the window!
   */
  private async tryAttachWeatherVideo(mode: WeatherMode): Promise<void> {
    if (this.weatherVideoSprite) {
      this.skyLayer.removeChild(this.weatherVideoSprite);
      this.weatherVideoSprite.destroy();
      this.weatherVideoSprite = null;
    }
    if (this.weatherVideoEl) {
      this.weatherVideoEl.pause();
      this.weatherVideoEl.removeAttribute('src');
      this.weatherVideoEl = null;
    }

    const url = `./assets/v2/weather/${mode}.mp4`;
    try {
      const check = await fetch(url, { method: 'HEAD' });
      if (!check.ok) return;
      const video = document.createElement('video');
      video.src = url;
      video.loop = true;
      video.muted = true;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      await video.play();
      const tex = Texture.from(video);
      const sp = new Sprite(tex);
      sp.width = this.ROOM_W;
      sp.height = 560;
      this.skyLayer.addChildAt(sp, 1);
      this.weatherVideoEl = video;
      this.weatherVideoSprite = sp;
    } catch {
      // Fallback seamlessly to built-in dynamic particle sky
    }
  }

  /** 只显示选中的角色，第一次用到谁才加载谁 */
  public async setTeam(ids: AgentId[]): Promise<void> {
    this.team = new Set(ids);
    for (const id of ids) {
      if (!this.loading.has(id)) {
        this.loading.set(
          id,
          this.loadAgent(id).catch((err) => {
            this.loading.delete(id); // 下次还能重试
            console.warn(`${id} 资源加载失败，先不显示`, err);
          })
        );
      }
    }
    await Promise.all(ids.map((id) => this.loading.get(id)));
    this.applyTeam();
  }

  public setDemo(on: boolean): void {
    this.demo = on;
  }

  private applyTeam(): void {
    this.rigs.clear();
    for (const id of AGENT_IDS) {
      const rig = this.loaded.get(id);
      if (!rig) continue;
      const here = this.team.has(id);
      for (const part of rig.parts) part.renderable = here;
      for (const part of rig.parts) part.eventMode = here ? part.agentunEvents ?? 'auto' : 'none';
      if (here) {
        this.rigs.set(id, rig);
        continue;
      }
      if (rig.routine === 'on_treadmill') this.treadmillRunning = false;
      rig.routine = 'none';
      rig.pokeActive = false;
      this.standUp(rig);
      if (this.bubbleOwnerId === id) {
        this.bubbleOwnerId = null;
        this.bubble.visible = false;
        this.bubbleTimer = 0;
      }
    }
    this.activeScript = this.activeScript.filter((line) => this.team.has(line.speaker));
  }

  private loadAgent(id: AgentId): Promise<void> {
    return id === 'deepseek' ? this.loadDeepSeek() : this.loadSister(id);
  }

  /** 角色可能比团队设置晚加载完，所以登记时再套用一次 */
  private addRig(rig: SisterRig): void {
    for (const part of rig.parts) part.agentunEvents = part.eventMode;
    this.loaded.set(rig.id, rig);
    this.applyTeam();
  }

  public setAgentState(id: AgentId, state: SisterAnimState, isRemoteSync = false): void {
    const rig = this.rigs.get(id);
    if (!rig) return;
    if (isRemoteSync && rig.manualOverride) return;
    // Skip resetting animation frames if remote sync reports the exact same state (prevents jitter!)
    if (isRemoteSync && rig.state === state && rig.routine === 'none') return;
    rig.state = state;
    if (!isRemoteSync) rig.manualOverride = true;
    rig.frameIdx = 0;
    rig.frameTimer = 0;
    rig.pauseTimer = 0;
    rig.sipCount = 0;
    if (rig.routine === 'on_treadmill') this.treadmillRunning = false;
    rig.routine = 'none';
    rig.routineTimer = 0;
    this.standUp(rig);
    rig.pokeActive = false;
    rig.walkOffset = 0;
    rig.shadow.visible = state === 'walk';
    if (state === 'walk') {
      // Randomly pick an UNOCCUPIED spot: jog on treadmill, grab a book, toss trash, or stroll!
      const r = Math.random();
      if (r < 0.32 && !this.isSpotOccupied('to_treadmill', id)) {
        rig.routine = 'to_treadmill';
        rig.shadow.visible = true;
      } else if (r < 0.62 && !this.isSpotOccupied('to_bookshelf', id)) {
        rig.routine = 'to_bookshelf';
        rig.shadow.visible = true;
      } else if (r < 0.85 && !this.isSpotOccupied('to_trash', id)) {
        rig.routine = 'to_trash';
        rig.shadow.visible = true;
      }
    }
  }

  public isManualOverride(id: AgentId): boolean {
    return this.rigs.get(id)?.manualOverride ?? false;
  }

  public getAgentVisualState(id: AgentId): { state: SisterAnimState; routine: string } {
    const rig = this.rigs.get(id);
    return {
      state: rig?.state ?? 'typing',
      routine: rig?.routine ?? 'none',
    };
  }

  public clearManualOverride(id: AgentId): void {
    const rig = this.rigs.get(id);
    if (rig) rig.manualOverride = false;
  }

  /**
   * Boss megaphone command reaction: ONLY the targeted AI(s) look up, acknowledge, and start working!
   */
  public broadcastBossCommand(targets: AgentId[]): void {
    const uniqueTargets = targets.filter((id) => this.rigs.has(id));
    if (!uniqueTargets.length) return;
    for (const id of uniqueTargets) {
      const rig = this.rigs.get(id);
      if (!rig) continue;
      if (rig.routine === 'on_treadmill') this.treadmillRunning = false;
      rig.manualOverride = false;
      rig.routine = 'none';
      rig.shadow.visible = false;
      this.standUp(rig);
      rig.fadeAlpha = 0;
      rig.fadeSprite.alpha = 0;
      // Look up at the camera/megaphone using their poke/look-up reaction frames!
      rig.pokeActive = true;
      rig.pokeFrame = 0;
      rig.pokeTimer = 0;
      rig.speakHaloTimer = 2.6;
      rig.speakHalo.visible = true;
      // Transition straight into focused typing!
      rig.state = 'typing';
      rig.frameIdx = 0;
      rig.frameTimer = 0;
      rig.pauseTimer = 0;
    }
    const lead = uniqueTargets[0];
    const msg =
      uniqueTargets.length > 2
        ? t('收到老大广播！全员立刻开工 ✨', 'Heard you, boss! Everyone to work ✨')
        : t('收到老大指令！我立刻开工 ✨', 'On it, boss ✨');
    this.showBubbleFor(lead, msg, 'high');
  }

  /**
   * Task completion celebration: golden floor halo + cheerful look-up + relax with hot coffee!
   */
  public celebrateTaskDone(id: AgentId): void {
    const rig = this.rigs.get(id);
    if (!rig) return;
    if (rig.routine === 'on_treadmill') this.treadmillRunning = false;
    rig.manualOverride = false;
    rig.routine = 'none';
    rig.shadow.visible = false;
    this.standUp(rig);
    rig.pokeActive = true;
    rig.pokeFrame = 0;
    rig.pokeTimer = 0;
    rig.speakHalo.clear();
    rig.speakHalo.ellipse(0, 0, 78, 26).stroke({ color: 0xf7c96e, width: 4.5, alpha: 0.95 });
    rig.speakHalo.ellipse(0, 0, 66, 21).fill({ color: 0xf7c96e, alpha: 0.22 });
    rig.speakHaloTimer = 3.5;
    rig.speakHalo.visible = true;
    rig.state = 'coffee';
    rig.frameIdx = 0;
    rig.frameTimer = 0;
    const done = (lang === 'en' ? PERSONA_DONE_EN : PERSONA_DONE)[id];
    this.showBubbleFor(id, done[Math.floor(Math.random() * done.length)], 'high');
  }

  private async loadSister(id: AgentId): Promise<void> {
    // Work Zone cleanly placed in the lower sunlit wooden floor (y: 1185..1580)!
    // Compensate scale for 512px crisp cells (768/512 = 1.5x) so sisters stay full cozy size & razor-sharp!
    const configs: { id: AgentId; x: number; y: number; scale: number; initial: SisterAnimState }[] = [
      { id: 'gemini', x: 295, y: 1185, scale: 0.93, initial: 'typing' },
      { id: 'claude', x: 725, y: 1300, scale: 0.86, initial: 'coffee' },
      { id: 'gpt', x: 330, y: 1580, scale: 0.97, initial: 'typing' },
    ];

    for (const cfg of configs.filter((c) => c.id === id)) {
      // FAST FIRST PAINT: load ONLY typing-a.png initially so the studio opens in < 0.5s!
      const ta = await loadHtmlImage(`./assets/v2/${cfg.id}-typing-a.webp`);
      const initialFrames = sliceGrid2x2(ta, false);

      const assets: SisterAssets = {
        typing: [...initialFrames],
        coffee: [...initialFrames],
        slack: [...initialFrames],
        gaming: [...initialFrames],
        reading: [...initialFrames],
        phone: [...initialFrames],
        snack: [...initialFrames],
        music: [...initialFrames],
        angry: [...initialFrames],
        sleep: [...initialFrames],
        special: [...initialFrames],
        walk: [...initialFrames],
        walkCoffee: [...initialFrames],
        walkBook: [...initialFrames],
        sofa: [...initialFrames],
        window: [...initialFrames],
        petcat: [...initialFrames],
        visit: [...initialFrames],
        poke: [...initialFrames],
      };

      const emptyDeskSprite = new Sprite(this.emptyDeskTex);
      emptyDeskSprite.anchor.set(0.5, 0.88);
      emptyDeskSprite.x = cfg.x;
      emptyDeskSprite.y = cfg.y;
      emptyDeskSprite.scale.set(cfg.scale * 1.12);
      emptyDeskSprite.zIndex = Math.round(cfg.y) - 5;
      emptyDeskSprite.visible = false;
      emptyDeskSprite.eventMode = 'static';
      emptyDeskSprite.cursor = 'pointer';
      emptyDeskSprite.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        this.onTapSister(cfg.id);
      });
      this.world.addChild(emptyDeskSprite);

      const shadow = new Graphics();
      shadow.ellipse(cfg.x, cfg.y - 12, 46, 12).fill({ color: 0x6b4c32, alpha: 0.22 });
      shadow.visible = false;
      this.world.addChild(shadow);

      const sprite = new Sprite(assets.typing[0]);
      sprite.anchor.set(0.5, 0.88);
      sprite.x = cfg.x;
      sprite.y = cfg.y;
      sprite.scale.set(cfg.scale);
      sprite.eventMode = 'static';
      sprite.cursor = 'pointer';
      sprite.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        this.onTapSister(cfg.id);
      });
      this.world.addChild(sprite);

      const fadeSprite = new Sprite(assets.typing[0]);
      fadeSprite.anchor.set(0.5, 0.88);
      fadeSprite.x = cfg.x;
      fadeSprite.y = cfg.y;
      fadeSprite.scale.set(cfg.scale);
      fadeSprite.alpha = 0;
      fadeSprite.eventMode = 'none';
      this.world.addChild(fadeSprite);

      const speakHalo = new Graphics();
      speakHalo.ellipse(0, 0, 74, 24).stroke({ color: 0x7ee0a8, width: 4, alpha: 0.9 });
      speakHalo.ellipse(0, 0, 62, 19).fill({ color: 0x7ee0a8, alpha: 0.16 });
      speakHalo.x = cfg.x;
      speakHalo.y = cfg.y - 10;
      speakHalo.zIndex = Math.round(cfg.y) - 6;
      speakHalo.visible = false;
      this.world.addChild(speakHalo);

      // Fixed Invisible Monitor Hitbox (upper-right of desk, >=52px on mobile, zIndex above all desks!)
      const monitorHit = new Graphics();
      monitorHit.roundRect(0, 0, 155, 150, 16).fill({ color: 0x7ee0a8, alpha: 0.001 });
      monitorHit.x = cfg.x + 6;
      monitorHit.y = cfg.y - 245;
      monitorHit.zIndex = 2600;
      monitorHit.eventMode = 'static';
      monitorHit.cursor = 'pointer';
      monitorHit.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        this.showBubbleFor(cfg.id, t('呀，老大在偷看我的屏幕呢 👀', 'Hey, are you peeking at my screen? 👀'), 'high');
        this.onPeekMonitor?.(cfg.id);
      });
      this.world.addChild(monitorHit);

      this.addRig({
        id: cfg.id,
        parts: [emptyDeskSprite, shadow, sprite, fadeSprite, speakHalo, monitorHit],
        sprite,
        fadeSprite,
        fadeAlpha: 0,
        emptyDeskSprite,
        speakHalo,
        speakHaloTimer: 0,
        shadow,
        assets,
        state: cfg.initial,
        manualOverride: false,
        homeX: cfg.x,
        homeY: cfg.y,
        baseScale: cfg.scale,
        frameIdx: 0,
        frameTimer: 0,
        pauseTimer: 0,
        sipCount: 0,
        routine: 'none',
        routineTimer: 0,
        posX: cfg.x,
        posY: cfg.y,
        pokeActive: false,
        pokeFrame: 0,
        pokeTimer: 0,
        walkDir: 1,
        walkOffset: 0,
      });

      // Silently lazy-load all remaining 8-frame animations in background without blocking startup!
      void this.lazyLoadSisterPacks(cfg.id, assets);
    }
  }

  /** DeepSeek：骨骼动画角色 */
  private async loadDeepSeek(): Promise<void> {
    const id = 'deepseek';
    const scale = 0.93;
    const x = 775;
    const y = Math.min(1740, this.roomRenderH - 60);
    const puppet = await Puppet.load('./assets/v2/deepseek');
    const assets = puppetMarkers();
    const sprite = new Sprite(assets.coffee[0]);
    const fadeSprite = new Sprite(assets.coffee[0]);
    for (const s of [sprite, fadeSprite]) {
      s.position.set(x, y);
      s.scale.set(scale);
      s.renderable = false; // 只用来记位置和动作，画面由骨骼动画负责
      s.eventMode = 'none';
    }
    puppet.station.position.set(x, y);
    puppet.station.scale.set(scale);
    for (const c of [puppet.station, puppet.roamer]) {
      c.eventMode = 'static';
      c.cursor = 'pointer';
      c.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        this.onTapSister(id);
      });
    }
    const shadow = new Graphics();
    shadow.ellipse(x, y - 12, 46, 12).fill({ color: 0x6b4c32, alpha: 0.22 });
    shadow.visible = false;
    const speakHalo = new Graphics();
    speakHalo.visible = false;
    const emptyDeskSprite = new Sprite();
    const monitorHit = new Graphics();
    monitorHit.roundRect(0, 0, 155, 150, 16).fill({ color: 0x7ee0a8, alpha: 0.001 });
    monitorHit.position.set(x + 6, y - 245);
    monitorHit.zIndex = 2600;
    monitorHit.eventMode = 'static';
    monitorHit.cursor = 'pointer';
    monitorHit.on('pointerdown', (e: FederatedPointerEvent) => {
      e.stopPropagation();
      this.showBubbleFor(id, t('呀！主人在偷看我的深度思考摸鱼记录吗 👀', 'Eek! Are you peeking inside my <think> tags?! 👀'), 'high');
      this.onPeekMonitor?.(id);
    });
    this.world.addChild(shadow, speakHalo, puppet.station, puppet.roamer, sprite, fadeSprite, monitorHit);
    this.addRig({
      id, puppet, parts: [shadow, speakHalo, puppet.station, puppet.roamer, monitorHit], sprite, fadeSprite, fadeAlpha: 0, emptyDeskSprite, speakHalo, speakHaloTimer: 0, shadow, assets,
      state: 'coffee', manualOverride: false, homeX: x, homeY: y, baseScale: scale,
      frameIdx: 0, frameTimer: 0, pauseTimer: 0, sipCount: 0, routine: 'none', routineTimer: 0,
      posX: x, posY: y, pokeActive: false, pokeFrame: 0, pokeTimer: 0, walkDir: 1, walkOffset: 0,
    });
  }

  private async lazyLoadSisterPacks(id: AgentId, assets: SisterAssets): Promise<void> {
    const loadOne = async (url: string, tightCrop = false): Promise<Texture[] | null> =>
      tryLoadGrid2x2(url, tightCrop);

    const tb = await loadOne(`./assets/v2/${id}-typing-b.webp`);
    if (tb) assets.typing = [...assets.typing.slice(0, 4), ...tb];

    const [cof, cofB] = await Promise.all([
      loadOne(`./assets/v2/${id}-coffee.webp`),
      loadOne(`./assets/v2/${id}-coffee-b.webp`),
    ]);
    if (cof) assets.coffee = [...cof, ...(cofB ?? [])];

    const [wlk, wlkB] = await Promise.all([
      loadOne(`./assets/v2/${id}-walk.webp`, true),
      loadOne(`./assets/v2/${id}-walk-b.webp`, true),
    ]);
    if (wlk) {
      const walkFrames = [...wlk, ...(wlkB ?? [])];
      assets.walk = walkFrames;
      assets.walkCoffee = walkFrames;
      assets.walkBook = walkFrames;
      assets.sofa = walkFrames;
      assets.window = walkFrames;
      assets.petcat = walkFrames;
      assets.visit = walkFrames;
    }

    const [pok, pokB] = await Promise.all([
      loadOne(`./assets/v2/${id}-poke.webp`),
      loadOne(`./assets/v2/${id}-poke-b.webp`),
    ]);
    if (pok) assets.poke = [...pok, ...(pokB ?? [])];

    const [slp, slpB, spc] = await Promise.all([
      loadOne(`./assets/v2/${id}-sleep.webp`),
      loadOne(`./assets/v2/${id}-sleep-b.webp`),
      loadOne(`./assets/v2/${id}-special.webp`),
    ]);
    if (slp) assets.sleep = [...slp, ...(slpB ?? [])];
    if (spc) assets.special = spc;

    // Load off-desk roaming packs FIRST so coffee/book/sofa/petcat never fall back to seated sprites!
    const pairs: Array<[keyof SisterAssets, string, boolean]> = [
      ['walkCoffee', `./assets/v2/${id}-walk-coffee`, true],
      ['walkBook', `./assets/v2/${id}-walk-book`, true],
      ['sofa', `./assets/v2/${id}-sofa`, true],
      ['petcat', `./assets/v2/${id}-petcat`, true],
      ['gaming', `./assets/v2/${id}-gaming`, false],
      ['reading', `./assets/v2/${id}-reading`, false],
      ['phone', `./assets/v2/${id}-phone`, false],
      ['snack', `./assets/v2/${id}-snack`, false],
      ['music', `./assets/v2/${id}-music`, false],
      ['angry', `./assets/v2/${id}-angry`, false],
    ];
    for (const [key, base, crop] of pairs) {
      const frames = await tryLoad8Frames(base, crop);
      if (frames) assets[key] = frames;
    }
  }

  private async loadStudioPetCat(): Promise<void> {
    const [idle, walk] = await Promise.all([
      tryLoad8Frames('./assets/v2/pet-cat-idle', true),
      tryLoad8Frames('./assets/v2/pet-cat-walk', true),
    ]);
    if (!idle || !walk) return;
    this.catIdleFrames = idle;
    this.catWalkFrames = walk;

    const cat = new Sprite(idle[0]);
    cat.anchor.set(0.5, 1);
    // Right in the center of the woven rug!
    cat.x = 555;
    cat.y = 765;
    cat.scale.set(0.35);
    cat.eventMode = 'static';
    cat.cursor = 'pointer';
    cat.on('pointerdown', (e: FederatedPointerEvent) => {
      e.stopPropagation();
      this.catState = 'idle';
      this.catFrame = 6; // cute belly-up roll!
      this.catTimer = 4.5;
      // Randomly call an idle sister over to pet the orange cat!
      this.dispatchRandomIdle('to_petcat');
    });
    this.world.addChild(cat);
    this.catSprite = cat;
  }

  private buildBubbleAndRadialMenu(): void {
    const bg = new Graphics();
    this.bubbleText = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'Segoe UI, PingFang SC, Microsoft YaHei, sans-serif',
        fontSize: 22,
        fontWeight: '700',
        fill: 0x4a3525,
        wordWrap: true,
        wordWrapWidth: 270,
        breakWords: true,
        lineHeight: 28,
      }),
    });
    this.bubble.addChild(bg, this.bubbleText);
    this.bubble.visible = false;
    this.bubble.zIndex = 3000;
    this.world.addChild(this.bubble);

    const actions: { state: SisterAnimState | 'peek' | 'auto'; label: string; dx: number; dy: number }[] = [
      { state: 'typing', label: t('⌨️ 干活', '⌨️ Work'), dx: -118, dy: -215 },
      { state: 'coffee', label: t('☕ 咖啡', '☕ Coffee'), dx: 0, dy: -240 },
      { state: 'slack', label: t('🎮 摸鱼', '🎮 Play'), dx: 118, dy: -215 },
      { state: 'sleep', label: t('💤 睡觉', '💤 Sleep'), dx: -118, dy: -162 },
      { state: 'walk', label: t('🚶 散步', '🚶 Walk'), dx: 0, dy: -162 },
      { state: 'fainted', label: t('😵 昏倒', '😵 Faint'), dx: 118, dy: -162 },
      { state: 'peek', label: t('🖥️ 看屏幕', '🖥️ Screen'), dx: -62, dy: -108 },
      { state: 'auto', label: t('🔄 自动', '🔄 Auto'), dx: 62, dy: -108 },
    ];

    for (const act of actions) {
      const pill = new Container();
      pill.x = act.dx;
      pill.y = act.dy;
      pill.eventMode = 'static';
      pill.cursor = 'pointer';

      const pillBg = new Graphics();
      pillBg
        .roundRect(-52, -20, 104, 40, 20)
        .fill({ color: 0xfffaf2, alpha: 0.96 })
        .stroke({ color: 0xd9b892, width: 2.2 });
      const pillTxt = new Text({
        text: act.label,
        style: new TextStyle({
          fontFamily: 'Segoe UI, PingFang SC, Microsoft YaHei, sans-serif',
          fontSize: 16,
          fontWeight: '800',
          fill: 0x4a3525,
        }),
      });
      pillTxt.anchor.set(0.5);
      pill.addChild(pillBg, pillTxt);

      pill.on('pointerdown', (e: FederatedPointerEvent) => {
        e.stopPropagation();
        if (this.activeMenuAgent) {
          const targetId = this.activeMenuAgent;
          if (act.state === 'peek') {
            this.onPeekMonitor?.(targetId);
          } else if (act.state === 'auto') {
            this.clearManualOverride(targetId);
            this.showBubbleFor(targetId, t('已恢复跟随真实状态自动同步 ✨', 'Back in sync with the real status ✨'));
          } else {
            const rig = this.rigs.get(targetId);
            if (rig) rig.manualOverride = true;
            this.setAgentState(targetId, act.state, false);
            this.showBubbleFor(targetId);
          }
        }
        this.closeRadialMenu();
      });
      this.radialMenu.addChild(pill);
    }

    this.radialMenu.visible = false;
    this.radialMenu.zIndex = 2900;
    this.world.addChild(this.radialMenu);
  }

  private isSpotOccupied(
    routine: 'to_coffee' | 'to_bookshelf' | 'to_sofa' | 'to_treadmill' | 'to_petcat' | 'to_trash',
    excludeId?: AgentId
  ): boolean {
    const groups: Record<string, string[]> = {
      to_treadmill: ['to_treadmill', 'on_treadmill'],
      to_sofa: ['to_sofa', 'on_sofa'],
      to_coffee: ['to_coffee', 'at_coffee'],
      to_bookshelf: ['to_bookshelf', 'at_bookshelf'],
      to_petcat: ['to_petcat', 'at_petcat'],
      to_trash: ['to_trash', 'at_trash'],
    };
    const busy = groups[routine] ?? [routine];
    return Array.from(this.rigs.values()).some((r) => r.id !== excludeId && busy.includes(r.routine));
  }

  public triggerRoutine(
    id: AgentId,
    routine: 'to_coffee' | 'to_bookshelf' | 'to_sofa' | 'to_treadmill' | 'to_petcat' | 'to_trash'
  ): void {
    const rig = this.rigs.get(id);
    if (!rig) return;
    if (this.isSpotOccupied(routine, id)) {
      const labelMap: Record<string, string> = {
        to_treadmill: t('跑步机', 'The treadmill'),
        to_sofa: t('沙发', 'The sofa'),
        to_coffee: t('咖啡机', 'The coffee machine'),
        to_bookshelf: t('书架', 'The bookshelf'),
        to_petcat: t('橘猫', 'The cat'),
        to_trash: t('垃圾桶', 'The bin'),
      };
      this.showBubbleFor(id, t(`${labelMap[routine]}有人在用啦，等会儿再去~`, `${labelMap[routine]} is taken. Later~`));
      return;
    }
    if (rig.routine === 'on_treadmill') this.treadmillRunning = false;
    rig.manualOverride = true;
    rig.pokeActive = false;
    rig.fadeAlpha = 0;
    rig.fadeSprite.alpha = 0;
    rig.frameIdx = 0;
    rig.frameTimer = 0;
    rig.routine = routine;
    // Stand up cleanly outside her chair (left/front of desk) so she never clips the desk!
    this.standUp(rig);
    rig.shadow.visible = true;
  }

  private dispatchRandomIdle(
    routine: 'to_coffee' | 'to_bookshelf' | 'to_sofa' | 'to_treadmill' | 'to_petcat' | 'to_trash'
  ): void {
    if (this.isSpotOccupied(routine)) return;
    const idle = Array.from(this.rigs.values()).filter(
      (r) =>
        r.routine === 'none' &&
        r.state !== 'typing' &&
        r.state !== 'waiting' &&
        r.state !== 'stuck' &&
        r.state !== 'fainted'
    );
    if (idle.length === 0) return;
    const chosen = idle[Math.floor(Math.random() * idle.length)];
    chosen.pokeActive = false;
    chosen.fadeAlpha = 0;
    chosen.fadeSprite.alpha = 0;
    chosen.frameIdx = 0;
    chosen.frameTimer = 0;
    chosen.routine = routine;
    // Stand up cleanly outside her chair (left/front of desk) so she never clips the desk!
    this.standUp(chosen);
    chosen.shadow.visible = true;
  }

  /** 离开椅子，站到桌椅外面；顺便丢掉旧路线 */
  private standUp(rig: SisterRig): void {
    rig.posX = rig.homeX + STAND.x;
    rig.posY = rig.homeY + STAND.y;
    rig.path = undefined;
  }

  /** 绕开所有桌椅、跑步机、垃圾桶和靠墙家具的路线 */
  private route(from: Point, to: Point): Point[] {
    const grow = (b: Block): Block => ({ left: b.left - BODY.side, right: b.right + BODY.side, top: b.top - BODY.back, bottom: b.bottom + BODY.front });
    const blocks = [
      // 每个工位：椅子到桌腿的占地
      ...Array.from(this.rigs.values(), (r) => ({ left: r.homeX - 162, right: r.homeX + 168, top: r.homeY - 68, bottom: r.homeY + 36 })),
      { left: 768, right: 925, top: 832, bottom: 890 },
      { left: 812, right: 880, top: 1440, bottom: 1466 },
    ].map(grow);
    // 书架、沙发、咖啡柜这一排
    blocks.push({ left: -99, right: this.ROOM_W + 99, top: -99, bottom: this.roomRenderH * 0.345 });
    const bottom = Math.max(1780, ...Array.from(this.rigs.values(), (r) => r.homeY + STAND.y + 20));
    // 桌子背后一人高的范围：走过去会被显示器和椅背挡住
    const avoid = Array.from(this.rigs.values(), (r) => ({ left: r.homeX - 205, right: r.homeX + 210, top: r.homeY - 250, bottom: r.homeY - 98 }));
    return findPath(from, to, blocks, avoid, { left: 48, top: 360, right: this.ROOM_W - 48, bottom });
  }

  private onTapSister(id: AgentId): void {
    const rig = this.rigs.get(id);
    if (!rig) return;

    // Only play seated poke animation when at her desk; when roaming, just bubble + open interaction sheet!
    if (rig.routine === 'none') {
      rig.pokeActive = true;
      rig.pokeFrame = 0;
      rig.pokeTimer = 0;
    }

    this.closeRadialMenu();
    this.showBubbleFor(id, undefined, 'high');
    this.onInteractSister?.(id);
  }

  private closeRadialMenu(): void {
    this.activeMenuAgent = null;
    this.radialMenu.visible = false;
  }

  private positionBubbleAbove(rig: SisterRig, bubbleW: number): void {
    const halfW = bubbleW / 2;
    const minBx = 32 + halfW;
    const maxBx = this.ROOM_W - 32 - halfW;
    let targetX = rig.sprite.x;
    for (const other of this.rigs.values()) {
      if (other.id === rig.id) continue;
      if (Math.abs(other.sprite.x - targetX) < 160 && other.sprite.y < rig.sprite.y && rig.sprite.y - other.sprite.y < 320) {
        targetX += targetX >= other.sprite.x ? 95 : -95;
      }
    }
    this.bubble.x = minBx <= maxBx ? Math.max(minBx, Math.min(maxBx, targetX)) : this.ROOM_W / 2;
    this.bubble.y = rig.sprite.y - (rig.routine === 'none' ? 275 : 195);
  }

  private showBubbleFor(id: AgentId, customText?: string, _priority: 'high' | 'normal' = 'normal'): void {
    const rig = this.rigs.get(id);
    if (!rig) return;
    const reports = lang === 'en' ? SOUNDS_LIKE_REPORT_EN : SOUNDS_LIKE_REPORT;
    const thoughts = (lang === 'en' ? PERSONA_THOUGHTS_EN : PERSONA_THOUGHTS)[id].filter((x) => this.demo || !reports.has(x));
    const line = addressed(customText ?? thoughts[Math.floor(Math.random() * thoughts.length)], id);

    this.bubbleOwnerId = id;
    this.bubbleText.style.wordWrap = lang === 'en';
    this.bubbleText.text = lang === 'en' ? line : wrapZh(line);
    const padX = 18;
    const padY = 10;
    const w = Math.max(140, this.bubbleText.width + padX * 2);
    const h = this.bubbleText.height + padY * 2;
    const bg = this.bubble.getChildAt(0) as Graphics;
    bg.clear();
    bg.roundRect(-w / 2, -h, w, h, 18);
    bg.fill({ color: 0xfffcf6, alpha: 0.84 });
    bg.stroke({ color: 0xe3cfb8, width: 1.8, alpha: 0.85 });
    bg.moveTo(-7, 0).lineTo(7, 0).lineTo(0, 8).closePath();
    bg.fill({ color: 0xfffcf6, alpha: 0.84 });

    this.bubbleText.x = -this.bubbleText.width / 2;
    this.bubbleText.y = -h + padY;
    this.positionBubbleAbove(rig, w);
    this.bubble.visible = true;
    this.bubble.alpha = 1;
    this.bubbleTimer = readingTime(line);
  }

  private update(dt: number): void {
    this.elapsed += dt;

    // 0. Smooth 2.5s weather & time-of-day cross-fade + periodic real-clock auto sync
    if (this.weatherFadeAlpha > 0) {
      this.weatherFadeAlpha = Math.max(0, this.weatherFadeAlpha - dt / 2.5);
      this.roomFadeSprite.alpha = this.weatherFadeAlpha;
    }
    this.autoWeatherCheckTimer -= dt;
    if (this.autoWeatherCheckTimer <= 0) {
      this.autoWeatherCheckTimer = 45; // smoothly cycle weather every 45 seconds
      this.advanceNextWeather();
    }

    // 1. Window-only live atmosphere (strictly clipped inside the upper glass window panes!)
    const winMaxY = this.roomRenderH * 0.185;
    const winMinX = 165;
    const winMaxX = 825;
    this.rainGfx.clear();
    this.glassDropGfx.clear();
    this.meteorGfx.clear();

    if (this.weather === 'rain') {
      for (const r of this.rainDrops) {
        r.x -= r.speed * 0.14 * dt;
        r.y += r.speed * dt;
        if (r.y + r.len > winMaxY || r.y < 0 || r.x < winMinX || r.x > winMaxX) {
          r.y = Math.random() * 20;
          r.x = winMinX + 15 + Math.random() * (winMaxX - winMinX - 20);
          continue;
        }
        this.rainGfx
          .moveTo(r.x, r.y)
          .lineTo(r.x - r.len * 0.14, r.y + r.len)
          .stroke({ color: 0xe6f4ff, width: 1.0, alpha: r.alpha });
      }
      for (const d of this.glassDrops) {
        const slide = Math.sin(this.elapsed * 1.4 + d.x) > 0.3 ? 1 : 0.12;
        d.y += d.speed * slide * dt;
        if (d.y > winMaxY - 8 || d.x < winMinX || d.x > winMaxX) {
          d.y = 8 + Math.random() * 24;
          d.x = winMinX + 15 + Math.random() * (winMaxX - winMinX - 30);
          continue;
        }
        this.glassDropGfx.circle(d.x, d.y, d.r).fill({ color: 0xf0f8ff, alpha: 0.38 });
      }
    } else if (this.weather === 'day' || this.weather === 'sunset') {
      // Gentle breeze sunlit motes / floating leaf-glint across window & sunlit floor
      const moteColor = this.weather === 'sunset' ? 0xffd699 : 0xfffbe0;
      for (let i = 0; i < 14; i++) {
        const mx = 120 + ((i * 67 + this.elapsed * (12 + (i % 4) * 4)) % 760);
        const my = 60 + ((i * 53 + Math.sin(this.elapsed * 0.9 + i) * 28) % (winMaxY + 180));
        const ma = 0.22 + Math.abs(Math.sin(this.elapsed * 1.3 + i)) * 0.32;
        this.glassDropGfx.circle(mx, my, 2.2 + (i % 3) * 0.8).fill({ color: moteColor, alpha: ma });
      }
    } else if (this.weather === 'night') {
      // Subtle twinkling stars & occasional shooting star strictly inside the night window!
      for (let i = 0; i < 18; i++) {
        const sx = 140 + ((i * 41) % 680);
        const sy = 24 + ((i * 29) % Math.max(80, winMaxY - 50));
        const sa = 0.25 + Math.pow(Math.sin(this.elapsed * 1.6 + i) * 0.5 + 0.5, 3) * 0.7;
        this.glassDropGfx.circle(sx, sy, 1.8).fill({ color: 0xfff8d6, alpha: sa });
      }
      if (this.meteorProgress >= 0) {
        this.meteorProgress += dt * 1.8;
        if (this.meteorProgress > 1) {
          this.meteorProgress = -1;
          this.meteorTimer = 4 + Math.random() * 5;
        } else {
          const mx = this.meteorStartX - this.meteorProgress * 140;
          const my = this.meteorStartY + this.meteorProgress * 55;
          this.meteorGfx
            .moveTo(mx, my)
            .lineTo(mx + 34, my - 13)
            .stroke({ color: 0xfff8dc, width: 1.8, alpha: (1 - this.meteorProgress) * 0.85 });
        }
      } else {
        this.meteorTimer -= dt;
        if (this.meteorTimer <= 0) {
          this.meteorProgress = 0;
          this.meteorStartX = 480 + Math.random() * 320;
          this.meteorStartY = 30 + Math.random() * 60;
        }
      }
    }

    // 2. Interactive props animations
    if (this.trashAnimTimer > 0) {
      this.trashAnimTimer = Math.max(0, this.trashAnimTimer - dt);
      const idx = Math.floor(((1.0 - this.trashAnimTimer) / 1.0) * 4) % 4;
      this.trashSprite.texture = this.trashFrames[idx];
    } else {
      this.trashSprite.texture = this.trashFrames[0];
    }

    if (this.coffeeAnimTimer > 0) {
      this.coffeeAnimTimer = Math.max(0, this.coffeeAnimTimer - dt);
      const idx = Math.floor(((1.6 - this.coffeeAnimTimer) / 1.6) * 4) % 4;
      this.coffeeSprite.texture = this.coffeeFrames[idx];
    } else {
      this.coffeeSprite.texture = this.coffeeFrames[0];
    }

    if (this.treadmillRunning) {
      this.treadmillTimer += dt;
      if (this.treadmillTimer >= 0.12) {
        this.treadmillTimer = 0;
        this.treadmillFrame = (this.treadmillFrame + 1) % 4;
        this.treadmillSprite.texture = this.treadmillFrames[this.treadmillFrame];
      }
    }

    // 3. Three sisters genuine frame-by-frame animations with silky cross-fade transitions!
    const setTexSmooth = (rig: SisterRig, nextTex: Texture) => {
      if (rig.sprite.texture !== nextTex) {
        rig.fadeSprite.texture = rig.sprite.texture;
        rig.fadeSprite.x = rig.sprite.x;
        rig.fadeSprite.y = rig.sprite.y;
        rig.fadeSprite.scale.copyFrom(rig.sprite.scale);
        rig.fadeAlpha = 0.85;
        rig.fadeSprite.alpha = rig.fadeAlpha;
        rig.sprite.texture = nextTex;
      }
    };

    for (const rig of this.rigs.values()) {
      if (rig.speakHaloTimer > 0) {
        rig.speakHaloTimer -= dt;
        rig.speakHalo.x = rig.sprite.x;
        rig.speakHalo.y = rig.sprite.y - 10;
        rig.speakHalo.zIndex = Math.round(rig.sprite.y) - 6;
        rig.speakHalo.alpha = Math.min(1, rig.speakHaloTimer * 1.2) * (0.65 + 0.35 * Math.sin(this.elapsed * 8));
        if (rig.speakHaloTimer <= 0) rig.speakHalo.visible = false;
      }

      if (rig.fadeAlpha > 0) {
        rig.fadeAlpha = Math.max(0, rig.fadeAlpha - dt / 0.14);
        rig.fadeSprite.alpha = rig.fadeAlpha;
        rig.fadeSprite.x = rig.sprite.x;
        rig.fadeSprite.y = rig.sprite.y;
        rig.fadeSprite.scale.copyFrom(rig.sprite.scale);
      }

      if (rig.pokeActive) {
        rig.pokeTimer += dt;
        if (rig.pokeTimer >= 0.36) {
          rig.pokeTimer = 0;
          rig.pokeFrame++;
          if (rig.pokeFrame >= rig.assets.poke.length) {
            rig.pokeActive = false;
          }
        }
        if (rig.pokeActive) {
          rig.sprite.x = rig.homeX;
          rig.sprite.y = rig.homeY;
          rig.sprite.scale.set(rig.baseScale);
          setTexSmooth(rig, rig.assets.poke[rig.pokeFrame]);
          continue;
        }
      }

      // Autonomous routines: walk to coffee machine to refill, or jog on the treadmill!
      if (rig.routine !== 'none') {
        const moveToward = (tx: number, ty: number, speed: number): boolean => {
          if (!rig.path || Math.hypot(rig.path.to.x - tx, rig.path.to.y - ty) > 8) {
            const to = { x: tx, y: ty };
            rig.path = { to, points: this.route({ x: rig.posX, y: rig.posY }, to) };
          }
          const points = rig.path.points;
          let step = speed * dt;
          while (points.length > 0) {
            const dx = points[0].x - rig.posX;
            const dy = points[0].y - rig.posY;
            const dist = Math.hypot(dx, dy);
            if (dist > step) {
              rig.posX += (dx / dist) * step;
              rig.posY += (dy / dist) * step;
              // 几乎竖着走时保持原来的朝向，免得来回翻面
              if (Math.abs(dx) > dist * 0.15) rig.walkDir = dx > 0 ? 1 : -1;
              return false;
            }
            rig.posX = points[0].x;
            rig.posY = points[0].y;
            step -= dist;
            points.shift();
          }
          rig.path = undefined;
          return true;
        };

        rig.frameTimer += dt;
        const isHoldingCoffee = rig.routine === 'return_coffee';
        const isHoldingBook = rig.routine === 'return_book';
        const walkFrames = isHoldingCoffee
          ? rig.assets.walkCoffee
          : isHoldingBook
            ? rig.assets.walkBook
            : rig.assets.walk;

        if (rig.frameTimer >= (rig.routine === 'on_treadmill' ? 0.2 : 0.28)) {
          rig.frameTimer = 0;
          rig.frameIdx = (rig.frameIdx + 1) % walkFrames.length;
        }
        rig.shadow.visible = rig.routine !== 'on_sofa';

        if (rig.routine === 'to_coffee') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          // Stand on the wooden floor right in front of the coffee cabinet (never on top of the counter!)
          if (moveToward(860, this.roomRenderH * 0.415, 95)) {
            rig.routine = 'at_coffee';
            rig.routineTimer = 0.55;
            this.coffeeAnimTimer = 0.8;
          }
        } else if (rig.routine === 'at_coffee') {
          setTexSmooth(rig, rig.assets.walkCoffee[0]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) rig.routine = 'return_coffee';
        } else if (rig.routine === 'return_coffee') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          if (moveToward(rig.homeX + STAND.x, rig.homeY + STAND.y, 92)) {
            rig.routine = 'none';
            rig.shadow.visible = false;
            rig.frameIdx = 0;
            rig.pauseTimer = 1.0;
          }
        } else if (rig.routine === 'to_bookshelf') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          // Stand cleanly on wooden floor right in front of the walnut bookshelf
          if (moveToward(270, this.roomRenderH * 0.39, 95)) {
            rig.routine = 'at_bookshelf';
            rig.routineTimer = 0.55;
          }
        } else if (rig.routine === 'at_bookshelf') {
          setTexSmooth(rig, rig.assets.walkBook[0]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) rig.routine = 'return_book';
        } else if (rig.routine === 'return_book') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          if (moveToward(rig.homeX + STAND.x, rig.homeY + STAND.y, 92)) {
            rig.routine = 'none';
            rig.shadow.visible = false;
            rig.state = 'reading';
            rig.frameIdx = 0;
            rig.pauseTimer = 1.2;
          }
        } else if (rig.routine === 'to_sofa') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          // Sit squarely ON the sage-green sofa seat cushion!
          if (moveToward(625, this.roomRenderH * 0.295, 95)) {
            rig.routine = 'on_sofa';
            rig.routineTimer = 7.0;
            rig.frameIdx = 0;
          }
        } else if (rig.routine === 'on_sofa') {
          setTexSmooth(rig, rig.assets.sofa[rig.frameIdx % rig.assets.sofa.length]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) rig.routine = 'returning';
        } else if (rig.routine === 'to_petcat') {
          const catX = this.catSprite ? this.catSprite.x - 62 : 490;
          const catY = this.catSprite ? this.catSprite.y : 765;
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          if (moveToward(catX, catY, 95)) {
            rig.routine = 'at_petcat';
            rig.routineTimer = 5.0;
            rig.frameIdx = 0;
          }
        } else if (rig.routine === 'at_petcat') {
          rig.walkDir = 1;
          setTexSmooth(rig, rig.assets.petcat[rig.frameIdx % rig.assets.petcat.length]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) rig.routine = 'returning';
        } else if (rig.routine === 'to_trash') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          // Stand slightly in front of the trash bin so the sister is never occluded by it!
          if (moveToward(795, 1478, 95)) {
            rig.routine = 'at_trash';
            rig.routineTimer = 1.2;
            this.trashAnimTimer = 1.0;
          }
        } else if (rig.routine === 'at_trash') {
          setTexSmooth(rig, rig.assets.walk[0]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) rig.routine = 'returning';
        } else if (rig.routine === 'to_treadmill') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          if (moveToward(842, 868, 95)) {
            rig.routine = 'on_treadmill';
            rig.routineTimer = 6.0;
            this.treadmillRunning = true;
          }
        } else if (rig.routine === 'on_treadmill') {
          rig.walkDir = 1;
          rig.posX = 842;
          rig.posY = 868 - Math.abs(Math.sin(this.elapsed * 10)) * 5;
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          rig.routineTimer -= dt;
          if (rig.routineTimer <= 0) {
            this.treadmillRunning = false;
            rig.routine = 'returning';
          }
        } else if (rig.routine === 'returning') {
          setTexSmooth(rig, walkFrames[rig.frameIdx]);
          if (moveToward(rig.homeX + STAND.x, rig.homeY + STAND.y, 85)) {
            rig.routine = 'none';
            rig.shadow.visible = false;
            rig.frameIdx = 0;
            rig.pauseTimer = 1.2;
            if (rig.state === 'walk') rig.state = 'typing';
          }
        }

        rig.sprite.x = rig.posX;
        rig.sprite.y = rig.posY;
        rig.sprite.scale.set(rig.walkDir * rig.baseScale * 0.54, rig.baseScale * 0.54);
        rig.shadow.x = rig.posX - rig.homeX;
        rig.shadow.y = rig.posY - rig.homeY;
        continue;
      }

      if (rig.state === 'walk') {
        rig.walkOffset += rig.walkDir * 36 * dt;
        if (rig.walkOffset > 70) rig.walkDir = -1;
        if (rig.walkOffset < -70) rig.walkDir = 1;
        rig.frameTimer += dt;
        if (rig.frameTimer >= 0.32) {
          rig.frameTimer = 0;
          rig.frameIdx = (rig.frameIdx + 1) % rig.assets.walk.length;
        }
        rig.sprite.texture = rig.assets.walk[rig.frameIdx];
        // 在自己桌子前面的空地来回走
        rig.sprite.x = rig.homeX + rig.walkOffset;
        rig.sprite.y = rig.homeY + STAND.y + 14;
        rig.sprite.scale.set(rig.walkDir * rig.baseScale * 0.56, rig.baseScale * 0.56);
        rig.shadow.x = rig.walkOffset;
        rig.shadow.y = STAND.y + 14;
        continue;
      }

      // Seated workstation states with NATURAL human-paced pauses (no frantic looping!)
      rig.sprite.x = rig.homeX;
      rig.sprite.y = rig.homeY;
      rig.sprite.scale.set(rig.baseScale);

      if (rig.state === 'waiting') {
        setTexSmooth(rig, rig.assets.special[0]);
      } else if (rig.state === 'stuck') {
        setTexSmooth(rig, rig.assets.special[1]);
      } else if (rig.state === 'fainted') {
        setTexSmooth(rig, rig.assets.special[3]);
      } else if (rig.state === 'sleep') {
        // Sleep gently breathes ONLY between frames 2 & 3 slowly (1.4s), no sudden waking up!
        rig.frameTimer += dt;
        if (rig.frameTimer >= 1.4) {
          rig.frameTimer = 0;
          rig.frameIdx = rig.frameIdx === 2 ? 3 : 2;
        }
        if (rig.frameIdx < 2) rig.frameIdx = 2;
        setTexSmooth(rig, rig.assets.sleep[rig.frameIdx]);
      } else if (
        rig.state === 'slack' ||
        rig.state === 'gaming' ||
        rig.state === 'reading' ||
        rig.state === 'phone' ||
        rig.state === 'snack' ||
        rig.state === 'music' ||
        rig.state === 'angry'
      ) {
        const frames =
          rig.state === 'gaming'
            ? rig.assets.gaming
            : rig.state === 'reading'
              ? rig.assets.reading
              : rig.state === 'phone'
                ? rig.assets.phone
                : rig.state === 'snack'
                  ? rig.assets.snack
                  : rig.state === 'music'
                    ? rig.assets.music
                    : rig.state === 'angry'
                      ? rig.assets.angry
                      : rig.assets.gaming;
        const step = rig.state === 'gaming' || rig.state === 'music' ? 0.32 : 0.95;
        if (rig.pauseTimer > 0) {
          rig.pauseTimer -= dt;
        } else {
          rig.frameTimer += dt;
          if (rig.frameTimer >= step) {
            rig.frameTimer = 0;
            rig.frameIdx = (rig.frameIdx + 1) % frames.length;
            if ((rig.state === 'phone' || rig.state === 'reading') && rig.frameIdx % 2 === 1) {
              rig.pauseTimer = 2.4 + Math.random() * 1.8;
            }
          }
        }
        setTexSmooth(rig, frames[rig.frameIdx % frames.length]);
      } else if (rig.state === 'coffee') {
        // Calm sip -> rest -> after 2 sips, walk over to the coffee machine to refill!
        if (rig.pauseTimer > 0) {
          rig.pauseTimer -= dt;
        } else {
          rig.frameTimer += dt;
          if (rig.frameTimer >= 1.25) {
            rig.frameTimer = 0;
            rig.frameIdx = (rig.frameIdx + 1) % rig.assets.coffee.length;
            if (rig.frameIdx === 2) rig.pauseTimer = 2.0; // savoring sip
            if (rig.frameIdx === 3) {
              rig.sipCount++;
              rig.pauseTimer = 2.8;
              if (rig.sipCount >= 2) {
                rig.sipCount = 0;
                rig.routine = 'to_coffee';
                this.standUp(rig);
              }
            }
          }
        }
        setTexSmooth(rig, rig.assets.coffee[rig.frameIdx]);
      } else {
        // Typing: relaxed natural bursts with occasional thinking pause
        if (rig.pauseTimer > 0) {
          rig.pauseTimer -= dt;
        } else {
          rig.frameTimer += dt;
          if (rig.frameTimer >= 0.34) {
            rig.frameTimer = 0;
            rig.frameIdx = (rig.frameIdx + 1) % rig.assets.typing.length;
            if (rig.frameIdx === 0 && Math.random() < 0.5) {
              rig.pauseTimer = 1.2 + Math.random() * 1.0;
            }
          }
        }
        setTexSmooth(rig, rig.assets.typing[rig.frameIdx]);
      }
    }

    // 3.5 Mini live gaming video overlay for GPT (only shown when real game.mp4 is provided;
    // otherwise GPT's own gorgeous hand-drawn rainbow game screen shines cleanly without clutter!)
    const gptRig = this.rigs.get('gpt');
    this.gameScreenGfx.clear();
    if (gptRig && gptRig.state === 'slack' && gptRig.routine === 'none' && this.gameVideoSprite) {
      this.gameVideoSprite.visible = true;
      this.gameVideoSprite.x = gptRig.homeX + 12;
      this.gameVideoSprite.y = gptRig.homeY - 178;
    } else if (this.gameVideoSprite) {
      this.gameVideoSprite.visible = false;
    }

    // 3.6 Studio orange pet cat roaming & napping (stays put when someone is coming to pet it!)
    const beingPetted = Array.from(this.rigs.values()).some(
      (r) => r.routine === 'to_petcat' || r.routine === 'at_petcat'
    );
    if (this.catSprite && this.catIdleFrames.length > 0) {
      if (beingPetted) {
        this.catState = 'idle';
      } else {
        this.catTimer -= dt;
        if (this.catTimer <= 0) {
          this.catState = this.catState === 'idle' ? 'walk' : 'idle';
          this.catTimer = this.catState === 'walk' ? 3.5 + Math.random() * 2.5 : 5 + Math.random() * 4;
          if (this.catState === 'walk') this.catDir = Math.random() < 0.5 ? 1 : -1;
        }
      }
      this.catFrameTimer += dt;
      if (this.catFrameTimer >= (this.catState === 'walk' ? 0.24 : 0.65)) {
        this.catFrameTimer = 0;
        const pool = this.catState === 'walk' ? this.catWalkFrames : this.catIdleFrames;
        this.catFrame = (this.catFrame + 1) % pool.length;
        this.catSprite.texture = pool[this.catFrame];
      }
      if (this.catState === 'walk') {
        this.catSprite.x += this.catDir * 24 * dt;
        if (this.catSprite.x > 680) this.catDir = -1;
        if (this.catSprite.x < 410) this.catDir = 1;
        this.catSprite.scale.set(this.catDir * 0.35, 0.35);
      }
      this.catSprite.zIndex = Math.round(this.catSprite.y);
    }

    // Dynamic Y-sorting: treadmill & trash bin sit cleanly behind/under the sister!
    this.treadmillSprite.zIndex = Math.round(this.treadmillSprite.y) - 80;
    this.trashSprite.zIndex = Math.round(this.trashSprite.y) - 30;
    this.coffeeSprite.zIndex = Math.round(this.coffeeSprite.y);
    this.lampSprite.zIndex = Math.round(this.lampSprite.y);
    for (const rig of this.rigs.values()) {
      // Show the empty desk & chair whenever she leaves her workstation so the desk NEVER vanishes!
      rig.emptyDeskSprite.visible = rig.routine !== 'none' || rig.state === 'walk';

      const boost = rig.routine === 'on_treadmill' ? 40 : rig.routine === 'at_petcat' ? 4 : 0;
      const z = Math.round(rig.sprite.y) + boost;
      rig.sprite.zIndex = z;
      rig.fadeSprite.zIndex = z + 1;
      rig.shadow.zIndex = z - 2;
      if (rig.puppet) {
        rig.emptyDeskSprite.visible = false;
        rig.puppet.station.zIndex = Math.round(rig.homeY);
        rig.puppet.roamer.position.copyFrom(rig.sprite.position);
        rig.puppet.roamer.scale.copyFrom(rig.sprite.scale);
        rig.puppet.roamer.zIndex = z;
        rig.puppet.update(rig.sprite.texture.label ?? 'typing', dt);
      }
    }

    // 3.7 Free-roam idle scheduler: when an AI is NOT working (not typing/waiting/stuck/fainted),
    // she freely switches between all 8-frame V3 idle activities!
    this.freeRoamTimer -= dt;
    if (this.freeRoamTimer <= 0) {
      this.freeRoamTimer = 26 + Math.random() * 18;
      const idlePool: SisterAnimState[] = ['coffee', 'gaming', 'reading', 'phone', 'snack', 'music', 'sleep', 'walk'];
      for (const rig of this.rigs.values()) {
        if (
          rig.routine === 'none' &&
          !rig.pokeActive &&
          (rig.state !== 'typing' || this.demo) &&
          rig.state !== 'waiting' &&
          rig.state !== 'stuck' &&
          rig.state !== 'fainted'
        ) {
          if (Math.random() < 0.65) {
            const pool = this.demo ? [...idlePool, 'typing' as const, 'typing' as const] : idlePool;
            const next = pool[Math.floor(Math.random() * pool.length)];
            this.setAgentState(rig.id, next, true);
          }
        }
      }
    }

    // 3.8 Ambient sister-to-sister banter & inner thoughts (100+ persona lines!)
    if (this.activeScript.length > 0) {
      this.scriptStepTimer -= dt;
      if (this.scriptStepTimer <= 0) {
        const nextLine = this.activeScript.shift()!;
        this.showBubbleFor(nextLine.speaker, nextLine.text);
        this.scriptStepTimer = this.bubbleTimer - 0.1;
      }
    } else if (!this.radialMenu.visible && this.bubbleTimer <= 0) {
      this.chatterCooldown -= dt;
      if (this.chatterCooldown <= 0) {
        this.chatterCooldown = 10 + Math.random() * 10;
        if (Math.random() < 0.45) {
          // 只演在场的人的对话
          const scripts = (lang === 'en' ? PERSONA_CHATTER_SCRIPTS_EN : PERSONA_CHATTER_SCRIPTS).filter((lines) => lines.every((l) => this.rigs.has(l.speaker)));
          this.activeScript = scripts.length ? [...scripts[Math.floor(Math.random() * scripts.length)]] : [];
          this.scriptStepTimer = 0.2;
        } else {
          const ids: AgentId[] = Array.from(this.rigs.keys());
          const who = ids[Math.floor(Math.random() * ids.length)];
          if (who) this.showBubbleFor(who);
        }
      }
    }

    // 4. Bubble live tracking (follows moving sister!) & smooth fade-out
    if (this.bubbleTimer > 0) {
      if (this.bubbleOwnerId) {
        const owner = this.rigs.get(this.bubbleOwnerId);
        if (owner) this.positionBubbleAbove(owner, Math.max(140, this.bubbleText.width + 36));
      }
      this.bubbleTimer -= dt;
      if (this.bubbleTimer < 0.4) {
        this.bubble.alpha = Math.max(0, this.bubbleTimer / 0.4);
      }
      if (this.bubbleTimer <= 0) {
        this.bubble.visible = false;
        this.bubbleOwnerId = null;
      }
    }
  }
}
