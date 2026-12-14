const auctionFav = require('../../modules/auctionFavorites')

// 봇이 서버에서 제거·추방되면 그 서버의 경매장알림을 모두 지운다(알림은 이미 안 가지만 파일에 남지 않게).
module.exports = async (guild) => {
  try {
    if (!guild || !guild.id) return
    const n = auctionFav.removeWhere(f => f.guildId === guild.id)
    if (n) console.log(`[경매장알림] 서버 제거 정리: ${guild.id} — ${n}개 삭제`)
  } catch (e) {
    console.error('[경매장알림] 서버 제거 정리 실패:', e.message)
  }
}
