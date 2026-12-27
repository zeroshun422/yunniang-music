// 封面取色纯函数测试（算法移植自 Coda ArtworkPalette.swift）
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { paletteFromPixels } from '../src/utils/cover-palette.js'

function makePixels(colors: Array<[number, number, number]>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colors.length * 4)
  colors.forEach(([r, g, b], i) => {
    out[i * 4] = r
    out[i * 4 + 1] = g
    out[i * 4 + 2] = b
    out[i * 4 + 3] = 255
  })
  return out
}

describe('paletteFromPixels — 封面取色与对比度护栏', () => {
  test('纯红封面得到红系主色', () => {
    const p = paletteFromPixels(makePixels(Array.from({ length: 100 }, () => [220, 30, 30])))
    assert.match(p.primary, /^rgba\(/)
    // 红色系：R 明显高于 G/B
    const [r, g, b] = p.primary.match(/\d+/g)!.map(Number)
    assert.ok(r > g && r > b, `期望红系，实际 ${p.primary}`)
  })

  test('纯蓝封面得到蓝系主色', () => {
    const p = paletteFromPixels(makePixels(Array.from({ length: 100 }, () => [30, 60, 220])))
    const [r, g, b] = p.primary.match(/\d+/g)!.map(Number)
    assert.ok(b > r && b > g, `期望蓝系，实际 ${p.primary}`)
  })

  test('全灰/全黑封面回退到同一稳定暖色，不产生脏色', () => {
    const results = [[0, 0, 0], [255, 255, 255], [128, 128, 128]]
      .map((c) => paletteFromPixels(makePixels(Array.from({ length: 100 }, () => c as [number, number, number]))))
    assert.equal(results[0].primary, results[1].primary)
    assert.equal(results[1].primary, results[2].primary)
    assert.match(results[0].primary, /^rgba\(/)
  })

  test('alpha 始终足够低，保证不透明底上的文字对比度', () => {
    const p = paletteFromPixels(makePixels(Array.from({ length: 100 }, () => [255, 0, 255])))
    const pa = Number(p.primary.match(/,\s*([\d.]+)\)$/)?.[1])
    const sa = Number(p.secondary.match(/,\s*([\d.]+)\)$/)?.[1])
    assert.ok(pa <= 0.16 && pa > 0, `primary alpha 越界: ${pa}`)
    assert.ok(sa <= 0.16 && sa > 0, `secondary alpha 越界: ${sa}`)
  })

  test('主色与副色不同（色相偏移生效）', () => {
    const p = paletteFromPixels(makePixels(Array.from({ length: 100 }, () => [200, 40, 40])))
    assert.notEqual(p.primary, p.secondary)
  })
})
