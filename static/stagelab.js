// ====================================================================
//  ORBIT LOGIC — stagelab.js
//  «Почему ракете нужны ступени»: формула Циолковского на настоящих массах ступеней.
//
//  Числа берутся из launchers.json: массы ступеней (vehicle.stages), участки полёта
//  (vehicle.calc.phases) и обычные потери при выведении (ascent.losses_kms). Сервер при запуске
//  проверяет, что на участках сгорает ровно столько топлива, сколько есть в ступенях.
//
//  Формулы:
//    Δv = I · g₀ · ln(m₀ / m₁)                 — скорость от сгорания топлива (Циолковский)
//    v  = √(μ / (R + h))                        — скорость на круговой орбите высотой h
//    Δv_вращения = 465 · cos(i)                 — помощь вращения Земли для орбиты с наклонением i
//                  (465 · cos φ · sin A, где cos i = cos φ · sin A; φ — широта, A — азимут пуска)
//
//  Интерфейс: window.StageLab.open(launcherId, launchData), .close(), .simulate(), .maxPayload()
// ====================================================================
(function () {
    'use strict';

    const G0 = 9.80665, MU = 3.986e14, R_EARTH = 6371000;
    const V_EQUATOR = 2 * Math.PI * 6378137 / 86164;                // м/с: окружность экватора за звёздные сутки

    const orbitSpeed = km => Math.sqrt(MU / (R_EARTH + km * 1000));
    const rotationBonus = inclDeg => V_EQUATOR * Math.cos(inclDeg * Math.PI / 180);

    const stageByKey = (v, key) => v.stages.find(s => s.key === key);
    const countOf = s => s.count || 1;
    const stackMass = v => v.calc.stages.reduce((a, k) => a + stageByKey(v, k).full_t * countOf(stageByKey(v, k)), 0);
    const dryMass = (v, key) => stageByKey(v, key).dry_t * countOf(stageByKey(v, key));

    // Полёт по участкам. drop = false — пустые ступени не отбрасываются, всё остальное то же самое.
    function simulate(v, payloadT, drop) {
        let m = stackMass(v) + payloadT;
        const start = m;
        const phases = v.calc.phases.map(f => {
            const m0 = m, m1 = m0 - f.burn_t, dv = f.isp_s * G0 * Math.log(m0 / m1);
            const planned = f.drop.reduce((a, k) => a + dryMass(v, k), 0);
            const dropT = drop ? planned : 0;
            m = m1 - dropT;
            return {title: f.title, isp: f.isp_s, ispNote: f.isp_note, burn: f.burn_t, m0, m1, dv, dropT, planned};
        });
        return {start, phases, total: phases.reduce((a, p) => a + p.dv, 0)};
    }

    // Самый большой груз (т), при котором набранная скорость не меньше нужной; null — не хватает и без груза
    function maxPayload(v, needMs, drop) {
        if (simulate(v, 0, drop).total < needMs) return null;
        let lo = 0, hi = 1;
        while (simulate(v, hi, drop).total >= needMs && hi < 5000) hi *= 2;
        for (let i = 0; i < 60; i++) {
            const mid = (lo + hi) / 2;
            if (simulate(v, mid, drop).total >= needMs) lo = mid; else hi = mid;
        }
        return lo;
    }

    // ---------- оформление ----------
    const f = (x, d) => Number(x).toLocaleString('ru-RU', {minimumFractionDigits: d, maximumFractionDigits: d});
    const km = ms => f(ms / 1000, 2);
    function h(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    }

    let data = null, rocketId = null, payload = 0, withRotation = true, tableDrop = true, openPhase = 0, askedId = null;
    let ui = null;       // ссылки на обновляемые части окна

    const dialog = () => document.getElementById('stageLab');
    const hasCalc = id => !!(data.launchers[id] && data.launchers[id].vehicle && data.launchers[id].vehicle.calc);

    function facts() {
        const v = data.launchers[rocketId].vehicle, c = v.calc;
        const orb = orbitSpeed(c.orbit_km), rot = rotationBonus(c.inclination_deg);
        const [lo, hi] = data.ascent.losses_kms.map(x => x * 1000);
        const real = data.launchers[rocketId].orbits.LEO.capacity_kg / 1000;
        return {v, c, orb, rot, lo, hi, real};
    }

    function verdict(total, k) {
        if (total >= k.orb + k.hi) return {cls: 'ok', text: `✅ До орбиты хватает, даже если потери большие (${f(k.hi / 1000, 1)} км/с)`};
        if (total >= k.orb + k.lo) return {cls: 'mid', text: '🟡 Хватает, только если потери небольшие'};
        if (total >= k.orb) return {cls: 'bad', text: '⛔ Не хватает: скорость орбиты набрана, но на потери ничего не остаётся'};
        return {cls: 'bad', text: '⛔ Орбита не достигается: скорости не хватает, даже если бы потерь не было'};
    }

    function open(id, launchData) {
        data = launchData;
        const dlg = dialog();
        if (!dlg || !data || !data.ascent) return;
        const withData = Object.keys(data.launchers).filter(hasCalc);
        if (!withData.length) return;
        askedId = id && !hasCalc(id) ? id : null;                 // выбрана ракета без расчёта — объясним почему
        rocketId = id && hasCalc(id) ? id : withData[0];
        payload = facts().real;
        openPhase = 0; tableDrop = true;
        build();
        if (!dlg.open) dlg.showModal();
        dlg.scrollTop = 0;
    }
    const close = () => { const d = dialog(); if (d && d.open) d.close(); };

    function build() {
        const box = document.getElementById('slBody');
        const k = facts(), l = data.launchers[rocketId];
        ui = {};

        const intro = h('p', 'sl-intro', 'Настоящие массы ступеней и одна формула. Меняй груз и смотри, хватит ли ракете скорости. ' +
            'Во втором варианте изменено только одно: пустые ступени не выбрасываются.');

        const tabs = h('div', 'sl-tabs');
        Object.entries(data.launchers).forEach(([id, item]) => {
            const ready = hasCalc(id);
            const b = h('button', 'sl-tab' + (id === rocketId ? ' active' : '') + (ready ? '' : ' off'), item.short);
            b.type = 'button';
            b.onclick = () => {
                if (!ready) { askedId = id; build(); return; }
                askedId = null; rocketId = id; payload = facts().real; openPhase = 0; build();
            };
            tabs.append(b);
        });
        const parts = [intro, tabs];
        if (askedId) {
            parts.push(h('p', 'sl-nodata', `Для «${data.launchers[askedId].short}» расчёта нет: в наших источниках не названа масса топлива в ступенях, ` +
                `а подставлять придуманные числа было бы нечестно. Ниже — ${l.short}.`));
        }

        // формула
        const formula = h('div', 'sl-formula');
        formula.append(h('div', 'sl-eq', 'Δv = I · g₀ · ln(m₀ / m₁)'));
        const legend = h('dl', 'sl-legend');
        [['Δv', 'сколько скорости ракета набирает на участке, м/с'], ['I', 'удельный импульс двигателя, с: чем больше, тем экономнее'],
            ['g₀', '9,807 м/с² (стандартное ускорение свободного падения)'],['m₀ / m₁', 'масса до включения, делённая на массу после выгорания топлива'],
            ['ln', 'натуральный логарифм: поэтому лишнее топливо даёт всё меньше пользы']
        ].forEach(([a, b]) => legend.append(h('dt', '', a), h('dd', '', b)));
        formula.append(legend);
        parts.push(formula);

        // управление
        const controls = h('div', 'sl-controls');
        const row = h('div', 'sl-payload');
        const label = h('label', '', 'Груз');
        label.htmlFor = 'slPayload';
        const range = h('input');
        range.type = 'range'; range.id = 'slPayload'; range.min = '0';
        range.max = String(Math.round(k.real * 2.5));
        range.step = k.real > 15 ? '0.5' : '0.1';
        range.value = String(payload);
        range.oninput = () => { payload = Number(range.value); update(); };
        ui.range = range;
        ui.payloadValue = h('b', 'sl-value');
        const realBtn = h('button', 'sl-real', `настоящий: ${f(k.real, k.real < 15 ? 2 : 0)} т`);
        realBtn.type = 'button';
        realBtn.onclick = () => { payload = k.real; range.value = String(k.real); update(); };
        row.append(label, range, ui.payloadValue, realBtn);
        const rot = h('label', 'sl-check');
        const check = h('input');
        check.type = 'checkbox'; check.checked = withRotation;
        check.onchange = () => { withRotation = check.checked; update(); };
        rot.append(check, document.createTextNode(` помощь вращения Земли: +${f(k.rot, 0)} м/с (465 · cos ${f(k.c.inclination_deg, 1)}°)`));
        controls.append(row, rot);
        parts.push(controls);

        ui.chart = h('div', 'sl-chart');
        parts.push(ui.chart);

        // таблица участков
        const tableHead = h('div', 'sl-tablehead');
        tableHead.append(h('h4', '', 'Участок за участком'));
        const modes = h('div', 'sl-modes');
        [[true, '✂ со сбросом'], [false, '🧱 без сброса']].forEach(([value, text]) => {
            const b = h('button', 'sl-mode', text);
            b.type = 'button';
            b.onclick = () => { tableDrop = value; update(); };
            b.dataset.drop = value;
            modes.append(b);
        });
        ui.modes = modes;
        tableHead.append(modes);
        ui.table = h('div', 'sl-table');
        ui.detail = h('div', 'sl-detail');
        parts.push(tableHead, ui.table, ui.detail);

        ui.check = h('div', 'sl-box sl-verify');
        // Границы зависят от выбранного носителя, а не от положения ползунка.
        ui.payloadLimit = renderVerification(k);
        ui.task = h('div', 'sl-box sl-task');
        parts.push(ui.check, ui.task);

        // допущения и источники
        const details = h('details', 'sl-details');
        details.append(h('summary', '', 'Что в расчёте упрощено'));
        const list = h('ul');
        k.c.assumptions.forEach(a => list.append(h('li', '', a)));
        list.append(h('li', '', `Потери на воздух и притяжение взяты обычным диапазоном ${f(k.lo / 1000, 1)}–${f(k.hi / 1000, 1)} км/с, а не посчитаны.`));
        details.append(list);
        const src = h('div', 'sl-sources');
        src.append(h('b', '', 'Источники: '));
        k.c.source.map(id => data.sources[id]).filter(s => s && /^https:\/\//.test(s.url)).forEach((s, i) => {
            const a = h('a', '', s.title + ' ↗');
            a.href = s.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
            if (i) src.append(' · ');
            src.append(a);
        });
        parts.push(details, src);

        box.replaceChildren(...parts);
        update();
    }

    function bar(title, sim, k, scaleMax) {
        const bonus = withRotation ? k.rot : 0, total = sim.total + bonus;
        const row = h('div', 'sl-row');
        const head = h('div', 'sl-row-head');
        head.append(h('span', '', title), h('b', '', `${km(total)} км/с`));
        const track = h('div', 'sl-track');
        const segment = (cls, value, tip) => {
            const s = h('i', cls);
            s.style.width = (value / scaleMax * 100) + '%';
            s.title = tip;
            if (value / scaleMax > 0.075) s.textContent = km(value);
            track.append(s);
        };
        sim.phases.forEach((p, i) => segment('seg' + i, p.dv, `${p.title}: ${f(p.dv, 0)} м/с`));
        if (bonus) segment('rot', bonus, `Вращение Земли: ${f(bonus, 0)} м/с`);
        const zone = h('u', 'sl-zone');
        zone.style.left = ((k.orb + k.lo) / scaleMax * 100) + '%';
        zone.style.width = ((k.hi - k.lo) / scaleMax * 100) + '%';
        const line = h('u', 'sl-line');
        line.style.left = (k.orb / scaleMax * 100) + '%';
        track.append(zone, line);
        const v = verdict(total, k);
        row.append(head, track, h('p', 'sl-verdict ' + v.cls, v.text));
        return row;
    }

    function update() {
        const k = facts(), real = simulate(k.v, payload, true), heavy = simulate(k.v, payload, false);
        ui.payloadValue.textContent = `${payload.toLocaleString('ru-RU', {minimumFractionDigits: 1, maximumFractionDigits: 2})} т`;

        const bonus = withRotation ? k.rot : 0;
        const scaleMax = Math.max(12000, Math.ceil((real.total + bonus) / 1000 + 0.4) * 1000);
        const legend = h('div', 'sl-keys');
        real.phases.forEach((p, i) => { const s = h('span', '', p.title); s.prepend(h('i', 'seg' + i)); legend.append(s); });
        if (bonus) { const s = h('span', '', 'вращение Земли'); s.prepend(h('i', 'rot')); legend.append(s); }
        const o = h('span', '', `скорость орбиты ${km(k.orb)} км/с`); o.prepend(h('i', 'orb')); legend.append(o);
        const z = h('span', '', `нужно с потерями ${km(k.orb + k.lo)}–${km(k.orb + k.hi)} км/с`); z.prepend(h('i', 'need')); legend.append(z);
        const axis = h('div', 'sl-axis');
        for (let t = 0; t <= scaleMax; t += 2000) {
            const mark = h('span', '', String(t / 1000));
            mark.style.left = (t / scaleMax * 100) + '%';
            axis.append(mark);
        }
        ui.chart.replaceChildren(
            bar('✂ Пустые ступени сбрасываем (как в жизни)', real, k, scaleMax),
            bar('🧱 Пустые баки тащим до конца', heavy, k, scaleMax),
            axis, legend, h('p', 'sl-orbit', k.c.orbit_text));

        // таблица
        ui.modes.querySelectorAll('.sl-mode').forEach(b => b.classList.toggle('active', (b.dataset.drop === 'true') === tableDrop));
        const sim = tableDrop ? real : heavy;
        const table = h('table');
        const tr = h('tr');
        ['Участок', 'm₀, т', 'm₁, т', 'I, с', 'Δv, м/с', 'Сброшено, т'].forEach(t => tr.append(h('th', '', t)));
        table.append(tr);
        sim.phases.forEach((p, i) => {
            const line = h('tr', i === openPhase ? 'selected' : '');
            line.tabIndex = 0;
            line.onclick = () => { openPhase = i; update(); };
            line.onkeydown = e => { if (e.key === 'Enter') { openPhase = i; update(); } };
            [p.title, f(p.m0, 1), f(p.m1, 1), f(p.isp, p.isp % 1 ? 1 : 0), f(p.dv, 0), p.dropT ? f(p.dropT, 1) : '—']
                .forEach(t => line.append(h('td', '', t)));
            table.append(line);
        });
        ui.table.replaceChildren(table);

        const p = sim.phases[Math.min(openPhase, sim.phases.length - 1)];
        const mass = h('div', 'sl-mass');
        [['burn', p.burn, 'сгорело'], ['drop', p.dropT, 'выбросили'], ['rest', p.m1 - p.dropT, 'летит дальше']].forEach(([cls, value, text]) => {
            if (value <= 0) return;
            const s = h('i', cls);
            s.style.width = (value / p.m0 * 100) + '%';
            s.title = `${text}: ${f(value, 1)} т`;
            if (value / p.m0 > 0.17) s.textContent = `${text} ${f(value, 0)} т`;
            mass.append(s);
        });
        const kept = !tableDrop && p.planned ? ` Пустые ступени (${f(p.planned, 1)} т) остаются на ракете и мешают дальше.` : '';
        ui.detail.replaceChildren(
            // массы с двумя знаками и g₀ с тремя: тогда ответ сходится на калькуляторе
            h('div', 'sl-subst', `Δv = ${f(p.isp, p.isp % 1 ? 1 : 0)} × 9,807 × ln(${f(p.m0, 2)} ÷ ${f(p.m1, 2)}) = ${f(p.dv, 0)} м/с`),
            mass, h('p', 'sl-hint', `Импульс: ${p.ispNote}.${kept}`));

        renderTask(k, real, ui.payloadLimit);
    }

    // Проверка модели всегда учитывает вращение Земли при пуске на восток.
    function renderVerification(k) {
        const atReal = simulate(k.v, k.real, true).total + k.rot, implied = atReal - k.orb;
        const heavy100 = maxPayload(k.v, k.orb + k.hi - k.rot, true), light = maxPayload(k.v, k.orb + k.lo - k.rot, true);
        const inside = implied >= k.lo && implied <= k.hi, near = implied > k.lo - 150 && implied < k.hi + 150;
        const range = light === null ? 'до орбиты по модели не долетает' : `от ${heavy100 === null ? '0' : f(heavy100, 1)} до ${f(light, 1)} т`;
        ui.check.replaceChildren(
            h('h4', '', 'Проверка: сходится ли расчёт с настоящей ракетой'),
            h('p', '', `По источнику эта ракета выводит ${f(k.real, k.real < 15 ? 2 : 0)} т. В нашем расчёте с таким грузом на потери остаётся ${km(implied)} км/с, а обычные потери — ` +
                `${f(k.lo / 1000, 1)}–${f(k.hi / 1000, 1)} км/с.`),
            h('p', 'sl-verdict ' + (inside ? 'ok' : near ? 'mid' : 'bad'), inside ? '✅ Укладывается в обычный диапазон: расчёт сходится с настоящей грузоподъёмностью.'
                : near ? '🟡 Чуть за краем обычного диапазона: расчёт близок к настоящей ракете, разницу дают упрощения.'
                    : '⛔ Расходится с настоящей ракетой: расчёту не хватает точности.'),
            h('p', '', `Если считать потери от ${f(k.lo / 1000, 1)} до ${f(k.hi / 1000, 1)} км/с, расчёт даёт груз ${range}.`));

        return light;
    }

    function renderTask(k, real, light) {
        const solved = light !== null && payload <= light && light - payload <= Number(ui.range.step) * 1.01;
        ui.task.classList.toggle('done', solved);
        ui.task.replaceChildren(
            h('h4', '', '🎯 Задание'),
            h('p', '', `Найди ползунком самый тяжёлый груз, с которым ракета ещё долетает при потерях ${f(k.lo / 1000, 1)} км/с (включи вращение Земли).`),
            h('p', 'sl-verdict ' + (solved && withRotation ? 'ok' : 'mid'), solved && withRotation ? `✅ Верно: по расчёту это около ${f(light, 1)} т.`
                : !withRotation ? 'Сначала включи помощь вращения Земли.'
                    : real.total + k.rot >= k.orb + k.lo ? 'Долетает. А можно взять груз ещё тяжелее?' : 'Не долетает. Уменьши груз.'));
    }

    window.StageLab = {open, close, simulate, maxPayload, orbitSpeed, rotationBonus, stackMass};
})();
