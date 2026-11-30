/* 在 Node 里跑同一份 quest.js，把整段闯关渲染成帧，输出 GIF 与动画 WebP。
   用法：node scripts/render-quest.mjs [fps] */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import sharp from 'sharp';
import { encodeGif, paletteFor } from './lib/gif-delta.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const FPS = Number(process.argv[2] || 12);

const SPR = JSON.parse(fs.readFileSync(path.join(root, 'public/sprites.json'), 'utf8'));
// 关卡表可能还没被 sync 复制过（CI 里直接跑本脚本），先兜底复制一份
const questPub = path.join(root, 'public/quest.json');
if (!fs.existsSync(questPub)) {
  fs.copyFileSync(path.join(root, '..', 'design', 'quest.json'), questPub);
}
const QUEST = JSON.parse(fs.readFileSync(questPub, 'utf8'));
const src = fs.readFileSync(path.join(root, 'public/quest.js'), 'utf8');

const canvas = createCanvas(640, 180);
const ctx = canvas.getContext('2d');
const canvasEl = {
  width: 640, height: 180,
  getContext: () => ctx,
  getAttribute: () => '',
  addEventListener() {}
};

const win = { matchMedia: () => ({ matches: false }), };
const g = {
  document: { getElementById: (id) => (id === 'quest-canvas' ? canvasEl : null) },
  window: win,
  location: { search: '?k=0&t=0' },
  fetch: (url) => Promise.resolve({ json: () => Promise.resolve(String(url).includes('quest.json') ? QUEST : SPR) }),
  requestAnimationFrame: () => {},
  URLSearchParams,
  IntersectionObserver: undefined
};
new Function('document', 'window', 'location', 'fetch', 'requestAnimationFrame', 'URLSearchParams', 'IntersectionObserver', src)(
  g.document, g.window, g.location, g.fetch, g.requestAnimationFrame, URLSearchParams, undefined);

await new Promise((r) => setTimeout(r, 60));
const R = win.__QUEST_RENDER__;
const INFO = win.__QUEST_INFO__;
if (!R) throw new Error('__QUEST_RENDER__ missing');

const frames = [];
const step = 1 / FPS;
const grab = () => {
  const { data } = ctx.getImageData(0, 0, 640, 180);
  frames.push(Buffer.from(data));
};

for (let k = 0; k < INFO.stages; k++) {
  for (let t = 0; t < INFO.total; t += step) { R({ k, t }); grab(); }
}
for (let t = 0; t < INFO.meet + 2.8; t += step) { R({ meet: 1, t }); grab(); }

console.log('frames:', frames.length, 'at', FPS, 'fps');

// 全局调色板：像素画的唯一色数通常 ≤256，无损直存（见 lib/gif-delta.mjs 的说明）
const { palette, exact } = paletteFor(frames);
console.log('palette size:', palette.length, exact ? '(exact)' : '(quantized)');

const delay = Math.round(1000 / FPS);
// 发布目录里放增量透明版（体积小得多）；整帧版只用来喂 WebP，保证动画 WebP 的源与以前一致
const plain = encodeGif({ frames, width: 640, height: 180, palette, delay, delta: false }).buffer;
const gifBuf = encodeGif({ frames, width: 640, height: 180, palette, delay }).buffer;
const gifPath = path.join(root, '..', 'profile', 'quest.gif');
fs.writeFileSync(gifPath, gifBuf);
console.log('GIF   ', (gifBuf.length / 1024).toFixed(0) + ' KB', gifPath, '（整帧版 ' + (plain.length / 1024).toFixed(0) + ' KB）');

// 动画 WebP：无损（像素画无损压缩率极高）与有损各出一份对比
const losslessPath = path.join(root, '..', 'profile', 'quest.webp');
// 有损版只是给人看体积对比的中间产物，写到 .tmp/（已 gitignore），不进发布目录
const lossyPath = path.join(root, '..', '.tmp', 'quest-lossy.webp');
fs.mkdirSync(path.dirname(lossyPath), { recursive: true });
await sharp(plain, { animated: true }).webp({ lossless: true, effort: 6 }).toFile(losslessPath);
await sharp(plain, { animated: true }).webp({ quality: 88, effort: 6 }).toFile(lossyPath);
const ls = fs.statSync(losslessPath).size, ly = fs.statSync(lossyPath).size;
console.log('WEBP  ', (ls / 1024).toFixed(0) + ' KB lossless → ' + (gifBuf.length / ls).toFixed(1) + '× 更小');
console.log('WEBP  ', (ly / 1024).toFixed(0) + ' KB q88      → ' + (gifBuf.length / ly).toFixed(1) + '× 更小');
