/* global test, expect, beforeEach, afterEach */
// 경매장알림 정리: 서버를 나간 사용자·봇이 나간 서버의 알림 삭제(DM 없음), 배치 저장이 지운 알림을 되살리지 않는지
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const cwd = process.cwd()
let dir
let store, onLeave, onGuildDelete

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fav-'))
  process.chdir(dir) // 모듈이 ./static/json/auctionFavorites.json 을 쓰므로 임시 폴더에서
  store = require(path.join(cwd, 'modules/auctionFavorites'))
  onLeave = require(path.join(cwd, 'events/guildMemberRemove/auctionFavoritesCleanup'))
  onGuildDelete = require(path.join(cwd, 'events/guildDelete/auctionFavoritesCleanup'))
  const fav = (id, guildId, userId) => ({ id, guildId, userId, label: id, category: '유물' })
  store.write({
    favorites: [fav('a', 'G1', 'U1'), fav('b', 'G1', 'U1'), fav('c', 'G2', 'U1'), fav('d', 'G1', 'U2')],
    seen: { a: { s: '2099-01-01' }, c: { s: '2099-01-01' }, d: { s: '2099-01-01' } }
  })
})
afterEach(() => {
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
})

const ids = () => store.read().favorites.map(f => f.id).sort()

test('사용자가 서버를 나가면 그 서버의 그 사람 알림만 삭제(seen도), DM 없음', async () => {
  let dmSent = false
  const member = { guild: { id: 'G1' }, user: { id: 'U1', send: async () => { dmSent = true } }, id: 'U1' }
  await onLeave(member)
  expect(ids()).toEqual(['c', 'd']) // 다른 서버(G2)의 U1 알림, 같은 서버의 다른 사람(U2) 알림은 남음
  expect(Object.keys(store.read().seen).sort()).toEqual(['c', 'd'])
  expect(dmSent).toBe(false)
})

test('봇이 서버에서 나가면 그 서버 알림 전부 삭제', async () => {
  await onGuildDelete({ id: 'G1', name: '서버' })
  expect(ids()).toEqual(['c'])
})

test('해당 없으면 파일을 건드리지 않음', async () => {
  await onLeave({ guild: { id: 'G9' }, user: { id: 'U1' } })
  expect(ids()).toEqual(['a', 'b', 'c', 'd'])
})

test('배치 저장(saveSeen)은 조회 중에 지워진 알림을 되살리지 않고 seen만 합친다', async () => {
  const data = store.read() // 배치 시작 시 읽음
  store.pickNewMatches(data, 'a', [{ item_display_name: 'x', auction_price_per_unit: 1, date_auction_expire: '2099-02-02' }])
  store.pickNewMatches(data, 'd', [{ item_display_name: 'y', auction_price_per_unit: 2, date_auction_expire: '2099-02-02' }])
  await onLeave({ guild: { id: 'G1' }, user: { id: 'U1' } }) // 조회하는 사이 U1이 G1을 나감 → a·b 삭제
  store.saveSeen(data) // 배치 끝 저장
  expect(ids()).toEqual(['c', 'd'])
  const seen = store.read().seen
  expect(seen.a).toBeUndefined()
  expect(Object.keys(seen.d)).toContain('y|2|2099-02-02')
})

test('봇 시작 정리: 디스코드가 없는 멤버(10007)라고 답한 사람 알림만 삭제, 오류·다른 서버는 건드리지 않음', async () => {
  const prune = require(path.join(cwd, 'events/ready/auctionFavoritesPrune'))
  const fail = (code) => Object.assign(new Error('x'), { code })
  const guild = (id, members) => ({
    id,
    members: { fetch: async (uid) => { if (members[uid] === true) return { id: uid }; throw members[uid] } }
  })
  // G1: U1은 나감(10007), U2는 일시 오류(네트워크) → U2 알림은 유지. G2는 봇이 없는 서버 → 건드리지 않음
  const client = { guilds: { cache: new Map([['G1', guild('G1', { U1: fail(10007), U2: fail(500) })]]) } }
  await prune(client)
  expect(ids()).toEqual(['c', 'd'])
})
