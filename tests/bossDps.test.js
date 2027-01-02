/* global test, expect, jest */
// 제작자 전용 '!현황 dps'(modules/bossDps.js)
const axios = require('axios')
const { buildBossDps, mergeSameKills, quantile, bossDpsStatus } = require('../modules/bossDps')

const K = (who, over = {}) => ({
  received: '2027-01-02T12:00:00Z',
  user_id: who.startsWith('guest') ? null : who,
  install_id: who.startsWith('guest') ? 'abcdef0123456789' : null,
  name: who.startsWith('guest') ? null : who,
  boss: 'lenen_miir',
  party: 3,
  seconds: 540,
  hp: 1976400000, // 540초면 366만/초
  ...over
})
const at = (min, sec = 0) => `2027-01-02T12:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}Z`

test('중앙값·가운데 절반', () => {
  expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5)
  expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2)
  expect(quantile([7], 0.75)).toBe(7)
})

test('같은 파티의 같은 처치는 하나로 — 2분·2초 경계, 다른 인원·보스, 같은 사람의 기록은 따로', () => {
  const n = (...kills) => mergeSameKills(kills).length
  expect(n(K('가', { received: at(0) }), K('나', { received: at(2), seconds: 542 }))).toBe(1)
  expect(n(K('가', { received: at(0) }), K('나', { received: at(2, 1) }))).toBe(2)
  expect(n(K('가'), K('나', { seconds: 542.1 }))).toBe(2)
  expect(n(K('가'), K('나', { party: null }))).toBe(2)
  expect(n(K('가'), K('나', { boss: 'pellom' }))).toBe(2)
  expect(n(K('가'), K('가'))).toBe(2) // 밀린 기록을 한꺼번에 보낸 경우
  expect(n(K('가'), K('가'), K('나'), K('나'))).toBe(2)
})

test('화면: 보스·인원별 집계와 사용자별 줄', () => {
  const kills = [
    K('가', { received: at(0) }),
    K('guest', { received: at(1) }), // 같은 처치
    K('가', { received: at(30), seconds: 270 }),
    K('나', { received: at(40), boss: 'new_boss', party: null, seconds: 45, hp: 1000 })
  ]
  const [groups, people] = buildBossDps(kills).embeds.map(e => e.data)
  expect(groups.description).toBe('**레넨의 미이르**\n· 3인 2건 · **549만/초** · 6분 45초\n\n**new_boss**\n· 인원 모름 1건 · **1만 미만/초** · 45초')
  expect(people.description).toBe([
    '**나** · 최근 01-02 21:40\n· new_boss 인원 모름 · **1만 미만/초** · 1건',
    '**가** · 최근 01-02 21:30\n· 레넨의 미이르 3인 · **549만/초** · 2건',
    '**guest-abcdef01** · 최근 01-02 21:01\n· 레넨의 미이르 3인 · **366만/초** · 1건'
  ].join('\n\n'))
  const many = [270, 300, 360, 400, 540].map((seconds, i) => K('가', { received: at(i * 5), seconds }))
  expect(buildBossDps(many).embeds[0].data.description).toContain('3인 5건 · **549만/초** (절반이 494만~659만) · 6분 0초')
})

test('기록이 많아도 글자 합 6000 이하, 없으면 안내', () => {
  const kills = Array.from({ length: 3000 }, (_, i) => K(`사용자${i % 300}`, { boss: `boss_${i % 97}`, party: i % 8 + 1, received: at(i % 60) }))
  const embeds = buildBossDps(kills).embeds.map(e => e.data)
  expect(embeds.reduce((a, d) => a + d.title.length + d.description.length + d.footer.text.length, 0)).toBeLessThanOrEqual(6000)
  expect(embeds[1].footer.text).toMatch(/외 \d+명/)
  expect(buildBossDps([]).content).toContain('아직')
})

test('서버가 꺼졌거나 예전 버전이면 안내', async () => {
  const get = jest.spyOn(axios, 'get')
  get.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 404 } }))
  expect((await bossDpsStatus()).content).toContain('예전 버전')
  get.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
  expect((await bossDpsStatus()).content).toContain('ECONNREFUSED')
  get.mockRestore()
})
