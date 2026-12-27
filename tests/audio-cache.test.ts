// 音频磁盘缓存单元测试（直接导入真实实现）
import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AudioCache, parseRange } from '../electron/audio-cache.js'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yn-cache-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function writeAndCommit(cache: AudioCache, key: string, size: number, order = 0) {
  const p = cache.beginWrite(key)
  assert.ok(p, `beginWrite(${key}) 应成功`)
  fs.writeFileSync(p.partPath, 'x'.repeat(size))
  cache.commit(key, size)
  // 用固定的递增 atime 控制 LRU 顺序，避免同毫秒抖动
  if (order) {
    const e = (cache as any).entries as Map<string, { atime: number }>
    if (e.has(key)) e.get(key)!.atime = 1000 + order
  }
}

describe('AudioCache — 原子发布、LRU、租借', () => {
  test('commit 后 .part 转为 .audio 且命中返回路径', () => {
    const c = new AudioCache(dir)
    const p = c.beginWrite('123:lossless')!
    fs.writeFileSync(p.partPath, 'abcd')
    c.commit('123:lossless', 4)
    assert.equal(fs.existsSync(p.partPath), false)
    assert.equal(c.getPath('123:lossless'), p.finalPath)
    assert.equal(c.stats().count, 1)
    assert.equal(c.stats().bytes, 4)
  })

  test('abort 删除残片，不污染缓存', () => {
    const c = new AudioCache(dir)
    const p = c.beginWrite('1:exhigh')!
    fs.writeFileSync(p.partPath, 'partial')
    c.abort('1:exhigh')
    assert.equal(fs.existsSync(p.partPath), false)
    assert.equal(c.getPath('1:exhigh'), null)
  })

  test('超出上限时按 LRU 淘汰最旧条目', () => {
    const c = new AudioCache(dir, 100)
    writeAndCommit(c, 'a', 60, 1)
    writeAndCommit(c, 'b', 60, 2)
    // 触发裁剪
    writeAndCommit(c, 'c', 60, 3)
    // 3 × 60 = 180 > 100，按 LRU 淘汰 a、b，只留最新的 c
    assert.equal(c.getPath('a'), null, '最旧的 a 应被淘汰')
    assert.equal(c.getPath('b'), null, '次旧的 b 应被淘汰')
    assert.ok(c.getPath('c'), '最新的 c 应保留')
    assert.ok(c.stats().bytes <= 100)
  })

  test('lease 保护正在播放的文件不被淘汰', () => {
    const c = new AudioCache(dir, 100)
    const release = c.lease('a')
    writeAndCommit(c, 'a', 60, 1)
    writeAndCommit(c, 'b', 60, 2)
    assert.ok(c.getPath('a'), '被租借的 a 不应被淘汰')
    assert.equal(c.getPath('b'), null)
    release()
    writeAndCommit(c, 'c', 70, 3)
    assert.equal(c.getPath('a'), null, '释放后 a 可被淘汰')
  })

  test('重启后从 index.json 恢复，缺失文件自动剔除', () => {
    const c = new AudioCache(dir)
    writeAndCommit(c, 'a', 10)
    writeAndCommit(c, 'b', 20)
    fs.unlinkSync(c.pathFor('a'))
    const c2 = new AudioCache(dir)
    assert.equal(c2.getPath('a'), null)
    assert.ok(c2.getPath('b'))
    assert.equal(c2.stats().count, 1)
  })

  test('同 key 并发写入返回 null', () => {
    const c = new AudioCache(dir)
    assert.ok(c.beginWrite('k'))
    assert.equal(c.beginWrite('k'), null)
  })
})

describe('parseRange — HTTP Range 解析', () => {
  test('常见区间', () => {
    assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 })
    assert.deepEqual(parseRange('bytes=100-', 1000), { start: 100, end: 999 })
    assert.deepEqual(parseRange('bytes=-200', 1000), { start: 800, end: 999 })
  })

  test('越界与畸形返回 null', () => {
    assert.equal(parseRange(undefined, 1000), null)
    assert.equal(parseRange('bytes=1000-', 1000), null)
    assert.equal(parseRange('bytes=50-10', 1000), null)
    assert.equal(parseRange('items=0-1', 1000), null)
    assert.equal(parseRange('bytes=-', 1000), null)
  })
})
