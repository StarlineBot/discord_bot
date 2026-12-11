const axios = require('axios')
const { EmbedBuilder } = require('discord.js')
const veteran = ['알비', '키아', '라비', '마스', '피오드', '바리', '코일', '룬다', '페카']
const start = new Date('2025-10-10')
const startIndex = veteran.indexOf('마스')

/* eslint-disable */
Date.prototype.addDays = function (days) {
  const date = new Date(this.valueOf())
  date.setDate(date.getDate() + days)
  return date
}
/* eslint-disable */

const MISSION_URL = 'https://mabi.world/missions.php?server=korea&locale=korea&from='
// mabi.world는 plain HTTP로 JSON을 반환하므로 headless 브라우저 없이 조회한다.
// (헤드리스 크로미움 의존 제거 → GCP 배치 환경의 실행 실패/좀비 프로세스 원인 제거)
const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.0.0 Safari/537.36',
  Accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7'
}

module.exports = (today, now) => {
  const getVeteran = function () {
    const diffDays = Math.floor((now - start.getTime()) / 86400000)
    const len = veteran.length
    // 음수(기준일 이전)에도 안전하도록 정규화
    const index = (((startIndex + diffDays) % len) + len) % len
    return { today: veteran[index], tomorrow: veteran[(index + 1) % len] }
  }

  const fetchMission = async (iso) => {
    const url = MISSION_URL + iso
    console.log(url)
    const res = await axios.get(url, { headers: REQUEST_HEADERS, timeout: 10000 })
    return res.data
  }

  // today/tomorrow 미션을 병렬 조회
  const getMissions = async () => {
    const [today, tomorrow] = await Promise.all([
      fetchMission(now.toISOString()),
      fetchMission(now.addDays(1).toISOString())
    ])
    return { today, tomorrow }
  }

  // 미션 조회 실패를 예외 대신 값으로 돌려준다 → 베테랑(직접 계산)은 미션과 상관없이 항상 게시할 수 있게
  // 성공: { today, tomorrow, error: null } / 실패: { today: null, tomorrow: null, error }
  const getMissionsSafe = async () => {
    try {
      const { today, tomorrow } = await getMissions()
      return { today: firstDay(today), tomorrow: firstDay(tomorrow), error: null }
    } catch (error) {
      return { today: null, tomorrow: null, error }
    }
  }

  return {
    getVeteran, getMissions, getMissionsSafe
  }
}

// mabi.world 응답에서 그날 미션(missions[0]) — 형식이 다르면 null(→ '가져올 수 없음' 표시)
function firstDay (obj) {
  const m = obj && Array.isArray(obj.missions) ? obj.missions[0] : null
  return m && m.Taillteann && m.Tara ? m : null
}

const MISSION_UNAVAILABLE = '미션 정보를 일시적으로 가져올 수 없어요 (mabi.world 접근 제한)'

function missionFields (mission) {
  if (!mission) return [{ name: '미션', value: `- ${MISSION_UNAVAILABLE}` }]
  return [
    { name: '탈틴', value: `- ${mission.Taillteann.Normal}\n* (PC방) ${mission.Taillteann.VIP}` },
    { name: '타라', value: `- ${mission.Tara.Normal}\n* (PC방) ${mission.Tara.VIP}` }
  ]
}

// 오늘·내일 임베드 2장(자동 게시·/오미 공용). 미션이 없어도 베테랑 던전은 항상 들어간다.
// veteran: getVeteran() 결과, missions: getMissionsSafe() 결과, author: 임베드 작성자(선택)
function buildMissionEmbeds (veteran, missions, author = null) {
  const make = (title, color, vet, mission) => {
    const e = new EmbedBuilder().setTitle(title).setColor(color)
      .addFields({ name: '베테랑 던전', value: `- ${vet}` }, ...missionFields(mission))
      .setTimestamp()
    if (author) e.setAuthor(author)
    return e
  }
  return [
    make('오늘의 미션&베테랑', '#86E57F', veteran.today, missions.today),
    make('내일의 미션&베테랑', '#FFBB00', veteran.tomorrow, missions.tomorrow)
  ]
}

module.exports.buildMissionEmbeds = buildMissionEmbeds
module.exports.MISSION_UNAVAILABLE = MISSION_UNAVAILABLE
