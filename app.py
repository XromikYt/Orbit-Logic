import gzip
import json
import math
import mimetypes
import os
import zlib
from collections import Counter
from functools import lru_cache

from flask import Flask, jsonify, request

# Страницы сайта (HTML, CSS, JS, картинки) лежат в папке static/ и отдаются этим же
# сервером: https://адрес/ — лендинг, https://адрес/index.html — конструктор.
# Код сервера и данные (app.py, modules.json) в static/ не кладём — их не должно быть видно снаружи.
# В некоторых установках Windows эти типы отсутствуют в системном реестре.
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("video/mp4", ".mp4")
app = Flask(__name__, static_folder="static", static_url_path="")
# Порядок модулей в каталоге важен для интерфейса (склад показывается в том же порядке, что в modules.json)
try:
    app.json.sort_keys = False                  # Flask >= 2.2
except AttributeError:
    app.config["JSON_SORT_KEYS"] = False        # старые версии Flask

# ====================================================================
#  ЕДИНАЯ БАЗА ДАННЫХ: modules.json (типы, орбиты, модули) и satellites.json
#  (реальные спутники для блока «Похож на…»). Данные лежат ТОЛЬКО там:
#  сервер читает их при старте, фронтенд получает их через GET /modules.
#  Формулы расчёта повторяют computeTelemetry() из app.js — если меняете
#  их здесь, меняйте и там.
# ====================================================================
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODULES_FILE = os.environ.get("ORBIT_MODULES_FILE", os.path.join(BASE_DIR, "modules.json"))
SATELLITES_FILE = os.environ.get("ORBIT_SATELLITES_FILE", os.path.join(BASE_DIR, "satellites.json"))
# Носители и выпускатели (launchers.json): настоящие ракеты, их возможности и ссылки на источники.
# Файл необязателен: без него запуск работает как раньше, без выбора носителя и выпускателя.
LAUNCHERS_FILE = os.environ.get("ORBIT_LAUNCHERS_FILE", os.path.join(BASE_DIR, "launchers.json"))

# === ФИЗИЧЕСКИЕ КОНСТАНТЫ ===
MU = 3.986e14
R_EARTH = 6371000
G0 = 9.80665
SOLAR_CONSTANT = 1361
EFFICIENCY = 0.28       # КПД солнечных элементов
POINTING = 0.85         # потери на наведение панелей на Солнце
BATTERY_MARGIN = 1.25   # запас по ёмкости аккумулятора на тень (+25%)
BATTERY_DOD = 0.8       # допустимая глубина разряда (не глубже 80% ёмкости)

# Правила зависимостей (какие модули требуют антенну) — по id, как и раньше
SBAND_IDS = ("sband", "sband_mini")
RADIOMODEM_IDS = ("uhf", "radio_lora")
MODULE_ZONES = {"top", "bottom", "side", "front", "body"}


class CatalogError(RuntimeError):
    """modules.json / satellites.json не прошли проверку — сервер не должен стартовать."""


def _is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def validate_catalog(doc):
    """Проверка структуры modules.json. Возвращает список проблем (пустой — всё в порядке)."""
    p = []
    if not isinstance(doc, dict):
        return ["корень modules.json должен быть объектом"]
    for key in ("types", "orbits", "orbit_requirements", "categories", "roles", "modules"):
        if key not in doc:
            p.append(f"нет раздела «{key}»")
    if p:
        return p

    orbits, types, roles = doc["orbits"], doc["types"], doc["roles"]
    cat_ids = {c.get("id") for c in doc["categories"]} if isinstance(doc["categories"], list) else set()
    if not cat_ids:
        p.append("categories должен быть непустым списком {id, label}")

    for o, v in orbits.items():
        if not (isinstance(v, dict) and _is_num(v.get("height")) and v["height"] > 0
                and _is_num(v.get("dv")) and v["dv"] >= 0):
            p.append(f"orbits.{o}: нужны height > 0 и dv >= 0")

    for t, v in types.items():
        if not (_is_num(v.get("max_mass")) and v["max_mass"] > 0):
            p.append(f"types.{t}.max_mass должен быть > 0")
        if not (_is_num(v.get("bus_power")) and v["bus_power"] >= 0):
            p.append(f"types.{t}.bus_power должен быть >= 0")
        t_orbits = v.get("orbits")
        if not (isinstance(t_orbits, list) and t_orbits and set(t_orbits) <= set(orbits)):
            p.append(f"types.{t}.orbits: непустой список известных орбит")

    if set(doc["modules"]) != set(types):
        p.append("типы в modules и types не совпадают")
    all_ids = set()
    for t, db in doc["modules"].items():
        if not isinstance(db, dict) or not db:
            p.append(f"modules.{t}: пусто")
            continue
        for mid, m in db.items():
            where = f"modules.{t}.{mid}"
            all_ids.add(mid)
            if not (isinstance(m.get("name"), str) and m["name"]):
                p.append(f"{where}.name")
            if not (_is_num(m.get("mass")) and m["mass"] > 0):
                p.append(f"{where}.mass должен быть > 0")
            for k in ("power", "area", "capacity", "isp"):
                if not (_is_num(m.get(k)) and m[k] >= 0):
                    p.append(f"{where}.{k} должен быть >= 0")
            if not (isinstance(m.get("copies"), int) and not isinstance(m["copies"], bool) and m["copies"] >= 1):
                p.append(f"{where}.copies должен быть целым >= 1")
            if m.get("cat") not in cat_ids:
                p.append(f"{where}.cat: неизвестная категория {m.get('cat')!r}")
            if m.get("zone") not in MODULE_ZONES:
                p.append(f"{where}.zone: допустимо {sorted(MODULE_ZONES)}")
            if m.get("role") not in roles:
                p.append(f"{where}.role: неизвестная роль {m.get('role')!r}")
            if not isinstance(m.get("icon"), str):
                p.append(f"{where}.icon")
            if (m.get("role") == "engine") != (_is_num(m.get("isp")) and m["isp"] > 0):
                p.append(f"{where}: isp > 0 должен быть у двигателей и только у них")
            # Необязательные поля для интерфейса: картинка, описание, зависимости
            for k in ("image", "description"):
                if k in m and not (isinstance(m[k], str) and m[k]):
                    p.append(f"{where}.{k} должен быть непустой строкой")
            if "requires" in m and not (isinstance(m["requires"], list) and set(m["requires"]) <= set(roles)):
                p.append(f"{where}.requires: список ролей, например [\"antenna\"]")

    if set(doc["orbit_requirements"]) != set(orbits):
        p.append("orbit_requirements должен описывать все орбиты")
    for o, cats in doc["orbit_requirements"].items():
        for cat, ids in cats.items():
            if not (isinstance(ids, list) and ids):
                p.append(f"orbit_requirements.{o}.{cat}: непустой список id модулей")
                continue
            for i in ids:
                if i not in all_ids:
                    p.append(f"orbit_requirements.{o}.{cat}: нет модуля {i!r}")
    labels = doc.get("requirement_labels", {})
    for o, cats in doc["orbit_requirements"].items():
        for cat in cats:
            if labels and not (isinstance(labels.get(cat), str) and labels[cat]):
                p.append(f"requirement_labels: нет названия для «{cat}»")
    for i in SBAND_IDS + RADIOMODEM_IDS:
        if i not in all_ids:
            p.append(f"правило зависимостей ссылается на несуществующий модуль {i!r}")
    # Поле requires показывает зависимости в интерфейсе; оно обязано совпадать с правилами calculate()
    need_antenna = {mid for db in doc["modules"].values() for mid, m in db.items()
                    if "antenna" in (m.get("requires") or [])}
    expected = set(SBAND_IDS + RADIOMODEM_IDS) | {mid for db in doc["modules"].values()
                                                  for mid, m in db.items() if m.get("role") == "camera"}
    if need_antenna and need_antenna != expected:
        p.append(f"requires: [\"antenna\"] должен стоять ровно у {sorted(expected)}, сейчас у {sorted(need_antenna)}")
    return p


def validate_satellites(doc, types, orbits, roles):
    p = []
    if not (isinstance(doc, dict) and isinstance(doc.get("satellites"), list) and doc["satellites"]):
        return ["satellites должен быть непустым списком"]
    seen = set()
    for s in doc["satellites"]:
        sid = s.get("id") if isinstance(s, dict) else None
        where = f"satellites[{sid}]"
        if not isinstance(sid, str) or sid in seen:
            p.append(f"{where}: id должен быть уникальной строкой")
            continue
        seen.add(sid)
        for k in ("name", "name_en", "date", "country", "operator", "size", "orbit", "summary", "fate"):
            if not (isinstance(s.get(k), str) and s[k]):
                p.append(f"{where}.{k}")
        if s.get("class") not in types:
            p.append(f"{where}.class: один из {sorted(types)}")
        if s.get("orbit_class") not in orbits:
            p.append(f"{where}.orbit_class: один из {sorted(orbits)}")
        if not (_is_num(s.get("mass_kg")) and s["mass_kg"] > 0):
            p.append(f"{where}.mass_kg")
        if not (isinstance(s.get("roles"), list) and s["roles"] and set(s["roles"]) <= set(roles)):
            p.append(f"{where}.roles: непустой список известных ролей")
        if not (isinstance(s.get("highlights"), list) and s["highlights"]
                and all(isinstance(x, str) for x in s["highlights"])):
            p.append(f"{where}.highlights")
        if not (isinstance(s.get("url"), str) and s["url"].startswith("https://")):
            p.append(f"{where}.url: нужна https-ссылка на источник")
    return p


LAUNCH_ORBIT_KINDS = {"document", "estimate", "flown", "inferred"}   # откуда взято: документ · оценка · реальные пуски · вывод
DEPLOYER_KINDS = {"standard", "game"}                                   # стандарт · упрощение игры


def _text(x):
    return isinstance(x, str) and bool(x.strip())


STAGE_LAYOUTS = {"side", "base", "tandem", "upper", "tanks6"}   # боковые · нижняя/центр · над предыдущей · разгонный блок · 6 боковых баков
STAGE_FUELS = {"kerolox", "heptyl"}                               # керосин + кислород · гептил + азотный тетраоксид


def _check_vehicle(p, check_sources, where, v):
    """Устройство ракеты (для 3D и таблицы ступеней). Размер берётся из источника (length_m, diameter_m)
    или помечается условным для модели (model_length_m, model_diameter_m)."""
    if not isinstance(v, dict):
        p.append(f"{where} должен быть объектом")
        return
    for k in ("height_m", "liftoff_mass_t", "liftoff_thrust_tf"):
        if not (_is_num(v.get(k)) and v[k] > 0):
            p.append(f"{where}.{k} должен быть > 0")
    check_sources(f"{where}.source", v.get("source"))

    def size(obj, name, w, required=True):
        real, model = obj.get(name), obj.get("model_" + name)
        value = real if real is not None else model
        if value is None:
            if required:
                p.append(f"{w}: нужен {name} (из источника) или model_{name} (условно)")
        elif not (_is_num(value) and value > 0):
            p.append(f"{w}.{name} должен быть > 0")

    fairing = v.get("fairing_model")
    if not isinstance(fairing, dict):
        p.append(f"{where}.fairing_model должен быть объектом")
    else:
        size(fairing, "length_m", f"{where}.fairing_model")
        size(fairing, "diameter_m", f"{where}.fairing_model")

    stages = v.get("stages")
    if not (isinstance(stages, list) and stages and all(isinstance(s, dict) for s in stages)):
        p.append(f"{where}.stages: непустой список ступеней")
        return
    keys = [s.get("key") for s in stages]
    if len(set(map(str, keys))) != len(keys):
        p.append(f"{where}.stages: ключи ступеней повторяются")
    for s in stages:
        w = f"{where}.stages.{s.get('key')}"
        for k in ("key", "title", "engines", "propellant", "thrust", "isp"):
            if not _text(s.get(k)):
                p.append(f"{w}.{k}")
        if s.get("layout") not in STAGE_LAYOUTS:
            p.append(f"{w}.layout: один из {sorted(STAGE_LAYOUTS)}")
        if s.get("fuel") not in STAGE_FUELS:
            p.append(f"{w}.fuel: один из {sorted(STAGE_FUELS)}")
        if s.get("layout") == "side" and not (type(s.get("count")) is int and s["count"] >= 2):
            p.append(f"{w}.count: число боковых блоков (2 и больше)")
        size(s, "length_m", w)
        size(s, "diameter_m", w)
        for k in ("dry_t", "full_t", "burn_s"):
            if k in s and not (_is_num(s[k]) and s[k] > 0):
                p.append(f"{w}.{k} должен быть > 0")
        if _is_num(s.get("dry_t")) and _is_num(s.get("full_t")) and s["full_t"] <= s["dry_t"]:
            p.append(f"{w}: полная масса должна быть больше сухой")
        check_sources(f"{w}.source", s.get("source"))

    if "calc" in v:
        _check_calc(p, check_sources, f"{where}.calc", v["calc"], stages)


def _check_calc(p, check_sources, where, c, stages):
    """Числа для расчёта «Почему ракете нужны ступени» (формула Циолковского).
    Главная проверка: топливо, сожжённое на всех участках, равно топливу ступеней (полная масса − пустая),
    чтобы участки не разошлись с таблицей ступеней."""
    if not isinstance(c, dict):
        p.append(f"{where} должен быть объектом")
        return
    for k in ("orbit_km", "inclination_deg"):
        if not (_is_num(c.get(k)) and c[k] > 0):
            p.append(f"{where}.{k} должен быть > 0")
    if not _text(c.get("orbit_text")):
        p.append(f"{where}.orbit_text")
    if not (isinstance(c.get("assumptions"), list) and c["assumptions"] and all(_text(x) for x in c["assumptions"])):
        p.append(f"{where}.assumptions: непустой список строк")
    check_sources(f"{where}.source", c.get("source"))

    by_key = {s.get("key"): s for s in stages}
    keys = c.get("stages")
    if not (isinstance(keys, list) and keys
            and all(k in by_key and _is_num(by_key[k].get("full_t")) and _is_num(by_key[k].get("dry_t")) for k in keys)):
        p.append(f"{where}.stages: ключи ступеней, у которых есть full_t и dry_t")
        return
    phases = c.get("phases")
    if not (isinstance(phases, list) and phases and all(isinstance(f, dict) for f in phases)):
        p.append(f"{where}.phases: непустой список участков")
        return
    dropped, burned = [], 0.0
    for i, f in enumerate(phases):
        w = f"{where}.phases[{i}]"
        for k in ("title", "isp_note"):
            if not _text(f.get(k)):
                p.append(f"{w}.{k}")
        for k in ("burn_t", "isp_s"):
            if not (_is_num(f.get(k)) and f[k] > 0):
                p.append(f"{w}.{k} должен быть > 0")
                return
        burned += f["burn_t"]
        if not (isinstance(f.get("drop"), list) and all(k in keys for k in f["drop"])):
            p.append(f"{w}.drop: список ступеней из calc.stages")
        else:
            dropped += f["drop"]
    if len(dropped) != len(set(dropped)):
        p.append(f"{where}: одна ступень отбрасывается дважды")
    fuel = sum((by_key[k]["full_t"] - by_key[k]["dry_t"]) * by_key[k].get("count", 1) for k in keys)
    if abs(fuel - burned) > 0.05:
        p.append(f"{where}: на участках сожжено {burned:.3f} т, а топлива в ступенях {fuel:.3f} т")


def validate_launch_catalog(doc, types, orbits):
    """Проверка launchers.json: носители, выпускатели и источники их данных.
    У каждой цифры должна быть ссылка на источник из раздела sources."""
    p = []
    if not isinstance(doc, dict):
        return ["корень launchers.json должен быть объектом"]
    for key in ("sources", "launchers", "deployers"):
        if not (isinstance(doc.get(key), dict) and doc[key]):
            p.append(f"нет раздела «{key}»")
    if p:
        return p

    sources = doc["sources"]
    for sid, s in sources.items():
        if not isinstance(s, dict):
            p.append(f"sources.{sid} должен быть объектом")
            continue
        for k in ("title", "kind", "published", "checked", "what"):
            if not _text(s.get(k)):
                p.append(f"sources.{sid}.{k}")
        if not (_text(s.get("url")) and s["url"].startswith("https://")):
            p.append(f"sources.{sid}.url: нужна https-ссылка на источник")

    def check_sources(where, ref):
        ids = ref if isinstance(ref, list) else [ref]
        if not ids or not all(isinstance(i, str) and i in sources for i in ids):
            p.append(f"{where}: ссылка на источник должна быть id из раздела sources")

    reachable = set()
    for lid, l in doc["launchers"].items():
        where = f"launchers.{lid}"
        if not isinstance(l, dict):
            p.append(f"{where} должен быть объектом")
            continue
        for k in ("name", "short", "class", "tagline", "upper_stage", "flown"):
            if not _text(l.get(k)):
                p.append(f"{where}.{k}")
        if not (isinstance(l.get("sites"), list) and l["sites"] and all(_text(x) for x in l["sites"])):
            p.append(f"{where}.sites: непустой список площадок")
        fairing = l.get("fairing")
        if not (isinstance(fairing, dict) and _text(fairing.get("note"))
                and (fairing.get("diameter_m") is None or (_is_num(fairing["diameter_m"]) and fairing["diameter_m"] > 0))):
            p.append(f"{where}.fairing: нужны note и diameter_m (число > 0 или null)")
        else:
            check_sources(f"{where}.fairing.source", fairing.get("source"))
        check_sources(f"{where}.flown_source", l.get("flown_source"))
        if "vehicle" in l:
            _check_vehicle(p, check_sources, f"{where}.vehicle", l["vehicle"])

        lo = l.get("orbits")
        if not (isinstance(lo, dict) and lo and set(lo) <= set(orbits)):
            p.append(f"{where}.orbits: непустой набор известных орбит")
            continue
        for o, rec in lo.items():
            w = f"{where}.orbits.{o}"
            if not isinstance(rec, dict):
                p.append(f"{w} должен быть объектом")
                continue
            cap = rec.get("capacity_kg")
            if not (cap is None or (_is_num(cap) and cap > 0)):
                p.append(f"{w}.capacity_kg: число > 0 или null")
            if rec.get("kind") not in LAUNCH_ORBIT_KINDS:
                p.append(f"{w}.kind: один из {sorted(LAUNCH_ORBIT_KINDS)}")
            if rec.get("kind") in ("document", "estimate") and cap is None:
                p.append(f"{w}: для kind document/estimate нужна цифра capacity_kg")
            if not _text(rec.get("basis")):
                p.append(f"{w}.basis")
            check_sources(f"{w}.source", rec.get("source"))
        reachable |= set(lo)
        if set(lo) != set(orbits) and not _text(l.get("unreachable_note")):
            p.append(f"{where}.unreachable_note: объясните, почему носитель не берёт остальные орбиты")
    if set(orbits) - reachable:
        p.append(f"ни один носитель не достаёт до орбит: {sorted(set(orbits) - reachable)}")

    covered = set()
    for did, d in doc["deployers"].items():
        where = f"deployers.{did}"
        if not isinstance(d, dict):
            p.append(f"{where} должен быть объектом")
            continue
        for k in ("name", "short", "fits_text", "envelope", "summary", "mismatch"):
            if not _text(d.get(k)):
                p.append(f"{where}.{k}")
        if not (isinstance(d.get("fits"), list) and d["fits"] and set(d["fits"]) <= set(types)):
            p.append(f"{where}.fits: непустой список известных типов спутников")
        else:
            covered |= set(d["fits"])
        if not (_is_num(d.get("max_mass_kg")) and d["max_mass_kg"] > 0):
            p.append(f"{where}.max_mass_kg должен быть > 0")
        if not (isinstance(d.get("facts"), list) and d["facts"] and all(_text(x) for x in d["facts"])):
            p.append(f"{where}.facts: непустой список строк")
        if d.get("kind") not in DEPLOYER_KINDS:
            p.append(f"{where}.kind: один из {sorted(DEPLOYER_KINDS)}")
        check_sources(f"{where}.source", d.get("source"))
    if set(types) - covered:
        p.append(f"для типов нет выпускателя: {sorted(set(types) - covered)}")
    for k in ("intro", "checked"):
        if not _text(doc.get(k)):
            p.append(k)
    if not (isinstance(doc.get("game_rules"), list) and all(_text(x) for x in doc["game_rules"])):
        p.append("game_rules: список строк")
    if "ascent" in doc:                                   # потери при выведении: нужны для вывода «хватает / не хватает»
        a = doc["ascent"]
        band = a.get("losses_kms") if isinstance(a, dict) else None
        if not (isinstance(band, list) and len(band) == 2 and all(_is_num(x) and x > 0 for x in band) and band[0] < band[1]):
            p.append("ascent.losses_kms: два числа по возрастанию")
        else:
            check_sources("ascent.source", a.get("source"))
    if "cosmodromes" in doc:
        _check_cosmodromes(p, doc, check_sources)
    return p


PHOTO_DIR = "img/cosmodromes/"             # снимки космодромов внутри static/


def _check_photo(p, where, ph):
    """Чужой снимок показываем только вместе с подписью, автором, лицензией и ссылкой на источник."""
    if not isinstance(ph, dict):
        p.append(f"{where} должен быть объектом")
        return
    for k in ("caption", "author", "license"):
        if not _text(ph.get(k)):
            p.append(f"{where}.{k}")
    f = ph.get("file")
    # есть ли сам файл, не проверяем: забытая картинка не должна останавливать весь сайт
    if not (_text(f) and f.startswith(PHOTO_DIR) and ".." not in f):
        p.append(f"{where}.file: путь внутри {PHOTO_DIR}")
    if not (_text(ph.get("page")) and ph["page"].startswith("https://")):
        p.append(f"{where}.page: нужна https-ссылка на страницу снимка")
    url = ph.get("license_url")
    needs_url = str(ph.get("license", "")).startswith("CC")      # лицензии CC требуют ссылку на текст
    if (needs_url or url is not None) and not (_text(url) and url.startswith("https://")):
        p.append(f"{where}.license_url: нужна https-ссылка на лицензию")


def _check_cosmodromes(p, doc, check_sources):
    """Космодромы для глобуса: координаты, факты с источниками и согласованность с площадками носителей."""
    cos = doc["cosmodromes"]
    if not (isinstance(cos, dict) and cos):
        p.append("cosmodromes: непустой объект")
        return
    names = []
    for cid, c in cos.items():
        w = f"cosmodromes.{cid}"
        if not isinstance(c, dict):
            p.append(f"{w} должен быть объектом")
            continue
        for k in ("name", "country", "place", "terrain_text"):
            if not _text(c.get(k)):
                p.append(f"{w}.{k}")
        names.append(c.get("name"))
        if not (_is_num(c.get("lat")) and -90 <= c["lat"] <= 90):
            p.append(f"{w}.lat: широта от -90 до 90")
        if not (_is_num(c.get("lon")) and -180 <= c["lon"] <= 180):
            p.append(f"{w}.lon: долгота от -180 до 180")
        if "photo" in c:
            _check_photo(p, f"{w}.photo", c["photo"])
        if not (isinstance(c.get("facts"), list) and c["facts"] and all(_text(x) for x in c["facts"])):
            p.append(f"{w}.facts: непустой список строк")
        check_sources(f"{w}.source", c.get("source"))
    # каждая площадка носителя должна быть на глобусе, а площадка у цифры — среди площадок этого носителя
    for lid, l in doc["launchers"].items():
        sites = l.get("sites") or []
        for s in sites:
            if s not in names:
                p.append(f"launchers.{lid}.sites: «{s}» нет в cosmodromes")
        for o, rec in (l.get("orbits") or {}).items():
            if rec.get("site") is not None and rec["site"] not in sites:
                p.append(f"launchers.{lid}.orbits.{o}.site: «{rec['site']}» не входит в площадки носителя")
    globe = doc.get("globe")
    if not (isinstance(globe, dict) and _text(globe.get("texture")) and _text(globe.get("credit"))):
        p.append("globe: нужны texture и credit")
    else:
        check_sources("globe.source", globe.get("source"))


def load_json(path, what):
    try:
        with open(path, encoding="utf-8-sig") as f:    # utf-8-sig: файл, сохранённый редактором с BOM, тоже читается
            return json.load(f)
    except FileNotFoundError:
        raise CatalogError(f"Не найден {what}: {path}. Положите файл рядом с app.py.")
    except ValueError as e:
        raise CatalogError(f"{what} ({path}) — некорректный JSON: {e}")


_catalog_doc = load_json(MODULES_FILE, "modules.json")
_problems = validate_catalog(_catalog_doc)
if _problems:
    raise CatalogError("modules.json не прошёл проверку:\n  - " + "\n  - ".join(_problems))

# === Данные, на которые опирается расчёт (имена сохранены) ===
modules_db = _catalog_doc["modules"]
type_limits = {t: v["max_mass"] for t, v in _catalog_doc["types"].items()}
bus_power = {t: v["bus_power"] for t, v in _catalog_doc["types"].items()}
type_orbits = {t: list(v["orbits"]) for t, v in _catalog_doc["types"].items()}
orbit_presets = _catalog_doc["orbits"]
orbit_requirements = {o: {"required_categories": cats} for o, cats in _catalog_doc["orbit_requirements"].items()}
requirement_labels = _catalog_doc.get("requirement_labels", {})
catalog_categories = _catalog_doc["categories"]
role_labels = _catalog_doc["roles"]

# Реальные спутники — необязательная часть: без файла просто не будет блока «Похож на…»
satellites_db = []
if os.path.exists(SATELLITES_FILE):
    _sat_doc = load_json(SATELLITES_FILE, "satellites.json")
    _sat_problems = validate_satellites(_sat_doc, _catalog_doc["types"], orbit_presets, role_labels)
    if _sat_problems:
        raise CatalogError("satellites.json не прошёл проверку:\n  - " + "\n  - ".join(_sat_problems))
    satellites_db = _sat_doc["satellites"]
else:
    print(f"⚠️ Не найден satellites.json ({SATELLITES_FILE}) — блок «Похож на…» отключён.")

# Носители и выпускатели — тоже необязательная часть: без файла запуск идёт без выбора носителя
launch_meta, launch_sources, launchers_db, deployers_db = {}, {}, {}, {}
if os.path.exists(LAUNCHERS_FILE):
    _launch_doc = load_json(LAUNCHERS_FILE, "launchers.json")
    _launch_problems = validate_launch_catalog(_launch_doc, _catalog_doc["types"], orbit_presets)
    if _launch_problems:
        raise CatalogError("launchers.json не прошёл проверку:\n  - " + "\n  - ".join(_launch_problems))
    launch_meta = {"version": _launch_doc.get("version", 1),
                   **{k: _launch_doc[k] for k in ("checked", "intro", "game_rules")},
                   "ascent": _launch_doc.get("ascent"),
                   "cosmodromes": _launch_doc.get("cosmodromes"),
                   "globe": _launch_doc.get("globe")}
    launch_sources, launchers_db, deployers_db = _launch_doc["sources"], _launch_doc["launchers"], _launch_doc["deployers"]
else:
    print(f"⚠️ Не найден launchers.json ({LAUNCHERS_FILE}) — запуск без выбора носителя и выпускателя.")
launch_enabled = bool(launchers_db and deployers_db)


def eclipse_fraction(height_m):
    """Доля витка в тени Земли для круговой орбиты.
    Худший случай — Солнце лежит в плоскости орбиты: тень занимает дугу
    2·asin(R/(R+h)) из полных 2π. LEO 400 км ≈ 39%, MEO ≈ 8%, GEO ≈ 5%."""
    return math.asin(R_EARTH / (R_EARTH + height_m)) / math.pi


# ====================================================================
#  ПОХОЖИЙ РЕАЛЬНЫЙ СПУТНИК
#  Сходство = 0.30·конструкция + 0.25·орбита + 0.20·масса + 0.25·начинка.
#  Это эвристика для наглядности, а не научная метрика; поэтому ответ
#  содержит и список причин («почему похож»), и честную метку силы сходства.
#  Роли, обязательные на орбите, начинку не сравнивают: они есть у любой
#  успешной сборки. Спутник тяжелее лимита типа сравнивается с самой тяжёлой
#  сборкой, но со штрафом: собрать такой же по массе в конструкторе нельзя.
#  Если сходство почти равное, выбор зависит от самой сборки: разница в пару
#  пунктов ничего не значит, а так разные сборки получают разные спутники.
# ====================================================================
W_CLASS, W_ORBIT, W_MASS, W_ROLES = 0.30, 0.25, 0.20, 0.25
OVERSIZE_MASS_FACTOR = 0.6   # штраф за массу спутника выше лимита типа
NEAR_TIE = 0.03              # такая разница в сходстве считается равенством
# Роли, по которым спутники реально различаются, весят больше «обязательной базы»
ROLE_WEIGHT = {"camera": 2.0, "sensor": 2.0, "nav": 2.0, "engine": 2.0, "orient": 1.5, "pdu": 0.0}
CLASS_RU = {"cubesat": "CubeSat (куб)", "cylindrical": "цилиндр", "spherical": "шар"}
TYPE_NAME = {"cubesat": "CubeSat", "cylindrical": "цилиндр", "spherical": "шар"}   # для сообщений о запуске


def _ru(x, digits=1):
    """Число для текста сообщения: десятичная запятая, как в остальном интерфейсе."""
    return f"{x:.{digits}f}".replace(".", ",")


LEVELS = [(0.75, "high", "Очень похож"), (0.55, "mid", "Похож"), (0.0, "low", "Отдалённо похож")]


def _plural_times(x):
    """«в 1,5 раза», «в 5 раз» — отношение масс."""
    r = round(x, 1)
    if r == int(r):
        n = int(r)
        word = "раза" if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14) else "раз"
        return f"в {n} {word}"
    return f"в {str(r).replace('.', ',')} раза"


def _num_ru(x):
    """Число с запятой: 83,6 · 13,97 · 1,048 · 12."""
    x = round(x, 3)
    return str(int(x)) if x == int(x) else str(x).replace(".", ",")


def _orbit_order():
    return sorted(orbit_presets, key=lambda o: orbit_presets[o]["height"])


def _mandatory_roles(orbit):
    """Роли, без которых на орбите не взлететь. Аккумулятор нужен везде из-за тени Земли,
    а требование «прибор» закрывается разными ролями, поэтому ни одну из них не обязывает."""
    roles = {"battery"}
    for ids in orbit_requirements[orbit]["required_categories"].values():
        found = {m["role"] for db in modules_db.values() for mid, m in db.items() if mid in ids}
        if len(found) == 1:
            roles |= found
    return roles


def score_analog(sat, build_type, orbit, wet_mass, build_roles):
    order = _orbit_order()
    # конструкция: тот же тип — 1; цилиндр и шар — один масштаб, форма другая; CubeSat ни с чем не путаем
    if sat["class"] == build_type:
        s_class = 1.0
    elif "cubesat" in (sat["class"], build_type):
        s_class = 0.0
    else:
        s_class = 0.5
    gap = abs(order.index(sat["orbit_class"]) - order.index(orbit))
    s_orbit = {0: 1.0, 1: 0.4}.get(gap, 0.0)
    limit = type_limits[build_type]
    sat_mass = min(sat["mass_kg"], limit)
    ratio = min(wet_mass, sat_mass) / max(wet_mass, sat_mass) if wet_mass > 0 else 0.0
    if sat["mass_kg"] > limit:
        ratio *= OVERSIZE_MASS_FACTOR
    w = lambda r: ROLE_WEIGHT.get(r, 1.0)
    mandatory = _mandatory_roles(orbit)
    a, b = set(build_roles) - mandatory, set(sat["roles"]) - mandatory
    union = sum(w(r) for r in a | b)
    s_roles = sum(w(r) for r in a & b) / union if union else 1.0
    total = W_CLASS * s_class + W_ORBIT * s_orbit + W_MASS * ratio + W_ROLES * s_roles
    return total, {"class": s_class, "orbit": s_orbit, "mass": ratio, "roles": s_roles}


def match_analog(build_type, orbit, wet_mass, module_ids):
    """Самый похожий реальный спутник из satellites.json (или None, если список пуст)."""
    if not satellites_db:
        return None
    type_modules = modules_db[build_type]
    build_roles = {type_modules[m]["role"] for m in module_ids}
    ranked = sorted(
        ((score_analog(s, build_type, orbit, wet_mass, build_roles), s) for s in satellites_db),
        key=lambda x: (-x[0][0], x[1]["id"]))
    # Главный аналог летал на той же орбите; другие орбиты остаются только в «Ещё похожи»
    pool = [r for r in ranked if r[1]["orbit_class"] == orbit] or ranked
    close = [r for r in pool if pool[0][0][0] - r[0][0] < NEAR_TIE]
    # Одна и та же сборка всегда получает один и тот же спутник
    seed = zlib.crc32(f"{orbit}:{','.join(sorted(module_ids))}".encode())
    (total, parts), sat = close[seed % len(close)]

    why = []
    if sat["class"] == build_type:
        why.append({"ok": True, "text": f"Тот же тип конструкции: {CLASS_RU[build_type]}"})
    else:
        why.append({"ok": False, "text": f"Конструкция другая: у вас {CLASS_RU[build_type]}, у него {CLASS_RU[sat['class']]}"})
    if sat["orbit_class"] == orbit:
        why.append({"ok": True, "text": f"Орбита того же класса — {orbit}"})
    else:
        near = parts["orbit"] > 0
        why.append({"ok": False, "text": (f"Орбита {'соседнего' if near else 'другого'} класса: "
                                          f"у вас {orbit}, у него {sat['orbit_class']}")})
    if min(wet_mass, sat["mass_kg"]) / max(wet_mass, sat["mass_kg"], 1e-9) >= 0.7:
        why.append({"ok": True, "text": f"Масса близка: у вас {_num_ru(round(wet_mass, 1))} кг, у него {_num_ru(sat['mass_kg'])} кг"})
    else:
        heavier = "тяжелее" if wet_mass > sat["mass_kg"] else "легче"
        factor = max(wet_mass, sat["mass_kg"]) / max(min(wet_mass, sat["mass_kg"]), 1e-9)
        why.append({"ok": False, "text": f"Масса другая: ваш {heavier} {_plural_times(factor)}"})
    shared = [r for r in role_labels if r in build_roles and r in sat["roles"] and ROLE_WEIGHT.get(r, 1.0) > 0]
    extra = [r for r in role_labels if r in build_roles and r not in sat["roles"] and ROLE_WEIGHT.get(r, 1.0) > 0]
    if shared:
        why.append({"ok": True, "text": "Общая начинка: " + ", ".join(role_labels[r] for r in shared)})
    if extra:
        why.append({"ok": False, "text": "У вашего есть то, чего не было у него: " + ", ".join(role_labels[r] for r in extra)})

    level = next((lv, label) for th, lv, label in LEVELS if total >= th)
    others = [r for r in pool if r[1] is not sat] + [r for r in ranked if r not in pool]
    alt =[{"id": s["id"], "name": s["name"], "similarity": round(t[0] * 100)} for t, s in others[:2]]
    keys = ("id", "name", "name_en", "date", "country", "operator", "class", "orbit_class", "mass_kg", "size",
            "orbit", "summary", "highlights", "fate", "url")
    return {
        **{k: sat[k] for k in keys},
        "similarity": round(total * 100),
        "level": level[0],
        "label": level[1],
        "why": why,
        "alternatives": alt,
    }


def _kg(x):
    """Масса в кг для текста сообщения: «8 080», «150», «6»."""
    return f"{round(x):,}".replace(",", " ") if x >= 1000 else _num_ru(round(x, 1))


# ====================================================================
#  ЗАПУСК: ВЫПУСКАТЕЛЬ И НОСИТЕЛЬ
#  Выпускатель отделяет спутник от ракеты, носитель доставляет его на орбиту.
#  Порядок проверок повторяет полёт: сначала то, что решается на земле (подходит ли
#  выпускатель типу и массе спутника), потом то, что решает ракета (достаёт ли
#  она до орбиты и хватает ли ей грузоподъёмности). Все цифры — из launchers.json
#  со ссылками на источники; sat_mass — масса спутника с топливом.
# ====================================================================
def check_launch(sat_type, type_ru, orbit, sat_mass, launcher_id, deployer_id):
    """None, если запуск возможен; иначе (сообщение, описание отказа для интерфейса)."""
    dep, lau = deployers_db[deployer_id], launchers_db[launcher_id]

    if sat_type not in dep["fits"]:
        return (f"❌ «{dep['short']}» не подходит для типа «{type_ru}»: он рассчитан на формат «{dep['fits_text']}». "
                f"{dep['mismatch']}",
                {"kind": "deployer_type", "deployer": deployer_id, "type": sat_type, "fits": dep["fits"]})

    if sat_mass > dep["max_mass_kg"]:
        return (f"❌ Масса спутника {_ru(sat_mass)} кг больше предела выпускателя «{dep['short']}» — "
                f"{_kg(dep['max_mass_kg'])} кг!",
                {"kind": "deployer_mass", "deployer": deployer_id,
                 "mass_kg": round(sat_mass, 1), "limit_kg": dep["max_mass_kg"]})

    rec = lau["orbits"].get(orbit)
    if rec is None:
        order = sorted(lau["orbits"], key=lambda o: orbit_presets[o]["height"])
        return (f"❌ Носитель «{lau['short']}» не выводит на орбиту {orbit}. {lau.get('unreachable_note', '')}".strip(),
                {"kind": "carrier_orbit", "launcher": launcher_id, "orbit": orbit, "reachable": order})

    cap = rec["capacity_kg"]
    if cap is not None and sat_mass > cap:
        return (f"❌ Масса спутника {_ru(sat_mass)} кг превышает возможности носителя «{lau['short']}» "
                f"на орбиту {orbit} — {_kg(cap)} кг!",
                {"kind": "carrier_mass", "launcher": launcher_id, "orbit": orbit,
                 "mass_kg": round(sat_mass, 1), "limit_kg": cap})
    return None


def bad_request(message):
    """Некорректный запрос (отсеивается до расчёта): HTTP 400 в общем формате ответа."""
    return jsonify({
        "success": False,
        "message": message,
        "mass": 0,
        "energy": 0
    }), 400


# Изменяемые адреса: браузер хранит копию, но при каждом открытии сверяет её с сервером.
# Сжимаем только публичные данные сайта. Результаты расчётов здесь не кэшируются.
_CATALOG_ENDPOINTS = {'get_modules', 'get_launchers', 'get_module_count'}
_TEXT_TYPES = {'text/html', 'text/css', 'text/javascript', 'application/javascript'}


@lru_cache(maxsize=24)
def _gzip_body(body):
    # Ключ — сами байты. Даже при совпадении длины новый файл сожмётся заново.
    return gzip.compress(body, compresslevel=6, mtime=0)


@app.after_request
def cache_site_resources(response):
    if request.method not in ('GET', 'HEAD') or response.status_code not in (200, 304):
        return response

    if request.endpoint in _CATALOG_ENDPOINTS:
        response.cache_control.no_cache = True
        response.add_etag()
        response.make_conditional(request)
        if request.endpoint == 'get_module_count':
            return response  # 13 байт, заголовок gzip был бы больше самого ответа
    elif request.endpoint not in ('static', 'home') or response.mimetype not in _TEXT_TYPES:
        return response

    response.vary.add('Accept-Encoding')
    if ('Content-Encoding' in response.headers
            or request.accept_encodings.best_match(['gzip', 'identity']) != 'gzip'):
        return response

    tag, _ = response.get_etag()
    if tag:
        response.set_etag(tag, weak=True)  # одинаковое содержимое, разное представление
    if response.status_code != 200:
        return response

    # send_static_file обычно передаёт поток напрямую. Здесь нужны байты HTML, CSS или JS.
    response.direct_passthrough = False
    response.set_data(_gzip_body(response.get_data()))
    response.headers['Content-Encoding'] = 'gzip'
    return response


@app.route('/start.html')
@app.route('/')
def home():
    page = 'start-classic.html' if request.args.get('theme') == 'dark' else 'start.html'
    return app.send_static_file(page)


@app.route('/health')
def health():
    """Проверка для хостинга и для вас: сервер жив, каталог загружен."""
    return jsonify({"status": "ok", "types": list(type_limits), "satellites": len(satellites_db),
                    "launchers": len(launchers_db), "deployers": len(deployers_db)})


@app.route('/modules/count')
def get_module_count():
    """Число позиций на главной странице без передачи всего каталога."""
    return jsonify({"count": sum(len(items) for items in modules_db.values())})


@app.route('/modules')
@app.route('/api/catalog')   # прежний адрес оставлен для совместимости
def get_modules():
    """Вся база для клиента: типы (лимиты, орбиты), орбиты, требования, категории, роли и модули."""
    return jsonify({
        "version": _catalog_doc.get("version", 1),
        "types": {
            t: {
                "max_mass": type_limits[t],
                "bus_power": bus_power[t],
                "orbits": type_orbits[t]
            }
            for t in type_limits
        },
        "orbits": orbit_presets,
        "orbit_requirements": _catalog_doc["orbit_requirements"],
        "requirement_labels": requirement_labels,
        "categories": catalog_categories,
        "roles": role_labels,
        "modules": modules_db
    })


@app.route('/launchers')
def get_launchers():
    """Носители, выпускатели и источники их данных (launchers.json). enabled=false — файла нет, запуск без них."""
    if not launch_enabled:
        return jsonify({"enabled": False})
    return jsonify({
        "enabled": True,
        **launch_meta,
        "sources": launch_sources,
        "launchers": launchers_db,
        "deployers": deployers_db
    })


@app.route('/calculate', methods=['POST'])
def calculate():
    # === СТРОГАЯ ВАЛИДАЦИЯ ВХОДНЫХ ДАННЫХ ===
    # Клиентским проверкам доверять нельзя: всё, что ограничивает интерфейс,
    # повторно проверяется здесь.

    # 1. Корректный JSON-объект. silent=True — не-JSON и неверный Content-Type
    #    дают None (а не 415/400 от Flask), и мы отвечаем в едином формате.
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return bad_request("❌ Ошибка: тело запроса должно быть корректным JSON-объектом")

    modules = data.get('modules')
    orbit = data.get('orbit', 'LEO')
    sat_type = data.get('satellite_type')

    # 2. modules должен быть списком
    if not isinstance(modules, list):
        return bad_request(f"❌ modules должен быть списком, получено {type(modules).__name__}")

    # 3. Каждый элемент modules — строка (иначе set()/Counter упадут на списках и словарях)
    if not all(isinstance(m, str) for m in modules):
        return bad_request("❌ Каждый модуль должен быть строкой-идентификатором")

    # 4. Тип спутника
    if not isinstance(sat_type, str) or sat_type.strip() not in type_limits:
        return bad_request(f"❌ Неизвестный тип спутника: {sat_type}")
    sat_type = sat_type.strip()
    type_ru = TYPE_NAME.get(sat_type, sat_type)    # новый тип из modules.json не должен ронять ответ

    # 5. Орбита: существует и разрешена для этого типа
    if not isinstance(orbit, str) or orbit.strip().upper() not in orbit_requirements:
        return bad_request(f"❌ Неизвестная орбита: {orbit}")
    orbit = orbit.strip().upper()
    if orbit not in type_orbits[sat_type]:
        return bad_request(
            f"❌ Орбита {orbit} недоступна для типа {sat_type} (доступно: {', '.join(type_orbits[sat_type])})")

    # 6. Принадлежность модулей к типу спутника
    type_modules = modules_db[sat_type]
    invalid_modules = sorted({m for m in modules if m not in type_modules})
    if invalid_modules:
        return bad_request(f"❌ Модули не принадлежат типу {sat_type}: {', '.join(invalid_modules)}")

    # 7. Уникальность / лимит экземпляров: модуль с copies=1 можно поставить
    #    только один раз, у остальных — не больше заданного числа.
    counts = Counter(modules)
    over_limit = [
        f"{m} ×{n} (макс. {type_modules[m]['copies']})"
        for m, n in counts.items()
        if n > type_modules[m]["copies"]
    ]
    if over_limit:
        return bad_request(f"❌ Превышен лимит экземпляров модулей: {', '.join(sorted(over_limit))}")

    # 8. Носитель и выпускатель: должны быть из каталога (если файл launchers.json загружен)
    launcher_id = deployer_id = None
    if launch_enabled:
        launcher_id, deployer_id = data.get('launcher'), data.get('deployer')
        if not isinstance(launcher_id, str) or launcher_id.strip() not in launchers_db:
            return bad_request(f"❌ Неизвестный или не выбранный носитель: {launcher_id}. "
                               f"Обновите страницу (Ctrl+F5) и выберите носитель.")
        if not isinstance(deployer_id, str) or deployer_id.strip() not in deployers_db:
            return bad_request(f"❌ Неизвестный или не выбранный выпускатель: {deployer_id}. "
                               f"Обновите страницу (Ctrl+F5) и выберите выпускатель.")
        launcher_id, deployer_id = launcher_id.strip(), deployer_id.strip()

    # 9. Космодром (необязателен): если прислан, он должен быть из каталога, а носитель — летать с него
    site_name = None
    site = data.get('site')
    if launch_enabled and site is not None:
        cosmodromes = launch_meta.get("cosmodromes") or {}
        if not isinstance(site, str) or site not in cosmodromes:
            return bad_request(f"❌ Неизвестный космодром: {site}")
        site_name = cosmodromes[site]["name"]
        if site_name not in launchers_db[launcher_id]["sites"]:
            return bad_request(f"❌ «{launchers_db[launcher_id]['short']}» не летает с космодрома {site_name}")

    # === РАСЧЁТ (та же физика, что в computeTelemetry() на клиенте) ===
    orbit_data = orbit_presets[orbit]
    max_mass = type_limits[sat_type]

    total_mass = 0.0
    load = bus_power[sat_type]        # потребление, Вт (платформа + модули)
    solar_area = 0.0
    capacity = 0.0                    # суммарная ёмкость аккумуляторов, Вт·ч
    has_engine = False
    engine_isp = 300

    for mod_id in modules:
        m = type_modules[mod_id]
        total_mass += m["mass"]
        load += m["power"]
        solar_area += m["area"]
        capacity += m["capacity"]
        if m["isp"]:
            has_engine = True
            engine_isp = max(engine_isp, m["isp"])

    total_mass = round(total_mass, 3)

    # Орбитальная механика
    r = R_EARTH + orbit_data["height"]
    orbital_velocity = math.sqrt(MU / r) / 1000.0
    period_min = 2 * math.pi * math.sqrt(r ** 3 / MU) / 60.0

    # Энергобаланс: средняя за виток генерация (КПД, наведение, тень) против потребления
    shadow = eclipse_fraction(orbit_data["height"])
    power_avg = solar_area * SOLAR_CONSTANT * EFFICIENCY * POINTING * (1 - shadow)
    balance = power_avg - load

    # Тень Земли: пока панели не освещены, всю нагрузку тянет аккумулятор
    eclipse_min = period_min * shadow
    eclipse_wh = load * (period_min / 60.0) * shadow
    battery_need = eclipse_wh * BATTERY_MARGIN / BATTERY_DOD

    # Топливо на манёвры (формула Циолковского, сухая масса — конечная)
    fuel_mass = total_mass * (math.exp(orbit_data["dv"] / (engine_isp * G0)) - 1) if has_engine else 0.0
    wet_mass = total_mass + fuel_mass

    summary = {"mass": total_mass, "energy": round(balance, 1)}

    # 1. Энергобаланс
    if balance < 0:
        return jsonify({
            "success": False,
            "message": (f"❌ Недостаточно энергии: генерация {_ru(power_avg)} Вт < "
                        f"потребление {_ru(load)} Вт (орбита {orbit}). "
                        f"Добавьте солнечные панели или уберите потребителей."),
            **summary
        })

    # 2. Тень Земли: хватит ли батареи
    if capacity < battery_need - 1e-9:
        return jsonify({
            "success": False,
            "message": (f"❌ Батареи не хватит на тень Земли: на орбите {orbit} спутник "
                        f"{_ru(eclipse_min, 0)} мин за виток без Солнца. Нужно {_ru(battery_need)} Вт·ч "
                        f"(запас {round((BATTERY_MARGIN - 1) * 100)}%, разряд не глубже "
                        f"{round(BATTERY_DOD * 100)}%), установлено {_ru(capacity)} Вт·ч. "
                        f"Добавьте аккумуляторы или уберите потребителей."),
            **summary
        })

    # 3. Масса: сухая, затем вместе с топливом
    if total_mass > max_mass:
        return jsonify({
            "success": False,
            "message": f"❌ Превышена макс. масса для типа «{type_ru}» ({max_mass} кг)!",
            **summary
        })

    if wet_mass > max_mass:
        return jsonify({
            "success": False,
            "message": (f"❌ Масса с топливом {_ru(wet_mass)} кг (сухая {_ru(total_mass)} кг + "
                        f"топливо {_ru(fuel_mass)} кг) превышает лимит типа «{type_ru}» — {max_mass} кг!"),
            **summary
        })

    # 4. Проверка зависимостей
    roles_used = {type_modules[m]["role"] for m in modules}
    has_sband = any(m in modules for m in SBAND_IDS)
    has_antenna = "antenna" in roles_used
    has_camera = "camera" in roles_used
    has_uhf = any(m in modules for m in RADIOMODEM_IDS)

    if has_sband and not has_antenna:
        return jsonify({
            "success": False,
            "message": "❌ Приёмопередатчик требует Антенну!",
            **summary
        })

    if has_camera and not has_antenna:
        return jsonify({
            "success": False,
            "message": "❌ Камера требует Антенну для передачи!",
            **summary
        })

    if has_uhf and not has_antenna:
        return jsonify({
            "success": False,
            "message": "❌ Радиомодем требует Антенну!",
            **summary
        })

    # 5. Требования орбиты
    missing = []
    for category, module_list in orbit_requirements[orbit]["required_categories"].items():
        if not any(mod_id in modules for mod_id in module_list):
            missing.append(requirement_labels.get(category, category))

    if missing:
        return jsonify({
            "success": False,
            "message": f"❌ Для орбиты {orbit} не хватает: {', '.join(missing)}!",
            **summary
        })

    # 6. Запуск: выпускатель (тип, масса) и носитель (орбита, грузоподъёмность).
    #    Идёт последним: при тех же данных прежние отказы выглядят как раньше.
    launch = None
    message = f"✅ Успех! Спутник типа «{type_ru}» выведен на орбиту {orbit}: все проверки пройдены!"
    if launch_enabled:
        fail = check_launch(sat_type, type_ru, orbit, wet_mass, launcher_id, deployer_id)
        if fail:
            return jsonify({
                "success": False,
                "message": fail[0],
                "failure": fail[1],
                "mass": round(wet_mass, 1),
                "energy": round(balance, 1)
            })
        lau, dep = launchers_db[launcher_id], deployers_db[deployer_id]
        rec = lau["orbits"][orbit]
        cap = rec["capacity_kg"]
        launch = {
            "launcher": launcher_id, "launcher_name": lau["name"], "launcher_short": lau["short"],
            "deployer": deployer_id, "deployer_name": dep["name"], "deployer_short": dep["short"],
            "capacity_kg": cap, "capacity_kind": rec["kind"],
            "share_pct": round(wet_mass / cap * 100, 2) if cap else None,
            "site_name": site_name
        }
        from_site = f" с космодрома {site_name}" if site_name else ""
        message = (f"✅ Успех! Спутник типа «{type_ru}» доставлен носителем «{lau['short']}»{from_site} на орбиту {orbit} "
                   f"и отделён от выпускателя «{dep['short']}»: все проверки пройдены!")

    margin_pct = (balance / load) * 100 if load > 0 else 0.0

    return jsonify({
        "success": True,
        "message": message,
        "launch": launch,
        "mass": round(wet_mass, 1),
        "energy": round(balance, 1),
        "details": {
            "velocity": round(orbital_velocity, 2),
            "period": round(period_min, 1),
            "fuel_mass": round(fuel_mass, 1),
            "power_avg": round(power_avg, 1),
            "margin_pct": round(margin_pct, 1),
            "eclipse_min": round(eclipse_min, 1),
            "battery_wh": round(capacity, 1),
            "battery_need_wh": round(battery_need, 1)
        },
        "analog": match_analog(sat_type, orbit, wet_mass, modules)
    })


# Без этих файлов сайт откроется «голым» — предупреждаем сразу при старте
for _page in ("start.html", "landing/screen.css", "landing/screen.js", "landing/station.js",
              "start-classic.html", "start.css", "index.html", "style.css", "app.js"):
    if not os.path.exists(os.path.join(BASE_DIR, "static", _page)):
        print(f"⚠️ Нет файла static/{_page} — эта часть сайта не загрузится.")


if __name__ == '__main__':
    # Локальный запуск для разработки: python app.py → http://localhost:5000
    # На хостинге сервер запускает gunicorn (см. gunicorn.conf.py), этот блок там не выполняется.
    try:
        from flask_cors import CORS     # нужен, только если открывать страницы файлом (file://)
        CORS(app)
    except ImportError:
        pass
    app.run(debug=True, port=5000)
