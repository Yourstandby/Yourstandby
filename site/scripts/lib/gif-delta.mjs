/* GIF 增量透明编码：首帧整帧，其后每帧只写"变化的像素"，未变处设为透明交给上一帧。
   解码结果与原整帧写入逐像素相同，但 LZW 的游程大幅变长，体积通常降 40%~70%。

   为什么单独抽一个文件：render-quest.mjs / render-hop.mjs / optimize-gif.mjs 三处都要写 GIF，
   优化逻辑必须只有一份，否则某次 re-render 会把旧的大文件写回来。

   为什么自己写索引映射而不用 gifenc.applyPalette()：
   applyPalette 的缓存按 rgb565 分桶（16 bit），同桶的两个颜色会互相顶替，
   调色板本身含这两种颜色时也会被打偏。像素画的唯一色数通常 ≤256、可以无损直存，
   这里改用 24 bit 精确查表，颜色在原调色板里的一律原样命中。

   注意：
   - 透明索引必须是调色板里没被用到的槽位；满色板时把用得最少的那个颜色并进最近的邻居，
     腾出一格（差异像素数会打印出来），绝不悄悄改画面。
   - 帧必须声明 dispose=1（保留上一帧），透明像素才能被上一帧补上。 */
import gifenc from 'gifenc';

const { GIFEncoder, quantize } = gifenc;
const NONE = 0xffff;

/**
 * 取调色板：唯一色数 ≤256 时无损直存（像素画几乎总是如此），否则退回 quantize()。
 * @param {Uint8ClampedArray[]} frames RGBA 帧
 * @returns {{ palette: number[][], exact: boolean }}
 */
export function paletteFor(frames) {
  const seen = new Map();
  for (const f of frames) {
    for (let p = 0; p < f.length; p += 4) {
      const key = (f[p] << 16) | (f[p + 1] << 8) | f[p + 2];
      if (seen.has(key)) continue;
      if (seen.size === 256) {
        const merged = Buffer.concat(frames.map((x) => Buffer.from(x.buffer, x.byteOffset, x.length)));
        return { palette: quantize(merged, 256, { format: 'rgb565' }), exact: false };
      }
      seen.set(key, [f[p], f[p + 1], f[p + 2]]);
    }
  }
  return { palette: [...seen.values()], exact: true };
}

function dist2(a, b) {
  const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

function nearestIndex(palette, r, g, b) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** RGBA 帧 → 调色板索引帧（24 bit 精确命中，未命中才做最近色搜索） */
export function indexFrames(frames, palette) {
  const lut = new Uint16Array(1 << 24).fill(NONE);
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    lut[(c[0] << 16) | (c[1] << 8) | c[2]] = i;
  }
  return frames.map((f) => {
    const out = new Uint8Array(f.length / 4);
    for (let p = 0, q = 0; p < f.length; p += 4, q++) {
      const key = (f[p] << 16) | (f[p + 1] << 8) | f[p + 2];
      let idx = lut[key];
      if (idx === NONE) {
        idx = nearestIndex(palette, f[p], f[p + 1], f[p + 2]);
        lut[key] = idx;
      }
      out[q] = idx;
    }
    return out;
  });
}

/**
 * @param {object} o
 * @param {Uint8ClampedArray[]} o.frames 每帧 RGBA（width*height*4），缓冲须独立（不能是别的缓冲的 subarray）
 * @param {number} o.width
 * @param {number} o.height
 * @param {number[][]} o.palette
 * @param {number} o.delay 每帧毫秒
 * @param {boolean} [o.delta=true] 是否做增量透明（false = 老行为，整帧写入）
 * @returns {{ buffer: Buffer, transparentIndex: number, mergedColors: number, changedPixels: number }}
 */
export function encodeGif({ frames, width, height, palette, delay, delta = true }) {
  const pal = palette.map((c) => [c[0], c[1], c[2]]);
  const indexed = indexFrames(frames, pal);

  let transparentIndex = -1;
  let mergedColors = 0;
  let changedPixels = 0;
  if (delta && indexed.length > 1) {
    const counts = new Uint32Array(256);
    for (const f of indexed) for (let i = 0; i < f.length; i++) counts[f[i]]++;
    let slot = -1;
    for (let i = 0; i < pal.length; i++) if (!counts[i]) { slot = i; break; }
    // 色板没用满时直接把透明槽挂在末尾（色表按 2^n 补齐，多出来的槽不承载颜色）
    if (slot < 0 && pal.length < 256) slot = pal.length;
    if (slot < 0) {
      // 色板满了：把用得最少的颜色并进最近邻，腾一格给透明
      let min = 0;
      for (let i = 1; i < pal.length; i++) if (counts[i] < counts[min]) min = i;
      let near = -1, bestD = Infinity;
      for (let i = 0; i < pal.length; i++) {
        if (i === min || !counts[i]) continue;
        const d = dist2(pal[i], pal[min]);
        if (d < bestD) { bestD = d; near = i; }
      }
      changedPixels = counts[min];
      for (const f of indexed) for (let i = 0; i < f.length; i++) if (f[i] === min) f[i] = near;
      pal[min] = pal[near].slice();
      slot = min;
      mergedColors = 1;
    }
    transparentIndex = slot;
  }

  // 调色板长度取 2 的幂并保证透明索引在表内（gifenc 按 2^n 写全局色表）
  const table = pal.slice();
  if (transparentIndex >= 0) {
    const need = Math.max(2, transparentIndex + 1);
    const tableLen = 1 << Math.max(Math.ceil(Math.log2(need)), 1);
    while (table.length < tableLen) table.push(pal[0].slice());
  }

  const gif = GIFEncoder();
  let prev = null;
  for (let i = 0; i < indexed.length; i++) {
    const src = indexed[i];
    const opts = { palette: table, delay, dispose: 1 };
    let data = src;
    if (transparentIndex >= 0 && i > 0) {
      data = Uint8Array.from(src);
      for (let p = 0; p < data.length; p++) if (data[p] === prev[p]) data[p] = transparentIndex;
      opts.transparent = true;
      opts.transparentIndex = transparentIndex;
    }
    gif.writeFrame(data, width, height, opts);
    prev = src;
  }
  gif.finish();
  return { buffer: Buffer.from(gif.bytes()), transparentIndex, mergedColors, changedPixels };
}
