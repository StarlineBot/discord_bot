"""최적화 옵션 사용 현황(사용자 결정 12-16) — 앱이 config.json 최상위 optimizationUsage로 보내는 요약만 저장."""
import io
import json
import zipfile

from fastapi.testclient import TestClient

from app.bundle import extract_optimization
from conftest import auth, login

OPT = {"cpu": True, "priority": True, "tcp": True, "rss": False, "auto": True, "advanced": False, "graphics": False,
       "layout": "focus"}


def bundle(c):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("config.json", json.dumps(c, ensure_ascii=False))
    return buf.getvalue()


def test_extract_optimization():
    assert extract_optimization({"optimizationUsage": OPT}) == OPT
    assert extract_optimization({}) == {}  # 앱이 아직 안 보냄
    assert extract_optimization({"optimizationUsage": {}}) == {}


def test_drops_bad_values_and_private_keys():
    raw = {"cpu": "yes", "tcp": 1, "rss": True, "adapter": "Realtek PCIe GbE Family Controller", "count": 8,
           "layout": "bad layout!", "unknown": True}
    assert extract_optimization({"optimizationUsage": raw}) == {"rss": True}  # 어댑터·코어 수는 와도 저장 안 함
    assert extract_optimization({"optimizationUsage": {"layout": "x" * 33}}) == {}
    assert extract_optimization({"optimizationUsage": "cpu"}) == {}
    assert extract_optimization({"optimizationSelection": OPT}) == {}  # 원본(_MACHINE_KEYS)이 와도 읽지 않음


def test_saved_for_login_and_guest(client):
    token, _ = login(client)
    r = client.put("/settings", content=bundle({"optimizationUsage": OPT}), headers={**auth(token), "If-Match": "0"})
    assert r.status_code == 200, r.text
    assert client.app.state.db.get_settings("111")["optimization"] == OPT
    iid = "b" * 32
    r = client.put("/guest/settings", content=bundle({"optimizationUsage": {"cpu": True}}), headers={"X-Install-Id": iid})
    assert r.status_code == 204
    assert client.app.state.db.get_guest(iid)["optimization"] == {"cpu": True}
    local = TestClient(client.app, client=("127.0.0.1", 50000)).get("/internal/users").json()
    assert local["users"][0]["settings"]["optimization"] == OPT
    assert local["guests"][0]["optimization"] == {"cpu": True}
