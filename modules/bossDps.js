const axios = require('axios')
const { EmbedBuilder } = require('discord.js')
const { addonServerUrl } = require('../config/bot')
const { fitLines, kst, guestLabel } = require('./ownerStatus')

// 제작자 전용 '!현황 dps' — 애드온 사용자가 올린 보스 처치 기록(애드온 서버 boss_kills).
// DPS = 보스 체력 ÷ 걸린 시간 = 파티 전체의 DPS(개인 DPS가 아님). 파티원은 인원수만 안다.

// 한 메시지의 임베드 글자 합은 6000자까지 → 집계와 사람별이 나눠 쓴다
const GROUP_LIMIT = 2400
const PEOPLE_LIMIT = 3000
const SAME_KILL_MS = 2 * 60 * 1000
const SAME_KILL_SECONDS = 2
const MIN_FOR_RANGE = 4 // 이보다 적으면 가운데 절반 범위가 뜻이 없어 적지 않음

// 앱 보스 key → 이름. 모르는 key는 그대로
const BOSS_NAMES = {
  gomok_petak: '고목의 페타크',
  brontanas: '브론타나스',
  lenen_miir: '레넨의 미이르',
  lenen_miir_hoehan: '레넨의 미이르 : 회한',
  pellom: '펠롬',
  eotgallin_poinche: '엇갈린 운명의 포인셰(일반 체력 기준)'
}
const bossName = (key) => BOSS_NAMES[key] || key
const partyName = (n) => n == null ? '인원 모름' : `${n}인`
const dpsOf = (k) => k.hp / k.seconds
const man = (v) => v < 10000 ? '1만 미만' : `${Math.round(v / 10000).toLocaleString('en-US')}만`
const perSec = (v) => `${man(v)}/초`
function clock (seconds) {
  const s = Math.round(seconds)
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}

// 정렬한 값에서 p(0~1) 위치의 값(사이 값은 비례)
function quantile (values, p) {
  const v = [...values].sort((a, b) => a - b)
  const i = (v.length - 1) * p
  const lo = Math.floor(i)
  return v[lo] + (v[Math.ceil(i)] - v[lo]) * (i - lo)
}
const median = (values) => quantile(values, 0.5)
const personKey = (k) => k.user_id ? `u:${k.user_id}` : `g:${k.install_id}`

function groupBy (list, keyOf) {
  const map = new Map()
  for (const item of list) {
    const key = keyOf(item)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  return [...map.values()]
}
const byBossParty = (kills) => groupBy(kills, k => `${k.boss}|${k.party ?? ''}`)

// 같은 파티의 여러 명이 올린 같은 처치를 하나로: 같은 보스·인원, 받은 시각 2분 안, 걸린 시간 2초 안, 서로 다른 사람.
// (같은 사람의 기록은 합치지 않는다 — 앱이 밀린 기록을 한꺼번에 보내면 받은 시각이 모두 비슷하다)
function mergeSameKills (kills) {
  const sorted = kills.map(k => ({ k, at: Date.parse(k.received) })).sort((a, b) => a.at - b.at)
  const merged = []
  const recent = new Map() // 보스|인원 → 아직 2분이 안 지난 처치들
  for (const { k, at } of sorted) {
    const key = `${k.boss}|${k.party ?? ''}`
    const open = (recent.get(key) || []).filter(c => at - c.at <= SAME_KILL_MS)
    const same = open.find(c => Math.abs(c.k.seconds - k.seconds) <= SAME_KILL_SECONDS && !c.people.has(personKey(k)))
    if (same) {
      same.people.add(personKey(k))
    } else {
      open.push({ k, at, people: new Set([personKey(k)]) })
      merged.push(k)
    }
    recent.set(key, open)
  }
  return merged
}

function groupLines (kills) {
  return groupBy(mergeSameKills(kills), k => k.boss).sort((a, b) => b.length - a.length).map(boss => {
    const rows = byBossParty(boss).sort((a, b) => (a[0].party ?? 99) - (b[0].party ?? 99)).map(g => {
      const dps = g.map(dpsOf)
      const range = g.length >= MIN_FOR_RANGE ? ` (절반이 ${man(quantile(dps, 0.25))}~${man(quantile(dps, 0.75))})` : ''
      return `· ${partyName(g[0].party)} ${g.length}건 · **${perSec(median(dps))}**${range} · ${clock(median(g.map(k => k.seconds)))}`
    })
    return `**${bossName(boss[0].boss)}**\n${rows.join('\n')}`
  })
}

// 사람마다 보스·인원별 한 줄, 최근에 올린 사람부터
function peopleLines (kills) {
  const last = (list) => list.reduce((a, k) => k.received > a ? k.received : a, '')
  const recentFirst = (a, b) => last(b).localeCompare(last(a))
  return groupBy(kills, personKey).sort(recentFirst).map(mine => {
    const name = mine[0].user_id ? (mine[0].name || mine[0].user_id) : guestLabel(mine[0])
    const rows = byBossParty(mine).sort(recentFirst)
      .map(g => `· ${bossName(g[0].boss)} ${partyName(g[0].party)} · **${perSec(median(g.map(dpsOf)))}** · ${g.length}건`)
    const shown = rows.slice(0, 10)
    return `**${name}** · 최근 ${kst(last(mine))}\n${shown.join('\n')}${rows.length > shown.length ? `\n… 외 ${rows.length - shown.length}개` : ''}`
  })
}

function buildBossDps (kills) {
  if (!kills.length) return { content: '아직 올라온 보스 처치 기록이 없어요' }
  const groups = fitLines(groupLines(kills), GROUP_LIMIT)
  const people = fitLines(peopleLines(kills), PEOPLE_LIMIT)
  const more = (rest, unit) => rest ? ` · 외 ${rest}${unit}` : ''
  return {
    embeds: [
      new EmbedBuilder().setTitle('⚔️ 보스·인원별 파티 DPS').setColor(0xE17055).setDescription(groups.shown.join('\n\n').slice(0, 4096))
        .setFooter({ text: `가운데 값(중앙값) · 같은 파티가 올린 같은 처치는 하나로 셈${more(groups.rest, '보스')}` }),
      new EmbedBuilder().setTitle('🙋 애드온 사용자별 파티 DPS').setColor(0xE17055).setDescription(people.shown.join('\n\n').slice(0, 4096))
        .setFooter({ text: `기록 ${kills.length}건 · DPS는 그 파티 전체의 값 · 시각 KST${more(people.rest, '명')}` })
    ]
  }
}

async function bossDpsStatus () {
  try {
    const r = await axios.get(`${addonServerUrl}/internal/boss-kills`, { timeout: 10000 })
    return buildBossDps(r.data.kills || [])
  } catch (e) {
    if (e.response?.status === 404) return { content: '애드온 서버가 아직 예전 버전이에요. VM에서 `sudo systemctl restart addon-server`로 다시 시작해 주세요.' }
    return { content: `보스 처치 기록을 가져오지 못했어요 (${e.code || e.message}). VM에서 \`systemctl status addon-server\`를 확인해 주세요.` }
  }
}

module.exports = { bossDpsStatus, buildBossDps, mergeSameKills, quantile }
