/* 把已经渲染好的动画 GIF 就地重编码成增量透明版：体积更小，解码出的每一帧与原来逐像素相同。
   render-quest.mjs / render-hop.mjs 现在直接产出优化版；本脚本用于不给 token 也能重压既有文件
   （hop.gif 依赖 GitHub 日历数据，重渲染需要 token，重编码只需要文件本身）。

   用法：node scripts/optimize-gif.mjs ../profile/hop.gif [...]
        node scripts/optimize-gif.mjs --check ../profile/quest.gif   # 只报告，不写回 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { encodeGif, paletteFor } from './lib/gif-delta.mjs';

async function readFrames(buf) {
  const meta = await sharp(buf, { animated: true }).metadata();
  const width = meta.width;
  const height = meta.pageHeight || meta.height;
  const pages = meta.pages || 1;
  const { data } = await sharp(buf, { animated: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const size = width * height * 4;
  const frames = [];
  // 必须复制：subarray 传给 gifenc 时它按 .buffer 读，会读到相邻帧的字节
  for (let i = 0; i < pages; i++) frames.push(new Uint8ClampedArray(data.subarray(i * size, (i + 1) * size)));
  const delay = meta.delay ? meta.delay[0] : 100;
  return { frames, width, height, delay };
}

/** 两批帧之间逐像素比较（只看 RGB），返回差异像素总数；帧数不一致返回 -1 */
function diffPixels(a, b) {
  if (a.length !== b.length) return -1;
  let bad = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.length !== y.length) return -1;
    for (let p = 0; p < x.length; p += 4) {
      if (x[p] !== y[p] || x[p + 1] !== y[p + 1] || x[p + 2] !== y[p + 2]) bad++;
    }
  }
  return bad;
}

const args = process.argv.slice(2);
const check = args.includes('--check');
const targets = args.filter((a) => !a.startsWith('--'));
if (!targets.length) {
  console.error('usage: node scripts/optimize-gif.mjs [--check] <file.gif>...');
  process.exit(2);
}

const kb = (n) => (n / 1024).toFixed(0) + ' KB';
for (const target of targets) {
  const file = path.resolve(target);
  const buf = fs.readFileSync(file);
  const { frames, width, height, delay } = await readFrames(buf);
  const { palette, exact } = paletteFor(frames);
  const { buffer, transparentIndex, mergedColors, changedPixels } = encodeGif({ frames, width, height, palette, delay });

  // 自证：解码回来必须与输入逐像素一致（合并掉的颜色允许差 changedPixels 个像素）
  const back = await readFrames(buffer);
  const bad = diffPixels(frames, back.frames);
  console.log(
    path.basename(file), kb(buf.length), '->', kb(buffer.length),
    '(' + (buf.length / buffer.length).toFixed(2) + 'x)',
    '| frames', frames.length,
    '| palette', palette.length + (exact ? ' exact' : ' quantized'),
    '| transparent#' + transparentIndex,
    mergedColors ? '| merged ' + mergedColors + ' color ' + changedPixels + ' px' : '',
    '| diff px', bad
  );
  if (bad !== 0 && bad !== changedPixels) {
    console.error('  解码对不上（' + bad + ' px），保留原文件');
    process.exitCode = 1;
    continue;
  }
  if (!check) fs.writeFileSync(file, buffer);
}
