const { EmbedBuilder } = require('discord.js')
const { DateTime } = require('luxon')
const { dailyReportChannelId } = require('../config/bot')
const commandUsage = require('./commandUsage')
const {
  fetchAddonUsers, recentGuests, featureView, onFeatures, fitLines, GUEST_DAYS, OPT_LABELS,
  hasChar, hasOpt, charName, petOn, voiceOn, alertVoiceOff, outfitOf, buildCommandView
} = require('./ownerStatus')

// 제작자용 하루 요약 — 매일 09:00(KST) config/bot.js dailyReportChannelId 채널에 올린다('!현황 요약'이면 바로 DM으로).
//  1) 애드온: 무엇을 몇 명이 쓰는지(기능·캐릭터·옷·목소리·최적화·버전) — 사람별은 '!현황 애드온'으로 본다
//  2) 명령어: 어제 하루 + 어제까지 7일
// 애드온의 '하루' = 어제 0시(KST)부터 지금까지. 앱은 기능마다 '마지막으로 쓴 날'만 보내므로, 어제 쓰고 오늘 새벽에도
// 쓴 사람은 날짜가 오늘로 바뀌어 있다 → 어제 하루로 자르면 그 사람이 빠진다.

const YESTERDAY_LIMIT = 1200 // 한 메시지 임베드 글자 합 6000 제한(7일 임베드가 최대 4100자 안팎)
const SECTION_LIMIT = 600 // 전체 요약 구역 하나의 글자 수(구역 6개 합이 설명 4096자 안에 들게)

// 앱 featureUsage 키 → 이름(애드온 명세 3.4.2). 여기 있는 기능은 아무도 안 써도 0명으로 보여 준다. 모르는 키는 그대로 표시.
const FEATURE_NAMES = {
  buff: '버프',
  debuff: '디버프',
  boss: '보스 패턴',
  halo: '1분 헤일로',
  tuarim: '투아림',
  dorcha: '도르카',
  stat_bars: '생명 바',
  skillbar: '단축바 조각',
  custom: '커스텀',
  cooldown: '쿨타임',
  boss_bar: '보스 체력 바',
  fps: '게임 위 정보',
  opt: '최적화 적용',
  cursor: '커서 효과',
  blackbox: '블랙박스',
  alarm: '알람',
  keywords: '파티 키워드',
  pet: '펫',
  character_voice: '캐릭터 목소리'
}
const featureName = (key) => FEATURE_NAMES[key] || key

// 값별 개수, 많은 순 [[이름, n], …]. base의 이름은 0이어도 넣는다
function tally (values, base = []) {
  const counts = new Map(base.map(v => [v, 0]))
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

const BAR = 10
// '▰▰▰▱▱▱▱▱▱▱ 버프 3명 (30%)' + 덧붙일 말
function barLine ([name, n], total, note = '') {
  const filled = n ? Math.max(1, Math.round(n / total * BAR)) : 0
  return `${'▰'.repeat(filled)}${'▱'.repeat(BAR - filled)} ${name} ${n}명 (${Math.round(n / total * 100)}%)${note}`
}

function section (title, lines) {
  if (!lines.length) return []
  const { shown, rest } = fitLines(lines, SECTION_LIMIT)
  return [`**${title}**\n${shown.join('\n')}${rest ? `\n… 외 ${rest}개` : ''}`]
}

// 0명인 항목은 막대 대신 한 줄로 모은다
function barSection (title, rows, total, noteOf = () => '') {
  const used = rows.filter(([, n]) => n > 0).map(r => barLine(r, total, noteOf(r[0])))
  const zero = rows.filter(([, n]) => n === 0).map(([name]) => `${name}${noteOf(name)}`)
  const { shown, rest } = fitLines(used, SECTION_LIMIT - 200)
  return section(title, [...shown, ...(rest ? [`… 외 ${rest}개`] : []), ...(zero.length ? [`💤 0명: ${zero.join(', ')}`] : [])])
}

function buildAddonDigest (users, guests, now = DateTime.now()) {
  const seenWithin = (iso, days) => !!iso && DateTime.fromISO(iso) >= now.minus({ days })
  const dayStart = now.setZone('Asia/Seoul').startOf('day').minus({ days: 1 })
  const week = [
    ...users.map(u => ({ seen: u.last_seen, s: u.settings, guest: false })),
    ...recentGuests(guests).map(g => ({ seen: g.updated, s: g, guest: true }))
  ].filter(p => seenWithin(p.seen, GUEST_DAYS))
  const people = week.filter(p => DateTime.fromISO(p.seen) >= dayStart)
  const data = people.filter(p => p.s).map(p => p.s)
  const count = (list) => `**${list.length}명** (로그인 ${list.filter(p => !p.guest).length} · 비로그인 ${list.filter(p => p.guest).length})`
  const joined = users.filter(u => u.created && DateTime.fromISO(u.created) >= dayStart)

  const chars = data.filter(hasChar)
  const picked = chars.filter(s => s.character.pack !== '')
  const voiceKnown = picked.filter(s => typeof s.character.alertVoice === 'boolean')
  const voiceOff = voiceKnown.filter(alertVoiceOff).length
  const opts = data.filter(hasOpt)
  const outfits = tally(picked.filter(s => outfitOf(s) !== null).map(s => `${charName(s.character.pack)} ${outfitOf(s)}`))
  const layouts = tally(opts.map(s => s.optimization.layout).filter(l => typeof l === 'string' && l))

  // 기능: 어제부터 쓴 사람 수(날짜가 있는 값만) + 최근 7일에 쓴 사람 수
  const usedInDay = data.flatMap(s => featureView(s).on.filter(f => f.date && f.date >= dayStart.toISODate()).map(f => featureName(f.key)))
  const inWeek = new Map(tally(week.filter(p => p.s).flatMap(p => onFeatures(p.s)).map(featureName)))
  const weekNote = (name) => inWeek.get(name) ? ` · 7일 ${inWeek.get(name)}명` : ''

  const access = [`어제부터 ${count(people)}`, `최근 ${GUEST_DAYS}일 ${count(week)}`]
  if (joined.length) access.push(`✨ 새 로그인: ${joined.map(u => u.name).join(', ')}`.slice(0, 300))
  if (data.length) access.push(`📦 버전: ${tally(data.map(s => s.app ? `v${s.app}` : '?')).map(([v, n]) => `${v} ${n}명`).join(' · ')}`.slice(0, 200))

  const sections = [
    ...section('👥 접속', access),
    ...(data.length ? barSection('🟢 어제부터 쓴 기능', tally(usedInDay, Object.values(FEATURE_NAMES)), data.length, weekNote) : []),
    ...barSection('🎭 고른 캐릭터', tally(chars.map(s => s.character.pack === '' ? '안 고름' : charName(s.character.pack))), chars.length),
    ...section('👗 입은 옷', outfits.map(([name, n]) => `· ${name} ${n}명`)),
    ...(picked.length
      ? section('🔔 캐릭터 상세', [
        `최근 ${GUEST_DAYS}일 펫 띄움 ${picked.filter(petOn).length}명 · 캐릭터 목소리 울림 ${picked.filter(voiceOn).length}명`,
        ...(voiceKnown.length ? [`알림 목소리 설정: 캐릭터 ${voiceKnown.length - voiceOff}명 · 기본 목소리 ${voiceOff}명`] : [])
      ])
      : []),
    ...(opts.length
      ? barSection(`⚙️ 켜 둔 최적화 (자료 있는 ${opts.length}명)`, tally(opts.flatMap(s => OPT_LABELS.filter(([k]) => s.optimization[k] === true).map(([, name]) => name)), OPT_LABELS.map(([, name]) => name)), opts.length)
      : []),
    ...(layouts.length ? [`배치: ${layouts.map(([l, n]) => `${l} ${n}명`).join(' · ')}`.slice(0, 200)] : [])
  ]
  const date = now.setZone('Asia/Seoul').setLocale('ko').toFormat('MM월 dd일 (ccc)')
  const overall = new EmbedBuilder().setTitle(`📱 애드온 하루 요약 · ${date}`).setColor(0x00B894)
    .setDescription(sections.join('\n\n').slice(0, 4096))
    .setFooter({ text: `전체 로그인 ${users.length}명 · 인원·비율은 어제 0시(KST)부터 접속한 사람 기준 · 사람별: !현황 애드온` })

  return { embeds: [overall] }
}

function buildCommandDigest (client, usage = commandUsage) {
  const y = usage.summary(1, 1)
  const total = y.rows.reduce((a, r) => a + r.total, 0)
  const lines = y.rows.map(r => `· **${r.key}** ${r.total}회${y.userCounting && r.users ? ` · ${r.users}명` : ''}${r.err ? ` · ⚠️ 에러 ${r.err}` : ''}`)
  const { shown, rest } = fitLines(lines, YESTERDAY_LIMIT)
  const day = new EmbedBuilder().setTitle(`📊 어제 명령어 사용 · ${y.to.slice(5)} · 총 ${total}회`).setColor(0xF39C12)
    .setDescription((shown.join('\n') || '어제는 기록된 사용이 없어요') + (rest ? `\n… 외 ${rest}개` : ''))
  return { embeds: [day, ...buildCommandView(usage.summary(7, 1), client).embeds] }
}

// 보낼 메시지 목록. 한쪽이 실패해도 다른 쪽은 만든다
async function buildReport (client) {
  const parts = [
    ['애드온', async () => {
      const { users, guests } = await fetchAddonUsers()
      return [buildAddonDigest(users, guests)]
    }],
    ['명령어', async () => [buildCommandDigest(client)]]
  ]
  const messages = []
  for (const [name, build] of parts) {
    try {
      messages.push(...await build())
    } catch (e) {
      console.error(`[하루 요약] ${name} 만들기 실패:`, e.message)
      messages.push({ content: `⚠️ ${name} 현황을 가져오지 못했어요 (${e.code || e.message})` })
    }
  }
  return messages
}

async function sendDailyReport (client, channelId = dailyReportChannelId) {
  if (!channelId) return
  try {
    const channel = await client.channels.fetch(channelId)
    for (const payload of await buildReport(client)) {
      await channel.send({ ...payload, allowedMentions: { parse: [] } })
    }
  } catch (e) {
    console.error('[하루 요약] 전송 실패(채널 권한 확인):', e.message)
  }
}

module.exports = { sendDailyReport, buildReport, buildAddonDigest, buildCommandDigest }
