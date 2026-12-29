import fs from 'node:fs';
import path from 'node:path';

const DIR = 'D:\\项目\\tunsagent\\app\\public\\assets\\v2';
const AGENTS = ['gemini', 'claude', 'gpt'];
const PART1_SUFFIXES = ['coffee-b', 'sleep-b', 'walk-b', 'poke-b', 'special-b'];
const PART3_ACTIONS = [
  'gaming',
  'reading',
  'phone',
  'snack',
  'music',
  'angry',
  'sofa',
  'window',
  'petcat',
  'visit',
  'walk-coffee',
  'walk-book',
];

const expected = [
  'pet-cat-idle-a.png',
  'pet-cat-idle-b.png',
  'pet-cat-walk-a.png',
  'pet-cat-walk-b.png',
];

for (const id of AGENTS) {
  for (const s of PART1_SUFFIXES) expected.push(`${id}-${s}.png`);
  for (const act of PART3_ACTIONS) {
    expected.push(`${id}-${act}-a.png`);
    expected.push(`${id}-${act}-b.png`);
  }
}

const present = [];
const missing = [];

for (const name of expected) {
  const full = path.join(DIR, name);
  if (fs.existsSync(full) && fs.statSync(full).size > 1024) {
    present.push(name);
  } else {
    missing.push(name);
  }
}

console.log(`V3 8-Frame Asset Audit: ${present.length}/${expected.length} ready`);
if (missing.length > 0) {
  console.log(`Missing (${missing.length}):`);
  console.log(missing.slice(0, 20).join(', ') + (missing.length > 20 ? ` ... (+${missing.length - 20} more)` : ''));
}
