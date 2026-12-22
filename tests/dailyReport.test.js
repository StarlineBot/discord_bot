/* global test, expect, jest, beforeAll, afterAll */
// 제작자용 하루 요약(modules/dailyReport.js)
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
    user('다', '2026-12-20T23:59:00', { buff: '2026-12-20', fps: '2026-12-20' }, { pack: '화난 여성', outfit: 'lab' }), // 그저께 → 7일에만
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
    '📦 버전: v0.77.1 3명'
  ]) expect(d).toContain(text)
  expect(d).not.toMatch(/레나|이안|guest-|커서 효과 · 7일/)
  expect(e.footer.text).toContain('전체 로그인 4명')
})

test('종류가 많아도 임베드 글자 제한(4096)을 넘지 않고, 아무도 없어도 만들어진다', () => {
  const many = Array.from({ length: 300 }, (_, i) => user(`사용자이름${i}`, '2026-12-22T08:00:00', { [`새기능이름${i}`]: '2026-12-22' }, { pack: `팩${i}`, outfit: `옷${i}`, alertVoice: true }, { cpu: true, layout: `배치${i}` }, '2026-12-22T08:00:00'))
  const d = buildAddonDigest(many, [], NOW).embeds[0].data.description
  expect(d.length).toBeLessThanOrEqual(4096)
  expect(d).toContain('배치: ') // 마지막 구역까지 잘리지 않음
  expect(buildAddonDigest([], [], NOW).embeds[0].data.description).toContain('최근 7일 **0명**')
})

const rows = (n) => Array.from({ length: n }, (_, i) => ({ key: `아주긴명령어이름 하위명령${i}`, total: 5, ok: 4, err: 1, users: 2, msAvg: 10, msMax: 20 }))
const usage = (n) => ({ summary: jest.fn((days) => ({ days, from: '2026-12-15', to: '2026-12-21', rows: rows(n), unused: [], byGuild: [], userCounting: true })) })

test('명령어 요약: 어제 하루 + 어제까지 7일, 한 메시지 글자 합 6000 이하', () => {
  const u = usage(200)
  const { embeds } = buildCommandDigest(null, u)
  expect(u.summary.mock.calls).toEqual([[1, 1], [7, 1]])
  expect(embeds[0].data.title).toBe('📊 어제 명령어 사용 · 12-21 · 총 1000회')
  expect(embeds[0].data.description).toContain('5회 · 2명 · ⚠️ 에러 1')
  const size = embeds.reduce((a, { data: d }) => a + d.title.length + d.description.length + (d.footer?.text.length || 0), 0)
  expect(size).toBeLessThanOrEqual(6000)
  expect(buildCommandDigest(null, usage(0)).embeds[0].data.description).toBe('어제는 기록된 사용이 없어요')
})

test('전송: 채널 미설정이면 아무것도 안 함, 애드온 서버가 꺼져 있어도 명령어 요약은 올림', async () => {
  const send = jest.fn(async () => {})
  const client = { channels: { fetch: jest.fn(async () => ({ send })) } }
  await sendDailyReport(client, '')
  expect(client.channels.fetch).not.toHaveBeenCalled()
  const get = jest.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
  const err = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await sendDailyReport(client, '123')
  } finally {
    get.mockRestore()
    err.mockRestore()
  }
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[0][0].content).toContain('ECONNREFUSED')
  expect(send.mock.calls[1][0].embeds).toHaveLength(2)
})
