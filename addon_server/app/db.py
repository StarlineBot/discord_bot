"""SQLite(WAL) 저장소. 시각은 UTC ISO8601('2026-11-11T01:02:03Z').

봇(/애드온 사용자, 다음 단계)이 같은 파일을 읽기 전용으로 열 수 있게 스키마를 단순하게 유지한다.
요청마다 연결을 새로 연다(작은 서버라 비용이 거의 없고 스레드 문제를 피한다).
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .boss_kills import BossKill
from .bundle import CHARACTER_KEYS

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created    TEXT NOT NULL,
  last_seen  TEXT,
  logged_out TEXT,
  tier       TEXT NOT NULL DEFAULT 'user',    -- user | creator
  status     TEXT NOT NULL DEFAULT 'active'   -- active | blocked(2단계)
);
CREATE TABLE IF NOT EXISTS settings (
  discord_id TEXT PRIMARY KEY REFERENCES users(discord_id),
  rev        INTEGER NOT NULL,
  updated    TEXT NOT NULL,
  device     TEXT,
  resolution TEXT,
  size       INTEGER NOT NULL,
  features   TEXT NOT NULL DEFAULT '{}',     -- 기능 사용 값: 새 앱 {"blackbox": "2026-11-18"}(마지막 사용일) / 옛 앱 {"blackbox": true}
  app        TEXT                            -- 올린 앱 버전(sync.json "app"), 모르면 NULL
);
-- 비로그인 설정 올리기(명세 3.4.3, 사용 현황 보기용). 묶음(ZIP)은 검사만 하고 저장하지 않는다(받아 가는 주소가 없음).
-- IP·PC 이름도 저장하지 않는다. install_id = 앱 설치마다 무작위 hex.
CREATE TABLE IF NOT EXISTS guests (
  install_id TEXT PRIMARY KEY,
  updated    TEXT NOT NULL,
  resolution TEXT,
  size       INTEGER NOT NULL,
  features   TEXT NOT NULL DEFAULT '{}',
  app        TEXT
);
CREATE INDEX IF NOT EXISTS guests_updated ON guests(updated);
-- 보스 처치 기록(사용자 결정 01-02, 봇 '!현황 dps'). 올린 애드온 사용자만 남기고(user_id·install_id 중 하나만)
-- 함께한 파티원은 인원수까지만. IP 없음.
CREATE TABLE IF NOT EXISTS boss_kills (
  id         TEXT PRIMARY KEY,               -- 앱이 처치마다 만든 무작위 hex(다시 보내도 한 번만 저장)
  received   TEXT NOT NULL,
  user_id    TEXT,                           -- 로그인
  install_id TEXT,                           -- 비로그인
  boss       TEXT NOT NULL,
  party      INTEGER,                        -- 인원수, 모르면 NULL
  seconds    REAL NOT NULL,
  hp         INTEGER NOT NULL,
  app        TEXT
);
"""

# 기존 DB에 나중에 추가된 컬럼: (테이블, 컬럼, 정의). 시작할 때 없으면 ALTER TABLE ADD COLUMN.
MIGRATIONS = [
    ("settings", "app", "TEXT"),
    ("settings", "character", "TEXT"),  # 캐릭터 사용 현황 JSON(명세 3.4.4), 모르면 NULL
    ("guests", "character", "TEXT"),
    ("settings", "optimization", "TEXT"),  # 최적화 옵션 사용 현황 JSON(사용자 결정 12-16), 모르면 NULL
    ("guests", "optimization", "TEXT"),
]


def _char_json(character: dict | None) -> str | None:
    return None if character is None else json.dumps(character, ensure_ascii=False, sort_keys=True)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)
            self._migrate(conn)

    @staticmethod
    def _migrate(conn) -> None:
        for table, column, decl in MIGRATIONS:
            cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
            if column not in cols:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")

    @contextmanager
    def connect(self):
        """성공 시 커밋, 예외 시 롤백, 항상 닫는다."""
        conn = sqlite3.connect(self.path, timeout=5)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA synchronous=NORMAL")
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    # ── users ──
    def upsert_login(self, discord_id: str, name: str, tier: str) -> dict:
        """로그인 성공: 없으면 만들고, 이름·등급·마지막 접속 갱신, 로그아웃 표시 해제."""
        ts = now_iso()
        with self.connect() as conn:
            conn.execute(
                """INSERT INTO users(discord_id, name, created, last_seen, logged_out, tier)
                   VALUES(?, ?, ?, ?, NULL, ?)
                   ON CONFLICT(discord_id) DO UPDATE SET
                     name=excluded.name, last_seen=excluded.last_seen, logged_out=NULL, tier=excluded.tier""",
                (discord_id, name, ts, ts, tier),
            )
            return dict(conn.execute("SELECT * FROM users WHERE discord_id=?", (discord_id,)).fetchone())

    def get_user(self, discord_id: str) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE discord_id=?", (discord_id,)).fetchone()
            return dict(row) if row else None

    def touch(self, discord_id: str, tier: str) -> None:
        with self.connect() as conn:
            conn.execute("UPDATE users SET last_seen=?, tier=? WHERE discord_id=?", (now_iso(), tier, discord_id))

    def mark_logged_out(self, discord_id: str) -> None:
        with self.connect() as conn:
            conn.execute("UPDATE users SET logged_out=? WHERE discord_id=?", (now_iso(), discord_id))

    # ── settings ──
    def get_settings(self, discord_id: str) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM settings WHERE discord_id=?", (discord_id,)).fetchone()
            if not row:
                return None
            out = dict(row)
            out["features"] = json.loads(out["features"] or "{}")
            out["character"] = json.loads(out["character"]) if out.get("character") else None
            out["optimization"] = json.loads(out["optimization"]) if out.get("optimization") else None
            return out

    def save_settings(self, discord_id: str, expected_rev: int, *, device: str | None,
                      resolution: str | None, size: int, features: dict, app: str | None = None,
                      character: dict | None = None, optimization: dict | None = None) -> int | None:
        """expected_rev가 현재 rev와 같을 때만 저장하고 새 rev를 돌려준다. 다르면 None(충돌)."""
        ts = now_iso()
        feats = json.dumps(features, ensure_ascii=False, sort_keys=True)
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")  # rev 확인~저장을 한 트랜잭션으로(동시 업로드 경합 방지)
            row = conn.execute("SELECT rev FROM settings WHERE discord_id=?", (discord_id,)).fetchone()
            current = row["rev"] if row else 0
            if current != expected_rev:
                return None
            new_rev = current + 1
            conn.execute(
                """INSERT INTO settings(discord_id, rev, updated, device, resolution, size, features, app, character, optimization)
                   VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(discord_id) DO UPDATE SET rev=excluded.rev, updated=excluded.updated,
                     device=excluded.device, resolution=excluded.resolution, size=excluded.size,
                     features=excluded.features, app=excluded.app, character=excluded.character,
                     optimization=excluded.optimization""",
                (discord_id, new_rev, ts, device, resolution, size, feats, app, _char_json(character), _char_json(optimization)),
            )
            return new_rev

    # ── guests(비로그인) ──
    def save_guest(self, install_id: str, *, resolution: str | None, size: int, features: dict,
                   app: str | None, max_rows: int, character: dict | None = None,
                   optimization: dict | None = None) -> None:
        """덮어쓰기(rev·충돌 없음). 행이 max_rows를 넘으면 오래된 것부터 지운다."""
        feats = json.dumps(features, ensure_ascii=False, sort_keys=True)
        with self.connect() as conn:
            conn.execute(
                """INSERT INTO guests(install_id, updated, resolution, size, features, app, character, optimization)
                   VALUES(?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(install_id) DO UPDATE SET updated=excluded.updated, resolution=excluded.resolution,
                     size=excluded.size, features=excluded.features, app=excluded.app, character=excluded.character,
                     optimization=excluded.optimization""",
                (install_id, now_iso(), resolution, size, feats, app, _char_json(character), _char_json(optimization)),
            )
            conn.execute("""DELETE FROM guests WHERE install_id IN (
                              SELECT install_id FROM guests ORDER BY updated DESC LIMIT -1 OFFSET ?)""", (max_rows,))

    def get_guest(self, install_id: str) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM guests WHERE install_id=?", (install_id,)).fetchone()
            if not row:
                return None
            out = dict(row)
            out["features"] = json.loads(out["features"] or "{}")
            out["character"] = json.loads(out["character"]) if out.get("character") else None
            out["optimization"] = json.loads(out["optimization"]) if out.get("optimization") else None
            return out

    def save_boss_kill(self, kill: BossKill, *, user_id: str | None, install_id: str | None, max_rows: int) -> None:
        """같은 id면 아무것도 안 함. 행이 max_rows를 넘으면 먼저 받은 것부터 지운다(rowid = 받은 순서)."""
        with self.connect() as conn:
            conn.execute(
                """INSERT OR IGNORE INTO boss_kills(id, received, user_id, install_id, boss, party, seconds, hp, app)
                   VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (kill.id, now_iso(), user_id, install_id, kill.boss, kill.party, kill.seconds, kill.hp, kill.app))
            conn.execute("DELETE FROM boss_kills WHERE rowid <= (SELECT MAX(rowid) FROM boss_kills) - ?", (max_rows,))

    def list_boss_kills(self, limit: int) -> list[dict]:
        """최근 받은 것부터. 로그인 사용자는 이름도."""
        with self.connect() as conn:
            return [dict(r) for r in conn.execute(
                """SELECT k.received, k.user_id, k.install_id, u.name, k.boss, k.party, k.seconds, k.hp, k.app
                   FROM boss_kills k LEFT JOIN users u ON u.discord_id = k.user_id
                   ORDER BY k.rowid DESC LIMIT ?""", (limit,))]

    def settings_missing_character(self) -> list[str]:
        """캐릭터 현황 칸이 비었거나, 캐릭터를 골랐는데 알림 목소리·옷이 없거나(그 값을 뽑기 전에 올림),
        이름으로 저장되는 캐릭터인데 호감도가 없는(CHARACTER_KEYS에 넣기 전에 올림) 로그인 사용자
        — 보관된 묶음으로 채우기용."""
        with self.connect() as conn:
            rows = conn.execute("SELECT discord_id, character FROM settings").fetchall()
        out = []
        for discord_id, raw in rows:
            ch = json.loads(raw) if raw else None
            if ch is None or (ch.get("pack") and "alertVoice" not in ch) \
                    or (ch.get("pack") in CHARACTER_KEYS and "affinity" not in ch):
                out.append(discord_id)
        return out

    def set_settings_character(self, discord_id: str, character: dict) -> None:
        """서버 시작 때(요청을 받기 전) 채우기 전용 — 다시 뽑은 값으로 덮어쓴다."""
        with self.connect() as conn:
            conn.execute("UPDATE settings SET character=? WHERE discord_id=?",
                         (_char_json(character), discord_id))

    def backup_to(self, dest: Path) -> None:
        """온라인 백업(sqlite3 backup API = .backup 명령과 동일)."""
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dst = sqlite3.connect(dest)
        try:
            with self.connect() as src:
                src.backup(dst)
        finally:
            dst.close()
