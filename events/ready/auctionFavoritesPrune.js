const auctionFav = require('../../modules/auctionFavorites')

// 봇이 켜질 때 한 번: 알림 주인이 이미 그 서버를 나갔으면 그 알림을 지운다(DM 없음 — 사용자 결정 12-14).
// 퇴장 이벤트 정리(events/guildMemberRemove)가 생기기 전에 나간 사람, 봇이 꺼져 있던 동안 나간 사람용.
// 디스코드가 '없는 멤버'(Unknown Member, 10007)라고 확실히 답한 경우만 지운다 — 네트워크 오류 등은 건너뜀.
const UNKNOWN_MEMBER = 10007

async function isMemberGone (guild, userId) {
  try {
    await guild.members.fetch(userId)
    return false
  } catch (e) {
    return e && e.code === UNKNOWN_MEMBER
  }
}

module.exports = async (client) => {
  try {
    const { favorites } = auctionFav.read()
    const pairs = new Map() // 'guildId|userId' → [guildId, userId] (같은 사람 여러 알림은 한 번만 확인)
    for (const f of favorites) {
      if (client.guilds.cache.has(f.guildId)) pairs.set(`${f.guildId}|${f.userId}`, [f.guildId, f.userId])
    }
    const gone = new Set()
    for (const [key, [guildId, userId]] of pairs) {
      if (await isMemberGone(client.guilds.cache.get(guildId), userId)) gone.add(key)
    }
    if (!gone.size) return
    const n = auctionFav.removeWhere(f => gone.has(`${f.guildId}|${f.userId}`))
    console.log(`[경매장알림] 시작 정리: 서버를 나간 ${gone.size}명의 알림 ${n}개 삭제`)
  } catch (e) {
    console.error('[경매장알림] 시작 정리 실패:', e.message)
  }
}

module.exports.UNKNOWN_MEMBER = UNKNOWN_MEMBER
