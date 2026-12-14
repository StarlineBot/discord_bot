const auctionFav = require('../../modules/auctionFavorites')

// 사용자가 서버를 나가면 그 서버에 걸어 둔 그 사람의 경매장알림을 지운다(본인에게 DM은 보내지 않음 — 사용자 결정 12-14).
// 알림은 서버+사용자 단위라, 나간 서버의 알림은 다른 서버에서 /경매장알림 목록·삭제로 볼 수도 지울 수도 없기 때문.
module.exports = async (member) => {
  try {
    const guildId = member.guild && member.guild.id
    const userId = member.user ? member.user.id : member.id
    if (!guildId || !userId) return
    const n = auctionFav.removeWhere(f => f.guildId === guildId && f.userId === userId)
    if (n) console.log(`[경매장알림] 서버 퇴장 정리: ${userId} @ ${guildId} — ${n}개 삭제`)
  } catch (e) {
    console.error('[경매장알림] 퇴장 정리 실패:', e.message)
  }
}
