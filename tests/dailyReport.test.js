/* global test, expect, jest, describe, beforeAll, afterAll, beforeEach, afterEach */
// 제작자용 하루 요약(modules/dailyReport.js)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const axios = require('axios')
const { DateTime } = require('luxon')
const { sendDailyReport, buildAddonDigest, buildCommandDigest } = require('../modules/dailyReport')

const NOW = DateTime.fromISO('2026-12-22T09:00:00', { zone: 'Asia/Seoul' })
const kst = (t) => DateTime.fromISO(t, { zone: 'Asia/Seoul' }).toUTC().toISO({ suppressMilliseconds: true })
const user = (name, seen, features, character, optimization, created = '2026-11-01T00:00:00') => ({
  discord_id: name,
  name,
  tier: 'user',
  status: 'active',
  created: kst(created),
  last_seen: kst(seen),
  settings: { rev: 1, updated: kst(seen), app: '0.77.1', features, character, optimization }
})
const guest = (seen, features) => ({ install_id: 'abcdef0123456789', updated: kst(seen), size: 1, app: '0.77.1', features, character: { pack: '' } })
beforeAll(() => { jest.useFakeTimers({ now: NOW.toMillis() }) }) // recentGuests가 현재 시각을 씀
afterAll(() => jest.useRealTimers())

test('애드온 요약: 어제 0시부터 쓴 인원 중심, 7일 인원은 덧붙임, 사람별 목록 없음', () => {
  const dare = '조용한 여성'
  const users = [
    user('가', '2026-12-21T00:00:00', { buff: '2026-12-21', halo: '2026-12-20' }, { pack: dare, alertVoice: false, outfit: 'frill_pajama' }, { cpu: true, layout: 'focus' }),
    user('나', '2026-12-22T01:00:00', { buff: '2026-12-22' }, { pack: dare, alertVoice: true, outfit: '' }, null, '2026-12-21T20:00:00'), // 자정 넘겨 쓴 사람도 셈
    user('다', '2026-12-20T23:59:00', { buff: '2026-12-20', fps: '2026-12-20' }, { pack: '화난 여성', outfit: 'lab', minigames: { num: { start: 4, done: 3, seconds: 600, asked: 1 } } }), // 그저께 → 7일에만
    user('오래전', '2026-12-01T00:00:00', { cursor: '2026-12-01' }, { pack: '차분한 남성' })
  ]
  const e = buildAddonDigest(users, [guest('2026-12-21T12:00:00', { halo: '2026-12-21' })], NOW).embeds[0].data
  const d = e.description
  for (const text of [
    '어제부터 **3명** (로그인 2 · 비로그인 1)\n최근 7일 **4명** (로그인 3 · 비로그인 1)',
    '✨ 새 로그인: 나',
    '▰▰▰▰▰▰▰▱▱▱ 버프 2명 (67%) · 7일 3명\n▰▰▰▱▱▱▱▱▱▱ 1분 헤일로 1명 (33%) · 7일 2명\n💤 0명: ',
    '게임 위 정보 · 7일 1명',
    '다래 2명 (67%)',
    '· 다래 기본 옷 1명\n· 다래 프릴 잠옷 원피스 1명',
    '알림 목소리 설정: 캐릭터 1명 · 기본 목소리 1명',
    'CPU 1명 (100%)',
    '배치: focus 1명',
    '**🎮 미니게임 (최근 7일 접속자의 지금까지 합)**\n· 숫자 채우기 1명 · 4판 · 끝까지 75% · 10분 · 부탁 25%',
    '📦 버전: v0.77.1 3명'
  ]) expect(d).toContain(text)
  expect(d).not.toMatch(/레나|이안|guest-|커서 효과 · 7일/)
  expect(e.footer.text).toContain('전체 로그인 4명')
})

test('종류가 많아도 애드온 몫 글자 수를 넘지 않고, 아무도 없어도 만들어진다', () => {
  const many = Array.from({ length: 300 }, (_, i) => user(`사용자이름${i}`, '2026-12-22T08:00:00', { [`새기능이름${i}`]: '2026-12-22' }, { pack: `팩${i}`, outfit: `옷${i}`, alertVoice: true, minigames: { num: { start: 999, done: 500, seconds: 99999, asked: 1 }, fen: { start: 999, seconds: 99999 } } }, { cpu: true, layout: `배치${i}` }, '2026-12-22T08:00:00'))
  const d = buildAddonDigest(many, [], NOW).embeds[0].data.description
  expect(d.length).toBeLessThanOrEqual(2600)
  expect(d).toContain('🎮 미니게임')
  expect(buildAddonDigest([], [], NOW).embeds[0].data.description).toContain('최근 7일 **0명**')
})

const rows = (n) => Array.from({ length: n }, (_, i) => ({ key: `아주긴명령어이름 하위명령${i}`, total: 5, ok: 4, err: 1, users: 2, msAvg: 10, msMax: 20 }))
const usage = (n) => ({ summary: jest.fn((days) => ({ days, from: '2026-12-15', to: '2026-12-21', rows: rows(n), unused: [], byGuild: [], userCounting: true })) })

test('명령어 요약: 어제 하루 + 어제까지 7일, 글자 수는 애드온 몫(2600+제목·꼬리말)을 뺀 만큼', () => {
  const u = usage(200)
  const { embeds } = buildCommandDigest(null, u)
  expect(u.summary.mock.calls).toEqual([[1, 1], [7, 1]])
  expect(embeds[0].data.title).toBe('📊 어제 명령어 사용 · 12-21 · 총 1000회')
  expect(embeds[0].data.description).toContain('5회 · 2명 · ⚠️ 에러 1')
  const size = embeds.reduce((a, { data: d }) => a + d.title.length + d.description.length + (d.footer?.text.length || 0), 0)
  expect(size).toBeLessThanOrEqual(6000 - 2600 - 200)
  expect(buildCommandDigest(null, usage(0)).embeds[0].data.description).toBe('어제는 기록된 사용이 없어요')
})

describe('전송', () => {
  let dir, stateFile, get, err
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-'))
    stateFile = path.join(dir, 'json', 'dailyReport.json')
    get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { users: [], guests: [] } })
    err = jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    get.mockRestore()
    err.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  // 채널에 떠 있는 메시지를 흉내 냄
  function fakeChannel () {
    const live = new Map()
    let next = 1
    const channel = {
      live,
      messages: {
        fetch: jest.fn(async (id) => {
          if (!live.has(id)) throw Object.assign(new Error('Unknown Message'), { code: 10008 })
          return { id, edit: async (p) => { live.set(id, p) } }
        })
      },
      send: jest.fn(async (p) => {
        const id = `m${next++}`
        live.set(id, p)
        return { id }
      })
    }
    return { channel, client: { channels: { fetch: jest.fn(async () => channel) } } }
  }

  test('처음엔 새로 올리고, 다음부터는 같은 메시지를 수정해 하나만 유지', async () => {
    const { channel, client } = fakeChannel()
    get.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    expect(channel.live.get('m1').content).toContain('ECONNREFUSED') // 애드온이 실패해도 명령어 요약은 나감
    expect(channel.live.get('m1').embeds).toHaveLength(2)
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    expect(channel.send).toHaveBeenCalledTimes(1)
    expect(channel.live.size).toBe(1)
    expect(channel.live.get('m1').content).toBe('') // 지난 실패 글이 지워짐
    expect(channel.live.get('m1').embeds).toHaveLength(3)
  })

  test('메시지가 지워졌거나 채널이 바뀌면 새로 올림', async () => {
    const { channel, client } = fakeChannel()
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    channel.live.clear()
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    expect([...channel.live.keys()]).toEqual(['m2'])
    await sendDailyReport(client, { channelId: 'c2', stateFile })
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8'))).toEqual({ channelId: 'c2', messageId: 'm3' })
  })

  test('일시 오류면 새로 올리지 않고, 채널 미설정이면 아무것도 안 함', async () => {
    const { channel, client } = fakeChannel()
    await sendDailyReport(client, { channelId: '', stateFile })
    expect(client.channels.fetch).not.toHaveBeenCalled()
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    channel.messages.fetch.mockRejectedValueOnce(Object.assign(new Error('503'), { status: 503 }))
    await sendDailyReport(client, { channelId: 'c1', stateFile })
    expect(channel.send).toHaveBeenCalledTimes(1)
  })
})
