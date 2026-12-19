// ====================================================================
//  ORBIT LOGIC — конструктор спутника
//  • Единый каталог modules.json с бэкенда (GET /modules)
//  • Экземпляры модулей (несколько панелей/аккумуляторов)
//  • Установка и снятие модулей по точкам крепления
//  • Физический баланс энергии
// ====================================================================

// === ОФОРМЛЕНИЕ ЭКРАНОВ РЕЗУЛЬТАТА ===
// «Сдержанная» тема (класс theme-calm на body) — приглушённые цвета вместо неона: см. конец style.css.
// Прежний вид не удалён: откройте сайт с ?theme=neon — выбор запомнится в браузере; ?theme=calm возвращает новый.
// Вид по умолчанию для всех — в следующей строке ('neon' — прежний неон, 'calm' — сдержанный).
const DEFAULT_THEME = 'neon';
(function applyTheme() {
    let theme = new URLSearchParams(location.search).get('theme');
    try {
        if (theme === 'calm' || theme === 'neon') localStorage.setItem('orbitlogic.theme', theme);
        else theme = localStorage.getItem('orbitlogic.theme');
    } catch (_) { /* приватный режим: просто берём тему по умолчанию */ }
    document.body.classList.toggle('theme-calm', (theme === 'calm' || theme === 'neon' ? theme : DEFAULT_THEME) === 'calm');
})();

// === БАЗА МОДУЛЕЙ ===
// Единственный источник — modules.json на сервере; клиент получает его через GET /modules
let CATALOG = null;           // полный ответ /modules
let modulesByType = {};       // type -> id -> модуль (поля как в modules.json + maxCopies)

// === СОСТОЯНИЕ ===
let currentSatelliteType = null;
let modulesDB = {};
let installedModules = [];          // массив ID С ПОВТОРАМИ
let moduleMeshes = {};              // uid -> THREE.Group
let instanceSeq = 0;
let selectedOrbit = null;
let ALLOWED_ORBITS = {};          // из modules.json (types.*.orbits)

// === THREE.JS 3D СЦЕНА ===
let scene, camera, renderer, satelliteGroup, autoRotate = true;
let raycaster, mouse;

let is3DInitialized = false;
let assemblyFrame = null;

// === ЗАПРОСЫ К СЕРВЕРУ ===
// Сервер отдаёт и страницы, и API с одного адреса, поэтому путь относительный.
// Если открыть index.html просто файлом (file://), обращаемся к локальному серверу.
const API_BASE = location.protocol === 'file:' ? 'http://localhost:5000' : '';
// Подсказка при отказе сервера: разработчику — как запустить, посетителю сайта — попробовать позже
const SERVER_HINT = location.protocol === 'file:' || location.hostname === 'localhost'
    ? 'Запустите app.py (python app.py) и повторите попытку'
    : 'Попробуйте ещё раз через минуту';

const CALC_TIMEOUT_MS = 8000;

// До окончания загрузки все вызовы одного каталога ждут один и тот же результат.
// После ошибки кнопку «Повторить» можно использовать сразу.
function sharedRequest(load) {
    let pending = null;
    return () => {
        if (!pending) pending = load().finally(() => { pending = null; });
        return pending;
    };
}

async function fetchCatalog(path) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CALC_TIMEOUT_MS);
    try {
        const response = await fetch(API_BASE + path, {signal: ctrl.signal});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

// Для /calculate ответ с ошибкой HTTP тоже может содержать причину отказа.
async function requestCalculation(payload) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CALC_TIMEOUT_MS);
    let res, data;
    try {
        res = await fetch(API_BASE + '/calculate', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
            signal: ctrl.signal
        });
        try {
            data = await res.json();
        } catch (e) {
            if (ctrl.signal.aborted) throw e;
            // Сохраняем отдельное сообщение для ответа, который не удалось разобрать.
        }
    } catch (e) {
        // сеть недоступна, сервер не запущен или не ответил за CALC_TIMEOUT_MS
        return {
            success: false,
            unavailable: true,
            message: 'Сервер расчёта недоступен. Запуск не подтверждён.\n' +
                SERVER_HINT + ' — сборка сохранена.'
        };
    } finally {
        clearTimeout(timer);
    }

    if (data && typeof data === 'object' && typeof data.success === 'boolean') return data;

    return {
        success: false,
        message: `Сервер вернул некорректный ответ (HTTP ${res.status}). Запуск не подтверждён.`
    };
}

// ============================================================
//  КАТАЛОГ: GET /modules (единый modules.json на сервере)
// ============================================================
const CATALOG_CACHE_KEY = 'orbitlogic.catalog.v1';

function cacheGet() {
    try { return JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || 'null'); } catch (_) { return null; }
}
function cacheSet(doc) {
    try { localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(doc)); } catch (_) { /* приватный режим */ }
}

function isCatalog(c) {
    return c && typeof c === 'object' && c.modules && c.types && c.orbits && Array.isArray(c.categories);
}

// Раскладывает каталог по переменным, которыми пользуются склад, телеметрия и экраны
function applyCatalog(c) {
    CATALOG = c;
    modulesByType = {};
    for (const [type, list] of Object.entries(c.modules)) {
        modulesByType[type] = {};
        for (const [id, m] of Object.entries(list)) {
            modulesByType[type][id] = {...m, maxCopies: m.copies || 1};
        }
    }
    orbitPresets = c.orbits;
    typeLimits = {}; busPower = {}; ALLOWED_ORBITS = {};
    for (const [t, v] of Object.entries(c.types)) {
        typeLimits[t] = v.max_mass;
        busPower[t] = v.bus_power;
        ALLOWED_ORBITS[t] = v.orbits;
    }
    refreshTypeCardTexts();
    if (currentSatelliteType) {
        modulesDB = modulesByType[currentSatelliteType] || {};
        buildWarehouse();
        updateTelemetry();
    }
}

// Слово по числу: 1 модуль, 2 модуля, 5 модулей
function ruPlural(n, forms) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return forms[0];
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
    return forms[2];
}

// Цифры на карточках типов берутся из каталога: раньше они были вписаны в index.html и расходились с modules.json
function refreshTypeCardTexts() {
    document.querySelectorAll('.hull-card[data-type]').forEach(card => {
        const type = card.dataset.type;
        const info = CATALOG && CATALOG.types && CATALOG.types[type];
        if (!info) return;
        card.querySelector('[data-stat="max_mass"]').textContent=info.max_mass+' кг';
        card.querySelector('[data-stat="modules"]').textContent=Object.keys(CATALOG.modules[type]).length;
        card.querySelector('[data-stat="orbits"]').textContent=info.orbits.join(' · ');
    });
    document.getElementById('compareHulls').disabled=false;
}

function catalogBanner(text, retry) {
    // Плашка размечена в index.html (#catalogBanner), стили — в style.css
    const el = document.getElementById('catalogBanner');
    if (!el) return;
    el.hidden = !text;
    setText('catalogBannerText', text || '');
    document.getElementById('catalogRetryBtn').hidden = !retry;
}

const loadCatalog = sharedRequest(async () => {
    catalogBanner('⏳ Загружаю каталог модулей…');
    try {
        const c = await fetchCatalog('/modules');
        if (!isCatalog(c)) throw new Error('неверный формат');
        applyCatalog(c);
        cacheSet(c);
        catalogBanner(null);
        return true;
    } catch (e) {
        console.warn('Каталог с сервера не загружен:', e.message);
        const cached = cacheGet();
        if (isCatalog(cached)) {
            applyCatalog(cached);
            catalogBanner('Сервер недоступен — каталог взят из сохранённой копии. Запуск всё равно проверяет сервер.', true);
            return true;
        }
        catalogBanner(`Нет связи с сервером: каталог модулей не загружен. ${SERVER_HINT} — кнопка «Повторить».`, true);
        return false;
    }
});

// ============================================================
//  ВЫБОР ТИПА СПУТНИКА
// ============================================================
let selectionVersion = 0;
async function selectSatelliteType(type) {
    if(currentSatelliteType===type) return missionNav.resume();
    if(installedModules.length && !await missionUI.ask('Сменить корпус?', 'Все модули будут сняты. Если вы сохранили состав, его можно загрузить при возврате к этому корпусу.', 'Сменить корпус')) return;
    const version = ++selectionVersion;
    // Без каталога собирать не из чего: модули, лимиты и орбиты приходят с сервера
    if (!CATALOG || !modulesByType[type]) {
        const ok = await loadCatalog();
        if (!ok || version !== selectionVersion || !modulesByType[type]) return;
    }
    selectedOrbit = selectedSite = selectedLauncher = selectedDeployer = null;
    currentSatelliteType = type;
    missionNav.rememberHull(type);
    modulesDB = modulesByType[type] || {};
    const typeScreen = document.getElementById('typeScreen');
    if (typeScreen) typeScreen.style.display = 'none';
    showAssembly(true);

    const build = () => {
        if (version !== selectionVersion || currentSatelliteType !== type) return;
        let ready=false;
        try { ready=typeof THREE!=='undefined' && init3D(); }
        catch(error){console.warn('3D недоступно',error)}
        if(ready) rebuildSatelliteBase(type);
        else clearSatellite();
        document.getElementById("telemetryOrbitSelect").value="LEO";
        startStudio(type);
        buildWarehouse();
        resize3D();
        updateTelemetry();
        instruments.preview(type);
        assemblyTools.reset();
        orbitView.preview(type);
    };
    requestAnimationFrame(build);
}

// ============================================================
//  THREE.JS ИНИЦИАЛИЗАЦИЯ
// ============================================================
// Возвращает true, когда сцена готова. Вызывать можно сколько угодно раз:
// renderer, обработчики мыши и цикл animate() создаются только один раз.
function init3D() {
    if (is3DInitialized) return true;
    const container = document.getElementById('satellite3d');
    if (!container) return false;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return false;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 1000);
    camera.position.z = 8;
    renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setClearColor(0x000000, 0);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    studioView.light();

    satelliteGroup = new THREE.Group();
    scene.add(satelliteGroup);

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();

    is3DInitialized = true;
    if (!document.hidden) animate();
    return true;
}

function showAssembly(visible) {
    if(!visible) assemblyTools.select(null);
    if(visible) missionNav.enter(1);
    document.getElementById('mainScreen').style.display = visible ? 'grid' : 'none';
    syncAssemblyFrame();
}

function syncAssemblyFrame() {
    const visible = !document.hidden && document.getElementById('mainScreen').style.display !== 'none';
    if (!visible && assemblyFrame !== null) {
        cancelAnimationFrame(assemblyFrame);
        assemblyFrame = null;
    } else if (visible && is3DInitialized && assemblyFrame === null) {
        assemblyFrame = requestAnimationFrame(animate);
    }
}

function animate() {
    assemblyFrame = requestAnimationFrame(animate);
    // Экран сборки скрыт (выбор орбиты, запуск) — не рисуем впустую
    if (renderer && !renderer.domElement.clientWidth) return;
    if (satelliteGroup && autoRotate && !assemblyTools.paused()) {
        satelliteGroup.rotation.y += 0.005;
        satelliteGroup.rotation.x = Math.sin(Date.now() * 0.001) * 0.1;
    }
    if (typeof fitCameraStep === 'function') fitCameraStep();    // models3d.js: плавная подгонка камеры
    if (renderer && scene && camera) {
        partCatalog.orient();
        renderer.render(scene, camera);
        studioView.projectAxes();
    }
}

// ============================================================
//  СКЛАД МОДУЛЕЙ (ПАЛИТРА)
// ============================================================
function buildWarehouse() {
    const warehouse = document.getElementById('partList');
    if (!warehouse) return;
    warehouse.replaceChildren();
    partCatalog.reset();

    // Категории и их порядок — из modules.json; карточка — шаблон #tplModuleCard в index.html
    const cats = {};
    ((CATALOG && CATALOG.categories) || []).forEach(c => { cats[c.id] = c.label; });

    const grouped = {};
    for (const id in modulesDB) {
        const m = modulesDB[id];
        if (!grouped[m.cat]) grouped[m.cat] = [];
        grouped[m.cat].push({id, ...m});
    }

    const tpl = document.getElementById('tplModuleCard');
    for (const catKey in cats) {
        if (!grouped[catKey]) continue;
        const catDiv = document.createElement('div');
        catDiv.className = 'category';
        catDiv.dataset.cat=catKey;
        catDiv.innerHTML = `
      <button class="category-header" aria-expanded="true" onclick="toggleCategory(this)">
        <h3></h3>
        <span class="toggle-btn"></span>
      </button>
      <div class="category-content"></div>`;
        catDiv.querySelector('h3').textContent = cats[catKey].replace(/^\S+ /,'');
        const content = catDiv.querySelector('.category-content');

        grouped[catKey].forEach(mod => {
            const card = tpl.content.firstElementChild.cloneNode(true);
            card.dataset.module = mod.id;
            const img = card.querySelector('.module-img');
            partCatalog.picture(img,mod.id);
            card.querySelector('.name').textContent = mod.name;
            card.querySelector('.stats').textContent = moduleShortStats(mod);

            const info = card.querySelector('.module-info-btn');
            info.addEventListener('click', e => { e.stopPropagation(); openModuleInfo(mod.id); });
            info.addEventListener('mousedown', e => e.stopPropagation());

            card.addEventListener('dragstart', e => {
                card.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('text/plain', mod.id);
            });
            card.addEventListener('dragend', () => card.classList.remove('dragging'));
            wireCard(card,mod);
            content.appendChild(card);
        });
        warehouse.appendChild(catDiv);
    }
    refreshWarehouseBadges();
}

// Короткая строка характеристик под названием модуля
function moduleShortStats(m) {
    const parts = [`${fmt(m.mass, 2)} кг`];
    if (m.area > 0) parts.push(`☀ ${fmt(m.area, 2)} м²`);
    if (m.capacity > 0) parts.push(`🔋 ${m.capacity} Вт·ч`);
    if (m.power > 0) parts.push(`⚡ ${fmt(m.power)} Вт`);
    return parts.join(' · ').replace(/(☀|🔋|⚡) /gu,'');
}

function refreshWarehouseBadges() {
    document.querySelectorAll('.module-card').forEach(card => {
        const id = card.dataset.module;
        const mod = modulesDB[id];
        if (!mod) return;
        const n = installedModules.filter(m => m === id).length;
        const add=card.querySelector('.quick');
        if(add) add.disabled=n>=mod.maxCopies;
        card.classList.toggle('maxed', n >= mod.maxCopies);
        card.classList.toggle('installed', n > 0);
    });
    updateManifest();
    if (document.getElementById('moduleDialog')?.open) refreshModuleInfoCount();
}

// ============================================================
//  ОКНО «О МОДУЛЕ» (кнопка «!» на карточке склада)
// ============================================================
let moduleInfoId = null;

let moduleInfoUid = null;
function openModuleInfo(id,uid=null) {
    moduleInfoUid=uid;
    const m = modulesDB[id];
    const dlg = document.getElementById('moduleDialog');
    if (!m || !dlg) return;
    moduleInfoId = id;
    const img = document.getElementById('mdImage');
    partCatalog.picture(img,id);
    img.alt = m.name;
    const cat = ((CATALOG && CATALOG.categories) || []).find(c => c.id === m.cat);
    setText('mdCategory', cat ? cat.label.replace(/^\S+ /,'') : '');
    setText('mdName', uid ? assemblyTools.label(uid) : m.name);
    setText('mdDescription', m.description || 'Описание пока не добавлено.');

    // Характеристики — те же числа, что идут в расчёт
    const orbit=document.getElementById('telemetryOrbitSelect').value;
    const specs = [['Масса', `${fmt(m.mass, 2)} кг`]];
    if (m.area > 0) specs.push(['Площадь панелей', `${fmt(m.area, 2)} м²`],
        ['Генерация на '+orbit, `≈ ${fmt(m.area * SOLAR_CONSTANT * EFFICIENCY * POINTING * (1 - eclipseFraction(orbitPresets[orbit].height)), 0)} Вт в среднем`]);
    if (m.capacity > 0) specs.push(['Ёмкость', `${m.capacity} Вт·ч`]);
    if (m.power > 0) specs.push(['Потребление', `${fmt(m.power)} Вт`]);
    if (m.isp > 0) specs.push(['Удельный импульс', `${m.isp} с`]);
    specs.push(['Можно поставить', `до ${m.maxCopies} шт.`]);
    document.getElementById('mdSpecs').replaceChildren(...specs.flatMap(([k, v]) => {
        const dt = document.createElement('dt'); dt.textContent = k;
        const dd = document.createElement('dd'); dd.textContent = v;
        return [dt, dd];
    }));

    refreshModuleInfoCount();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

function refreshModuleInfoCount() {
    const m = modulesDB[moduleInfoId];
    if (!m) return;
    const n = installedModules.filter(x => x === moduleInfoId).length;
    partCatalog.detail(moduleInfoId,n);
    setText('mdCount', `Установлено: ${n} из ${m.maxCopies}`);
    document.getElementById('mdRemove').hidden = !n;
    const btn = document.getElementById('mdInstall');
    btn.disabled = n >= m.maxCopies;
    btn.textContent = n >= m.maxCopies ? 'Достигнут лимит' : 'Установить на спутник';
}

function closeModuleInfo() {
    const dlg = document.getElementById('moduleDialog');
    if (dlg && dlg.open) dlg.close ? dlg.close() : dlg.removeAttribute('open');
}

function setupModuleDialog() {
    const dlg = document.getElementById('moduleDialog');
    if (!dlg) return;
    // клик по затемнённому фону вокруг окна закрывает его
    dlg.addEventListener('click', e => { if (e.target === dlg) closeModuleInfo(); });
    document.getElementById('mdInstall').addEventListener('click', () => {
        if (!modulesDB[moduleInfoId]) return;
        installModule(moduleInfoId);
        refreshModuleInfoCount();
    });
}

// ============================================================
//  ОЧИСТКА СЦЕНЫ (освобождаем память GPU)
// ============================================================
function disposeObject(obj) {
    obj.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose());
    });
}

// Убирает с группы корпус и все модули и освобождает их геометрии/материалы
function clearSatellite() {
    assemblyTools.reset();
    if (satelliteGroup) {
        while (satelliteGroup.children.length > 0) {
            const child = satelliteGroup.children[0];
            satelliteGroup.remove(child);
            disposeObject(child);
        }
    }
    moduleMeshes = {};
    installedModules = [];
    if (typeof resetModuleSlots === 'function') resetModuleSlots();   // models3d.js: все точки крепления снова свободны
}

// ============================================================
//  DRAG & DROP
// ============================================================
function setupDragDrop() {
    const c = document.getElementById('satellite3d');
    if (!c) return;
    c.addEventListener('dragover', e => {
        if(!assemblyTools.dragId()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        assemblyTools.target(e);
    });
    c.addEventListener('dragleave', e => { if(!c.contains(e.relatedTarget)) assemblyTools.hideTarget(); });
    c.addEventListener('drop', e => {
        e.preventDefault();
        const moduleId = assemblyTools.dragId();
        const mount = assemblyTools.target(e);
        assemblyTools.drag(null);
        if(mount) return installModule(moduleId,mount,true);
        if (!moduleId || !modulesDB[moduleId]) return;
        if(!is3DInitialized) return installModule(moduleId);
        const rect = c.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(satelliteGroup.children, true);
        // Точка попадания — в мировых координатах, а точки крепления заданы в системе спутника
        const point = hits.length ? satelliteGroup.worldToLocal(hits[0].point.clone()) : null;
        installModule(moduleId, point, hits.length > 0);
    });
}

// ============================================================
//  УСТАНОВКА / УДАЛЕНИЕ МОДУЛЕЙ (ЭКЗЕМПЛЯРЫ)
// ============================================================
// snap — модуль бросили на спутник: ставим в ближайшую свободную точку крепления своей зоны.
// Без snap (кнопка «Установить») берётся первая свободная. Форму и место считает models3d.js.
function installModule(moduleId, position, snap) {
    const mod = modulesDB[moduleId];
    if (!mod) return;
    const n = installedModules.filter(m => m === moduleId).length;
    if (n >= mod.maxCopies) {
        toast(`${mod.name}: предел установки ${mod.maxCopies} шт.`);
        return;
    }

    const uid = moduleId+'#'+(++instanceSeq);
    const before=assemblyTools.snapshot();
    if (!attachInstance(uid,position,snap)) return;
    assemblyTools.changed(before,'Установлен модуль «'+mod.name+'»');
}

function attachInstance(uid,position,snap,slot) {
    const id=uid.split('#')[0];
    if(!is3DInitialized){
        moduleMeshes[uid]=null;
        return true;
    }
    const placed=placeModule(uid,id,modulesDB[id],position,snap,slot);
    if(!placed) return false;
    const mesh=placed.mesh;
    mesh.userData.uid=uid;
    studioView.shade(mesh);
    satelliteGroup.add(mesh);
    moduleMeshes[uid]=mesh;
    animateAttach(mesh);
    return true;
}

function detachInstance(uid){
    const mesh=moduleMeshes[uid];
    if(mesh){
        satelliteGroup.remove(mesh);
        disposeObject(mesh);
        releaseModuleSlot(uid);
    }
    delete moduleMeshes[uid];
}

function removeModuleByUid(uid) {
    if (!Object.hasOwn(moduleMeshes,uid)) return;
    const before=assemblyTools.snapshot();
    const label=assemblyTools.label(uid);
    assemblyTools.select(null);
    detachInstance(uid);
    assemblyTools.changed(before,'Снят модуль «'+label+'»');
}

function toast(msg) { missionUI.notify(msg); }

// ============================================================
//  3D МОДЕЛИ МОДУЛЕЙ — см. models3d.js (buildModuleModel / placeModule)
// ============================================================

function animateAttach(mesh) {
    if(matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const end=mesh.position.clone(), size=mesh.scale.clone();
    const direction=mesh.userData.normal;
    const start=performance.now();
    function step(now){
        if(!mesh.parent) return;
        const remaining=Math.max(0,1-(now-start)/310)**3;
        mesh.scale.copy(size).multiplyScalar(1-.32*remaining);
        if(direction) mesh.position.copy(end).addScaledVector(direction,.26*remaining);
        if(remaining) requestAnimationFrame(step);
        else requestFit();
    }
    step(start);
}

// ============================================================
//  ТЕЛЕМЕТРИЯ (ФИЗИЧЕСКИЙ БАЛАНС)
//  Формулы и константы совпадают с calculate() в app.py — менять только синхронно.
// ============================================================
const MU = 3.986e14, R_EARTH = 6371000, G0 = 9.80665, SOLAR_CONSTANT = 1361;
const EFFICIENCY = 0.28, POINTING = 0.85;
const BATTERY_MARGIN = 1.25;   // запас по ёмкости аккумулятора на тень (+25%)
const BATTERY_DOD = 0.8;       // допустимая глубина разряда (не глубже 80% ёмкости)
// Орбиты, лимиты масс и потребление платформы приходят из modules.json (applyCatalog)
let orbitPresets = {};
let typeLimits = {};
let busPower = {};

// Доля витка в тени Земли для круговой орбиты (худший случай: Солнце в плоскости орбиты).
// LEO 400 км ≈ 39%, MEO ≈ 8%, GEO ≈ 5%.
function eclipseFraction(heightM) {
    return Math.asin(R_EARTH / (R_EARTH + heightM)) / Math.PI;
}

// Чистый расчёт без обращения к DOM (им же проверяется совпадение с сервером)
function computeTelemetry(type, moduleIds, db, orbitKey) {
    let dryMass = 0, load = busPower[type] || 0, area = 0, capacity = 0, count = 0;
    let hasEngine = false, engineIsp = 300;

    moduleIds.forEach(id => {
        const m = db[id];
        if (!m) return;
        dryMass += m.mass;
        load += (m.power || 0);
        area += (m.area || 0);
        capacity += (m.capacity || 0);
        if (m.isp) {
            hasEngine = true;
            engineIsp = Math.max(engineIsp, m.isp);
        }
        count++;
    });

    const od = orbitPresets[orbitKey] || orbitPresets.LEO;
    if (!od) return null;   // каталог ещё не загружен
    const r = R_EARTH + od.height;
    const periodMin = 2 * Math.PI * Math.sqrt(r ** 3 / MU) / 60;
    const velocity = Math.sqrt(MU / r) / 1000;

    // Энергия: средняя за виток генерация против потребления
    const shadow = eclipseFraction(od.height);
    const pAvg = area * SOLAR_CONSTANT * EFFICIENCY * POINTING * (1 - shadow);

    // Тень Земли: пока панели не освещены, всю нагрузку тянет аккумулятор
    const eclipseMin = periodMin * shadow;
    const eclipseWh = load * (periodMin / 60) * shadow;
    const needCap = eclipseWh * BATTERY_MARGIN / BATTERY_DOD;

    // Топливо на манёвры (Циолковский, сухая масса — конечная) и масса с ним
    const fuel = hasEngine ? dryMass * (Math.exp(od.dv / (engineIsp * G0)) - 1) : 0;
    const wetMass = dryMass + fuel;
    const limit = typeLimits[type];

    return {
        count, dryMass, load, area, capacity, periodMin, velocity, shadow, pAvg,
        balance: pAvg - load, eclipseMin, needCap, batteryOk: capacity >= needCap - 1e-9,
        fuel, wetMass, limit, overLimit: limit !== undefined && wetMass > limit
    };
}

// === ПАНЕЛЬ ТЕЛЕМЕТРИИ ===
function updateTelemetry() {
    const select = document.getElementById('telemetryOrbitSelect');
    // Недоступные типу орбиты нельзя выбрать и в телеметрии
    const allowedOrbits = ALLOWED_ORBITS[currentSatelliteType] || [];
    if (select && allowedOrbits.length) {
        [...select.options].forEach(o => { o.disabled = !allowedOrbits.includes(o.value); });
        if (!allowedOrbits.includes(select.value)) select.value = allowedOrbits[0];
    }
    const orbitKey = select?.value || 'LEO';
    const t = computeTelemetry(currentSatelliteType, installedModules, modulesDB, orbitKey);
    if (!t) return;

    if(!currentSatelliteType) return;
    instruments.render(orbitKey,t);
    renderRequirements(orbitKey,t);
}

// ============================================================
//  UI: КАТЕГОРИИ / ЭКРАНЫ
// ============================================================
function toggleCategory(header) {
    header.setAttribute('aria-expanded',String(!header.nextElementSibling.classList.toggle('collapsed')));
    header.querySelector('.toggle-btn').classList.toggle('rotated');
}

function resize3D() {
    if (!renderer || !camera) return;
    const c = document.getElementById('satellite3d');
    if (!c) return;
    const w = c.clientWidth, h = c.clientHeight;
    if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
    }
}

function showOrbitScreen() {
    if (installedModules.length === 0) {
        toast('Сначала установите модули из каталога.');
        return;
    }
    showAssembly(false);
    window.Cosmo?.preloadPhotos();
    document.getElementById('orbitScreen').style.display = 'flex';
    missionNav.enter(2);
    orbitView.open();
}

function backToAssembly() {
    document.getElementById('orbitScreen').style.display = 'none';
    if(selectedOrbit) {
        document.getElementById('telemetryOrbitSelect').value=selectedOrbit;
        updateTelemetry();
    }
    showAssembly(true);
    setTimeout(resize3D, 100);
}

function selectOrbit(orbit) {
    const allowed = (ALLOWED_ORBITS[currentSatelliteType] || []).includes(orbit);
    if (!allowed) {
        toast('Эта орбита недоступна для выбранного типа');
        return;
    }
    if(orbit!==selectedOrbit) selectedSite=null;
    selectedOrbit = orbit;
    orbitView.update();
}

// ============================================================
//  НОСИТЕЛЬ И ВЫПУСКАТЕЛЬ (данные: GET /launchers ← launchers.json)
//  Спутник сам на орбиту не выходит: его везёт ракета-носитель, а от ракеты отделяет выпускатель.
//  Подходит ли выпускатель типу и массе спутника и достаёт ли ракета до орбиты — решает сервер
//  (check_launch в app.py). Здесь выбор, подсказки и 3D-показ; подсказки проверку сервера не заменяют.
// ============================================================
let LAUNCH = null;                          // ответ /launchers; {enabled: false} — на сервере нет launchers.json
let selectedLauncher = null, selectedDeployer = null;
let selectedSite = null;                    // id космодрома, выбранного на глобусе (cosmo.js); null — без космодрома
let carrierMass = 0;                        // масса спутника с топливом: для подсказок на карточках
const KIND_RU = {document: 'документ', estimate: 'оценка', flown: 'реальные пуски', inferred: 'вывод'};
const KIND_TITLE = {
    document: 'Цифра взята из документа или справочника со ссылкой',
    estimate: 'Оценка: цифра есть в источнике, но версия ракеты или год не указаны',
    flown: 'Цифры нет, но ракета реально выводила аппараты на эту орбиту',
    inferred: 'Это вывод из соседних цифр, а не данные источника'
};

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}

const loadLaunchers = sharedRequest(async () => {
    try {
        const d = await fetchCatalog('/launchers');
        if (!d || typeof d.enabled !== 'boolean') throw new Error('неверный формат');
        LAUNCH = d;
    } catch (e) {
        console.warn('Носители с сервера не загружены:', e.message);
    }
    return LAUNCH;
});

// ракеты выбранного космодрома; без космодрома — все
function siteName() {
    const c = selectedSite && LAUNCH && LAUNCH.cosmodromes && LAUNCH.cosmodromes[selectedSite];
    return c ? c.name : null;
}
function availableLaunchers() {
    const name = siteName();
    return Object.fromEntries(Object.entries(LAUNCH.launchers).filter(([, l]) => !name || l.sites.includes(name)));
}

// «Далее» на экране орбиты: сначала Земля и космодром (если они есть в данных), затем носитель
async function proceedFromOrbit() {
    if (!selectedOrbit) return;
    if (!LAUNCH) {
        const btn = document.getElementById('flyBtn');
        btn.disabled = true;
        const visit=missionNav.visit;
        await loadLaunchers();
        if(visit!==missionNav.visit) return;
        btn.disabled = !selectedOrbit;
    }
    if (!LAUNCH) { toast('Не удалось загрузить носители. ' + SERVER_HINT); return; }
    if (!LAUNCH.enabled) { launchSatellite(); return; }
    if (LAUNCH.cosmodromes && LAUNCH.globe && window.Cosmo) { Cosmo.open(selectedSite); return; }
    showCarrierScreen();
}

function showCarrierScreen() {
    missionNav.enter(4);
    document.getElementById('orbitScreen').style.display = 'none';
    const screen = document.getElementById('carrierScreen');
    screen.style.display = 'flex';
    screen.scrollTop = 0;

    const t = computeTelemetry(currentSatelliteType, installedModules, modulesDB, selectedOrbit);
    carrierMass = t ? t.wetMass : 0;
    carrierView.start();

    // выпускатель, рассчитанный на этот тип спутника, выбираем сразу; носитель выбирает игрок
    const ids = Object.keys(LAUNCH.deployers);
    selectedDeployer = selectedDeployer || ids.find(id => LAUNCH.deployers[id].fits.includes(currentSatelliteType)) || ids[0];
    if(!availableLaunchers()[selectedLauncher]) selectedLauncher=null;

    renderDeployerTabs();
    renderLauncherCards();
    document.getElementById('carrierRules').replaceChildren(...(LAUNCH.game_rules || []).map(r => el('li', '', r)));
    document.getElementById('stageLabBtn').hidden = !(window.StageLab && LAUNCH.ascent);
    setupRocketScene();                 // справа — все четыре ракеты в одном масштабе, пока носитель не выбран
    renderRocketData(null);
    updateRocketButtons();

    const view = document.getElementById('deployerView');
    const ok = window.DeployerScene && DeployerScene.mount(view);
    document.getElementById('deployerFallback').hidden = !!ok;
    document.getElementById('deployerPlay').hidden = !ok;
    if (ok) {
        DeployerScene.onState = updatePlayButton;
        DeployerScene.start();
    }
    selectDeployer(selectedDeployer);
    if(selectedLauncher) selectLauncher(selectedLauncher);
}

// 3D-сцены экрана носителя рисуются, только пока он на виду
function stopCarrierScenes() {
    if (window.DeployerScene) DeployerScene.stop();
    if (window.RocketScene) RocketScene.stop();
}

function backToOrbit() {
    stopCarrierScenes();
    if (selectedSite && window.Cosmo) { Cosmo.open(selectedSite); return; }       // возвращаемся к космодрому на глобусе
    document.getElementById('carrierScreen').style.display = 'none';
    document.getElementById('orbitScreen').style.display = 'flex';
}

function renderDeployerTabs() {
    document.getElementById('deployerTabs').replaceChildren(...Object.entries(LAUNCH.deployers).map(([id, d]) => {
        const fits = d.fits.includes(currentSatelliteType);
        const b = el('button', 'deployer-tab' + (fits ? ' fits' : ''));
        b.type = 'button';
        b.dataset.id = id;
        b.setAttribute('aria-pressed', 'false');
        const names={cubesat_container:'Контейнер',ring_adapter:'Кольцо',spring_pusher:'Толкатели'};
        b.append(el('span','dt-name',names[id]||d.short),el('span','dt-for',d.fits_text));
        b.title=d.name;
        b.setAttribute('aria-label',d.short+' · '+d.fits_text);
        b.onclick = () => selectDeployer(id);
        return b;
    }));
}

function selectDeployer(id) {
    const d = LAUNCH.deployers[id];
    if (!d) return;
    selectedDeployer = id;
    document.querySelectorAll('.deployer-tab').forEach(b => {
        const on = b.dataset.id === id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on);
    });

    const fit = document.getElementById('deployerFit');
    const typeOk = d.fits.includes(currentSatelliteType), massOk = carrierMass <= d.max_mass_kg;
    fit.className = 'deployer-fit ' + (typeOk && massOk ? 'ok' : 'bad');
    fit.textContent=!typeOk ? 'Не подходит. Нужен корпус «'+d.fits_text+'».'
        : !massOk ? 'Превышен лимит '+fmt(d.max_mass_kg)+' кг. Спутник весит '+fmt(carrierMass,3)+' кг.'
        : 'Совместим · '+fmt(carrierMass,3)+' кг из '+fmt(d.max_mass_kg)+' кг';
    setText('deviceName',d.name);
    setText('deployerSummary', d.summary);
    const facts = d.facts.map(f => el('li', '', f));
    facts.unshift(el('li', 'deployer-kind ' + d.kind, d.kind === 'standard' ? 'Опирается на стандарт' : 'Упрощение игры'));
    document.getElementById('deployerFacts').replaceChildren(...facts);

    if (window.DeployerScene && DeployerScene.mount(document.getElementById('deployerView'))) DeployerScene.show(id);
    updatePlayButton(window.DeployerScene ? DeployerScene.state : 'idle');
    updateCarrierSummary();
}

function updatePlayButton(state) {
    const b = document.getElementById('deployerPlay');
    if (!b) return;
    b.disabled = state === 'playing';
    b.dataset.state=state;
    b.textContent = state === 'playing' ? 'Идёт отделение…' : state === 'done' ? 'Повторить отделение' : 'Показать отделение';
}

function playSeparation() {
    if (!window.DeployerScene) return;
    if (DeployerScene.state === 'done') DeployerScene.reset();
    DeployerScene.separate();
}

function renderLauncherCards() {
    document.getElementById('launcherCards').replaceChildren(...Object.entries(availableLaunchers()).map(([id, l]) => {
        const card = el('div', 'launcher-card' + (id === selectedLauncher ? ' selected' : ''));
        card.dataset.id = id;
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-pressed',String(id===selectedLauncher));
        card.onclick = e => { if (!e.target.closest('.src-link')) selectLauncher(id); };
        card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectLauncher(id); } };

        // карточка короткая: подробности о выбранной ракете — в панели под 3D (renderRocketData)
        const head = el('div', 'lc-head');
        head.append(el('h3', '', l.short), el('span', 'lc-class ' + l.class, l.class));
        card.append(head);
        card.title=l.name;
        if(l.upper_stage)card.append(el('span','lc-upper',l.upper_stage));

        // грузоподъёмность на выбранную орбиту
        const rec = l.orbits[selectedOrbit];
        const cap = el('div', 'lc-cap');
        if (!rec) {
            cap.classList.add('none');
            cap.append(el('b', '', `На ${selectedOrbit} не выводит`));
        } else {
            const line = el('div', 'lc-cap-line');
            const num = rec.capacity_kg != null ? `до ${fmt(rec.capacity_kg, 0)} кг` : 'масса не указана';
            const badge = el('span', 'lc-badge ' + rec.kind, KIND_RU[rec.kind] || rec.kind);
            badge.title = KIND_TITLE[rec.kind] || '';
            line.append(el('b', '', num), badge);
            cap.append(line);
            if (rec.capacity_kg != null && carrierMass > 0) {
                const share = carrierMass / rec.capacity_kg;
                const bar = el('div', 'lc-bar' + (share > 1 ? ' over' : ''));
                const fill = el('i');
                fill.style.width = Math.min(100,share*100)+'%';
                bar.append(fill);
                cap.append(bar, el('span', 'lc-note', share > 1 ? `Спутник тяжелее: ${fmt(carrierMass)} кг из ${fmt(rec.capacity_kg, 0)} кг`
                    : `Доля спутника · ${fmt(share * 100, share < 0.01 ? 2 : 1)}%`));
            }
            if (rec.capacity_kg != null && rec.site && siteName() && rec.site !== siteName()) {
                cap.append(el('span', 'lc-note other-site', `Данные для площадки «${rec.site}»`));
            }
        }
        card.append(cap);
        return card;
    }));
}

function selectLauncher(id) {
    selectedLauncher = id;
    document.querySelectorAll('.launcher-card').forEach(c=>{
        const active=c.dataset.id===id;
        c.classList.toggle('selected', active);
        c.setAttribute('aria-pressed', String(active));
    });
    if (rocketsReady() && RocketScene.has(id)) RocketScene.show(id);
    renderRocketData(id);
    updateRocketButtons();
    updateCarrierSummary();
}

// ============================================================
//  РАКЕТА СБОКУ: 3D (rockets3d.js) и настоящие цифры о ней (launchers.json → vehicle)
// ============================================================
const FUEL_RU = {kerolox: 'керосин + кислород', heptyl: 'гептил + азотный тетраоксид'};
const num = (x, d = 2) => fmt(x, d);

function rocketsReady() {
    return !!(window.RocketScene && document.querySelector('#rocketView canvas'));
}

function setupRocketScene() {
    const view = document.getElementById('rocketView');
    const ok = !!(window.RocketScene && RocketScene.mount(view));
    document.getElementById('rocketFallback').hidden = ok;
    document.getElementById('rocketTools').hidden = !ok;
    if (ok) {
        RocketScene.onPickRocket = id => selectLauncher(id);
        RocketScene.onPickStage = key => selectStage(key);
        RocketScene.setData(availableLaunchers());
        setText('rocketAllBtn', `Все ${Object.keys(availableLaunchers()).length} в масштабе`);
        RocketScene.showAll();
        RocketScene.start();
    }
}

function updateRocketButtons() {
    const all = document.getElementById('rocketAllBtn'), stages = document.getElementById('rocketStagesBtn');
    if (!all || !stages) return;
    carrierView.sync();
    if(!rocketsReady())return;
    all.classList.toggle('active', RocketScene.mode === 'all');
    stages.disabled = !selectedLauncher;
    stages.classList.toggle('active', RocketScene.exploded);
    stages.textContent = RocketScene.exploded ? 'Собрать обратно' : 'Разобрать по ступеням';
    setText('rocketCaption', RocketScene.mode === 'all' ? 'Выберите ракету на модели или в списке'
        : RocketScene.exploded ? 'Нажмите на подпись, чтобы узнать о ступени' : 'Потяните, чтобы повернуть модель');
}

function showAllRockets() {
    if (!rocketsReady()) return;
    RocketScene.showAll();
    renderRocketData(null);
    updateRocketButtons();
}

function toggleStages() {
    if (!rocketsReady() || !selectedLauncher) return;
    const wasAll = RocketScene.mode === 'all';
    if (wasAll) { RocketScene.show(selectedLauncher); renderRocketData(selectedLauncher); }
    const on = wasAll || !RocketScene.exploded;
    RocketScene.explode(on);
    if (!on) selectStage(null);
    updateRocketButtons();
}

// Открыть в списке нужную ступень и подсветить её в 3D (повторный выбор закрывает)
function selectStage(key) {
    const rows = [...document.querySelectorAll('.rk-stage')];
    const row = rows.find(r => r.dataset.key === key);
    const open = !!row && !row.classList.contains('open');
    rows.forEach(r => {
        const on = open && r === row;
        r.classList.toggle('open', on);
        r.querySelector('.rk-stage-body').hidden = !on;
        r.querySelector('.rk-stage-head').setAttribute('aria-expanded', on);
    });
    if(open)carrierView.stage(row);
    if (!rocketsReady()) return;
    if (open && RocketScene.mode === 'one' && !RocketScene.exploded) RocketScene.explode(true);
    RocketScene.highlight(open ? key : null);
    updateRocketButtons();
}

// «Почему ракете нужны ступени» (stagelab.js): открывается на выбранной ракете
function openStageLab() {
    if (window.StageLab && LAUNCH && LAUNCH.enabled) StageLab.open(selectedLauncher, LAUNCH);
}

const twr = v => v.liftoff_thrust_tf / v.liftoff_mass_t;     // тяговооружённость: тяга (тс) на вес (т)

// Панель под ракетой: без выбора — сравнение всех четырёх, с выбором — паспорт ракеты и её ступени
function renderRocketData(id) {
    const box = document.getElementById('rocketData');
    if (!box || !LAUNCH || !LAUNCH.enabled) return;
    const l = id && LAUNCH.launchers[id];
    if (!l || !l.vehicle) { box.replaceChildren(...rocketCompare()); return; }
    const v = l.vehicle;

    const head = el('div', 'rk-head');
    head.append(el('h3', '', l.name), el('p', '', l.tagline));

    const stats = el('div', 'rk-stats');
    [['Высота', `${num(v.height_m, 1)} м`, ''], ['Стартовая масса', `${num(v.liftoff_mass_t, 0)} т`, ''],
        ['Тяга у Земли', `${num(v.liftoff_thrust_tf, 0)} тс`, ''], ['Тяга / вес', num(twr(v)), `${num(v.liftoff_thrust_tf, 0)} ÷ ${num(v.liftoff_mass_t, 0)}`]
    ].forEach(([k, val, sub]) => {
        const tile = el('div', 'rk-stat');
        tile.append(el('span', '', k), el('b', '', val));
        if (sub) tile.append(el('small', '', sub));
        stats.append(tile);
    });
    const why = el('p', 'rk-explain', `На старте двигатели толкают с силой ${num(v.liftoff_thrust_tf, 0)} тс, а ракета весит ${num(v.liftoff_mass_t, 0)} т. ` +
        `Тяга больше веса в ${num(twr(v))} раза, поэтому ракета отрывается от стола. Будь это число меньше 1, она бы не взлетела.`);

    const rec = l.orbits[selectedOrbit];
    const otherSite = rec && rec.site && siteName() && rec.site !== siteName() ? ` Это цифра для площадки «${rec.site}»: для площадки «${siteName()}» в источниках её нет.` : '';
    const orbit = el('p', 'rk-orbit' + (rec ? '' : ' none'), rec ? `Цифра для ${selectedOrbit}: ${rec.basis}${otherSite}` : `На ${selectedOrbit} не выводит. ${l.unreachable_note || ''}`);

    const meta = el('dl', 'rk-meta');
    [['Старт', l.sites.join(', ')], ['Разгонный блок', l.upper_stage],
        ['Обтекатель', l.fairing.diameter_m ? `Ø ${num(l.fairing.diameter_m)} м` : 'размер не указан в источнике'],
        ['Как устроена', v.layout_fact]
    ].forEach(([k, val]) => { if (val) meta.append(el('dt', '', k), el('dd', '', val)); });

    const legend = el('div', 'rk-legend');
    legend.append(el('h4', '', 'Ступени'));
    [...new Set(v.stages.map(s => s.fuel))].forEach(f => legend.append(el('span', 'rk-fuel ' + f, FUEL_RU[f])));

    const list = el('div', 'rk-stages');
    v.stages.forEach(s => list.append(stageRow(s)));

    const note = el('p', 'rk-note', 'Удельный импульс показывает, насколько экономен двигатель: чем он больше, тем меньше топлива нужно на тот же разгон. ' +
        'Доля топлива — какая часть массы ступени сгорает по дороге.' + [v.height_note, v.mass_note].filter(Boolean).map(t => ' ' + t).join(''));
    const src = el('button', 'src-link', 'Откуда эти цифры');
    src.type = 'button';
    src.onclick = () => openLauncherSources(id);

    box.replaceChildren(head, stats, why, orbit, meta, legend, list, note, src);
}

function stageRow(s) {
    const row = el('div', 'rk-stage');
    row.dataset.key = s.key;
    const head = el('button', 'rk-stage-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    head.append(el('i', 'rk-dot ' + s.fuel), el('span', 'rk-stage-title', s.title), el('span', 'rk-stage-engine', (s.count ? `${s.count} шт. · ` : '') + s.engines));
    head.onclick = () => selectStage(s.key);

    const body = el('dl', 'rk-stage-body');
    body.hidden = true;
    const add = (k, val) => { if (val) body.append(el('dt', '', k), el('dd', '', val)); };
    add('Топливо', s.propellant);
    add('Тяга', s.thrust);
    add('Удельный импульс', s.isp);
    add('Время работы', s.burn_s ? `${num(s.burn_s)} с` : '');
    const length = s.length_m !== undefined ? `длина ${num(s.length_m)} м` : 'длина в источнике не названа';
    const width = s.diameter_m !== undefined ? `диаметр ${num(s.diameter_m)} м` : 'диаметр не назван';
    add('Размер', `${length}, ${width}`);
    const mass = [s.full_t ? `с топливом ${num(s.full_t, 3)} т` : '', s.dry_t ? `пустая ${num(s.dry_t, 3)} т` : ''].filter(Boolean).join(', ');
    add('Масса' + (s.count ? ' одного блока' : ''), mass);
    if (s.full_t && s.dry_t) add('Доля топлива', `${num((s.full_t - s.dry_t) / s.full_t * 100, 1)}% = (${num(s.full_t, 3)} − ${num(s.dry_t, 3)}) ÷ ${num(s.full_t, 3)}`);
    add('Интересно', s.fact);
    add('Оговорка', s.note);
    const source = LAUNCH.sources[s.source];
    if (source && /^https:\/\//.test(source.url)) {
        const a = el('a', '', source.title + ' ↗');
        a.href = source.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        const dd = el('dd');
        dd.append(a);
        body.append(el('dt', '', 'Источник'), dd);
    }
    row.append(head, body);
    return row;
}

function rocketCompare() {
    const table = el('table', 'rk-compare');
    const header = el('tr');
    ['Ракета', 'Высота, м', 'Масса, т', 'Тяга, тс', 'Тяга / вес'].forEach(t => header.append(el('th', '', t)));
    table.append(header);
    Object.entries(availableLaunchers()).forEach(([id, l]) => {
        if (!l.vehicle) return;
        const v = l.vehicle, tr = el('tr', id === selectedLauncher ? 'selected' : '');
        tr.tabIndex = 0;
        tr.onclick = () => selectLauncher(id);
        tr.onkeydown = e => { if (e.key === 'Enter') selectLauncher(id); };
        [l.short, num(v.height_m, 1), num(v.liftoff_mass_t, 0), num(v.liftoff_thrust_tf, 0), num(twr(v))].forEach(t => tr.append(el('td', '', t)));
        table.append(tr);
    });
    return [el('h4', 'rk-compare-title', siteName() ? `Ракеты космодрома «${siteName()}» в цифрах` : 'Четыре ракеты в цифрах'), table,
        el('p', 'rk-explain', 'Чтобы взлететь, тяге нужно быть больше веса ракеты: «тяга / вес» должна быть больше 1. ' +
            'Почти всё, что вы видите на картинке, это топливо. Выберите ракету и разберите её по ступеням.')];
}

function updateCarrierSummary() {
    const fly = document.getElementById('carrierFlyBtn'), box = document.getElementById('carrierSummary');
    if (!fly || !box || !LAUNCH || !LAUNCH.enabled) return;
    fly.disabled = !selectedLauncher || !selectedDeployer;
    carrierView.summary(box);
}

// Окно с источниками: что за документ, когда проверено, на какой странице искать
function openSources(title, basis, sourceIds) {
    setText('srcTitle', title);
    setText('srcBasis', basis || '');
    const seen = new Set();
    const items = [];
    sourceIds.flat().forEach(sid => {
        const s = LAUNCH.sources[sid];
        if (!sid || !s || seen.has(sid)) return;
        seen.add(sid);
        const li = el('li');
        li.append(el('b', '', s.title), el('span', 'src-kind', ` · ${s.kind} · ${s.published}`), el('p', '', s.what));
        const foot = el('div', 'src-foot');
        if (/^https:\/\//.test(s.url)) {
            const a = el('a', '', 'Открыть источник ↗');
            a.href = s.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
            foot.append(a);
        }
        foot.append(el('span', '', `проверено ${s.checked}`));
        li.append(foot);
        items.push(li);
    });
    document.getElementById('srcList').replaceChildren(...items);
    document.getElementById('sourceDialog').showModal();
}

function openDeployerSources() {
    const d = LAUNCH && LAUNCH.deployers[selectedDeployer];
    if (d) openSources(d.name, d.kind === 'standard' ? 'Размеры и массы взяты из стандарта.' : 'Реальное устройство описано в обзоре; предел массы и привязка к типу — условия игры.', [d.source]);
}

function openLauncherSources(id) {
    const l = LAUNCH.launchers[id], rec = l.orbits[selectedOrbit];
    const v = l.vehicle;
    openSources(l.name, rec ? `${selectedOrbit}: ${rec.basis}` : (l.unreachable_note || ''),
        [rec ? rec.source : [], l.fairing.source, l.flown_source, v ? v.source : [], v ? v.stages.map(s => s.source) : []]);
}

// ============================================================
//  ЗАПУСК
// ============================================================
// Итог запуска определяет ТОЛЬКО сервер (/calculate). Если сервер недоступен,
// успех не имитируется: правила проверки живут на бэкенде, и дублировать их
// на клиенте нельзя — они бы расходились.
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchSatellite() {
    if (!selectedOrbit) return;
    const withCarrier = !!(LAUNCH && LAUNCH.enabled);
    if (withCarrier && (!selectedLauncher || !selectedDeployer)) return;
    stopCarrierScenes();
    document.getElementById('orbitScreen').style.display = 'none';
    document.getElementById('carrierScreen').style.display = 'none';
    missionNav.enter(5);
    document.getElementById('launchScreen').style.display = 'flex';
    document.getElementById('launchResult').style.display = 'none';
    document.getElementById('launchScreen').classList.remove('has-result');
    document.getElementById('launchAnimation').style.display = 'block';
    launchReport.stage();
    LaunchScene.start({orbit: selectedOrbit, type: currentSatelliteType});   // анимация выхода на орбиту

    // Запрос уходит сразу и идёт параллельно с анимацией
    const payload = {
        modules: installedModules,
        orbit: selectedOrbit,
        satellite_type: currentSatelliteType
    };
    if (withCarrier) { payload.launcher = selectedLauncher; payload.deployer = selectedDeployer; }
    if (withCarrier && selectedSite) payload.site = selectedSite;
    const resultPromise = requestCalculation(payload);

    const stagesEl = document.getElementById('launchStages');
    stagesEl.innerHTML = '';
    const pushStage = (text, failed = false) => {
        const prev = stagesEl.lastElementChild;
        if (prev) prev.classList.remove('active');
        const d = document.createElement('div');
        d.className = 'launch-stage active';
        if (failed) d.classList.add('failed');
        d.textContent = text;
        stagesEl.appendChild(d);
    };

    const stageTexts = withCarrier
        ? ['Проверка систем', 'Заправка', `Старт · ${LAUNCH.launchers[selectedLauncher].short}`,
            `Отделение · ${LAUNCH.deployers[selectedDeployer].short}`, 'Выход на орбиту']
        : ['Проверка систем', 'Заправка', 'Запуск...', 'Выход на орбиту'];
    for (const text of stageTexts) {
        await sleep(600);
        pushStage(text);
    }

    // Последний этап показываем только по реальному ответу сервера
    const data = await resultPromise;
    LaunchScene.resolve(data);     // анимация завершается по реальному ответу сервера
    await sleep(600);
    if (data.success) pushStage('Спутник на орбите');
    else if (data.unavailable) pushStage('Нет связи с сервером', true);
    else pushStage('Запуск отменён', true);

    showResult(data);
}

// ============================================================
//  ЭКРАН РЕЗУЛЬТАТА
//  Разметка — в index.html (#launchResult, шаблон #tplModuleRow),
//  панель отчёта — в results.js и results.css.
//  Успех: слева итог и состав, справа похожий реальный спутник.
//  Неудача: прежний компактный экран с кнопкой «Вернуться к сборке».
// ============================================================
const fmt = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('ru-RU');
// «запас 998%» читается странно: большой запас называем словами
const marginText = pct => pct >= 200 ? 'с большим запасом' : `запас ${fmt(pct, 0)}%`;
// Период, как и в телеметрии: от 2 часов показываем в часах
const periodText = min => min >= 120 ? `${fmt(min / 60)} ч` : `${fmt(min)} мин`;
const CLASS_RU = {cubesat: 'CubeSat', cylindrical: 'цилиндр', spherical: 'шар'};
const SATELLITE_IMG_DIR = 'img/satellites/';   // схемы реальных спутников: <id>.svg

function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text ?? '';
}

// Клонирует <template> и раскладывает значения по элементам с указанными классами
function fromTemplate(tplId, values) {
    const node = document.getElementById(tplId).content.firstElementChild.cloneNode(true);
    for (const [cls, text] of Object.entries(values)) node.querySelector('.' + cls).textContent = text;
    return node;
}

function renderModules() {
    const counts = {};
    installedModules.forEach(id => { counts[id] = (counts[id] || 0) + 1; });
    const list = document.getElementById('resultModulesList');
    const nodes = [];
    let dryMass = 0;
    ((CATALOG && CATALOG.categories) || []).forEach(cat => {
        const ids = Object.keys(counts).filter(id => (modulesDB[id] || {}).cat === cat.id);
        if (!ids.length) return;
        const head = document.createElement('div');
        head.className = 'result-category';
        head.textContent = cat.label.replace(/^[^\p{L}\p{N}]+/u,'');
        nodes.push(head);
        ids.forEach(id => {
            const m = modulesDB[id], n = counts[id];
            dryMass += m.mass * n;
            const tech = m.area > 0 ? `${fmt(m.area * n, 2)} м²` : m.capacity > 0 ? `${fmt(m.capacity * n, 0)} Вт·ч`
                : m.power > 0 ? `${fmt(m.power * n)} Вт` : '';
            const row = fromTemplate('tplModuleRow', {
                'module-name': m.name, 'module-tech': tech, 'module-mass': `${fmt(m.mass * n, 2)} кг`
            });
            const icon = row.querySelector('.module-icon');
            icon.src = m.image || '';
            icon.alt = '';
            if (!m.image) icon.hidden = true;
            if (n > 1) {
                const em = document.createElement('em');
                em.textContent = '×' + n;
                row.querySelector('.module-name').appendChild(em);
            }
            nodes.push(row);
        });
    });
    list.replaceChildren(...nodes);
    setText('resultModulesTotal', `Без топлива · ${fmt(dryMass, 2)} кг`);
}

function renderAnalog(a, data) {
    const card = document.getElementById('resultAnalog');
    card.hidden = !a;
    if (!a) return;

    // Схема из img/satellites/<id>.svg; если файла нет — общая схема по типу корпуса
    const img = document.getElementById('analogImg');
    img.onerror = () => { img.onerror = null; img.src = SATELLITE_IMG_DIR + '_' + a.class + '.svg'; };
    img.src = SATELLITE_IMG_DIR + a.id + '.svg';
    img.alt = 'Схема: ' + a.name;
    setText('analogCaption', 'схема по описанию · ' + a.size);

    setText('analogName', a.name);
    setText('analogNameEn', a.name_en);
    setText('analogMeta', `${a.date} · ${a.country} · ${a.operator}`);

    const pct = Math.max(0, Math.min(100, Number(a.similarity) || 0));
    document.getElementById('analogMatch').className = 'analog-match ' + (a.level || 'low');
    setText('analogLabel', a.label);
    setText('analogPct', pct + '%');
    const bar = document.getElementById('analogBar');
    bar.style.width = '0';
    requestAnimationFrame(() => { bar.style.width = pct + '%'; });

    document.getElementById('analogWhy').replaceChildren(...(a.why || []).map(w => {
        const li = document.createElement('li');
        li.className = w.ok ? 'ok' : 'no';
        li.textContent = w.text;
        return li;
    }));
    setText('analogSummary', a.summary);

    setText('analogSpecName', a.name);
    setText('analogMass', `${fmt(a.mass_kg, 3)} кг`);
    setText('yourMass', `${fmt(data.mass)} кг`);
    setText('analogOrbit', a.orbit);
    setText('yourOrbit', selectedOrbit);
    setText('analogClass', CLASS_RU[a.class] || a.class);
    setText('yourClass', CLASS_RU[currentSatelliteType] || '');

    document.getElementById('analogFacts').replaceChildren(...(a.highlights || []).map(f => {
        const li = document.createElement('li');
        li.textContent = f;
        return li;
    }));
    setText('analogFate', a.fate);

    const link = document.getElementById('analogLink');
    const safe = /^https:\/\//.test(a.url || '');
    link.hidden = !safe;
    if (safe) link.href = a.url;
    const alt = (a.alternatives || []).map(x => `${x.name} (${x.similarity}%)`).join(', ');
    setText('analogAlt', alt ? 'Ещё похожи: ' + alt : '');
}

// ============================================================
//  ЭКРАН ОТКАЗА: эмблема, причина человеческим языком, цифры и совет
//  Сервер присылает причину одной строкой (message), поэтому тип отказа
//  определяем по её началу; незнакомый текст показываем как есть.
// ============================================================
const FAIL_EMBLEMS = (() => {
    const wrap = glyph => '<svg viewBox="0 0 120 120" width="100%" height="100%">' +
        '<circle class="fe-ring" cx="60" cy="60" r="54" fill="none" stroke="#ff4d6d" stroke-width="1.6" stroke-dasharray="4 7"/>' +
        '<circle cx="60" cy="60" r="44" fill="#140c1c" stroke="#ff4d6d" stroke-width="2"/>' + glyph + '</svg>';
    return {
        energy: wrap('<path d="M66 28 L45 66 H59 L53 94 L77 52 H62 Z" fill="#ffc933" stroke="#fff3b0" stroke-width="2" stroke-linejoin="round"/>' +
            '<line x1="34" y1="34" x2="86" y2="86" stroke="#ff4d6d" stroke-width="6" stroke-linecap="round"/>'),
        battery: wrap('<rect x="28" y="46" width="52" height="30" rx="5" fill="none" stroke="#7fe9ff" stroke-width="3"/>' +
            '<rect x="80" y="55" width="6" height="12" rx="2" fill="#7fe9ff"/>' +
            '<rect x="33" y="51" width="9" height="20" rx="2" fill="#ff4d6d"/>' +
            '<path d="M82 24 a14 14 0 1 0 12 22 a11 11 0 0 1 -12 -22 z" fill="#b9c6ff"/>'),
        mass: wrap('<line x1="60" y1="30" x2="60" y2="88" stroke="#c9d6e8" stroke-width="3"/><rect x="44" y="86" width="32" height="6" rx="2" fill="#c9d6e8"/>' +
            '<line x1="34" y1="42" x2="86" y2="54" stroke="#c9d6e8" stroke-width="3.5" stroke-linecap="round"/>' +
            '<path d="M24 58 L44 58 L40 70 L28 70 Z" fill="none" stroke="#7fe9ff" stroke-width="2.4" stroke-linejoin="round"/>' +
            '<path d="M76 70 L96 70 L92 82 L80 82 Z" fill="none" stroke="#ff4d6d" stroke-width="2.4" stroke-linejoin="round"/>' +
            '<rect x="79" y="58" width="14" height="12" rx="2" fill="#ff4d6d"/>'),
        antenna: wrap('<g transform="rotate(-24 54 62)"><line x1="54" y1="68" x2="54" y2="92" stroke="#c9d6e8" stroke-width="3.4"/>' +
            '<rect x="44" y="90" width="20" height="5" rx="2" fill="#8f9db3"/>' +
            '<path d="M28 48 Q54 86 80 48 Z" fill="#dde4ee" stroke="#9fb0c8" stroke-width="1.2"/><ellipse cx="54" cy="48" rx="26" ry="7.5" fill="#f3f6fb" stroke="#9fb0c8" stroke-width="1.2"/>' +
            '<line x1="54" y1="48" x2="54" y2="26" stroke="#c9d6e8" stroke-width="2.4"/><circle cx="54" cy="24" r="4.4" fill="#ff8a3d"/></g>' +
            '<path d="M84 30 a26 26 0 0 1 10 20" fill="none" stroke="#ff4d6d" stroke-width="3" stroke-linecap="round" stroke-dasharray="3 5"/>' +
            '<line x1="80" y1="70" x2="96" y2="86" stroke="#ff4d6d" stroke-width="5.5" stroke-linecap="round"/><line x1="96" y1="70" x2="80" y2="86" stroke="#ff4d6d" stroke-width="5.5" stroke-linecap="round"/>'),
        missing: wrap('<rect x="30" y="30" width="26" height="26" rx="4" fill="#2f6fd6" stroke="#9cc0ff" stroke-width="2"/>' +
            '<rect x="64" y="30" width="26" height="26" rx="4" fill="#00c46e" stroke="#7dffc0" stroke-width="2"/>' +
            '<rect x="30" y="64" width="26" height="26" rx="4" fill="#f2c94c" stroke="#fff0a8" stroke-width="2"/>' +
            '<rect x="64" y="64" width="26" height="26" rx="4" fill="none" stroke="#ff4d6d" stroke-width="3" stroke-dasharray="5 4"/>' +
            '<text x="77" y="84" text-anchor="middle" font-family="Exo 2, sans-serif" font-weight="800" font-size="20" fill="#ff4d6d">?</text>'),
        offline: wrap('<rect x="26" y="52" width="26" height="16" rx="4" fill="#c9d6e8"/><line x1="52" y1="57" x2="62" y2="57" stroke="#c9d6e8" stroke-width="3.4" stroke-linecap="round"/>' +
            '<line x1="52" y1="63" x2="62" y2="63" stroke="#c9d6e8" stroke-width="3.4" stroke-linecap="round"/>' +
            '<rect x="74" y="50" width="20" height="20" rx="4" fill="none" stroke="#7fe9ff" stroke-width="3"/>' +
            '<circle cx="82" cy="57" r="2" fill="#7fe9ff"/><circle cx="82" cy="63" r="2" fill="#7fe9ff"/>' +
            '<path d="M64 40 L60 49 L67 49 L62 58" fill="none" stroke="#ff4d6d" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
        carrier: wrap('<path d="M60 26 C70 38 72 52 70 70 L50 70 C48 52 50 38 60 26 Z" fill="#dde4ee" stroke="#9fb0c8" stroke-width="1.5"/>' +
            '<circle cx="60" cy="48" r="5" fill="#7fe9ff"/><path d="M50 62 L40 76 L50 72 Z M70 62 L80 76 L70 72 Z" fill="#ff8a3d"/>' +
            '<path d="M54 72 L60 92 L66 72 Z" fill="#ffc933"/>' +
            '<line x1="34" y1="34" x2="86" y2="86" stroke="#ff4d6d" stroke-width="6" stroke-linecap="round"/>'),
        deployer: wrap('<rect x="40" y="28" width="40" height="54" rx="4" fill="none" stroke="#7fe9ff" stroke-width="3"/>' +
            '<line x1="40" y1="42" x2="80" y2="42" stroke="#7fe9ff" stroke-width="2"/><rect x="48" y="50" width="24" height="22" rx="3" fill="#dde4ee"/>' +
            '<line x1="32" y1="88" x2="88" y2="32" stroke="#ff4d6d" stroke-width="6" stroke-linecap="round"/>'),
        generic: wrap('<path d="M60 32 L90 86 H30 Z" fill="none" stroke="#ffc933" stroke-width="4" stroke-linejoin="round"/>' +
            '<line x1="60" y1="52" x2="60" y2="70" stroke="#ffc933" stroke-width="5" stroke-linecap="round"/><circle cx="60" cy="79" r="3" fill="#ffc933"/>')
    };
})();

// Число из текста сервера: «1 481,5» → 1481.5
const parseRuNum = s => parseFloat(String(s).replace(/[\s  ]/g, '').replace(',', '.'));

// Режет список по запятым, но не внутри скобок: «антенна, прибор (камера, датчик)» → 2 пункта
function splitTopLevel(str) {
    const out = [];
    let depth = 0, cur = '';
    for (const ch of str) {
        if (ch === '(') depth++;
        if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function describeFailure(data) {
    const raw = String(data.message || '').replace(/^[^\p{L}\p{N}«"(]+/u, '').trim();
    const d = {kind: 'generic', title: 'Запуск невозможен', lead: raw || 'Сервер не подтвердил запуск.', items: [], meters: [],
        hint: 'Вернитесь к сборке и посмотрите вкладку «Требования». Там указано, чего не хватает.'};
    let m;

    const f = data.failure;
    if (f && f.kind) {
        // Отказ запуска: выпускатель не подходит или носитель не справляется (причину и цифры присылает сервер)
        const names = ids => ids.map(id => LAUNCH?.launchers?.[id]?.short || LAUNCH?.deployers?.[id]?.short || id).join(', ');
        const meters = (label, limitLabel) => (typeof f.mass_kg === 'number' && typeof f.limit_kg === 'number')
            ? [{label, value: f.mass_kg, unit: 'кг', tone: 'bad'}, {label: limitLabel, value: f.limit_kg, unit: 'кг', tone: 'good'}] : [];
        d.carrier = true;
        if (f.kind === 'deployer_type') {
            const fitting = Object.keys(LAUNCH?.deployers || {}).filter(id => LAUNCH.deployers[id].fits.includes(currentSatelliteType));
            Object.assign(d, {kind: 'deployer', title: 'Выпускатель не подходит к корпусу',
                lead: LAUNCH?.deployers?.[f.deployer]?.mismatch || d.lead,
                hint: fitting.length ? `Для этого корпуса выберите «${names(fitting)}».`
                    : 'Выберите другой выпускатель на экране носителя или соберите спутник другого типа.'});
        } else if (f.kind === 'deployer_mass') {
            Object.assign(d, {kind: 'deployer', title: 'Спутник тяжелее предела выпускателя',
                meters: meters('Масса спутника', 'Предел выпускателя'),
                hint: 'Снимите тяжёлые модули (батареи, двигатели) или соберите спутник другого типа.'});
        } else if (f.kind === 'carrier_orbit') {
            const reach = Object.keys(LAUNCH?.launchers || {}).filter(id => LAUNCH.launchers[id].orbits[f.orbit]);
            Object.assign(d, {kind: 'carrier', title: `Носитель не выводит на ${f.orbit}`,
                hint: reach.length ? `На ${f.orbit} в источниках есть: ${names(reach)}. Выберите один из них.` : 'Выберите другую орбиту.'});
        } else if (f.kind === 'carrier_mass') {
            const can = Object.keys(LAUNCH?.launchers || {}).filter(id => {
                const r = LAUNCH.launchers[id].orbits[f.orbit];
                return r && (r.capacity_kg == null || r.capacity_kg >= f.mass_kg);
            });
            Object.assign(d, {kind: 'carrier', title: 'Спутник тяжелее возможностей носителя',
                meters: meters('Масса спутника', 'Возможности носителя'),
                hint: (can.length ? `Такую массу на ${f.orbit} поднимут: ${names(can)}. ` : '') + 'Выберите носитель мощнее или облегчите спутник.'});
        }
        return d;
    }

    if (data.unavailable) {
        Object.assign(d, {kind: 'offline', title: 'Нет связи с сервером',
            lead: 'Сервер расчёта не ответил, поэтому запуск не подтверждён. Сама сборка сохранена.',
            hint: 'Проверьте соединение и повторите запуск с предыдущего шага.'});
    } else if (/Недостаточно энергии/i.test(raw)) {
        Object.assign(d, {kind: 'energy', title: 'Не хватает энергии',
            lead: 'Солнечные панели вырабатывают меньше энергии, чем тратит спутник, — на орбите он быстро «сядет».',
            hint: 'Добавьте солнечные панели или снимите самых прожорливых потребителей: двигатель, камеру, радиомодуль.'});
        if ((m = raw.match(/генерация\s+(.+?)\s+Вт\s*<\s*потребление\s+(.+?)\s+Вт/i))) {
            d.meters = [{label: 'Вырабатывают панели', value: parseRuNum(m[1]), unit: 'Вт', tone: 'good'},
                {label: 'Тратит спутник', value: parseRuNum(m[2]), unit: 'Вт', tone: 'bad'}];
        }
    } else if (/Батареи не хватит/i.test(raw)) {
        Object.assign(d, {kind: 'battery', title: 'Батарея не переживёт тень',
            lead: 'Когда Земля закрывает Солнце, панели не работают и спутник живёт только на заряде аккумулятора. Его не хватит.',
            hint: 'Добавьте аккумулятор или уберите потребителей — тогда заряда хватит до выхода на свет.'});
        if ((m = raw.match(/спутник\s+(.+?)\s+мин за виток/i))) {
            d.lead = `Каждый виток спутник ${m[1]} мин летит в тени Земли. Панели в это время молчат — он живёт на заряде аккумулятора, а его не хватает.`;
        }
        if ((m = raw.match(/Нужно\s+(.+?)\s+Вт·ч.*?установлено\s+(.+?)\s+Вт·ч/i))) {
            d.meters = [{label: 'Нужно на тень', value: parseRuNum(m[1]), unit: 'Вт·ч', tone: 'warn'},
                {label: 'Установлено', value: parseRuNum(m[2]), unit: 'Вт·ч', tone: 'bad'}];
        }
    } else if (/Превышена макс\. масса|Масса с топливом/i.test(raw)) {
        Object.assign(d, {kind: 'mass', title: 'Спутник перегружен',
            lead: 'Спутник тяжелее, чем способна выдержать конструкция этого типа.',
            hint: 'Снимите самые тяжёлые модули (большие батареи, двигатели) или соберите спутник другого типа.'});
        const limit = (raw.match(/\((\d+(?:[.,]\d+)?)\s*кг\)/) || raw.match(/—\s*(\d+(?:[.,]\d+)?)\s*кг/) || [])[1];
        const wet = (raw.match(/Масса с топливом\s+(.+?)\s+кг/i) || [])[1];
        const mass = wet ? parseRuNum(wet) : data.mass;
        if (limit && typeof mass === 'number') {
            d.meters = [{label: wet ? 'Масса с топливом' : 'Масса спутника', value: mass, unit: 'кг', tone: 'bad'},
                {label: 'Предел для этого типа', value: parseRuNum(limit), unit: 'кг', tone: 'good'}];
        }
    } else if (/требует Антенну/i.test(raw)) {
        const why = /Приёмопередатчик/i.test(raw) ? 'Приёмопередатчик не может работать без антенны.'
            : /Камера/i.test(raw) ? 'Камера снимает, но без антенны не сможет передать снимки на Землю.'
                : 'Радиомодему нужна антенна: без неё сигналу некуда уходить.';
        Object.assign(d, {kind: 'antenna', title: 'Нет антенны', lead: why,
            hint: 'Установите антенну связи — она в категории «Связь» на складе.'});
    } else if (/не хватает:/i.test(raw)) {
        const orbit = (raw.match(/орбиты\s+(\S+)\s+не хватает/i) || [])[1];
        Object.assign(d, {kind: 'missing', title: orbit ? `Не хватает модулей для ${orbit}` : 'Не хватает модулей',
            lead: 'Для выхода на эту орбиту нужны обязательные системы. Пока не установлено:',
            items: splitTopLevel(raw.split(/не хватает:/i)[1].replace(/!\s*$/, '').trim()),
            hint: 'На экране сборки откройте «Требования» и добавьте недостающие модули из каталога.'});
    }
    return d;
}

function renderFailure(data) {
    const d = describeFailure(data);
    document.getElementById('failEmblem').innerHTML = FAIL_EMBLEMS[d.kind] || FAIL_EMBLEMS.generic;   // статичная разметка из кода, не из ответа сервера
    setText('failTitle', d.title);
    setText('failLead', d.lead);
    setText('failHint', d.hint);
    document.getElementById('failCarrierBtn').hidden = !d.carrier && !(data.unavailable && LAUNCH?.enabled);
    const fixDeployer = d.kind === 'deployer';
    document.getElementById('failCarrierBtn').dataset.page = fixDeployer ? 'release' : 'rocket';
    setText('failCarrierBtn', fixDeployer ? 'К выпускателю' : 'К носителю');
    document.getElementById('failAssemblyBtn').className = d.carrier || (data.unavailable && LAUNCH?.enabled) ? 'back-btn' : 'fly-btn';

    const missing = document.getElementById('failMissing');
    missing.hidden = !d.items.length;
    missing.replaceChildren(...d.items.map(t => {
        const li = document.createElement('li');
        li.textContent = t;
        return li;
    }));

    const meters = document.getElementById('failMeters');
    meters.hidden = !d.meters.length;
    const top = Math.max(...d.meters.map(x => x.value), 1);
    meters.replaceChildren(...d.meters.map(x => {
        const row = document.createElement('div');
        row.className = 'fail-meter ' + x.tone;
        const head = document.createElement('div');
        head.className = 'fail-meter-head';
        const name = document.createElement('span');
        name.textContent = x.label;
        const val = document.createElement('b');
        val.textContent = `${fmt(x.value, x.value < 10 ? 1 : 0)} ${x.unit}`;
        head.append(name, val);
        const bar = document.createElement('div');
        bar.className = 'fail-meter-bar';
        const fill = document.createElement('i');
        fill.style.width = '0';
        bar.appendChild(fill);
        row.append(head, bar);
        requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = Math.max(4, x.value / top * 100) + '%'; }));
        return row;
    }));

    // Масса и баланс есть только в ответе сервера — не выдумываем их, если сервера нет
    const facts = [['Орбита', selectedOrbit]];
    if (typeof data.mass === 'number' && data.mass > 0) facts.push(['Масса', `${fmt(data.mass)} кг`]);
    if (typeof data.energy === 'number' && !data.unavailable && data.mass > 0) facts.push(['Баланс', `${data.energy >= 0 ? '+' : ''}${fmt(data.energy)} Вт`]);
    if (d.carrier && LAUNCH && LAUNCH.enabled) {
        if (siteName()) facts.push(['Космодром', siteName()]);
        facts.push(['Носитель', LAUNCH.launchers[selectedLauncher].short], ['Выпускатель', LAUNCH.deployers[selectedDeployer].short]);
    }
    document.getElementById('failFacts').replaceChildren(...facts.map(([k, v]) => {
        const chip = document.createElement('div');
        chip.className = 'fail-fact';
        const label = document.createElement('span');
        label.textContent = k;
        const value = document.createElement('b');
        value.textContent = v;
        chip.append(label, value);
        return chip;
    }));
}

function renderSuccess(data) {
    launchReport.stats(data);
    renderModules();
    renderAnalog(data.analog, data);
}

function showResult(data) {
    setTimeout(() => {
        const box = document.getElementById('launchResult');
        document.getElementById('launchAnimation').style.display = 'none';
        box.style.display = 'block';
        const screen = document.getElementById('launchScreen');
        screen.classList.add('has-result');
        missionNav.finish(data.success);
        screen.scrollTop = 0;
        box.classList.toggle('is-success', !!data.success);
        box.classList.toggle('is-fail', !data.success);
        // Успех — итог и реальный аналог; отказ — отдельная панель с причиной
        document.getElementById('resultGrid').hidden = !data.success;
        document.getElementById('failPanel').hidden = !!data.success;

        if (data.success) renderSuccess(data);
        else renderFailure(data);
        launchReport.present(data);
    }, 1000);
}
function returnToAssemblyAfterFailure() {
    LaunchScene.stop();
    document.getElementById('launchScreen').style.display = 'none';
    if(selectedOrbit){
        document.getElementById('telemetryOrbitSelect').value=selectedOrbit;
        updateTelemetry();
    }
    showAssembly(true);
    setTimeout(resize3D, 100);
}

// Отказ запуска (не тот выпускатель, носитель не тянет массу): возвращаемся на экран носителя с прежним выбором
function returnToCarrierAfterFailure() {
    missionNav.enter(4);
    LaunchScene.stop();
    document.getElementById('launchScreen').style.display = 'none';
    document.getElementById('carrierScreen').style.display = 'flex';
    const page = document.getElementById('failCarrierBtn').dataset.page;
    document.querySelector('[data-bay="'+page+'"]')?.click();
    renderLauncherCards();
    if (window.DeployerScene) DeployerScene.start();
    if (window.RocketScene) RocketScene.start();
    updateCarrierSummary();
}

function resetAll() {
    missionNav.rememberHull(null);

    stopCarrierScenes();
    if (window.Cosmo) Cosmo.close();
    selectedSite = null;
    selectedLauncher = selectedDeployer = null;
    document.getElementById('carrierScreen').style.display = 'none';
    // Сохраняем renderer и обработчики для следующей сборки.
    LaunchScene.stop();            // фоновая анимация не должна работать на других экранах
    clearSatellite();
    selectedOrbit = null;
    currentSatelliteType = null;
    missionNav.enter(0);
    updateTelemetry();
    document.getElementById('launchScreen').style.display = 'none';
    showAssembly(false);
    document.getElementById('typeScreen').style.display = 'flex';
}

// ============================================================
//  ИНИЦИАЛИЗАЦИЯ
// ============================================================
window.addEventListener('load', async () => {
    setupDragDrop();
    setupModuleDialog();
    await loadCatalog();
});
window.addEventListener('resize', resize3D);
document.addEventListener('visibilitychange', () => {
    syncAssemblyFrame();
    if (document.hidden) {
        stopCarrierScenes();
        window.GlobeScene?.stop();
    } else if (document.getElementById('globeScreen').style.display !== 'none') {
        window.GlobeScene?.start();
    } else if (document.getElementById('carrierScreen').style.display !== 'none') {
        window.DeployerScene?.start();
        window.RocketScene?.start();
    }
});

