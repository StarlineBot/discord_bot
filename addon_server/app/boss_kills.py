"""보스 처치 기록(POST /boss-kills) 본문 검사 — 앱 docs/boss-dps-spec.md. 파티는 인원수까지만, 모르는 칸은 버린다."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

from .bundle import clean_app

MAX_BODY_BYTES = 4 * 1024
MAX_ROWS = 200_000          # 넘으면 오래된 것부터 삭제
RATE_PER_SENDER = 10        # 사용자(또는 설치)당 1분
RATE_TOTAL = 300            # 전체 1분
LIST_LIMIT = 20_000         # 봇이 한 번에 읽는 최근 기록 수

ID_RE = re.compile(r"[0-9a-f]{32}")
BOSS_RE = re.compile(r"[a-z0-9_]{1,40}")


class KillError(ValueError):
    pass


@dataclass(frozen=True)
class BossKill:
    id: str
    boss: str
    party: int | None   # None = 앱이 파티 목록을 못 읽음
    seconds: float
    hp: int             # 계산에 쓴 보스 체력 — DPS(hp ÷ seconds) 대신 둘을 저장(체력 값을 고쳐도 다시 계산할 수 있게)
    app: str | None


def parse_kill(body: bytes) -> BossKill:
    try:
        raw = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError) as e:
        raise KillError("본문이 올바른 JSON이 아니에요") from e
    if not isinstance(raw, dict):
        raise KillError("본문 형식이 올바르지 않아요")
    kill_id, boss, party, seconds, hp = (raw.get(k) for k in ("id", "boss", "party", "seconds", "hp"))
    if not isinstance(kill_id, str) or not ID_RE.fullmatch(kill_id):
        raise KillError("id 형식이 올바르지 않아요")
    if not isinstance(boss, str) or not BOSS_RE.fullmatch(boss):
        raise KillError("boss 형식이 올바르지 않아요")
    if party is not None and not (type(party) is int and 1 <= party <= 8):
        raise KillError("party는 1~8 또는 null이에요")
    if type(seconds) not in (int, float) or not 10 <= seconds <= 7200:  # NaN도 여기서 걸림
        raise KillError("seconds는 10~7200이에요")
    if type(hp) is not int or not 1 <= hp <= 10**12:
        raise KillError("hp는 1~10^12 정수예요")
    return BossKill(kill_id, boss, party, float(seconds), hp, clean_app(raw.get("app")))
