import json
import math
import os
import zlib
from collections import Counter

from flask import Flask, jsonify, request

# Страницы сайта (HTML, CSS, JS, картинки) лежат в папке static/ и отдаются этим же
# сервером: https://адрес/ — лендинг, https://адрес/index.html — конструктор.
# Код сервера и данные (app.py, modules.json) в static/ не кладём — их не должно быть видно снаружи.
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


def load_json(path, what):
    try:
        with open(path, encoding="utf-8") as f:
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


def bad_request(message):
    """Некорректный запрос (отсеивается до расчёта): HTTP 400 в общем формате ответа."""
    return jsonify({
        "success": False,
        "message": message,
        "mass": 0,
        "energy": 0
    }), 400


@app.route('/')
def home():
    return app.send_static_file('start.html')


@app.route('/health')
def health():
    """Проверка для хостинга и для вас: сервер жив, каталог загружен."""
    return jsonify({"status": "ok", "types": list(type_limits), "satellites": len(satellites_db)})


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
            "message": (f"❌ Недостаточно энергии: генерация {power_avg:.1f} Вт < "
                        f"потребление {load:.1f} Вт (орбита {orbit}). "
                        f"Добавьте солнечные панели или уберите потребителей."),
            **summary
        })

    # 2. Тень Земли: хватит ли батареи
    if capacity < battery_need - 1e-9:
        return jsonify({
            "success": False,
            "message": (f"❌ Батареи не хватит на тень Земли: на орбите {orbit} спутник "
                        f"{eclipse_min:.0f} мин за виток без Солнца. Нужно {battery_need:.1f} Вт·ч "
                        f"(запас {round((BATTERY_MARGIN - 1) * 100)}%, разряд не глубже "
                        f"{round(BATTERY_DOD * 100)}%), установлено {capacity:.1f} Вт·ч. "
                        f"Добавьте аккумуляторы или уберите потребителей."),
            **summary
        })

    # 3. Масса: сухая, затем вместе с топливом
    if total_mass > max_mass:
        return jsonify({
            "success": False,
            "message": f"❌ Превышена макс. масса для типа {sat_type} ({max_mass} кг)!",
            **summary
        })

    if wet_mass > max_mass:
        return jsonify({
            "success": False,
            "message": (f"❌ Масса с топливом {wet_mass:.1f} кг (сухая {total_mass:.1f} кг + "
                        f"топливо {fuel_mass:.1f} кг) превышает лимит типа {sat_type} — {max_mass} кг!"),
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

    margin_pct = (balance / load) * 100 if load > 0 else 0.0

    return jsonify({
        "success": True,
        "message": f"✅ Успех! Спутник типа {sat_type} готов к запуску на орбиту {orbit}!",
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
for _page in ("start.html", "start.css", "index.html", "style.css", "app.js"):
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
