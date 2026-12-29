"""캐릭터 사용 현황(명세 3.4.4) — 업로드 때 voice.pack·character.pet·그 캐릭터 호감도만 뽑아 저장."""
import io
import json
import zipfile

from fastapi.testclient import TestClient

from app.bundle import extract_character
from app.main import create_app
from conftest import FakeDiscord, auth, login

PACK = "조용한 여성"


def cfg(pack=PACK, pet=True, value=30, **extra):
    c = {"voice": {"pack": pack}, "character": {"pet": pet, "affinity": {pack: {"value": value}, "다른 팩": {"value": 99}}}}
    c.update(extra)
    return c


def bundle(c):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("config.json", json.dumps(c, ensure_ascii=False))
    return buf.getvalue()


def test_extract_character():
    assert extract_character(cfg()) == {"pack": PACK, "pet": True, "affinity": 30, "alertVoice": True, "outfit": ""}  # 고른 캐릭터 호감도만
    assert extract_character(cfg(pack="")) == {"pack": "", "pet": True}  # 기본 목소리 → 호감도 없음
    assert extract_character({}) == {}  # 캐릭터 기능 전 앱
    assert extract_character({"voice": {}, "character": {}}) == {"pack": ""}


def test_extract_character_ignores_bad_values():
    assert extract_character({"voice": {"pack": 3}, "character": {"pet": "yes"}}) == {}
    assert extract_character({"voice": "x", "character": []}) == {}
    assert extract_character(cfg(pack="x" * 65)) == {"pet": True}
    for bad in ("30", True, None, [1]):
        assert "affinity" not in extract_character(cfg(value=bad)), bad
    for v in (100, 150, 300, 1000, -1):  # 범위는 따지지 않고 앱이 준 숫자 그대로(캐릭터마다 최대 다름)
        assert extract_character(cfg(value=v))["affinity"] == v
    assert extract_character(cfg(value=24.5))["affinity"] == 24.5


def test_saved_for_login_and_guest(client):
    token, _ = login(client)
    r = client.put("/settings", content=bundle(cfg()), headers={**auth(token), "If-Match": "0"})
    assert r.status_code == 200, r.text
    assert client.app.state.db.get_settings("111")["character"] == {"pack": PACK, "pet": True, "affinity": 30, "alertVoice": True, "outfit": ""}
    iid = "a" * 32
    r = client.put("/guest/settings", content=bundle(cfg(pack="", pet=False)), headers={"X-Install-Id": iid})
    assert r.status_code == 204
    assert client.app.state.db.get_guest(iid)["character"] == {"pack": "", "pet": False}
    local = TestClient(client.app, client=("127.0.0.1", 50000)).get("/internal/users").json()
    assert local["users"][0]["settings"]["character"]["pack"] == PACK
    assert local["guests"][0]["character"] == {"pack": "", "pet": False}


def test_backfill_from_stored_bundle(settings):
    app = create_app(settings, FakeDiscord())
    db = app.state.db
    db.upsert_login("1", "a", "user")
    db.save_settings("1", 0, device=None, resolution=None, size=1, features={})  # 칸 생기기 전처럼 character NULL
    (settings.settings_dir / "1.zip").write_bytes(bundle(cfg(value=80)))
    db.upsert_login("2", "b", "user")
    db.save_settings("2", 0, device=None, resolution=None, size=1, features={})  # 묶음 파일 없음 → 그대로 둠
    assert db.get_settings("1")["character"] is None
    create_app(settings, FakeDiscord())  # 서버 다시 시작 → 채움
    assert db.get_settings("1")["character"] == {"pack": PACK, "pet": True, "affinity": 80, "alertVoice": True, "outfit": ""}
    assert db.get_settings("2")["character"] is None


def test_alert_voice_and_outfit():
    c = cfg()
    c["character"].update(alertCharacterVoice=False, outfit={PACK: "frill_pajama", "화난 여성": "lab"})
    got = extract_character(c)
    assert got["pack"] == PACK and got["alertVoice"] is False and got["outfit"] == "frill_pajama"  # 고른 캐릭터 옷만
    for bad in (3, None, "x" * 65, "a\nb"):
        c["character"]["outfit"] = {PACK: bad}
        assert "outfit" not in extract_character(c), bad
    c["character"]["outfit"] = "x"
    assert extract_character(c)["outfit"] == ""  # 표가 아니면 앱처럼 기본 옷


def test_name_keyed_characters():
    """시엘·베르타·비요른·모나는 호감도·옷이 팩 이름이 아니라 캐릭터 이름으로 저장됨(앱 roster.py)."""
    for pack, key in (("부드러운 남성", "시엘"), ("자연스러운 여성", "베르타"), ("무뚝뚝한 남성", "비요른"),
                      ("발랄한 여성", "모나")):
        got = extract_character({"voice": {"pack": pack}, "character": {
            "affinity": {key: {"value": 210}, pack: {"value": 5}}, "outfit": {key: "shirt", pack: "old"}}})
        assert got["affinity"] == 210 and got["outfit"] == "shirt"


def test_backfill_old_character_rows(settings):
    """알림 목소리·옷을 뽑기 전에 저장된 행도 서버 시작 때 보관 묶음에서 다시 채운다."""
    app = create_app(settings, FakeDiscord())
    db = app.state.db
    db.upsert_login("1", "a", "user")
    db.save_settings("1", 0, device=None, resolution=None, size=1, features={}, character={"pack": "부드러운 남성"})
    c = {"voice": {"pack": "부드러운 남성"}, "character": {"affinity": {"시엘": {"value": 60}}, "outfit": {"시엘": "hood_coat"}}}
    (settings.settings_dir / "1.zip").write_bytes(bundle(c))
    db.upsert_login("2", "b", "user")
    db.save_settings("2", 0, device=None, resolution=None, size=1, features={}, character={"pack": ""})
    assert db.settings_missing_character() == ["1"]  # 캐릭터를 안 고른 행은 채울 것 없음
    create_app(settings, FakeDiscord())
    assert db.get_settings("1")["character"] == {"pack": "부드러운 남성", "affinity": 60, "alertVoice": True, "outfit": "hood_coat"}
    assert db.settings_missing_character() == []


def test_backfill_character_added_later(settings):
    """CHARACTER_KEYS에 넣기 전에 올린 캐릭터(모나)는 호감도·옷이 빠진 채 저장돼 있음 → 서버 시작 때 다시 채운다."""
    db = create_app(settings, FakeDiscord()).state.db
    db.upsert_login("1", "a", "user")
    db.save_settings("1", 0, device=None, resolution=None, size=1, features={},
                     character={"pack": "발랄한 여성", "alertVoice": True, "outfit": ""})
    (settings.settings_dir / "1.zip").write_bytes(bundle(
        {"voice": {"pack": "발랄한 여성"}, "character": {"affinity": {"모나": {"value": 12}}, "outfit": {"모나": "hoodie"}}}))
    create_app(settings, FakeDiscord())
    assert db.get_settings("1")["character"] == {"pack": "발랄한 여성", "affinity": 12, "alertVoice": True, "outfit": "hoodie"}


def test_minigame_plays(client):
    good = {"start": 12, "done": 9, "seconds": 2880, "asked": 3}
    c = cfg(pack="")  # 캐릭터를 안 골라도 저장
    c["character"]["minigamePlays"] = {
        "num": good, "unknown": good, "fen": "x", "pop": {"start": -1, "done": 1.5, "seconds": True, "asked": "3"},
        "sea": {"start": 2, "done": -1, "seconds": 10**12}, "catch": {"start": 0, "done": 0, "seconds": 0, "asked": 0}}
    want = {"num": good, "sea": {"start": 2}, "catch": {"start": 0, "done": 0, "seconds": 0, "asked": 0}}
    assert extract_character(c) == {"pack": "", "pet": True, "minigames": want}  # 깨진 값만 빠지고 다른 값은 그대로
    for bad in (None, [], "x", {}):  # 예전 앱(값 없음)·깨진 값
        c["character"]["minigamePlays"] = bad
        assert extract_character(c) == {"pack": "", "pet": True}, bad

    c["character"]["minigamePlays"] = {"num": good}
    token, _ = login(client)
    assert client.put("/settings", content=bundle(c), headers={**auth(token), "If-Match": "0"}).status_code == 200
    assert client.put("/guest/settings", content=bundle(c), headers={"X-Install-Id": "a" * 32}).status_code == 204
    local = TestClient(client.app, client=("127.0.0.1", 50000)).get("/internal/users").json()
    assert local["users"][0]["settings"]["character"]["minigames"] == {"num": good}
    assert local["guests"][0]["character"]["minigames"] == {"num": good}
