import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Reuse sharp already installed in relay/node_modules!
const sharp = require('../relay/node_modules/sharp');

const PUBLIC_DIR = path.resolve('D:/项目/tunsagent/app/public');
const V2_DIR = path.join(PUBLIC_DIR, 'assets/v2');
const ARCHIVE_DIR = path.resolve('D:/项目/tunsagent/art-src-archive');

fs.mkdirSync(path.join(ARCHIVE_DIR, 'v2'), { recursive: true });
fs.mkdirSync(path.join(ARCHIVE_DIR, 'root'), { recursive: true });

// 1. Archive dead/unused files out of app/public (~52MB saved!)
const deadRootFiles = [
  'prototype-ui.html',
  'models/gemini.glb',
  'assets/claude-q.png',
  'assets/gemini-q.png',
  'assets/gpt-q.png',
  'assets/naiwa.png',
  'assets/naiwa-suit.png',
  'assets/prototype-front.webp',
  'assets/prototype-office.webp',
  'assets/prototype-patrol.webp',
  'assets/studio-bg.jpg',
  'assets/studio-triangle-bg.jpg',
];

let archivedBytes = 0;
for (const rel of deadRootFiles) {
  const src = path.join(PUBLIC_DIR, rel);
  if (fs.existsSync(src)) {
    archivedBytes += fs.statSync(src).size;
    fs.renameSync(src, path.join(ARCHIVE_DIR, 'root', path.basename(rel)));
  }
}

const deadV2Patterns = [
  /-slack\.png$/i,
  /-visit-[ab]\.png$/i,
  /-window-[ab]\.png$/i,
  /-special-b\.png$/i,
  /^room-/i,
  /^sky-clouds-sheet/i,
  /^prop-bookshelf-lamp/i,
  /^prop-coffee/i,
  /^prop-sofa/i,
  /^props\.jpg$/i,
  /^gemini-poses\.jpg$/i,
  /^gemini-typing-4f\.jpg$/i,
];

for (const name of fs.readdirSync(V2_DIR)) {
  if (deadV2Patterns.some((re) => re.test(name))) {
    const src = path.join(V2_DIR, name);
    archivedBytes += fs.statSync(src).size;
    fs.renameSync(src, path.join(ARCHIVE_DIR, 'v2', name));
  }
}

console.log(`Archived unused assets: ${(archivedBytes / 1024 / 1024).toFixed(2)} MB`);

// 2. Convert active 2x2 PNG sprite sheets to crisp 512px/cell WebP (q=90)
const pngs = fs.readdirSync(V2_DIR).filter((f) => f.endsWith('.png'));
let beforePngBytes = 0;
let afterWebpBytes = 0;

for (const name of pngs) {
  const src = path.join(V2_DIR, name);
  const dst = path.join(V2_DIR, name.replace(/\.png$/i, '.webp'));
  beforePngBytes += fs.statSync(src).size;

  const isSquareProp = name === 'prop-trash.png' || name === 'prop-treadmill.png';
  let pipeline = sharp(src);
  if (!isSquareProp) {
    // 2x2 grid -> 1024x682 (512x341 per cell, crisp 2.5x retina!)
    pipeline = pipeline.resize(1024, 682, { fit: 'fill' });
  } else {
    pipeline = pipeline.resize(1024, 1024, { fit: 'inside', withoutEnlargement: true });
  }
  await pipeline.webp({ quality: 90 }).toFile(dst);
  afterWebpBytes += fs.statSync(dst).size;

  // Archive original PNG so git/APK only ships the lightweight WebP!
  fs.renameSync(src, path.join(ARCHIVE_DIR, 'v2', name));
}

console.log(
  `Converted ${pngs.length} PNGs -> WebP: ${(beforePngBytes / 1024 / 1024).toFixed(2)} MB -> ${(
    afterWebpBytes /
    1024 /
    1024
  ).toFixed(2)} MB`
);
