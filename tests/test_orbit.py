"""Регрессия API и телеметрии. Все обращения к Flask локальные."""
import json
import subprocess
from itertools import product
from pathlib import Path

import pytest

from app import app


HERE = Path(__file__).parent
DATA = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
CASES = DATA["cases"]


def build(case):
    defaults = DATA["defaults"]
    return {
        "satellite_type": case["type"],
        "orbit": case["orbit"],
        "modules": DATA["sets"].get(case.get("set"), []) + case.get("add", []),
        "site": defaults["site"],
        "launcher": case.get("launcher", defaults["launcher"]),
        "deployer": case.get("deployer", defaults["deployers"][case["type"]]),
    }


@pytest.fixture(scope="module")
def client():
    return app.test_client()


@pytest.fixture(scope="module")
def catalog(client):
    response = client.get("/modules")
    assert response.status_code == 200
    return response.get_json()


def test_catalog(client, catalog):
    assert client.get("/api/catalog").get_json() == catalog
    assert set(catalog["types"]) == set(catalog["modules"]) == set(DATA["defaults"]["deployers"])
    pairs = {(name, orbit) for name, t in catalog["types"].items() for orbit in t["orbits"]}
    references = {(c["type"], c["orbit"]) for c in CASES.values() if "reference" in c}
    assert pairs == references
    assert len(references) == 7
    for name, info in catalog["types"].items():
        assert info["max_mass"] > 0
        assert set(info["orbits"]) <= catalog["orbits"].keys()
        assert catalog["modules"][name]
        for module in catalog["modules"][name].values():
            assert module["copies"] >= 1 and module["mass"] >= 0


def test_home_module_count(client, catalog):
    response = client.get("/modules/count")
    assert response.status_code == 200
    expected = sum(len(items) for items in catalog["modules"].values())
    assert response.get_json() == {"count": expected}


@pytest.fixture(scope="module")
def telemetry(catalog):
    payload = {"catalog": catalog, "builds": [build(case) for case in CASES.values()]}
    result = subprocess.run(
        ["node", str(HERE / "telemetry.cjs")],
        input=json.dumps(payload), encoding="utf-8", stdout=subprocess.PIPE,
        check=True, timeout=20,
    )
    return dict(zip(CASES, json.loads(result.stdout), strict=True))


@pytest.mark.parametrize("name", CASES)
def test_calculation(name, client, telemetry):
    case = CASES[name]
    response = client.post("/calculate", json=build(case))
    assert response.status_code == 200
    answer, preview = response.get_json(), telemetry[name]
    # Носитель и выпускатель выбираются после проверки сборки.
    assert preview["ready"] == ("error" not in case)
    assert answer["success"] == (preview["ready"] and "failure" not in case)
    if "error" in case:
        assert case["error"] in answer["message"]
    if "failure" in case:
        assert answer["failure"]["kind"] == case["failure"]
    if "mass" in case:
        assert preview["mass"] == answer["mass"] == case["mass"]
    # Сервер округляет эти показатели до десятых, в браузере хранится полное значение.
    assert answer["energy"] == pytest.approx(preview["energy"], abs=0.050001)
    for key, expected in case.get("reference", {}).items():
        actual = answer[key] if key in answer else answer["details"][key]
        assert actual == expected
        assert preview[key] == pytest.approx(expected, abs=0.050001)


@pytest.mark.parametrize("name", [n for n, c in CASES.items() if "reference" in c])
def test_launch_combinations(name, client):
    data = client.get("/launchers").get_json()
    base = build(CASES[name])
    for site, launcher, deployer in product(data["cosmodromes"], data["launchers"], data["deployers"]):
        payload = dict(base, site=site, launcher=launcher, deployer=deployer)
        response = client.post("/calculate", json=payload)
        result = response.get_json()
        rocket = data["launchers"][launcher]
        if data["cosmodromes"][site]["name"] not in rocket["sites"]:
            assert response.status_code == 400 and not result["success"], payload
            continue
        assert response.status_code == 200, payload
        if base["satellite_type"] not in data["deployers"][deployer]["fits"]:
            expected = "deployer_type"
        elif base["orbit"] not in rocket["orbits"]:
            expected = "carrier_orbit"
        else:
            expected = None
        assert result["success"] == (expected is None), payload
        assert result.get("failure", {}).get("kind") == expected, payload


@pytest.mark.parametrize("change", [
    {"modules": None}, {"modules": [123]}, {"modules": ["unknown"]},
    {"modules": ["battery_li"] * 3}, {"orbit": "GEO"}, {"satellite_type": "unknown"},
    {"launcher": "unknown"}, {"deployer": "unknown"}, {"site": "unknown"},
])
def test_bad_request(change, client):
    response = client.post("/calculate", json={**build(CASES["cube-leo"]), **change})
    assert response.status_code == 400
    assert response.json["success"] is False and response.json["message"]
