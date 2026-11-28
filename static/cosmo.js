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

    // ---------- картинки местности: нарисованы кодом, это условный вид ----------
    function terrainSVG(kind) {
        const W = 360, H = 150;
        const fir = (x, y, s, c) => `<path d="M${x} ${y - 30 * s}L${x + 8 * s} ${y - 17 * s}H${x + 4 * s}L${x + 11 * s} ${y - 6 * s}H${x + 5 * s}L${x + 13 * s} ${y + 4 * s}H${x - 13 * s}L${x - 5 * s} ${y - 6 * s}H${x - 11 * s}L${x - 4 * s} ${y - 17 * s}H${x - 8 * s}Z" fill="${c}"/>`;
        const rocket = (x, y) => `<g><rect x="${x - 4}" y="${y - 66}" width="8" height="66" fill="#eef1f7"/><path d="M${x - 4} ${y - 66}Q${x} ${y - 82} ${x + 4} ${y - 66}Z" fill="#eef1f7"/><path d="M${x - 4} ${y - 24}L${x - 12} ${y}H${x - 4}ZM${x + 4} ${y - 24}L${x + 12} ${y}H${x + 4}Z" fill="#c4ccda"/><rect x="${x - 4}" y="${y - 48}" width="8" height="3" fill="#d0463c"/></g>`;
        const mast = (x, y, h) => `<path d="M${x} ${y}V${y - h}M${x + 7} ${y}V${y - h}M${x} ${y - h}L${x + 7} ${y - h + 12}L${x} ${y - h + 24}L${x + 7} ${y - h + 36}L${x} ${y - h + 48}L${x + 7} ${y - h + 60}" stroke="#7b8494" stroke-width="1.6" fill="none"/>`;
        let body = '';
        if (kind === 'taiga') {
            body = `<rect width="${W}" height="${H}" fill="#a9c8e6"/><path d="M0 92Q70 70 150 88T360 80V150H0Z" fill="#5f8372"/><path d="M0 112Q110 100 220 112T360 106V150H0Z" fill="#38584a"/>` +
                [14, 36, 58, 80, 104, 262, 286, 308, 332, 352].map((x, i) => fir(x, 112 + (i % 3) * 5, 1 + (i % 2) * 0.25, i % 2 ? '#1f3b30' : '#27483a')).join('') +
                `<rect x="150" y="116" width="80" height="8" fill="#9aa1ad"/>` + mast(200, 116, 78) + rocket(184, 116) +
                [24, 66, 126, 242, 296, 344].map((x, i) => fir(x, 146, 0.8 + (i % 3) * 0.15, '#17301f')).join('');
        } else if (kind === 'forest') {
            body = `<rect width="${W}" height="${H}" fill="#b9d6f2"/><path d="M0 88Q60 56 130 84T270 70T360 84V150H0Z" fill="#7a9f78"/><path d="M0 114Q120 98 240 112T360 108V150H0Z" fill="#4c7148"/>` +
                [18, 46, 74, 288, 320, 346].map((x, i) => i % 2 ? fir(x, 114, 1.05, '#2c5136') : `<circle cx="${x}" cy="102" r="13" fill="#3d6b3f"/><rect x="${x - 2}" y="110" width="4" height="12" fill="#4a3b2a"/>`).join('') +
                `<rect x="140" y="118" width="108" height="8" fill="#9aa1ad"/>` +
                // мобильная башня обслуживания (52 м) чуть выше ракеты
                `<rect x="206" y="36" width="30" height="82" fill="#d6dbe4" stroke="#7b8494"/>` + [48, 60, 72, 84, 96, 108].map(y => `<path d="M206 ${y}H236" stroke="#7b8494"/>`).join('') +
                rocket(174, 118) +
                [30, 90, 118, 268, 306, 342].map((x, i) => fir(x, 146, 0.75 + (i % 2) * 0.2, '#21402a')).join('');
        } else {
            body = `<rect width="${W}" height="${H}" fill="#cfe4f6"/><circle cx="300" cy="32" r="15" fill="#ffd24d"/><path d="M0 100Q90 82 180 98T360 90V150H0Z" fill="#d9bd83"/><path d="M0 122Q110 106 220 122T360 114V150H0Z" fill="#c8a465"/>` +
                `<rect x="150" y="116" width="86" height="8" fill="#a8aeb9"/>` + mast(204, 116, 74) + rocket(188, 116) +
                `<rect x="40" y="104" width="46" height="12" fill="#b9a887"/><rect x="92" y="108" width="22" height="8" fill="#a8977a"/>` +
                [[30, 138], [118, 142], [266, 134], [322, 144]].map(([x, y]) => `<path d="M${x} ${y}q-6-8-12-6M${x} ${y}q0-10 2-12M${x} ${y}q6-8 12-5" stroke="#7d7a45" stroke-width="1.6" fill="none"/>`).join('');
        }
        return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Условный вид местности">${body}</svg>`;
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

        const art = el('figure', 'gs-art');
        art.innerHTML = terrainSVG(c.terrain);                                       // статичная разметка из кода
        art.append(el('figcaption', '', `Условный вид. Местность: ${c.terrain_text}.`));

        const calc = el('div', 'gs-calc');
        calc.id = 'gsCalc';

        const facts = el('ul', 'gs-facts');
        c.facts.forEach(t => facts.append(el('li', '', t)));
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

        byId('gsPanelBody').replaceChildren(art, calc, el('h3', 'gs-sub', 'О космодроме'), facts, src, el('h3', 'gs-sub', 'Отсюда летают'), rockets);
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
        if (data && data.cosmodromes && data.globe && window.GlobeScene) GlobeScene.preload(data.globe.texture);
    });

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

    window.Cosmo = {open, close, backToOrbit, showAll: () => showWhole(), openSite, openEarth, launchMath, speedAt, rotationAt, equatorSpeed: V_EQ};
})();
