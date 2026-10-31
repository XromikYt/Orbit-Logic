// ====================================================================
//  ORBIT LOGIC — app.js  (полная переработка)
//  • Единый каталог modules.json с бэкенда (GET /modules)
//  • Экземпляры модулей (несколько панелей/аккумуляторов)
//  • UID-идентификация, раскладка по азимуту
//  • Физический баланс энергии
// ====================================================================

// === БАЗА МОДУЛЕЙ ===
// Единственный источник — modules.json на сервере; клиент получает его через GET /modules
// (loadCatalog). Здесь данные НЕ дублируются: раньше копия в app.js расходилась с app.py.
let CATALOG = null;           // полный ответ /modules
let modulesByType = {};       // type -> id -> модуль (поля как в modules.json + maxCopies)

// === СОСТОЯНИЕ ===
let currentSatelliteType = null;
let modulesDB = {};
let installedModules = [];          // массив ID С ПОВТОРАМИ
let moduleMeshes = {};              // uid -> THREE.Group
let uidByObject = new Map();        // object.uuid -> uid
let instanceSeq = 0;
let selectedOrbit = null;
let ALLOWED_ORBITS = {};          // из modules.json (types.*.orbits)

// === THREE.JS 3D СЦЕНА ===
let scene, camera, renderer, satelliteGroup, autoRotate = true;
let raycaster, mouse;
let isDragging = false;
let is3DInitialized = false;

// === API ===
// Сервер отдаёт и страницы, и API с одного адреса, поэтому путь относительный.
// Если открыть index.html просто файлом (file://), обращаемся к локальному серверу.
const API_BASE = location.protocol === 'file:' ? 'http://localhost:5000' : '';
// Подсказка при отказе сервера: разработчику — как запустить, посетителю сайта — попробовать позже
const SERVER_HINT = location.protocol === 'file:' || location.hostname === 'localhost'
    ? 'Запустите app.py (python app.py) и повторите попытку'
    : 'Попробуйте ещё раз через минуту';

// ============================================================
//  СИНХРОНИЗАЦИЯ КАТАЛОГА С БЭКЕНДОМ
// ============================================================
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
    typeLimits = {}; minMassByType = {}; busPower = {}; ALLOWED_ORBITS = {};
    for (const [t, v] of Object.entries(c.types)) {
        typeLimits[t] = v.max_mass;
        minMassByType[t] = v.min_mass;
        busPower[t] = v.bus_power;
        ALLOWED_ORBITS[t] = v.orbits;
    }
    if (currentSatelliteType) {
        modulesDB = modulesByType[currentSatelliteType] || {};
        buildWarehouse();
        applyOrbitRestrictions();
        updateTelemetry();
    }
}

function catalogBanner(text, retry) {
    // Плашка размечена в index.html (#catalogBanner), стили — в style.css
    const el = document.getElementById('catalogBanner');
    if (!el) return;
    el.hidden = !text;
    setText('catalogBannerText', text || '');
    document.getElementById('catalogRetryBtn').hidden = !retry;
}

async function loadCatalog() {
    catalogBanner('⏳ Загружаю каталог модулей…');
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), CALC_TIMEOUT_MS);
        const r = await fetch(API_BASE + '/modules', {signal: ctrl.signal}).finally(() => clearTimeout(timer));
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const c = await r.json();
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
            catalogBanner('⚠️ Сервер недоступен — каталог взят из сохранённой копии. Запуск всё равно проверяет сервер.', true);
            return true;
        }
        catalogBanner(`🔌 Нет связи с сервером: каталог модулей не загружен. ${SERVER_HINT} — кнопка «Повторить».`, true);
        return false;
    }
}

// ============================================================
//  ВЫБОР ТИПА СПУТНИКА
// ============================================================
function selectSatelliteType(type) {
    // Без каталога собирать не из чего: модули, лимиты и орбиты приходят с сервера
    if (!CATALOG || !modulesByType[type]) {
        loadCatalog().then(ok => { if (ok) selectSatelliteType(type); });
        return;
    }
    currentSatelliteType = type;
    modulesDB = modulesByType[type] || {};
    const typeScreen = document.getElementById('typeScreen');
    if (typeScreen) typeScreen.style.display = 'none';
    const mainScreen = document.getElementById('mainScreen');
    if (mainScreen) mainScreen.style.display = 'grid';

    const build = () => {
        // Сцена создаётся ОДИН раз за сессию; если контейнер ещё не получил размер — повторим позже
        if (!init3D()) {
            setTimeout(build, 100);
            return;
        }
        clearSatellite();
        buildWarehouse();
        rebuildSatelliteBase(type);
        applyOrbitRestrictions();
        resize3D();
        updateTelemetry();
    };
    setTimeout(build, 100);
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

    scene.add(new THREE.AmbientLight(0xffffff, 0.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(10, 10, 5);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x4488ff, 0.4);
    fill.position.set(-5, -3, 3);
    scene.add(fill);

    satelliteGroup = new THREE.Group();
    scene.add(satelliteGroup);

    const sg = new THREE.BufferGeometry();
    const pos = new Float32Array(1000 * 3);
    for (let i = 0; i < 1000 * 3; i++) pos[i] = (Math.random() - 0.5) * 100;
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    scene.add(new THREE.Points(sg, new THREE.PointsMaterial({color: 0xffffff, size: 0.08})));

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();

    let prev = {x: 0, y: 0};
    container.addEventListener('mousedown', e => {
        isDragging = true;
        autoRotate = false;
        prev = {x: e.clientX, y: e.clientY};
    });
    container.addEventListener('mousemove', e => {
        if (!isDragging) return;
        satelliteGroup.rotation.y += (e.clientX - prev.x) * 0.01;
        satelliteGroup.rotation.x += (e.clientY - prev.y) * 0.01;
        prev = {x: e.clientX, y: e.clientY};
    });
    container.addEventListener('mouseup', () => isDragging = false);
    container.addEventListener('mouseleave', () => isDragging = false);

    container.addEventListener('dblclick', e => {
        const rect = container.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(satelliteGroup.children, true);
        if (hits.length) {
            let obj = hits[0].object;
            while (obj && !obj.userData.uid) obj = obj.parent;
            if (obj && obj.userData.uid) removeModuleByUid(obj.userData.uid);
        }
    });

    is3DInitialized = true;
    animate();
    return true;
}

function animate() {
    requestAnimationFrame(animate);
    // Экран сборки скрыт (выбор орбиты, запуск) — не рисуем впустую
    if (renderer && !renderer.domElement.clientWidth) return;
    if (satelliteGroup && autoRotate) {
        satelliteGroup.rotation.y += 0.005;
        satelliteGroup.rotation.x = Math.sin(Date.now() * 0.001) * 0.1;
    }
    if (renderer && scene && camera) renderer.render(scene, camera);
}

// ============================================================
//  СКЛАД МОДУЛЕЙ (ПАЛИТРА)
// ============================================================
function buildWarehouse() {
    const warehouse = document.getElementById('warehouseColumn');
    if (!warehouse) return;
    warehouse.innerHTML = '<h2>📦 Склад модулей</h2>';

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
        catDiv.innerHTML = `
      <div class="category-header" onclick="toggleCategory(this)">
        <h3></h3>
        <button class="toggle-btn">▼</button>
      </div>
      <div class="category-content"></div>`;
        catDiv.querySelector('h3').textContent = cats[catKey];
        const content = catDiv.querySelector('.category-content');

        grouped[catKey].forEach(mod => {
            const card = tpl.content.firstElementChild.cloneNode(true);
            card.dataset.module = mod.id;
            const img = card.querySelector('.module-img');
            if (mod.image) {
                img.src = mod.image;
                img.alt = mod.name;
                // нет файла картинки — показываем прежний эмодзи
                img.onerror = () => img.replaceWith(Object.assign(document.createElement('div'),
                    {className: 'module-img module-emoji', textContent: mod.icon || '📦'}));
            } else {
                img.replaceWith(Object.assign(document.createElement('div'),
                    {className: 'module-img module-emoji', textContent: mod.icon || '📦'}));
            }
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
    return parts.join(' · ');
}

function refreshWarehouseBadges() {
    document.querySelectorAll('.module-card').forEach(card => {
        const id = card.dataset.module;
        const mod = modulesDB[id];
        if (!mod) return;
        const n = installedModules.filter(m => m === id).length;
        const badge = card.querySelector('.badge');
        if (badge) badge.textContent = `${n}/${mod.maxCopies}`;
        card.classList.toggle('maxed', n >= mod.maxCopies);
        card.classList.toggle('installed', n > 0);
    });
    if (document.getElementById('moduleDialog')?.open) refreshModuleInfoCount();
}

// ============================================================
//  ОКНО «О МОДУЛЕ» (кнопка «!» на карточке склада)
// ============================================================
let moduleInfoId = null;

function openModuleInfo(id) {
    const m = modulesDB[id];
    const dlg = document.getElementById('moduleDialog');
    if (!m || !dlg) return;
    moduleInfoId = id;
    const img = document.getElementById('mdImage');
    img.src = m.image || '';
    img.hidden = !m.image;
    img.alt = m.name;
    const cat = ((CATALOG && CATALOG.categories) || []).find(c => c.id === m.cat);
    setText('mdCategory', cat ? cat.label : '');
    setText('mdName', m.name);
    setText('mdDescription', m.description || 'Описание пока не добавлено.');

    // Характеристики — те же числа, что идут в расчёт
    const specs = [['Масса', `${fmt(m.mass, 2)} кг`]];
    if (m.area > 0) specs.push(['Площадь панелей', `${fmt(m.area, 2)} м²`],
        ['Генерация на LEO', `≈ ${fmt(m.area * SOLAR_CONSTANT * EFFICIENCY * POINTING * (1 - eclipseFraction(orbitPresets.LEO.height)), 0)} Вт в среднем`]);
    if (m.capacity > 0) specs.push(['Ёмкость', `${m.capacity} Вт·ч`]);
    if (m.power > 0) specs.push(['Потребление', `${fmt(m.power)} Вт`]);
    if (m.isp > 0) specs.push(['Удельный импульс', `${m.isp} с`]);
    specs.push(['Можно поставить', `до ${m.maxCopies} шт.`]);
    document.getElementById('mdSpecs').replaceChildren(...specs.flatMap(([k, v]) => {
        const dt = document.createElement('dt'); dt.textContent = k;
        const dd = document.createElement('dd'); dd.textContent = v;
        return [dt, dd];
    }));

    // Для каких орбит обязателен и что требует сам
    const tags = [];
    const allowed = ALLOWED_ORBITS[currentSatelliteType] || [];
    const req = (CATALOG && CATALOG.orbit_requirements) || {};
    const needFor = allowed.filter(o => Object.values(req[o] || {}).some(ids => ids.includes(id)));
    if (needFor.length) tags.push(['need', `Обязателен для орбит: ${needFor.join(', ')}`]);
    (m.requires || []).forEach(r => tags.push(['warn', `Работает только вместе с: ${(CATALOG.roles || {})[r] || r}`]));
    document.getElementById('mdTags').replaceChildren(...tags.map(([cls, text]) => {
        const s = document.createElement('span');
        s.className = 'module-tag ' + cls;
        s.textContent = text;
        return s;
    }));

    refreshModuleInfoCount();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

function refreshModuleInfoCount() {
    const m = modulesDB[moduleInfoId];
    if (!m) return;
    const n = installedModules.filter(x => x === moduleInfoId).length;
    setText('mdCount', `Установлено: ${n} из ${m.maxCopies}`);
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
        const m = modulesDB[moduleInfoId];
        if (!m) return;
        installModule(moduleInfoId, getDefaultPosition(m.zone));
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
    if (satelliteGroup) {
        while (satelliteGroup.children.length > 0) {
            const child = satelliteGroup.children[0];
            satelliteGroup.remove(child);
            disposeObject(child);
        }
    }
    moduleMeshes = {};
    uidByObject.clear();
    installedModules = [];
}

// ============================================================
//  КОРПУСА СПУТНИКОВ
// ============================================================
function rebuildSatelliteBase(type) {
    if (!satelliteGroup) return;
    clearSatellite();

    const bodyGroup = new THREE.Group();

    if (type === 'cubesat') {
        const body = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({color: 0xe8e8e8, metalness: 0.3, roughness: 0.7})
        );
        bodyGroup.add(body);
        const panelMat = new THREE.MeshStandardMaterial({color: 0x1a3a6e, metalness: 0.8, roughness: 0.2});
        const p1 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.85, 0.85), panelMat);
        p1.position.set(0.52, 0, 0);
        bodyGroup.add(p1);
        const p2 = p1.clone();
        p2.position.set(-0.52, 0, 0);
        bodyGroup.add(p2);
        const antMat = new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.9, roughness: 0.1});
        const a1 = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.3, 8), antMat);
        a1.position.set(0.15, 0.65, 0.15);
        bodyGroup.add(a1);
        const a2 = a1.clone();
        a2.position.set(-0.15, 0.65, -0.15);
        bodyGroup.add(a2);
    } else if (type === 'spherical') {
        const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(0.7, 32, 32),
            new THREE.MeshStandardMaterial({color: 0xc0c0c0, metalness: 0.9, roughness: 0.1})
        );
        bodyGroup.add(sphere);
        const antMat = new THREE.MeshStandardMaterial({color: 0xaaaaaa, metalness: 0.95, roughness: 0.05});
        for (let i = 0; i < 4; i++) {
            const a = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1.2, 8), antMat);
            const ang = (i / 4) * Math.PI * 2;
            a.position.set(Math.cos(ang) * 0.3, -0.9, Math.sin(ang) * 0.3);
            a.rotation.z = Math.cos(ang) * 0.3;
            a.rotation.x = Math.sin(ang) * 0.3;
            bodyGroup.add(a);
        }
    } else {
        const body = new THREE.Mesh(
            new THREE.CylinderGeometry(0.6, 0.6, 1.8, 32),
            new THREE.MeshStandardMaterial({color: 0xe8e8e8, metalness: 0.7, roughness: 0.3})
        );
        bodyGroup.add(body);
        const thermal = new THREE.Mesh(
            new THREE.CylinderGeometry(0.62, 0.62, 1.6, 32),
            new THREE.MeshStandardMaterial({color: 0xd4af37, metalness: 0.9, roughness: 0.2, emissive: 0x332200})
        );
        thermal.position.y = 0.1;
        bodyGroup.add(thermal);
        for (let i = 0; i < 3; i++) {
            const ring = new THREE.Mesh(
                new THREE.TorusGeometry(0.63, 0.03, 8, 32),
                new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.9, roughness: 0.1})
            );
            ring.position.y = -0.6 + i * 0.6;
            ring.rotation.x = Math.PI / 2;
            bodyGroup.add(ring);
        }
        const plateMat = new THREE.MeshStandardMaterial({color: 0xcccccc, metalness: 0.8, roughness: 0.2});
        const top = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 0.1, 32), plateMat);
        top.position.y = 0.95;
        bodyGroup.add(top);
        const bot = top.clone();
        bot.position.y = -0.95;
        bodyGroup.add(bot);
    }

    bodyGroup.name = 'satellite-body';
    satelliteGroup.add(bodyGroup);
}

// ============================================================
//  DRAG & DROP
// ============================================================
function setupDragDrop() {
    const c = document.getElementById('satellite3d');
    if (!c) return;
    c.addEventListener('dragover', e => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        c.style.boxShadow = '0 0 80px rgba(0,255,136,.5), inset 0 0 60px rgba(0,255,136,.2)';
    });
    c.addEventListener('dragleave', () => c.style.boxShadow = '');
    c.addEventListener('drop', e => {
        e.preventDefault();
        c.style.boxShadow = '';
        const moduleId = e.dataTransfer.getData('text/plain');
        if (!moduleId || !modulesDB[moduleId]) return;
        const rect = c.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(satelliteGroup.children, true);
        const point = hits.length ? hits[0].point : getDefaultPosition(modulesDB[moduleId].zone);
        installModule(moduleId, point);
    });
}

function getDefaultPosition(zone) {
    switch (zone) {
        case 'top':
            return new THREE.Vector3(0, 1.5, 0);
        case 'bottom':
            return new THREE.Vector3(0, -1.5, 0);
        case 'side':
            return new THREE.Vector3(1.5, 0, 0);
        case 'front':
            return new THREE.Vector3(0, 0, 1.5);
        default:
            return new THREE.Vector3(0, 0, 0);
    }
}

// ============================================================
//  УСТАНОВКА / УДАЛЕНИЕ МОДУЛЕЙ (ЭКЗЕМПЛЯРЫ)
// ============================================================
function installModule(moduleId, position) {
    const mod = modulesDB[moduleId];
    if (!mod) return;
    const n = installedModules.filter(m => m === moduleId).length;
    if (n >= mod.maxCopies) {
        toast(`⚠️ ${mod.name}: лимит развёртывания ${mod.maxCopies} шт.`);
        return;
    }

    const uid = `${moduleId}#${++instanceSeq}`;
    const mesh = createModuleMesh(moduleId, mod, position, n);
    mesh.userData.uid = uid;
    mesh.traverse(o => {
        if (o.isMesh) uidByObject.set(o.uuid, uid);
    });

    satelliteGroup.add(mesh);
    moduleMeshes[uid] = mesh;
    installedModules.push(moduleId);
    animateAttach(mesh);
    refreshWarehouseBadges();
    updateTelemetry();
}

function removeModuleByUid(uid) {
    const mesh = moduleMeshes[uid];
    if (!mesh) return;
    const id = uid.split('#')[0];
    satelliteGroup.remove(mesh);
    mesh.traverse(o => uidByObject.delete(o.uuid));
    disposeObject(mesh);
    delete moduleMeshes[uid];
    const idx = installedModules.indexOf(id);
    if (idx >= 0) installedModules.splice(idx, 1);
    refreshWarehouseBadges();
    updateTelemetry();
}

function toast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = `position:fixed;top:20px;left:50%;transform:translateX(-50%);
    background:rgba(0,0,0,.85);color:#00f0ff;padding:12px 20px;border-radius:8px;
    border:1px solid #00f0ff;z-index:9999;font-size:.95em;`;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2500);
}

// ============================================================
//  3D МОДЕЛИ МОДУЛЕЙ
// ============================================================
function createModuleMesh(moduleId, mod, position, instanceIndex) {
    const group = new THREE.Group();

    // === СОЛНЕЧНАЯ ПАНЕЛЬ ===
    if (moduleId.includes('panel')) {
        const boomLen = 1.8;
        const boom = new THREE.Mesh(
            new THREE.CylinderGeometry(0.03, 0.03, boomLen, 8),
            new THREE.MeshStandardMaterial({color: 0xdddddd, metalness: 0.85, roughness: 0.15})
        );
        boom.rotation.z = Math.PI / 2;
        boom.position.set(boomLen / 2, 0, 0);
        group.add(boom);

        const joint = new THREE.Mesh(
            new THREE.SphereGeometry(0.06, 16, 16),
            new THREE.MeshStandardMaterial({color: 0xaaaaaa, metalness: 0.95, roughness: 0.05})
        );
        group.add(joint);

        const panelGroup = new THREE.Group();
        panelGroup.position.set(boomLen + 0.08, 0, 0);
        panelGroup.rotation.y = -Math.PI / 2;

        const frame = new THREE.Mesh(
            new THREE.BoxGeometry(0.08, 3.2, 2.0),
            new THREE.MeshStandardMaterial({
                color: 0xffffff,
                metalness: 0.6,
                roughness: 0.25,
                emissive: 0x222222,
                emissiveIntensity: 0.3
            })
        );
        panelGroup.add(frame);

        const glass = new THREE.Mesh(
            new THREE.BoxGeometry(0.09, 3.0, 1.8),
            new THREE.MeshStandardMaterial({
                color: 0x3388ff,
                metalness: 0.7,
                roughness: 0.1,
                emissive: 0x1144aa,
                emissiveIntensity: 0.5
            })
        );
        panelGroup.add(glass);

        const rows = 8, cols = 5;
        const cH = 3.0 / rows - 0.06, cW = 1.8 / cols - 0.06;
        for (let i = 0; i < rows; i++) {
            for (let j = 0; j < cols; j++) {
                const cell = new THREE.Mesh(
                    new THREE.BoxGeometry(0.1, cH, cW),
                    new THREE.MeshStandardMaterial({
                        color: 0x4499ff,
                        metalness: 0.75,
                        roughness: 0.1,
                        emissive: 0x1155cc,
                        emissiveIntensity: 0.4
                    })
                );
                cell.position.set(0, -1.35 + i * (cH + 0.06) + cH / 2, -0.78 + j * (cW + 0.06) + cW / 2);
                panelGroup.add(cell);
            }
        }
        for (let i = 0; i <= rows; i++) {
            const line = new THREE.Mesh(
                new THREE.BoxGeometry(0.1, 0.015, 1.8),
                new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    metalness: 0.95,
                    roughness: 0.05,
                    emissive: 0x444444,
                    emissiveIntensity: 0.3
                })
            );
            line.position.set(0, -1.5 + i * (3.0 / rows), 0);
            panelGroup.add(line);
        }
        for (let j = 0; j <= cols; j++) {
            const line = new THREE.Mesh(
                new THREE.BoxGeometry(0.1, 3.0, 0.015),
                new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    metalness: 0.95,
                    roughness: 0.05,
                    emissive: 0x444444,
                    emissiveIntensity: 0.3
                })
            );
            line.position.set(0, 0, -0.9 + j * (1.8 / cols));
            panelGroup.add(line);
        }
        group.add(panelGroup);

        // РАСКЛАДКА ПАНЕЛЕЙ ПО АЗИМУТУ
// Цилиндр (4 панели) — каждые 90°, CubeSat и Сфера (2 панели) — каждые 180°
        const maxPanels = currentSatelliteType === 'cylindrical' ? 4 : 2;
        const angleStep = (2 * Math.PI) / maxPanels;
        const angle = instanceIndex * angleStep;
        const radius = currentSatelliteType === 'cylindrical' ? 1.9 : 1.2;
        group.position.set(Math.cos(angle) * radius, position.y || 0, Math.sin(angle) * radius);
        group.rotation.y = -angle;
    }
    // === АНТЕННЫ / S-BAND / GPS / STARTRACKER / ДИПОЛЬ ===
    else if (moduleId.includes('antenna') || moduleId.includes('sband') ||
        moduleId.includes('uhf') || moduleId.includes('gps') ||
        moduleId.includes('startracker') || moduleId.includes('transmitter') ||
        moduleId.includes('dipole')) {
        const pole = new THREE.Mesh(
            new THREE.CylinderGeometry(0.025, 0.025, 0.8, 8),
            new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.95, roughness: 0.05})
        );
        group.add(pole);
        if (moduleId.includes('antenna') || moduleId.includes('sband') || moduleId.includes('dipole')) {
            const dish = new THREE.Mesh(
                new THREE.SphereGeometry(0.18, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2),
                new THREE.MeshStandardMaterial({
                    color: 0xcccccc,
                    metalness: 0.9,
                    roughness: 0.1,
                    side: THREE.DoubleSide
                })
            );
            dish.position.set(0, 0.4, 0);
            dish.rotation.x = Math.PI;
            group.add(dish);
            const center = new THREE.Mesh(
                new THREE.SphereGeometry(0.04, 8, 8),
                new THREE.MeshStandardMaterial({color: 0xff6600, metalness: 0.5, roughness: 0.3})
            );
            center.position.set(0, 0.4, 0);
            group.add(center);
        }
        const off = instanceIndex * 0.25;
        group.position.set(position.x * 0.3, 1.2 + off, position.z * 0.3);
    }
    // === КАМЕРЫ / СПЕКТРОМЕТРЫ / ДЕТЕКТОРЫ / РАДИОМЕТРЫ ===
    else if (moduleId.includes('camera') || moduleId.includes('spectrometer') ||
        moduleId.includes('detector') || moduleId.includes('radiometer')) {
        const body = new THREE.Mesh(
            new THREE.BoxGeometry(0.28, 0.28, 0.38),
            new THREE.MeshStandardMaterial({color: 0x2a2a2a, metalness: 0.7, roughness: 0.3})
        );
        group.add(body);
        const lens = new THREE.Mesh(
            new THREE.CylinderGeometry(0.1, 0.1, 0.08, 16),
            new THREE.MeshStandardMaterial({color: 0x0066cc, metalness: 0.5, roughness: 0.1, emissive: 0x001133})
        );
        lens.rotation.x = Math.PI / 2;
        lens.position.set(0, 0, 0.23);
        group.add(lens);
        const ring = new THREE.Mesh(
            new THREE.TorusGeometry(0.1, 0.015, 8, 16),
            new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.9, roughness: 0.1})
        );
        ring.position.set(0, 0, 0.23);
        group.add(ring);
        group.position.set(0.5, 0.5 - instanceIndex * 0.3, 0.5);
    }
    // === ДВИГАТЕЛИ / КАТУШКИ / СТАБИЛИЗАТОРЫ ===
    else if (moduleId.includes('engine') || moduleId.includes('coil') || moduleId.includes('spin')) {
        const body = new THREE.Mesh(
            new THREE.CylinderGeometry(0.5, 0.55, 1.2, 32),
            new THREE.MeshStandardMaterial({
                color: moduleId.includes('ion') ? 0x4488cc : (moduleId.includes('resisto') ? 0x884422 : 0x888888),
                metalness: 0.85, roughness: 0.2
            })
        );
        group.add(body);
        const flange = new THREE.Mesh(
            new THREE.CylinderGeometry(0.6, 0.6, 0.15, 32),
            new THREE.MeshStandardMaterial({color: 0xaaaaaa, metalness: 0.9, roughness: 0.1})
        );
        flange.position.y = 0.65;
        group.add(flange);
        const nozzle = new THREE.Mesh(
            new THREE.ConeGeometry(0.7, 1.0, 32),
            new THREE.MeshStandardMaterial({color: 0x444444, metalness: 0.9, roughness: 0.1})
        );
        nozzle.position.y = -1.1;
        nozzle.rotation.x = Math.PI;
        group.add(nozzle);
        const inner = new THREE.Mesh(
            new THREE.ConeGeometry(0.6, 0.8, 32),
            new THREE.MeshStandardMaterial({color: 0x222222, metalness: 0.95, roughness: 0.05})
        );
        inner.position.y = -1.05;
        inner.rotation.x = Math.PI;
        group.add(inner);
        for (let i = 0; i < 6; i++) {
            const r = new THREE.Mesh(
                new THREE.TorusGeometry(0.52 + i * 0.02, 0.03, 8, 32),
                new THREE.MeshStandardMaterial({color: 0xaaaaaa, metalness: 0.9, roughness: 0.1})
            );
            r.position.y = -0.3 + i * 0.2;
            r.rotation.x = Math.PI / 2;
            group.add(r);
        }
        for (let i = 0; i < 8; i++) {
            const tube = new THREE.Mesh(
                new THREE.CylinderGeometry(0.04, 0.04, 1.2, 8),
                new THREE.MeshStandardMaterial({color: 0xff4400, metalness: 0.7, roughness: 0.3})
            );
            const a = (i / 8) * Math.PI * 2;
            tube.position.set(Math.cos(a) * 0.55, 0, Math.sin(a) * 0.55);
            group.add(tube);
        }
        for (let i = 0; i < 8; i++) {
            const bolt = new THREE.Mesh(
                new THREE.CylinderGeometry(0.04, 0.04, 0.1, 8),
                new THREE.MeshStandardMaterial({color: 0x666666, metalness: 0.9, roughness: 0.1})
            );
            const a = (i / 8) * Math.PI * 2;
            bolt.position.set(Math.cos(a) * 0.5, 0.7, Math.sin(a) * 0.5);
            group.add(bolt);
        }
        group.position.set(0, -1.7, 0);
    }
    // === РАДИАТОРЫ ===
    else if (moduleId.includes('radiator')) {
        const panel = new THREE.Mesh(
            new THREE.BoxGeometry(0.15, 2.0, 1.2),
            new THREE.MeshStandardMaterial({color: 0xcccccc, metalness: 0.7, roughness: 0.3})
        );
        group.add(panel);
        for (let i = 0; i < 10; i++) {
            const tube = new THREE.Mesh(
                new THREE.CylinderGeometry(0.025, 0.025, 2.0, 8),
                new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.9, roughness: 0.1})
            );
            tube.position.set(0.08, 0, -0.5 + i * 0.11);
            group.add(tube);
        }
        const strut = new THREE.Mesh(
            new THREE.CylinderGeometry(0.05, 0.05, 0.8, 8),
            new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.6, roughness: 0.3})
        );
        strut.position.set(0.5, 0, 0);
        strut.rotation.z = Math.PI / 2;
        group.add(strut);
        const angle = instanceIndex * Math.PI / 2 + Math.PI / 4;
        const radius = 1.5;
        group.position.set(Math.cos(angle) * radius, position.y || 0, Math.sin(angle) * radius);
        group.rotation.y = -angle;
    }
    // === АККУМУЛЯТОРЫ / PDU / ДАТЧИКИ / ПРОЧЕЕ ===
    else {
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(0.38, 0.38, 0.38),
            new THREE.MeshStandardMaterial({
                color: moduleId.includes('battery') ? 0x00aa00 :
                    moduleId.includes('pdu') ? 0xffaa00 :
                        (moduleId.includes('sensor') || moduleId.includes('therm') || moduleId.includes('dosimeter')) ? 0x00aaff :
                            (moduleId.includes('gyro') || moduleId.includes('flywheel') || moduleId.includes('mag')) ? 0xaa00ff :
                                0x666666,
                metalness: 0.6, roughness: 0.4
            })
        );
        group.add(box);
        const ind = new THREE.Mesh(
            new THREE.SphereGeometry(0.04, 8, 8),
            new THREE.MeshStandardMaterial({color: 0x00ff00, emissive: 0x00ff00, emissiveIntensity: 0.5})
        );
        ind.position.set(0.13, 0.13, 0.2);
        group.add(ind);
        const conMat = new THREE.MeshStandardMaterial({color: 0x888888, metalness: 0.9, roughness: 0.1});
        for (let i = 0; i < 2; i++) {
            const con = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.08, 8), conMat);
            con.position.set(-0.08 + i * 0.16, -0.2, 0);
            con.rotation.x = Math.PI / 2;
            group.add(con);
        }
        // Стопка по Y в зависимости от номера экземпляра
        group.position.set(
            (Math.random() - 0.5) * 0.8,
            (Math.random() - 0.5) * 1.2 - instanceIndex * 0.25,
            (Math.random() - 0.5) * 0.6
        );
    }

    return group;
}

function animateAttach(mesh) {
    const orig = mesh.scale.clone();
    mesh.scale.set(0, 0, 0);
    let p = 0;
    const step = () => {
        p += 0.05;
        if (p < 1) {
            const e = 1 - Math.pow(1 - p, 3);
            mesh.scale.set(orig.x * e, orig.y * e, orig.z * e);
            requestAnimationFrame(step);
        } else {
            mesh.scale.copy(orig);
        }
    };
    step();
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
let minMassByType = {};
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

// ============================================================
//  ПАНЕЛЬ ТЕЛЕМЕТРИИ (разметка — в index.html, оформление — в style.css)
// ============================================================
// Предварительная проверка сборки по тем же правилам, что calculate() в app.py.
// Окончательное решение всё равно принимает сервер.
function preflightChecks(type, ids, orbitKey, t) {
    const db = modulesDB, checks = [];
    const allowed = (ALLOWED_ORBITS[type] || []).includes(orbitKey);
    if (!allowed) return [{ok: false, text: `Орбита ${orbitKey} недоступна для этого типа`}];
    checks.push({ok: t.balance >= 0, text: t.balance >= 0 ? 'Энергии хватает' :
            `Не хватает ${fmt(-t.balance)} Вт — добавьте панели или уберите потребителей`});
    checks.push({ok: t.batteryOk, text: t.batteryOk ? 'Батарея переживёт тень Земли' :
            `Батарее не хватает ${fmt(t.needCap - t.capacity)} Вт·ч на тень`});
    checks.push({ok: !t.overLimit, text: !t.overLimit ? 'Масса в пределах лимита' :
            `Перегруз: ${fmt(t.wetMass)} из ${t.limit} кг (с топливом)`});
    const minMass = (minMassByType[type] || {})[orbitKey] || 0;
    checks.push({ok: t.dryMass >= minMass, text: t.dryMass >= minMass ? `Масса не меньше ${minMass} кг` :
            `Нужно ещё ${fmt(minMass - t.dryMass)} кг до минимума ${minMass} кг`});
    // Обязательные модули орбиты
    const req = (CATALOG.orbit_requirements || {})[orbitKey] || {};
    const labels = CATALOG.requirement_labels || {};
    const missing = Object.entries(req).filter(([, list]) => !list.some(id => ids.includes(id))).map(([c]) => labels[c] || c);
    checks.push({ok: !missing.length, text: !missing.length ? `Все обязательные модули для ${orbitKey}` :
            `Не хватает: ${missing.join(', ')}`});
    // Зависимости (поле requires в modules.json)
    const roles = new Set(ids.map(id => (db[id] || {}).role));
    const unmet = [...new Set(ids)].filter(id => (db[id]?.requires || []).some(r => !roles.has(r)));
    checks.push({ok: !unmet.length, text: !unmet.length ? 'Связь: всем модулям хватает антенны' :
            `Без антенны не заработают: ${unmet.map(id => db[id].name).join(', ')}`});
    return checks;
}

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

    const pct = x => Math.max(0, Math.min(100, x * 100)) + '%';
    const state = (id, s) => {
        const el = document.getElementById(id);
        if (el) el.dataset.state = s;     // ok | warn | bad | idle — цвета в style.css
    };
    const bar = (id, frac) => {
        const el = document.getElementById(id);
        if (el) el.style.width = pct(frac);
    };
    const empty = t.count === 0;

    // Масса
    const minMass = (minMassByType[currentSatelliteType] || {})[orbitKey] || 0;
    setText('totalMass', `${fmt(t.wetMass)} кг`);
    setText('massLimit', t.limit ? `лимит ${t.limit} кг` : '');
    setText('fuelMass', t.fuel > 0 ? `сухая ${fmt(t.dryMass)} + топливо ${fmt(t.fuel)} кг` :
        (empty ? 'Перетащите модули со склада' : 'без топлива (нет двигателя)'));
    bar('massBar', t.limit ? t.wetMass / t.limit : 0);
    const mark = document.getElementById('massMinMark');
    if (mark) { mark.style.left = pct(t.limit ? minMass / t.limit : 0); mark.title = `минимум для ${orbitKey}: ${minMass} кг`; }
    state('teleMass', empty ? 'idle' : t.overLimit ? 'bad' : t.dryMass < minMass ? 'warn' : 'ok');

    // Энергия
    setText('totalEnergy', `${t.balance >= 0 ? '+' : ''}${fmt(t.balance)} Вт`);
    setText('solarPower', `генерация ${fmt(t.pAvg, 0)} · потребление ${fmt(t.load)} Вт`);
    bar('energyBar', t.pAvg > 0 ? t.load / t.pAvg : 1);
    state('teleEnergy', empty ? 'idle' : t.balance < 0 ? 'bad' : t.load / Math.max(t.pAvg, 1e-9) > 0.8 ? 'warn' : 'ok');

    // Батарея
    setText('eclipseInfo', `тень ${fmt(t.eclipseMin, 0)} мин`);
    setText('batteryInfo', `${fmt(t.capacity, 0)} Вт·ч`);
    setText('batteryNeed', `нужно ${fmt(t.needCap)} Вт·ч (запас 25%, разряд до 80%)`);
    bar('batteryBar', t.needCap > 0 ? t.capacity / t.needCap : 1);
    state('teleBattery', empty ? 'idle' : t.batteryOk ? 'ok' : 'bad');

    // Орбита
    setText('orbitalVelocity', `${fmt(t.velocity, 2)} км/с`);
    setText('orbitalPeriod', t.periodMin >= 120 ? `${fmt(t.periodMin / 60)} ч` : `${fmt(t.periodMin)} мин`);
    setText('totalModules', String(t.count));

    // Готовность к запуску
    setText('checkOrbit', orbitKey);
    const list = document.getElementById('teleChecks');
    if (list) {
        const checks = empty ? [{ok: null, text: 'Соберите спутник — здесь появится проверка'}]
            : preflightChecks(currentSatelliteType, installedModules, orbitKey, t);
        list.replaceChildren(...checks.map(c => {
            const li = document.createElement('li');
            li.className = c.ok === null ? 'idle' : c.ok ? 'ok' : 'bad';
            li.textContent = c.text;
            return li;
        }));
    }
}

// Тексты карточек орбит зависят от типа спутника (мин. масса) и от правил расчёта (аккумулятор)
function refreshOrbitCardTexts() {
    document.querySelectorAll('.orbit-card').forEach(card => {
        const key = (card.dataset.orbit || card.querySelector('h2')?.textContent || '').trim().toUpperCase();
        const minMass = (minMassByType[currentSatelliteType] || {})[key];
        if (minMass !== undefined) {
            card.querySelectorAll('.orbit-stat').forEach(el => {
                if (!el.textContent.includes('Мин. масса')) return;
                const icon = el.querySelector('.stat-icon');
                el.textContent = ' Мин. масса: ' + minMass + ' кг';
                if (icon) el.prepend(icon);
            });
        }
        const req = card.querySelector('.orbit-requirements');
        if (req && !req.textContent.includes('Аккумулятор')) req.textContent += ', Аккумулятор';
    });
}

// ============================================================
//  БЛОКИРОВКА ОРБИТ ДЛЯ CubeSat
// ============================================================
function applyOrbitRestrictions() {
    refreshOrbitCardTexts();
    document.querySelectorAll('.orbit-card').forEach(card => {
        const key = (card.dataset.orbit || card.querySelector('h2')?.textContent || '').trim().toUpperCase();
        const allowed = (ALLOWED_ORBITS[currentSatelliteType] || []).includes(key);
        card.classList.toggle('disabled', !allowed);
        card.style.opacity = allowed ? '1' : '.35';
        card.style.pointerEvents = allowed ? 'auto' : 'none';
        // Состояние карточки пересчитывается при каждом вызове: плашку добавляем только
        // недоступной орбите и ОБЯЗАТЕЛЬНО убираем у доступной. Раньше плашка, добавленная
        // для CubeSat, оставалась на MEO/GEO и у цилиндра с шаром.
        const note = card.querySelector('.orbit-note');
        if (allowed) {
            if (note) note.remove();
        } else if (!note) {
            const el = document.createElement('div');
            el.className = 'orbit-note';
            el.style.cssText = 'font-size:.75em;color:#ff6b6b;margin-top:8px;';
            el.textContent = '⛔ Недоступно для этого типа';
            card.appendChild(el);
        }
    });
}

// ============================================================
//  UI: КАТЕГОРИИ / ЭКРАНЫ
// ============================================================
function toggleCategory(header) {
    header.nextElementSibling.classList.toggle('collapsed');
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
        alert('⚠️ Сначала установите модули!');
        return;
    }
    document.getElementById('mainScreen').style.display = 'none';
    document.getElementById('orbitScreen').style.display = 'flex';
    selectedOrbit = null;
    document.getElementById('flyBtn').disabled = true;
    document.getElementById('selectedOrbitInfo').innerHTML = '<p>👆 Выберите орбиту</p>';
    document.querySelectorAll('.orbit-card').forEach(c => c.classList.remove('selected'));
    applyOrbitRestrictions();
}

function backToAssembly() {
    document.getElementById('orbitScreen').style.display = 'none';
    document.getElementById('mainScreen').style.display = 'grid';
    setTimeout(resize3D, 100);
}

function selectOrbit(orbit, element) {
    const allowed = (ALLOWED_ORBITS[currentSatelliteType] || []).includes(orbit);
    if (!allowed) {
        toast('⛔ Эта орбита недоступна для выбранного типа');
        return;
    }
    selectedOrbit = orbit;
    document.getElementById('flyBtn').disabled = false;
    document.querySelectorAll('.orbit-card').forEach(c => c.classList.remove('selected'));
    element.classList.add('selected');
    document.getElementById('selectedOrbitInfo').innerHTML =
        `<p>✅ Выбрана: <strong style="color:#00ff88">${orbit}</strong></p>`;
}

// ============================================================
//  ЗАПУСК
// ============================================================
// Итог запуска определяет ТОЛЬКО сервер (/calculate). Если сервер недоступен,
// успех не имитируется: правила проверки живут на бэкенде, и дублировать их
// на клиенте нельзя — они бы расходились.
const CALC_TIMEOUT_MS = 8000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function requestCalculation(payload) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CALC_TIMEOUT_MS);
    let res;
    try {
        res = await fetch(API_BASE + '/calculate', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
            signal: ctrl.signal
        });
    } catch (e) {
        // сеть недоступна, сервер не запущен или не ответил за CALC_TIMEOUT_MS
        return {
            success: false,
            unavailable: true,
            message: '🔌 Сервер расчёта недоступен. Запуск не подтверждён.\n' +
                SERVER_HINT + ' — сборка сохранена.'
        };
    } finally {
        clearTimeout(timer);
    }

    let data = null;
    try {
        data = await res.json();
    } catch (_) { /* ответ не JSON (например, HTML-страница ошибки) */
    }
    if (data && typeof data === 'object' && typeof data.success === 'boolean') return data;

    return {
        success: false,
        message: `⚠️ Сервер вернул некорректный ответ (HTTP ${res.status}). Запуск не подтверждён.`
    };
}

async function launchSatellite() {
    if (!selectedOrbit) return;
    document.getElementById('orbitScreen').style.display = 'none';
    document.getElementById('launchScreen').style.display = 'flex';
    document.getElementById('launchResult').style.display = 'none';
    document.getElementById('launchScreen').classList.remove('has-result');
    document.getElementById('launchAnimation').style.display = 'block';
    LaunchScene.start({orbit: selectedOrbit, type: currentSatelliteType});   // анимация выхода на орбиту

    // Запрос уходит сразу и идёт параллельно с анимацией
    const resultPromise = requestCalculation({
        modules: installedModules,
        orbit: selectedOrbit,
        satellite_type: currentSatelliteType
    });

    const stagesEl = document.getElementById('launchStages');
    stagesEl.innerHTML = '';
    const pushStage = (text, failed = false) => {
        const prev = stagesEl.lastElementChild;
        if (prev) prev.classList.remove('active');
        const d = document.createElement('div');
        d.className = 'launch-stage active';
        if (failed) d.style.color = '#ff4444';
        d.textContent = text;
        stagesEl.appendChild(d);
    };

    for (const text of ['🔍 Проверка систем...', '⛽ Заправка...', '🚀 Запуск...', '🌍 Выход на орбиту...']) {
        await sleep(600);
        pushStage(text);
    }

    // Последний этап показываем только по реальному ответу сервера
    const data = await resultPromise;
    LaunchScene.resolve(data);     // анимация завершается по реальному ответу сервера
    await sleep(600);
    if (data.success) pushStage('✅ Спутник на орбите!');
    else if (data.unavailable) pushStage('🔌 Нет связи с сервером', true);
    else pushStage('❌ Запуск отменён', true);

    showResult(data);
}

// ============================================================
//  ЭКРАН РЕЗУЛЬТАТА
//  Разметка — в index.html (#launchResult, шаблоны #tplKpi и #tplModuleRow),
//  оформление — в style.css. Здесь только заполнение данными.
//  Успех: слева итог и состав, справа похожий реальный спутник.
//  Неудача: прежний компактный экран с кнопкой «Вернуться к сборке».
// ============================================================
const fmt = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('ru-RU');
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

function renderKpis(data) {
    const d = data.details || {};
    const dry = typeof d.fuel_mass === 'number' ? data.mass - d.fuel_mass : data.mass;
    const rows = [
        ['🌍 Орбита', selectedOrbit, `${fmt(orbitPresets[selectedOrbit].height / 1000, 0)} км`],
        ['⚖️ Масса', `${fmt(data.mass)} кг`, d.fuel_mass > 0 ? `сухая ${fmt(dry)} + топливо ${fmt(d.fuel_mass)}` : 'без топлива'],
        ['⚡ Баланс', `${data.energy >= 0 ? '+' : ''}${fmt(data.energy)} Вт`, `запас ${fmt(d.margin_pct || 0, 0)}%`, true],
        ['☀️ Генерация', `${fmt(d.power_avg)} Вт`, 'средняя за виток'],
        ['🚀 Скорость', `${fmt(d.velocity, 2)} км/с`, ''],
        ['⏱️ Период', `${fmt(d.period)} мин`, ''],
        ['🌑 Тень', `${fmt(d.eclipse_min, 0)} мин`, 'за виток без Солнца'],
        ['🔋 Батарея', `${fmt(d.battery_wh, 0)} Вт·ч`, `нужно ${fmt(d.battery_need_wh)} Вт·ч`, true]
    ];
    const box = document.getElementById('resultStats');
    box.replaceChildren(...rows.map(([label, value, sub, good]) => {
        const el = fromTemplate('tplKpi', {'kpi-label': label, 'kpi-value': value, 'kpi-sub': sub});
        el.classList.toggle('good', !!good);
        return el;
    }));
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
        head.textContent = cat.label;
        nodes.push(head);
        ids.forEach(id => {
            const m = modulesDB[id], n = counts[id];
            dryMass += m.mass * n;
            const tech = m.area > 0 ? `☀ ${fmt(m.area * n, 2)} м²` : m.capacity > 0 ? `🔋 ${fmt(m.capacity * n, 0)} Вт·ч`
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
    setText('resultModulesTotal', `${installedModules.length} мод. · ${fmt(dryMass, 2)} кг сухая`);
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

function showResult(data) {
    setTimeout(() => {
        const box = document.getElementById('launchResult');
        document.getElementById('launchAnimation').style.display = 'none';
        box.style.display = 'block';
        const screen = document.getElementById('launchScreen');
        screen.classList.add('has-result');
        screen.scrollTop = 0;
        box.classList.toggle('is-success', !!data.success);

        const title = document.getElementById('resultTitle');
        title.textContent = data.success ? '🎉 Успешный запуск!' :
            (data.unavailable ? '🔌 Сервер недоступен' : '❌ Запуск невозможен');
        title.style.color = data.success ? '#00ff88' : '#ff4444';
        // Переносы строк показывает CSS (white-space: pre-line) — HTML из ответа не вставляем
        setText('resultMessage', (data.message || '') +
            (data.errors ? '\n' + data.errors.map(e => '• ' + e).join('\n') : ''));

        document.getElementById('resultModules').hidden = !data.success;
        document.getElementById('backToBuildBtn').hidden = !!data.success;

        if (data.success) {
            renderKpis(data);
            renderModules();
            renderAnalog(data.analog, data);
        } else {
            document.getElementById('resultAnalog').hidden = true;
            // Масса и баланс есть только в ответе сервера — не выдумываем их при его отсутствии
            const rows = [['🌍 Орбита', selectedOrbit]];
            if (typeof data.mass === 'number') rows.push(['⚖️ Масса', data.mass + ' кг']);
            if (typeof data.energy === 'number') rows.push(['⚡ Баланс', data.energy + ' Вт']);
            document.getElementById('resultStats').replaceChildren(...rows.map(([k, v]) => {
                const div = document.createElement('div');
                const strong = document.createElement('strong');
                strong.textContent = v;
                div.append(k + ': ', strong);
                return div;
            }));
        }
    }, 1000);
}

function returnToAssemblyAfterFailure() {
    LaunchScene.stop();
    document.getElementById('launchScreen').style.display = 'none';
    document.getElementById('mainScreen').style.display = 'grid';
    selectedOrbit = null;
    setTimeout(resize3D, 100);
}

function resetAll() {
    // Сцену НЕ пересоздаём: renderer, обработчики и цикл animate() живут всю сессию.
    // Раньше is3DInitialized сбрасывался, и каждый новый спутник добавлял ещё один
    // renderer и ещё один цикл animate() — FPS падал, а WebGL-контекст мог быть сброшен.
    LaunchScene.stop();            // фоновая анимация не должна работать на других экранах
    clearSatellite();
    selectedOrbit = null;
    currentSatelliteType = null;
    updateTelemetry();
    document.getElementById('launchScreen').style.display = 'none';
    document.getElementById('mainScreen').style.display = 'none';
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
