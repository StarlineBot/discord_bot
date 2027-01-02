"""보스 처치 기록 POST /boss-kills · GET /internal/boss-kills."""
import json
import logging
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.boss_kills import parse_kill
from app.main import _HideGuestAccess, create_app
from conftest import FakeDiscord, auth, login

IID = "0123456789abcdef0123456789abcdef"


def kill(n=1, **over):
    return {"id": f"{n:032x}", "boss": "lenen_miir", "party": 3, "seconds": 540.5, "hp": 1_976_400_000, "app": "0.79.0", **over}


def post(client, body, headers=None):
    return client.post("/boss-kills", content=body if isinstance(body, (bytes, str)) else json.dumps(body),
                       headers={"X-Install-Id": IID} if headers is None else headers)


def rows(client):
    with client.app.state.db.connect() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM boss_kills ORDER BY rowid")]


def test_guest_and_login_sender(client):
    assert post(client, kill(1, members=["파티원"], ip="1.2.3.4")).status_code == 204
    token, _ = login(client)
    assert post(client, kill(2, party=None), {**auth(token), "X-Install-Id": IID}).status_code == 204  # 로그인이면 설치 번호는 안 남김
    a, b = rows(client)
    assert set(a) == {"id", "received", "user_id", "install_id", "boss", "party", "seconds", "hp", "app"}  # 파티원·IP 칸 없음
    assert "파티원" not in json.dumps(a, ensure_ascii=False)
    assert (a["user_id"], a["install_id"], a["party"], a["seconds"], a["hp"], a["app"]) == (None, IID, 3, 540.5, 1_976_400_000, "0.79.0")
    assert (b["user_id"], b["install_id"], b["party"]) == ("111", None, None)


def test_sender_errors(client):
    assert post(client, kill(), {}).status_code == 400
    assert post(client, kill(), {"X-Install-Id": "BAD"}).status_code == 400
    assert post(client, kill(), {**auth("wrong"), "X-Install-Id": IID}).status_code == 401  # 비로그인으로 넘기지 않음
    assert rows(client) == []


def test_same_id_saved_once(client):
    assert post(client, kill(1)).status_code == 204
    assert post(client, kill(1, seconds=100)).status_code == 204
    assert [r["seconds"] for r in rows(client)] == [540.5]


@pytest.mark.parametrize("bad", [
    {"id": "x"}, {"id": "A" * 32}, {"id": None}, {"boss": ""}, {"boss": "Miir"}, {"boss": "a" * 41}, {"boss": "a\n"}, {"boss": 1},
    {"party": 0}, {"party": 9}, {"party": 2.0}, {"party": True}, {"party": "3"},
    {"seconds": 9.9}, {"seconds": 7201}, {"seconds": "60"}, {"seconds": True}, {"seconds": float("nan")}, {"seconds": None},
    {"hp": 0}, {"hp": 10**12 + 1}, {"hp": 1.5}, {"hp": True}, {"hp": None}])
def test_bad_values(client, bad):
    assert post(client, kill(**bad)).status_code == 422
    assert rows(client) == []


def test_bad_body(client):
    for body in (b"", b"not json", b"[]", b"\xff"):
        assert post(client, body).status_code == 422, body
    assert post(client, kill(extra="x" * 5000)).status_code == 413


def test_bad_app_version_is_blank():
    assert parse_kill(json.dumps(kill(app="<b>")).encode()).app is None


def test_rate_limits(client):
    for n in range(10):
        assert post(client, kill(n)).status_code == 204
    assert post(client, kill(10)).status_code == 429
    assert post(client, kill(11), {"X-Install-Id": "b" * 32}).status_code == 204  # 다른 설치는 따로
    client.app.state.kill_total_limiter.limit = 11
    assert post(client, kill(12), {"X-Install-Id": "c" * 32}).status_code == 429


def test_row_cap_drops_oldest(client):
    db = client.app.state.db
    for n in range(5):
        db.save_boss_kill(parse_kill(json.dumps(kill(n)).encode()), user_id=None, install_id=IID, max_rows=3)
    assert [r["id"] for r in rows(client)] == [f"{n:032x}" for n in (2, 3, 4)]


def test_internal_list(client):
    token, _ = login(client)
    post(client, kill(1), auth(token))
    post(client, kill(2, boss="pellom"))
    assert client.get("/internal/boss-kills").status_code == 403
    kills = TestClient(client.app, client=("127.0.0.1", 50000)).get("/internal/boss-kills").json()["kills"]
    assert [(k["boss"], k["name"], k["install_id"]) for k in kills] == [("pellom", None, IID), ("lenen_miir", "유저", None)]


def test_table_added_to_existing_db(settings):
    create_app(settings, FakeDiscord())
    with sqlite3.connect(settings.db_path) as conn:
        conn.execute("DROP TABLE boss_kills")
    assert post(TestClient(create_app(settings, FakeDiscord())), kill()).status_code == 204


def test_access_log_hides_path():
    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                            ("1.2.3.4:5", "POST", "/boss-kills", "1.1", 204), None)
    assert _HideGuestAccess().filter(rec) is False
