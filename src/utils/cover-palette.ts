/**
 * 封面取色 → 环境光配色
 *
 * 算法移植自 Coda 的 ArtworkPalette.swift：
 *   1. 把封面缩到 10×10 离屏 canvas，读 RGB
 *   2. 转 HSB，用 s*(1-|b-0.55|) 加权偏爱「饱和 + 中间亮度」的像素
 *   3. 用 sin/cos 做圆周加权均值求主色相（避免 350° 与 10° 平均成 180° 的坑）
 *   4. 饱和度 ≤0.72、亮度限 0.32–0.5；副色 = 色相 +0.06、亮度 ×0.5 限 0.12–0.26
 *
 * 对比度护栏：只输出低 alpha 的 rgba（0.14 / 0.11），
 * 底层仍是不透明的 --aurora-base，因此任何封面都不会让文字读不清。
 */

export interface CoverPalette {
  primary: string
  secondary: string
}

const cache = new Map<string, CoverPalette>()

function rgbToHsb(r: number, g: number, b: number) {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : d / max, b: max }
}

function hsbToRgba(h: number, s: number, b: number, a: number): string {
  const c = b * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = b - c
  let r = 0, g = 0, bl = 0
  if (h < 60) [r, g, bl] = [c, x, 0]
  else if (h < 120) [r, g, bl] = [x, c, 0]
  else if (h < 180) [r, g, bl] = [0, c, x]
  else if (h < 240) [r, g, bl] = [0, x, c]
  else if (h < 300) [r, g, bl] = [x, 0, c]
  else [r, g, bl] = [c, 0, x]
  const to255 = (v: number) => Math.round((v + m) * 255)
  return `rgba(${to255(r)}, ${to255(g)}, ${to255(bl)}, ${a})`
}

/** 纯函数：从 10×10 像素算出主色与副色，便于单测 */
export function paletteFromPixels(data: Uint8ClampedArray): CoverPalette {
  let sumSin = 0
  let sumCos = 0
  let weightSum = 0
  for (let i = 0; i + 3 < data.length; i += 4) {
    const { h, s, b } = rgbToHsb(data[i], data[i + 1], data[i + 2])
    // 跳过近灰、过暗、过亮像素
    if (s < 0.15 || b < 0.12 || b > 0.95) continue
    const w = s * (1 - Math.abs(b - 0.55))
    if (w <= 0) continue
    const rad = (h * Math.PI) / 180
    sumSin += w * Math.sin(rad)
    sumCos += w * Math.cos(rad)
    weightSum += w
  }
  // 没有可用像素时回退到品牌红，不让界面变灰
  const hue = weightSum > 0
    ? ((Math.atan2(sumSin, sumCos) * 180) / Math.PI + 360) % 360
    : 355

  const sat = Math.min(0.72, 0.55)
  const primaryB = Math.max(0.32, Math.min(0.5, 0.45))
  const secondaryHue = (hue + 0.06 * 360) % 360
  const secondaryB = Math.max(0.12, Math.min(0.26, primaryB * 0.5))

  return {
    primary: hsbToRgba(hue, sat, primaryB, 0.14),
    secondary: hsbToRgba(secondaryHue, sat * 0.9, secondaryB, 0.11),
  }
}

/** 加载封面并取色；失败或超时返回 null，由调用方保留原渐变 */
export function loadCoverPalette(url: string): Promise<CoverPalette | null> {
  if (!url) return Promise.resolve(null)
  const hit = cache.get(url)
  if (hit) return Promise.resolve(hit)

  return new Promise((resolve) => {
    const img = new Image()
    // 网易云封面 CDN 返回 Access-Control-Allow-Origin: *，可安全读取像素
    img.crossOrigin = 'anonymous'
    let done = false
    const finish = (p: CoverPalette | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (p) cache.set(url, p)
      resolve(p)
    }
    const timer = setTimeout(() => finish(null), 6000)

    img.onload = () => {
      try {
        const c = document.createElement('canvas')
        c.width = 10
        c.height = 10
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (!ctx) return finish(null)
        ctx.drawImage(img, 0, 0, 10, 10)
        finish(paletteFromPixels(ctx.getImageData(0, 0, 10, 10).data))
      } catch {
        finish(null)
      }
    }
    img.onerror = () => finish(null)
    img.src = url
  })
}
