const { EmbedBuilder } = require('discord.js')
const { DateTime } = require('luxon')
const { dailyReportChannelId } = require('../config/bot')
const commandUsage = require('./commandUsage')
const {
  fetchAddonUsers, recentGuests, guestLabel, onFeatures, fitLines, kst, GUEST_DAYS,
  characterSummary, optimizationSummary, charLabel, buildCommandView
} = require('./ownerStatus')

// 제작자용 하루 요약 — 매일 09:00(KST) config/bot.js dailyReportChannelId 채널에 두 메시지로 올린다.
//  1) 애드온: 합계(캐릭터·옷·목소리·최적화·기능·버전) + 최근 7일 접속자 한 줄씩
//  2) 명령어: 어제 하루 + 어제까지 7일
// 바로 보는 용도는 '!현황 애드온'·'!현황 명령어'(modules/ownerStatus.js).

const YESTERDAY_LIMIT = 1200 // 한 메시지 임베드 글자 합 6000 제한(7일 임베드가 최대 4100자 안팎)

// 값별 개수를 많은 순으로 '이름 n · 이름 n'
function countText (values) {
  const counts = new Map()
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v, n]) => `${v} ${n}`).join(' · ')
}

function buildAddonDigest (users, guests, now = DateTime.now()) {
  const seenWithin = (iso, days) => !!iso && DateTime.fromISO(iso) >= now.minus({ days })
  const people = [
    ...users.map(u => ({ name: u.name, seen: u.last_seen, s: u.settings, guest: false })),
    ...recentGuests(guests).map(g => ({ name: guestLabel(g), seen: g.updated, s: g, guest: true }))
  ].filter(p => seenWithin(p.seen, GUEST_DAYS))
    .sort((a, b) => DateTime.fromISO(b.seen) - DateTime.fromISO(a.seen))
  const entries = people.filter(p => p.s)
  const count = (list) => `${list.length}명(로그인 ${list.filter(p => !p.guest).length} · 비로그인 ${list.filter(p => p.guest).length})`
  const joined = users.filter(u => seenWithin(u.created, 1))

  const top = [
    `👥 최근 24시간 ${count(people.filter(p => seenWithin(p.seen, 1)))} · 최근 ${GUEST_DAYS}일 ${count(people)}`
  ]
  if (joined.length) top.push(`✨ 새 로그인: ${joined.map(u => u.name).join(', ')}`)
  top.push(...characterSummary(entries), ...optimizationSummary(entries))
  if (entries.length) {
    top.push(`🟢 기능: ${countText(entries.flatMap(p => onFeatures(p.s))) || '없음'}`)
    top.push(`📦 버전: ${countText(entries.map(p => p.s.app ? `v${p.s.app}` : '?'))}`)
  }

  const rows = people.map(p => {
    const parts = [`**${p.name}** ${kst(p.seen)}`]
    if (p.s) parts.push(`기능 ${onFeatures(p.s).length}개`, charLabel(p.s))
    else parts.push('동기화 없음')
    return parts.filter(Boolean).join(' · ')
  })
  const { shown, rest } = fitLines(['', `**접속한 사람 (최근 ${GUEST_DAYS}일)**`, ...rows], 4000 - Math.min(top.join('\n').length, 3000))
  const description = [top.join('\n').slice(0, 3000), ...(rows.length ? shown : [])].join('\n')
  return {
    embeds: [new EmbedBuilder().setTitle(`📱 애드온 하루 요약 · ${now.setZone('Asia/Seoul').setLocale('ko').toFormat('MM월 dd일 (ccc)')}`).setColor(0x00B894)
      .setDescription(description)
      .setFooter({ text: `전체 로그인 ${users.length}명${rest ? ` · 외 ${rest}명` : ''} · 시각 KST · 자세히: !현황 애드온 <이름>` })]
  }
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

// 한쪽이 실패해도 다른 쪽은 올린다
async function sendDailyReport (client, channelId = dailyReportChannelId) {
  if (!channelId) return
  const channel = await client.channels.fetch(channelId).catch(e => {
    console.error('[하루 요약] 채널을 찾을 수 없음:', e.message)
    return null
  })
  if (!channel) return
  const parts = [
    ['애드온', async () => {
      const { users, guests } = await fetchAddonUsers()
      return buildAddonDigest(users, guests)
    }],
    ['명령어', async () => buildCommandDigest(client)]
  ]
  for (const [name, build] of parts) {
    try {
      const payload = await build().catch(e => {
        console.error(`[하루 요약] ${name} 만들기 실패:`, e.message)
        return { content: `⚠️ ${name} 현황을 가져오지 못했어요 (${e.code || e.message})` }
      })
      await channel.send({ ...payload, allowedMentions: { parse: [] } })
    } catch (e) {
      console.error(`[하루 요약] ${name} 전송 실패:`, e.message)
    }
  }
}

module.exports = { sendDailyReport, buildAddonDigest, buildCommandDigest }
