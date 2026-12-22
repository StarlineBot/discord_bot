/* global test, expect, jest */
// 제작자용 하루 요약(modules/dailyReport.js)
const axios = require('axios')
const { DateTime } = require('luxon')
const { sendDailyReport, buildAddonDigest, buildCommandDigest } = require('../modules/dailyReport')

const iso = (h) => DateTime.now().toUTC().minus({ hours: h }).toISO({ suppressMilliseconds: true })
const today = DateTime.now().setZone('Asia/Seoul').toISODate()
const user = (name, h, character, created = 500) => ({
  discord_id: name,
  name,
  tier: 'user',
  status: 'active',
  created: iso(created),
  last_seen: iso(h),
  settings: { rev: 1, updated: iso(h), app: '0.77.1', features: { buff: today }, character }
})
const guest = (h) => ({ install_id: 'abcdef0123456789', updated: iso(h), size: 1, app: '0.77.1', features: { buff: today, halo: today }, character: { pack: '' } })

test('애드온 요약: 24시간·7일 인원, 새 로그인, 기능·버전 합계, 오래된 사람 제외, 최근 순', () => {
  const users = [
    user('가나', 30, { pack: '조용한 여성', affinity: 10, alertVoice: false, outfit: 'frill_pajama' }),
    user('새사람', 2, { pack: '화난 여성', alertVoice: true, outfit: '' }, 3),
    user('오래전', 24 * 20, { pack: '차분한 남성' })
  ]
  const e = buildAddonDigest(users, [guest(5)]).embeds[0].data
  const d = e.description
  expect(d).toContain('👥 최근 24시간 2명(로그인 1 · 비로그인 1) · 최근 7일 3명(로그인 2 · 비로그인 1)')
  expect(d).toContain('✨ 새 로그인: 새사람')
  expect(d).toContain('🟢 기능: buff 3 · halo 1')
  expect(d).toContain('📦 버전: v0.77.1 3')
  expect(d).toContain('캐릭터: 다래 ♥10 👗 프릴 잠옷 원피스 · 알림은 기본 목소리')
  expect(d).not.toContain('오래전')
  expect(d.indexOf('**새사람**')).toBeLessThan(d.indexOf('**guest-abcdef01**'))
  expect(d.indexOf('**guest-abcdef01**')).toBeLessThan(d.indexOf('**가나**'))
  expect(e.footer.text).toContain('전체 로그인 3명')
})

test('사람이 많아도 임베드 글자 제한(4096)을 넘지 않고, 아무도 없어도 만들어진다', () => {
  const many = Array.from({ length: 300 }, (_, i) => user(`사용자이름${i}`, 1, { pack: `팩${i}`, outfit: `옷${i}`, alertVoice: true }, 1))
  const e = buildAddonDigest(many, []).embeds[0].data
  expect(e.description.length).toBeLessThanOrEqual(4096)
  expect(e.footer.text).toMatch(/외 \d+명/)
  expect(buildAddonDigest([], []).embeds[0].data.description).toContain('최근 7일 0명')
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
