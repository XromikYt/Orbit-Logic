// ====================================================================
//  ORBIT LOGIC — cosmo.js
//  Экран «Откуда запускаем»: Земля на весь экран → нажатие → подлёт и выезжающая панель → «Место взлёта».
//  Космодромы и факты — launchers.json (cosmodromes), 3D — globe3d.js.
//
//  Что считается (упрощённо, для круговой орбиты):
//    скорость на орбите            v = √(μ / (R + h))
//    помощь вращения Земли         Δv = 465 · cos i          (i — наклонение орбиты)
//    направление пуска (азимут)    sin A = cos i / cos φ     (φ — широта; A отсчитывается от севера к востоку)
//    поворот плоскости, если i < φ Δv = 2 · v · sin((φ − i) / 2)
//    нужно от ракеты               v₂₀₀ − Δv_вращения + потери (1,5–2,0 км/с)
//  Начальная орбита в расчёте — 200 км: для таких орбит даны и цифры грузоподъёмности.
//  Пользуется общими функциями app.js (LAUNCH, selectedOrbit, selectedSite, el, fmt, openSources).
// ====================================================================
(function () {
    'use strict';

    const MU_E = 3.986e14, R_E = 6371000;
    const V_EQ = 2 * Math.PI * 6378137 / 86164;                       // скорость экватора, м/с (окружность за звёздные сутки)
    const PARKING_KM = 200;
    const D2R = Math.PI / 180;

    const speedAt = km => Math.sqrt(MU_E / (R_E + km * 1000));          // м/с
    const rotationAt = lat => V_EQ * Math.cos(lat * D2R);               // м/с на восток
    const f = (x, d = 0) => Number(x).toLocaleString('ru-RU', {minimumFractionDigits: d, maximumFractionDigits: d});

    // Пуск на орбиту с наклонением inc с широты lat
    function launchMath(lat, inc, losses) {
        const v = speedAt(PARKING_KM);
        const direct = inc >= Math.abs(lat) - 1e-6 && inc <= 180 - Math.abs(lat) + 1e-6;
        // если орбита наклонена меньше широты: стартуем на восток (наклонение = широте) и поворачиваем плоскость
        const startInc = direct ? inc : Math.abs(lat);
        const bonus = V_EQ * Math.cos(startInc * D2R);
        const sinA = Math.max(-1, Math.min(1, Math.cos(startInc * D2R) / Math.cos(lat * D2R)));
        const azimuth = Math.asin(sinA) / D2R;
        const turn = direct ? 0 : 2 * v * Math.sin((Math.abs(lat) - inc) / 2 * D2R);
        return {
            v, direct, bonus, azimuth: (azimuth + 360) % 360, azimuth2: (180 - azimuth + 360) % 360, turn,
            gap: direct ? 0 : Math.abs(lat) - inc,
            need: losses.map(x => v - bonus + turn + x * 1000)
        };
    }

    let incTarget = null;           // выбранное наклонение для низкой орбиты
    let current = null;             // id космодрома на экране (null — вся Земля)
    let panelOpen = false;          // выехала ли панель

    const cosmo = id => LAUNCH.cosmodromes[id];
    const rocketsOf = id => Object.entries(LAUNCH.launchers).filter(([, l]) => l.sites.includes(cosmo(id).name));
    const latText = lat => `${f(Math.abs(lat), 1)}° ${lat >= 0 ? 'с. ш.' : 'ю. ш.'}`;

    // ---------- фото космодрома: настоящий снимок всегда вместе с автором и лицензией (launchers.json) ----------
    function photoFigure(ph) {
        const figure = el('figure', 'gs-art');
        const img = pendingPhotos.get(ph) || el('img');
        pendingPhotos.set(ph, null);   // больше не удерживаем снимок и не загружаем его заранее
        img.alt = ph.caption;
        img.onerror = () => figure.remove();                       // нет файла — не показываем пустую рамку
        // Если предварительная загрузка не удалась, запросим снимок при открытии.
        if (!img.src || (img.complete && !img.naturalWidth)) img.src = ph.file;
        const link = (text, url) => {
            const a = el('a', '', text);
            a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
            return a;
        };
        const credit = el('span', 'gs-photo-credit');
        credit.append(`Фото: ${ph.author} · `, ph.license_url ? link(ph.license, ph.license_url) : ph.license,
            ' · ', link('источник', ph.page), ' · кадр обрезан');
        const caption = el('figcaption');
        caption.append(el('span', '', ph.caption), credit);
        figure.append(img, caption);
        return figure;
    }

    // ---------- кольцо орбиты на глобусе и подпись к нему ----------
    function orbitView() {
        const orbit = selectedOrbit;
        if (orbit === 'GEO') return {inclination: 0, radius: 1.42, note: 'Кольцо — геостационарная орбита: в плоскости экватора. Высота на картинке сжата.'};
        if (orbit === 'MEO') return {inclination: 64.8, radius: 1.3, note: 'Кольцо — средняя орбита, наклонение 64,8° (как у ГЛОНАСС). Высота на картинке сжата.'};
        const inc = incTarget === null ? 51.6 : incTarget;
        return {inclination: inc, radius: 1 + 400 / 6371, note: `Кольцо — ваша низкая орбита 400 км в масштабе, наклонение ${f(inc, 1)}°.`};
    }
    function drawOrbit() {
        const o = orbitView();
        setText('gsOrbitNote', o.note);
        if (window.GlobeScene) GlobeScene.setOrbit({inclination: o.inclination, radius: o.radius, site: current ? cosmo(current) : null});
    }

    // ---------- панель, которая выезжает поверх Земли ----------
    const byId = id => document.getElementById(id);

    // сколько экрана закрывает панель — на столько сдвигается Земля
    function insets() {
        if (!panelOpen) return {right: 0, bottom: 0, top: 0};
        const panel = byId('gsPanel');
        if (window.matchMedia('(max-width: 900px)').matches) {                // то же условие — в style.css
            return {right: 0, bottom: panel.offsetHeight, top: byId('gsTop').offsetHeight - 16};
        }
        return {right: panel.offsetWidth + 24, bottom: 0, top: 0};
    }

    function setPanel(open, immediate) {
        panelOpen = open;
        byId('gsPanel').classList.toggle('open', open);
        byId('globeScreen').classList.toggle('panel-open', open);
        if (window.GlobeScene) GlobeScene.setInset(insets(), immediate);
        showTip(null);
    }

    function buildDock() {
        const chip = (key, title, sub, action) => {
            const b = el('button', 'gs-chip');
            b.type = 'button';
            b.dataset.key = key;
            b.append(el('b', '', title), el('span', '', sub));
            b.onclick = action;
            return b;
        };
        byId('gsDock').replaceChildren(
            ...Object.entries(LAUNCH.cosmodromes).map(([id, c]) => chip(id, c.name, latText(c.lat), () => openSite(id))),
            chip('earth', 'О Земле', 'почему важно место', openEarth));
    }

    function markDock(key) {
        byId('gsDock').querySelectorAll('.gs-chip').forEach(b => {
            const on = b.dataset.key === key;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', String(on));
        });
    }

    function overviewTitle() {
        setText('gsTitle', 'Откуда запускаем?');
        setText('gsSub', `Орбита ${selectedOrbit}. Выберите космодром. Нажмите на саму Землю, чтобы узнать о ней.`);
        byId('gsAllBtn').hidden = true;
    }

    // ---------- вся Земля на весь экран, панель спрятана ----------
    // reset — открыли экран заново: вернуть общий вид и перерисовать кольцо
    function showWhole(reset) {
        const leaving = reset || current !== null;
        current = null;
        incTarget = null;
        setPanel(false);
        markDock(null);
        overviewTitle();
        if (!leaving) return;                                  // просто закрыли рассказ о Земле: вид не трогаем
        if (window.GlobeScene) GlobeScene.showAll();
        drawOrbit();
    }

    // ---------- рассказ о Земле ----------
    function openEarth() {
        const leaving = current !== null;
        current = null;
        incTarget = null;
        const orbitKm = orbitPresets[selectedOrbit].height / 1000;
        const head = el('div');
        head.append(el('h2', 'gs-h', 'Земля'),
            el('p', 'gs-lead', 'Ракета стартует не с места: Земля вращается, и вся её поверхность движется на восток. Если пускать ракету в ту же сторону, ' +
                'часть нужной скорости она получает бесплатно. Поэтому важно, откуда запускать.'));
        const stats = el('div', 'gs-stats');
        [['Радиус Земли', `${f(R_E / 1000)} км`], ['Оборот вокруг оси', '23 ч 56 мин'],
            ['Скорость на экваторе', `${f(V_EQ)} м/с`], [`Скорость на орбите ${f(orbitKm)} км`, `${f(speedAt(orbitKm) / 1000, 2)} км/с`]
        ].forEach(([k, v]) => { const t = el('div', 'gs-stat'); t.append(el('span', '', k), el('b', '', v)); stats.append(t); });
        const formula = el('div', 'gs-formula');
        formula.append(el('b', '', 'помощь вращения = 465 м/с × cos(широты)'),
            el('span', '', 'Чем ближе к экватору, тем больше помощь; на полюсе её нет. Наведите на любую точку Земли, чтобы увидеть значение там.'));

        const list = el('div', 'gs-sites');
        Object.entries(LAUNCH.cosmodromes).forEach(([id, c]) => {
            const b = el('button', 'gs-site');
            b.type = 'button';
            b.append(el('b', '', c.name), el('span', '', `${latText(c.lat)} · помощь на восток ${f(rotationAt(c.lat))} м/с`),
                el('small', '', rocketsOf(id).map(([, l]) => l.short).join(', ')));
            b.onclick = () => openSite(id);
            list.append(b);
        });
        byId('gsPanelBody').replaceChildren(head, stats, formula, el('h3', 'gs-sub', 'Выберите космодром'), list);
        byId('gsPanelFoot').replaceChildren();
        byId('gsPanelBody').scrollTop = 0;
        overviewTitle();
        markDock('earth');
        setPanel(true);
        if (leaving) {
            if (window.GlobeScene) GlobeScene.showAll();
            drawOrbit();
        }
    }

    // ---------- космодром ----------
    function openSite(id) {
        const c = cosmo(id);
        if (!c) return;
        current = id;
        incTarget = selectedOrbit === 'LEO' ? c.lat : null;       // начинаем с самого малого прямого наклонения: пуск ровно на восток
        setText('gsTitle', `Космодром ${c.name}`);
        setText('gsSub', `${c.country} · ${c.place}`);
        byId('gsAllBtn').hidden = false;
        renderSite(id);
        byId('gsPanelBody').scrollTop = 0;
        markDock(id);
        setPanel(true);
        if (window.GlobeScene) GlobeScene.focus(id);
        drawOrbit();
    }

    function renderSite(id) {
        const c = cosmo(id);

        const art = c.photo ? photoFigure(c.photo) : null;

        const calc = el('div', 'gs-calc');
        calc.id = 'gsCalc';

        const facts = el('ul', 'gs-facts');
        [`Местность и климат: ${c.terrain_text}.`, ...c.facts].forEach(t => facts.append(el('li', '', t)));
        const src = el('button', 'src-link', 'Откуда эти сведения');
        src.type = 'button';
        src.onclick = () => openSources(`Космодром ${c.name}`, 'Координаты и факты о космодроме.', [c.source]);

        const rockets = el('div', 'gs-rockets');
        rocketsOf(id).forEach(([, l]) => {
            const rec = l.orbits[selectedOrbit], row = el('div', 'gs-rocket' + (rec ? '' : ' off'));
            row.append(el('b', '', l.short));
            if (!rec) row.append(el('span', '', `на ${selectedOrbit} не выводит`));
            else {
                row.append(el('span', '', rec.capacity_kg != null ? `до ${f(rec.capacity_kg)} кг на ${selectedOrbit}` : `на ${selectedOrbit}: цифры в источниках нет`));
                row.append(el('small', '', rec.capacity_kg == null ? '' : !rec.site ? '' : rec.site === c.name ? 'цифра для этой площадки'
                    : `цифра для площадки «${rec.site}»: для этой в источниках нет`));
            }
            rockets.append(row);
        });

        const go = el('button', 'gs-go', 'Место взлёта →');
        go.type = 'button';
        go.onclick = () => goToLaunchSite(id);

        byId('gsPanelBody').replaceChildren(...[art, calc, el('h3', 'gs-sub', 'О космодроме'), facts, src, el('h3', 'gs-sub', 'Отсюда летают'), rockets].filter(Boolean));
        byId('gsPanelFoot').replaceChildren(go);                                     // кнопка видна всегда, не надо листать
        renderCalc(id);
    }

    function row(box, k, v, cls) {
        const line = el('div', 'gs-row' + (cls ? ' ' + cls : ''));
        line.append(el('span', '', k), el('b', '', v));
        box.append(line);
    }

    function renderCalc(id) {
        const c = cosmo(id), box = document.getElementById('gsCalc');
        if (!box) return;
        const losses = (LAUNCH.ascent && LAUNCH.ascent.losses_kms) || [1.5, 2.0];
        const keepSlider = box.querySelector('input[type=range]') === document.activeElement;

        if (selectedOrbit !== 'LEO') {
            box.replaceChildren(el('h3', 'gs-sub', `Пуск отсюда на ${selectedOrbit}`));
            row(box, 'Широта', latText(c.lat));
            row(box, 'Помощь вращения при пуске на восток', `+${f(rotationAt(c.lat))} м/с`);
            if (selectedOrbit === 'GEO') {
                const vGeo = speedAt(orbitPresets.GEO.height / 1000), turn = 2 * vGeo * Math.sin(Math.abs(c.lat) / 2 * D2R);
                row(box, 'Поворот плоскости к экватору', `на ${f(c.lat, 1)}°`, 'warn');
                box.append(el('p', 'gs-note', `Геостационарная орбита лежит в плоскости экватора. Если повернуть плоскость отдельно уже на самой орбите, понадобится ещё ${f(turn / 1000, 2)} км/с ` +
                    `(2 · ${f(vGeo / 1000, 2)} · sin(${f(c.lat, 1)}° / 2)). На деле поворот совмещают с разгоном, и он обходится дешевле. С экватора он не нужен совсем.`));
            } else {
                box.append(el('p', 'gs-note', 'Полный расчёт для средней орбиты здесь не делаем: туда спутник доставляет разгонный блок несколькими включениями.'));
            }
            return;
        }

        const m = launchMath(c.lat, incTarget, losses);
        if (!keepSlider) {
            const head = el('h3', 'gs-sub', 'Пуск отсюда на низкую орбиту');
            const pick = el('div', 'gs-inc');
            const label = el('label', '', 'Наклонение орбиты');
            label.htmlFor = 'gsInc';
            const value = el('b', 'gs-inc-value');
            value.id = 'gsIncValue';
            const range = el('input');
            range.type = 'range'; range.id = 'gsInc'; range.min = '40'; range.max = '100'; range.step = '0.1';
            range.value = String(incTarget);
            range.oninput = () => { incTarget = Number(range.value); renderCalc(id); drawOrbit(); };
            const presets = el('div', 'gs-presets');
            [[c.lat, 'на восток'], [51.6, 'как МКС'], [64.8, 'как ГЛОНАСС'], [98, 'солнечно-синхронная']].forEach(([value_, name]) => {
                const b = el('button', 'gs-preset', `${f(value_, 1)}° · ${name}`);
                b.type = 'button';
                b.onclick = () => { incTarget = value_; range.value = String(value_); renderCalc(id); drawOrbit(); };
                presets.append(b);
            });
            const top = el('div', 'gs-inc-top');
            top.append(label, value);
            pick.append(top, range, presets);
            const out = el('div');
            out.id = 'gsCalcOut';
            box.replaceChildren(head, pick, out);
        }
        setText('gsIncValue', `${f(incTarget, 1)}°`);
        const out = document.getElementById('gsCalcOut');
        out.replaceChildren();
        row(out, 'Широта космодрома', latText(c.lat));
        row(out, 'Помощь вращения Земли', `${m.bonus >= 0 ? '+' : '−'}${f(Math.abs(m.bonus))} м/с`, m.bonus < 0 ? 'warn' : '');
        row(out, 'Азимут пуска', m.direct && Math.abs(m.azimuth - 90) > 1 ? `${f(m.azimuth)}° или ${f(m.azimuth2)}°` : `${f(m.azimuth)}°`);
        if (!m.direct) row(out, 'Поворот плоскости по пути', `+${f(m.turn)} м/с`, m.gap < 0.5 ? 'warn' : 'bad');
        row(out, 'Нужно от ракеты', `${f(m.need[0] / 1000, 2)}–${f(m.need[1] / 1000, 2)} км/с`, 'total');

        let text, cls = '';
        if (!m.direct && m.gap >= 0.5) {
            cls = 'bad';
            text = `Напрямую нельзя: орбита с наклонением ${f(incTarget, 1)}° не поднимается до широты ${f(c.lat, 1)}°. Поворот плоскости стоил бы ещё ${f(m.turn / 1000, 2)} км/с — поэтому такие пуски делают с других площадок.`;
        } else if (!m.direct) {
            cls = 'warn';
            text = `Наклонение чуть меньше широты (на ${f(m.gap, 2)}°). Ракета слегка поворачивает по пути, это стоит всего около ${f(m.turn)} м/с.`;
        } else if (m.bonus < 0) {
            cls = 'warn';
            text = 'Орбита наклонена больше 90°: ракета летит против вращения Земли, и оно мешает.';
        } else {
            text = 'Прямой пуск возможен. Какое из направлений разрешено, зависит от районов падения ступеней.';
        }
        out.append(el('p', 'gs-note ' + cls, text),
            el('p', 'gs-small', `Расчёт упрощённый: начальная круговая орбита ${PARKING_KM} км (${f(m.v / 1000, 2)} км/с), потери на воздух и притяжение ${f(losses[0], 1)}–${f(losses[1], 1)} км/с, азимут без поправки на вращение.`));
    }

    // ---------- переходы ----------
    function open(siteId) {
        const screen = document.getElementById('globeScreen');
        document.getElementById('orbitScreen').style.display = 'none';
        document.getElementById('carrierScreen').style.display = 'none';
        screen.style.display = 'flex';
        screen.scrollTop = 0;
        setText('gsCredit', (LAUNCH.globe && LAUNCH.globe.credit) || '');
        setPanel(false, true);

        const viewBox = document.getElementById('globeView');
        const ok = !!(window.GlobeScene && GlobeScene.mount(viewBox, LAUNCH.globe.texture));
        document.getElementById('gsFallback').hidden = ok;
        if (ok) {
            GlobeScene.onPick = openSite;
            GlobeScene.onTap = tapGlobe;
            GlobeScene.onHover = showTip;
            GlobeScene.setData(LAUNCH.cosmodromes);
            GlobeScene.start();
        }
        buildDock();
        showWhole(true);
        if (siteId && cosmo(siteId)) {
            void byId('gsPanel').offsetWidth;                  // чтобы панель выехала, а не появилась рывком
            openSite(siteId);
        }
    }

    // нажали не на космодром: Земля открывает рассказ о ней, пустое небо закрывает панель
    function tapGlobe(ll) {
        if (!panelOpen) { if (ll) openEarth(); return; }
        if (!ll) showWhole();
        else showTip(ll);                                      // на телефоне подсказка появляется по касанию
    }

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !panelOpen || document.querySelector('dialog[open]')) return;
        if (byId('globeScreen').style.display !== 'none') showWhole();
    });
    window.addEventListener('resize', () => {
        if (panelOpen && window.GlobeScene) GlobeScene.setInset(insets());
    });

    // Пока человек собирает спутник, заранее получаем космодромы и качаем снимок Земли,
    // чтобы вместо Земли не висел пустой шар. Начинаем после загрузки самой страницы.
    window.addEventListener('load', async () => {
        const data = LAUNCH || await loadLaunchers();
        if (!(data && data.cosmodromes && data.globe && window.GlobeScene)) return;
        GlobeScene.preload(data.globe.texture).catch(() => {});   // при открытии глобуса загрузка повторится
    });

    // Снимки понадобятся после выбора орбиты. Храним их до первого показа карточки.
    const pendingPhotos = new WeakMap();
    function preloadPhotos() {
        for (const {photo} of Object.values(LAUNCH?.cosmodromes || {})) {
            if (!photo || pendingPhotos.has(photo)) continue;
            const img = new Image();
            img.src = photo.file;
            pendingPhotos.set(photo, img);
        }
    }

    function showTip(ll) {
        const tip = document.getElementById('glTip');
        if (!tip) return;
        if (!ll) { tip.hidden = true; return; }
        tip.hidden = false;
        tip.textContent = `${latText(ll.lat)} · помощь вращения ${f(rotationAt(ll.lat))} м/с`;
        const width = document.getElementById('globeView').getBoundingClientRect().width - insets().right;
        tip.style.transform = `translate(${Math.round(Math.min(ll.x + 14, width - tip.offsetWidth - 6))}px, ${Math.round(Math.max(6, ll.y - 34))}px)`;
    }

    function close() {
        const screen = document.getElementById('globeScreen');
        if (screen) screen.style.display = 'none';
        if (window.GlobeScene) GlobeScene.stop();
    }

    function goToLaunchSite(id) {
        close();
        selectedSite = id;
        showCarrierScreen();
    }

    function backToOrbit() {
        close();
        selectedSite = null;
        document.getElementById('orbitScreen').style.display = 'flex';
    }

    window.Cosmo = {open, close, backToOrbit, preloadPhotos, showAll: () => showWhole(), openSite, openEarth, launchMath, speedAt, rotationAt, equatorSpeed: V_EQ};
})();
