/* global test, expect */
// !현황 애드온 캐릭터 사용 현황(애드온 명세 3.4.4) — 요약 줄·사용자 줄
const { characterSummary, charLabel, addonStatus } = require('../modules/ownerStatus')

const UPDATED = '2026-11-25T03:00:00Z' // KST 11-25 12:00 → 기준일 11-25
const S = (character, features = {}) => ({ updated: UPDATED, features, character })

test('캐릭터별 사람 수(로그인·비로그인 구분, 기본 목소리 포함, 많은 순)', () => {
  const lines = characterSummary([
    { s: S({ pack: '조용한 여성' }), guest: false },
    { s: S({ pack: '조용한 여성' }), guest: true },
    { s: S({ pack: '조용한 여성' }), guest: false },
    { s: S({ pack: '' }), guest: true },
    { s: S({ pack: '신비한 목소리' }), guest: false }, // 모르는 팩은 이름 그대로
    { s: S({ pack: '자연스러운 여성' }), guest: true }, // 베르타(예전 '이름 미정')
    { s: S(null), guest: false } // 캐릭터 자료 없음(옛 업로드) → 빼고 셈
  ])
  expect(lines[0]).toBe('🎭 캐릭터: 다래 3 (로그인 2 · 비로그인 1) · 기본 1 (로그인 0 · 비로그인 1) · 베르타 1 (로그인 0 · 비로그인 1) · 신비한 목소리 1 (로그인 1 · 비로그인 0)')
  expect(lines[0]).not.toContain('이름 미정')
})

test('펫·목소리: 최근 7일(받은 날 포함 0~6일 전) 경계, 미래 날짜는 오늘, 옛 앱 대체 규칙', () => {
  const pack = '부드러운 여성'
  const lines = characterSummary([
    { s: S({ pack, pet: false }, { pet: '2026-11-19', character_voice: '2026-11-19' }), guest: false }, // 6일 전 → 셈
    { s: S({ pack, pet: true }, { pet: '2026-11-18', character_voice: '2026-11-18' }), guest: false }, // 7일 전 → 안 셈(character.pet true여도 날짜 우선)
    { s: S({ pack, pet: false }, { pet: '2026-12-01' }), guest: true }, // 미래 → 오늘로 봄
    { s: S({ pack, pet: true }, { buff: '2026-11-25' }), guest: true }, // featureUsage에 pet 키 없음(옛 앱) → character.pet로 대신, 목소리는 안 셈
    { s: S({ pack: '', pet: true }), guest: true } // 기본 목소리는 펫으로 안 셈
  ])
  expect(lines[1]).toBe('🐾 펫 띄움 3명 · 🔔 캐릭터 목소리 알림 1명')
})

test('사용자 줄 호감도: 지금 고른 캐릭터 값(소수점 버림), 기본 목소리·이상한 값은 표시 안 함, 요약엔 분포 줄 없음', () => {
  const pack = '화난 여성'
  expect(charLabel(S({ pack, affinity: 0 }))).toBe('캐릭터: 레나 ♥0')
  expect(charLabel(S({ pack, affinity: 82.9 }))).toBe('캐릭터: 레나 ♥82')
  expect(charLabel(S({ pack, affinity: 100, pet: true }, { pet: '2026-11-25' }))).toBe('캐릭터: 레나(펫) ♥100')
  for (const bad of [undefined, null, '30', NaN]) expect(charLabel(S({ pack, affinity: bad }))).toBe('캐릭터: 레나')
  expect(charLabel(S({ pack, affinity: 150 }))).toBe('캐릭터: 레나 ♥150') // 100 넘어도 그대로(최대 150·300 캐릭터)
  expect(charLabel(S({ pack: '무뚝뚝한 남성', affinity: 300 }))).toBe('캐릭터: 비요른 ♥300')
  expect(charLabel(S({ pack: '', affinity: 90 }))).toBe('캐릭터: 기본')
  const lines = characterSummary([{ s: S({ pack, affinity: 50 }), guest: false }])
  expect(lines).toHaveLength(2)
  expect(lines.join('\n')).not.toContain('호감도')
})

test('자료가 하나도 없으면 한 줄만', () => {
  expect(characterSummary([{ s: S(null), guest: false }])).toEqual(['🎭 캐릭터: 자료 없음'])
})

test('사용자 줄 표기', () => {
  expect(charLabel(S({ pack: '차분한 남성', pet: true }, { pet: '2026-11-25' }))).toBe('캐릭터: 이안(펫)')
  expect(charLabel(S({ pack: '장난스러운 남성', pet: false }))).toBe('캐릭터: Starline')
  expect(charLabel(S({ pack: '', pet: true }))).toBe('캐릭터: 기본')
  expect(charLabel(S({ pack: '자연스러운 여성' }, { pet: '2026-11-01' }))).toBe('캐릭터: 베르타')
  expect(charLabel(S({ pack: '부드러운 남성' }))).toBe('캐릭터: 시엘')
  expect(charLabel(S({ pack: '무뚝뚝한 남성' }))).toBe('캐릭터: 비요른')
  expect(charLabel(S({ pack: '발랄한 여성', affinity: 12, outfit: 'hoodie' }))).toBe('캐릭터: 모나 ♥12 👗 후드티와 레깅스')
  expect(charLabel(S({ pack: '자연스러운 남성' }))).toBe('캐릭터: 자연스러운 남성') // 표에 없는 팩은 이름 그대로
  expect(charLabel(S(null))).toBeNull()
  expect(charLabel(S({ pack: 7 }))).toBeNull() // 형식 틀림 무시
})

test('!현황 애드온 화면: 맨 위 요약 3줄 + 사용자 줄에 캐릭터 칸(로그인·guest)', async () => {
  const axios = require('axios')
  const { DateTime } = require('luxon')
  const now = DateTime.now().toUTC()
  const iso = (d) => now.minus({ days: d }).toISO({ suppressMilliseconds: true })
  const today = now.setZone('Asia/Seoul').toISODate()
  const users = [
    {
      discord_id: '1',
      name: '로그인',
      tier: 'user',
      status: 'active',
      created: iso(3),
      last_seen: iso(0),
      settings: { rev: 3, updated: iso(0), device: 'PC', resolution: '1920x1080', size: 1024, app: '0.57.0', features: { pet: today }, character: { pack: '조용한 여성', pet: true, affinity: 10 } }
    },
    {
      discord_id: '2',
      name: '오래전',
      tier: 'user',
      status: 'active',
      created: iso(30),
      last_seen: iso(20),
      settings: { rev: 1, updated: iso(20), device: 'PC', resolution: '1920x1080', size: 1024, app: '0.50.0', features: {}, character: { pack: '화난 여성' } }
    }
  ]
  const guests = [{ install_id: 'abcdef0123456789abcdef0123456789', updated: iso(1), resolution: '2560x1440', size: 10, app: '0.57.0', features: {}, character: { pack: '' } }]
  const orig = axios.get
  axios.get = async () => ({ data: { users, guests } })
  try {
    const lines = (await addonStatus('')).embeds[0].data.description.split('\n')
    expect(lines.slice(0, 3)).toEqual([
      '👤 비로그인 1명(최근 7일)',
      '🎭 캐릭터: 기본 1 (로그인 0 · 비로그인 1) · 다래 1 (로그인 1 · 비로그인 0)', // 20일 전 접속한 사람은 요약에서 빠짐
      '🐾 펫 띄움 1명 · 🔔 캐릭터 목소리 알림 0명'
    ])
    const desc = lines.join('\n')
    expect(desc).toContain('v0.57.0 · PC · 1920x1080 · 켠 기능 1개 · 캐릭터: 다래(펫) ♥10')
    expect(desc).toContain('v0.57.0 · 2560x1440 · 켠 기능 0개 · 캐릭터: 기본')
  } finally {
    axios.get = orig
  }
})

test('최적화: 사람별 표기·요약 줄(옵션별 켠 사람 수·배치), 자료 없으면 줄 없음', async () => {
  const { optLabel, optimizationSummary } = require('../modules/ownerStatus')
  const O = (optimization) => ({ updated: UPDATED, features: {}, character: null, optimization })
  expect(optLabel(O({ cpu: true, priority: true, tcp: true, rss: false, auto: true, layout: 'focus' }))).toBe('CPU·우선순위·TCP·자동 적용 · 배치 focus')
  expect(optLabel(O({ cpu: false, rss: false }))).toBe('켠 옵션 없음')
  expect(optLabel(O(null))).toBeNull()
  expect(optLabel(O({}))).toBeNull()
  expect(optimizationSummary([{ s: O(null) }])).toEqual([]) // 앱이 아직 안 보냄 → 요약 줄 없음
  const lines = optimizationSummary([
    { s: O({ cpu: true, tcp: true, layout: 'focus' }) },
    { s: O({ cpu: true, graphics: true, layout: 'focus' }) },
    { s: O({ rss: true, layout: 'none' }) },
    { s: O(null) }
  ])
  expect(lines).toEqual(['⚙️ 최적화(3명): CPU 2 · 우선순위 0 · TCP 1 · RSS 1 · 그래픽 1 · 고급 0 · 자동 적용 0 | 배치 focus 2 · none 1'])

  const axios = require('axios')
  const user = {
    discord_id: '1',
    name: '로그인',
    tier: 'user',
    status: 'active',
    created: UPDATED,
    last_seen: new Date().toISOString(),
    settings: { rev: 1, updated: new Date().toISOString(), device: 'PC', resolution: '1920x1080', size: 1024, app: '0.74.0', features: {}, character: null, optimization: { cpu: true, layout: 'focus' } }
  }
  const orig = axios.get
  axios.get = async () => ({ data: { users: [user], guests: [] } })
  try {
    const desc = (await addonStatus('')).embeds[0].data.description
    expect(desc).toContain('⚙️ 최적화(1명): CPU 1')
    expect(desc).toContain('　⚙️ CPU · 배치 focus')
    expect((await addonStatus('로그인')).embeds[0].data.description).toContain('⚙️ 최적화: CPU · 배치 focus')
  } finally {
    axios.get = orig
  }
})

test('캐릭터와 알림 목소리 분리·옷: 사용자 줄과 요약', () => {
  const dare = '조용한 여성'
  expect(charLabel(S({ pack: dare, affinity: 82, alertVoice: false, outfit: 'frill_pajama' }))).toBe('캐릭터: 다래 ♥82 👗 프릴 잠옷 원피스 · 알림은 기본 목소리')
  expect(charLabel(S({ pack: dare, alertVoice: true, outfit: '' }))).toBe('캐릭터: 다래') // 보통 상태는 적지 않음
  expect(charLabel(S({ pack: dare, outfit: 'new_dress' }))).toBe('캐릭터: 다래 👗 new_dress') // 모르는 옷은 key 그대로
  const lines = characterSummary([
    { s: S({ pack: dare, alertVoice: false, outfit: 'frill_pajama' }), guest: false },
    { s: S({ pack: dare, alertVoice: true, outfit: 'frill_pajama' }), guest: true },
    { s: S({ pack: '부드러운 남성', alertVoice: true, outfit: '' }), guest: true },
    { s: S({ pack: dare }), guest: true }, // 새 값을 받기 전 자료 → 목소리·옷은 셈 안 함
    { s: S({ pack: '' }), guest: true }
  ])
  expect(lines.slice(2)).toEqual(['🔈 알림 목소리 설정: 캐릭터 2명 · 기본 목소리 1명', '👗 옷: 다래 프릴 잠옷 원피스 2 · 시엘 기본 옷 1'])
})

test('미니게임: 게임마다 사람 수·판·끝까지·시간·부탁 비율, 많이 한 순, 값 없는 사용자·시작 0판은 뺌', () => {
  const { minigameSummary } = require('../modules/ownerStatus')
  const G = (minigames) => ({ s: S({ pack: '', minigames }) })
  expect(minigameSummary([
    G({ num: { start: 3, done: 1, seconds: 3600, asked: 1 }, pairs: { start: 10, done: 9, seconds: 2880, asked: 5 } }),
    G({ num: { start: 1, done: 1, seconds: 1259, asked: 0 }, pop: { start: 0, done: 0, seconds: 0, asked: 0 } }),
    G({ fen: { start: 1 } }), // 깨져서 빠진 값은 0으로
    G({ sea: { start: 1, done: 1, seconds: 7200, asked: 1 } }),
    G(undefined),
    { s: S(null) }
  ])).toEqual([
    '🎮 미니게임(지금까지 합):',
    '· 짝 맞추기 1명 · 10판 · 끝까지 90% · 48분 · 부탁 50%',
    '· 숫자 채우기 2명 · 4판 · 끝까지 50% · 1시간 20분 · 부탁 25%',
    '· 울타리 잇기 1명 · 1판 · 끝까지 0% · 1분 미만 · 부탁 0%',
    '· 동행 자리 찾기 1명 · 1판 · 끝까지 100% · 2시간 · 부탁 100%'
  ])
  expect(minigameSummary([G({ num: { start: 0 } }), G(undefined)])).toEqual([]) // 아무도 안 했으면 칸 없음
})
