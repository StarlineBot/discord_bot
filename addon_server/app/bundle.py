"""설정 묶음(ZIP) 검사 + 기능 사용 값 추출.

앱의 config.export_bundle 형식: ZIP 안에 config.json(설정) + userdata/…(직접 집은 아이콘 등).
서버는 묶음을 풀지 않고 그대로 보관한다. 여기서는 형식·크기·경로만 확인하고 config.json과 sync.json만 읽는다.
sync.json = 앱 cloud_sync.build_blob이 넣는 동기화 정보 {"resolution", "device", "app"(앱 버전), "created"}.
"""
from __future__ import annotations

import io
import json
import math
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date
from pathlib import PurePosixPath

CONFIG_NAME = "config.json"
META_NAME = "sync.json"
MAX_META_BYTES = 16 * 1024          # sync.json은 몇십 바이트 — 크면 무시
MAX_APP_LEN = 32
APP_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.+_\-]*$")  # 예: 0.52.2, 0.53.0-beta.1
MAX_MEMBERS = 4096                  # 앱 BundleLimits.max_files 와 같음
MAX_UNCOMPRESSED = 64 * 1024 * 1024  # 앱 BundleLimits.max_source_bytes 와 같음(압축 폭탄 방지)
MAX_CONFIG_BYTES = 1024 * 1024      # 앱 BundleLimits.max_config_bytes 와 같음
# 서버에 남기면 안 되는 비밀값(앱 config._SECRET_KEYS) — 들어 있으면 거절
SECRET_KEYS = frozenset({"nexonApiKey", "inquiryWebhookUrl", "configWebhookUrl"})
MAX_FEATURES = 200


class BundleError(Exception):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def _bad_name(name: str) -> bool:
    if not name or name.startswith(("/", "\\")) or "\\" in name or ":" in name:
        return True
    return ".." in PurePosixPath(name).parts


USAGE_KEY = "featureUsage"
MAX_USAGE = 64
USAGE_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LEGACY_HIDDEN = frozenset({"autofindV2"})  # 옛 앱(0.52.0 이하)이 남긴 옛 키 — 표시에서 뺀다


def _usage_date(value) -> str | None:
    """'YYYY-MM-DD'이고 실제 있는 날짜면 그대로, 아니면 None."""
    if not isinstance(value, str) or not USAGE_DATE_RE.match(value):
        return None
    try:
        date.fromisoformat(value)
    except ValueError:
        return None
    return value


def extract_features(cfg: dict) -> dict[str, bool | str]:
    """기능 사용 값.

    - 새 앱: 최상위 featureUsage {"<키>": "YYYY-MM-DD"}(기능별 마지막 실제 동작 날짜, 앱 현지 날짜)가 있으면
      그것만 쓴다 → {"<키>": "YYYY-MM-DD"} (최대 64개, 키 64자, 형식이 틀린 값은 버림).
      명세: StarlineBot/mabinogi_addon docs/account-management-spec.md 3.4.2절.
    - 옛 앱(featureUsage 없음): 각 기능 섹션의 enabled(예: {"blackbox": {"enabled": true}}) + 최상위 '...Enabled' 불값.
      옛 키 autofindV2는 뺀다.
    """
    usage = cfg.get(USAGE_KEY)
    if isinstance(usage, dict):
        out_usage: dict[str, bool | str] = {}
        for key, value in usage.items():
            if not isinstance(key, str) or not key or len(key) > 64:
                continue
            day = _usage_date(value)
            if day is None:
                continue
            out_usage[key] = day
            if len(out_usage) >= MAX_USAGE:
                break
        return out_usage

    out: dict[str, bool | str] = {}
    for key, value in cfg.items():
        if not isinstance(key, str) or len(key) > 64 or key in LEGACY_HIDDEN:
            continue
        if isinstance(value, dict) and isinstance(value.get("enabled"), bool):
            out[key] = value["enabled"]
        elif isinstance(value, bool) and key.endswith("Enabled"):
            out[key] = value
        if len(out) >= MAX_FEATURES:
            break
    return out


@dataclass
class BundleInfo:
    features: dict = field(default_factory=dict)  # extract_features 결과
    app: str | None = None                        # sync.json의 앱 버전(없거나 형식이 틀리면 None)
    character: dict = field(default_factory=dict)  # extract_character 결과(캐릭터 사용 현황, 명세 3.4.4)
    optimization: dict = field(default_factory=dict)  # extract_optimization 결과(최적화 옵션 사용 현황)


OPT_BOOL_KEYS = ("cpu", "priority", "tcp", "rss", "auto", "advanced", "graphics")
LAYOUT_RE = re.compile(r"^[A-Za-z0-9_]{1,32}$")


def extract_optimization(cfg: dict) -> dict:
    """최적화 옵션 사용 현황(사용자 결정 12-16) — 앱이 config.json 최상위에 넣는 optimizationUsage 요약에서
    불 값(cpu·priority·tcp·rss·auto·advanced·graphics)과 CPU 배치(layout)만 고른다. 형식이 틀린 값은 버림.
    네트워크 어댑터 이름·코어 수는 앱이 보내지 않기로 했고, 와도 저장하지 않는다(PC 특정 가능)."""
    raw = cfg.get("optimizationUsage")
    if not isinstance(raw, dict):
        return {}
    out = {k: raw[k] for k in OPT_BOOL_KEYS if isinstance(raw.get(k), bool)}
    layout = raw.get("layout")
    if isinstance(layout, str) and LAYOUT_RE.match(layout):
        out["layout"] = layout
    return out


MAX_PACK_LEN = 64


# 앱의 호감도·옷 저장 키는 보통 팩 이름과 같지만, 아래 캐릭터는 이름으로 저장한다(앱 character/roster.py의 key ≠ pack).
CHARACTER_KEYS = {"부드러운 남성": "시엘", "자연스러운 여성": "베르타", "무뚝뚝한 남성": "비요른",
                  "발랄한 여성": "모나"}
MAX_OUTFIT_LEN = 64
# 미니게임 플레이 기록(앱 0.78.3부터, 앱 docs/minigame-spec.md 15-4절) — 게임 key·값 이름
MINIGAME_KEYS = ("num", "fen", "sea", "catch", "pairs", "pop")
MINIGAME_FIELDS = ("start", "done", "seconds", "asked")
MAX_COUNT = 10**9


def _minigames(raw) -> dict:
    """{게임 key: {start 시작한 판, done 끝까지 한 판, seconds 한 시간(초), asked 부탁으로 시작한 판}} — 모르는 key·깨진 값은 뺀다."""
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key in MINIGAME_KEYS:
        item = raw.get(key)
        if not isinstance(item, dict):
            continue
        values = {f: item[f] for f in MINIGAME_FIELDS if type(item.get(f)) is int and 0 <= item[f] <= MAX_COUNT}
        if values:
            out[key] = values
    return out


def extract_character(cfg: dict) -> dict:
    """캐릭터 사용 현황(명세 3.4.4) — 고른 캐릭터(voice.pack)·펫 띄우기(character.pet)·그 캐릭터 호감도·옷, 알림 목소리.

    {"pack": str(빈 값 = 캐릭터 안 고름), "pet": bool|없음, "affinity": 숫자|없음,
     "alertVoice": bool(알림을 캐릭터 목소리로 — 앱 0.76.0부터 끌 수 있음, 값이 없으면 켬), "outfit": 옷 key("" = 기본 옷),
     "minigames": 미니게임 플레이 기록(_minigames, 있을 때만 — 캐릭터를 안 골라도 들어감)}.
    alertVoice·outfit은 캐릭터를 골랐을 때만. 형식이 틀린 값은 뺀다.
    호감도는 범위를 따지지 않고 앱이 준 숫자 그대로(캐릭터마다 최대가 다름 — 150·300 등, 앱이 관리. 사용자 결정 12-16).
    voice 섹션이 아예 없으면(캐릭터 기능 전 앱) 빈 dict.
    """
    out: dict = {}
    voice = cfg.get("voice")
    if isinstance(voice, dict):
        pack = voice.get("pack", "")
        if isinstance(pack, str) and len(pack) <= MAX_PACK_LEN and pack.isprintable():
            out["pack"] = pack.strip()
    ch = cfg.get("character")
    if isinstance(ch, dict):
        if isinstance(ch.get("pet"), bool):
            out["pet"] = ch["pet"]
        aff = ch.get("affinity")
        pack = out.get("pack")
        key = CHARACTER_KEYS.get(pack, pack)
        if pack and isinstance(aff, dict) and isinstance(aff.get(key), dict):
            v = aff[key].get("value")
            if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
                out["affinity"] = v
        games = _minigames(ch.get("minigamePlays"))
        if games:
            out["minigames"] = games
        if pack:
            out["alertVoice"] = ch.get("alertCharacterVoice") is not False
            worn = ch.get("outfit")
            outfit = worn.get(key, "") if isinstance(worn, dict) else ""
            if isinstance(outfit, str) and len(outfit) <= MAX_OUTFIT_LEN and outfit.isprintable():
                out["outfit"] = outfit
    return out


def clean_app(app) -> str | None:
    """앱 버전 글자. 형식이 틀리면 None."""
    if not isinstance(app, str):
        return None
    app = app.strip()
    return app if app and len(app) <= MAX_APP_LEN and APP_RE.match(app) else None


def _read_app_version(zf: zipfile.ZipFile) -> str | None:
    """sync.json의 "app" 값. 파일이 없거나·크거나·JSON이 아니거나·형식이 틀리면 None(업로드는 거절하지 않음)."""
    try:
        info = zf.getinfo(META_NAME)
        if info.file_size > MAX_META_BYTES:
            return None
        with zf.open(info) as f:
            raw = f.read(MAX_META_BYTES + 1)
        if len(raw) > MAX_META_BYTES:
            return None
        meta = json.loads(raw.decode("utf-8"))
    except (KeyError, zipfile.BadZipFile, RuntimeError, OSError, EOFError, UnicodeDecodeError, ValueError):
        return None
    return clean_app(meta.get("app")) if isinstance(meta, dict) else None


def inspect_bundle(data: bytes) -> BundleInfo:
    """올바른 설정 묶음이면 기능 사용 값·앱 버전을, 아니면 BundleError."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise BundleError("ZIP 형식이 아니에요") from e
    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_MEMBERS:
            raise BundleError("묶음 안 파일이 너무 많아요")
        total = 0
        for info in infos:
            if _bad_name(info.filename):
                raise BundleError("묶음 안에 허용되지 않는 경로가 있어요")
            total += info.file_size
        if total > MAX_UNCOMPRESSED:
            raise BundleError("묶음을 풀었을 때 크기가 너무 커요", status=413)
        try:
            cinfo = zf.getinfo(CONFIG_NAME)
        except KeyError as e:
            raise BundleError("묶음에 config.json이 없어요") from e
        if cinfo.file_size > MAX_CONFIG_BYTES:
            raise BundleError("config.json이 너무 커요", status=413)
        try:
            with zf.open(cinfo) as f:
                raw = f.read(MAX_CONFIG_BYTES + 1)  # 헤더의 크기 값이 거짓이어도 상한까지만 읽는다
        except (zipfile.BadZipFile, RuntimeError, OSError, EOFError) as e:
            raise BundleError("config.json을 읽을 수 없어요") from e
        if len(raw) > MAX_CONFIG_BYTES:
            raise BundleError("config.json이 너무 커요", status=413)
        app = _read_app_version(zf)
    try:
        cfg = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise BundleError("config.json이 올바른 JSON이 아니에요") from e
    if not isinstance(cfg, dict):
        raise BundleError("config.json 형식이 올바르지 않아요")
    if SECRET_KEYS & cfg.keys():
        raise BundleError("설정에 비밀값(API 키·웹훅)이 들어 있어요 — 앱에서 빼고 올려야 해요")
    return BundleInfo(features=extract_features(cfg), app=app, character=extract_character(cfg),
                      optimization=extract_optimization(cfg))
