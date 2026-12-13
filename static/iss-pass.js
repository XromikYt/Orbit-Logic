// ====================================================================
//  ORBIT LOGIC — iss-pass.js
//  Следующий пролёт МКС над Москвой — настоящий расчёт.
//
//  1. Орбитальные элементы МКС (TLE) берём с CelesTrak, запасной источник —
//     wheretheiss.at. CelesTrak обновляет данные раз в 2 часа и блокирует
//     слишком частые запросы, поэтому TLE хранится в localStorage.
//  2. Положение МКС на любой момент считает модель SGP4 (библиотека satellite.js).
//  3. Идём по времени вперёд с шагом 20 секунд и ищем момент, когда МКС
//     поднимается выше 10° над горизонтом Москвы; границы пролёта уточняем
//     делением отрезка пополам до 1 секунды.
//
//  Это время пролёта над горизонтом. Увидеть МКС глазом можно не в каждый
//  пролёт: у наблюдателя должны быть сумерки или ночь, а станция — на Солнце.
//
//  API: IssPass.start() — вызвать после загрузки страницы.
// ====================================================================
const IssPass = (() => {
    const PLACE = {name: 'Москва', lat: 55.7558, lon: 37.6173, heightKm: 0.15};
    const MIN_ELEVATION = 10;                 // °: ниже пролёт теряется за домами и в дымке
    const SEARCH_HOURS = 48;                  // насколько вперёд ищем
    const STEP_S = 20;                        // шаг перебора: пролёт выше 10° длится дольше
    const CACHE_KEY = 'orbitlogic.iss-tle.v1';
    const CACHE_MAX_AGE_MS = 2 * 3600 * 1000; // не чаще, чем CelesTrak обновляет данные
    const TLE_OLD_DAYS = 3;                   // TLE старше — точность прогноза заметно падает
    const SOURCES = [
        {name: 'CelesTrak', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE'},
        {name: 'wheretheiss.at', url: 'https://api.wheretheiss.at/v1/satellites/25544/tles?format=text'}
    ];

    let satrec = null, tle = null, pass = null, timer = 0, pending = null;

    // ---------- TLE: загрузка, проверка, кэш ----------
    // Контрольная сумма строки TLE: сумма цифр (минус считается за 1) по модулю 10
    function checksumOk(line) {
        let sum = 0;
        for (const ch of line.slice(0, 68)) {
            if (ch >= '0' && ch <= '9') sum += +ch;
            else if (ch === '-') sum += 1;
        }
        return sum % 10 === +line[68];
    }

    // Ищем обе строки в ответе: подходит и обычный текст, и JSON с полями line1/line2
    function parseTle(text) {
        const line1 = (text.match(/1 25544U[ -~]{61}/) || [])[0];
        const line2 = (text.match(/2 25544 [ -~]{61}/) || [])[0];
        if (!line1 || !line2 || !checksumOk(line1) || !checksumOk(line2)) throw new Error('некорректный TLE');
        return {line1, line2};
    }

    // Эпоха TLE (на какой момент измерена орбита): год и день года в символах 19–32
    function tleEpoch(line1) {
        const yy = +line1.slice(18, 20);
        const day = parseFloat(line1.slice(20, 32));
        return new Date(Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (day - 1) * 86400000);
    }

    function readCache() {
        try {
            const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
            return c && c.line1 && c.line2 ? c : null;
        } catch (_) {
            return null;
        }
    }

    function writeCache(c) {
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (_) { /* приватный режим */ }
    }

    async function loadTle() {
        const cached = readCache();
        if (cached && Date.now() - cached.fetchedAt < CACHE_MAX_AGE_MS) return cached;
        for (const src of SOURCES) {
            const ctrl = new AbortController();
            pending = ctrl;
            const timeout = setTimeout(() => ctrl.abort(), 10000);
            try {
                const r = await fetch(src.url, {signal: ctrl.signal});
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const text = await r.text();
                if (pending !== ctrl) return null;
                const fresh = {...parseTle(text), source: src.name, fetchedAt: Date.now()};
                writeCache(fresh);
                return fresh;
            } catch (e) {
                if (pending !== ctrl) return null;  // вкладку скрыли, второй источник пока не нужен
                console.warn(`TLE: ${src.name} недоступен —`, e.message);
            } finally {
                clearTimeout(timeout);
                if (pending === ctrl) pending = null;
            }
        }
        if (cached) return cached;            // старый, но настоящий TLE лучше, чем ничего
        throw new Error('нет связи с источниками орбитальных данных');
    }

    // ---------- орбита и пролёт ----------
    // Высота МКС над горизонтом (в градусах) в момент time (мс)
    function elevationAt(observer, time) {
        const date = new Date(time);
        const pv = satellite.propagate(satrec, date);
        // ошибка расчёта: в satellite.js 5.x position === false, в 6.x результат null
        if (!pv || !pv.position || typeof pv.position !== 'object') return NaN;
        const ecf = satellite.eciToEcf(pv.position, satellite.gstime(date));
        return satellite.radiansToDegrees(satellite.ecfToLookAngles(observer, ecf).elevation);
    }

    // Ближайший пролёт выше MIN_ELEVATION начиная с момента from (мс) или null
    function findNextPass(from) {
        const observer = {
            latitude: satellite.degreesToRadians(PLACE.lat),
            longitude: satellite.degreesToRadians(PLACE.lon),
            height: PLACE.heightKm
        };
        const el = t => elevationAt(observer, t);
        const above = t => el(t) >= MIN_ELEVATION;
        // Делим отрезок пополам, пока граница «над горизонтом / под ним» не найдена с точностью 1 с
        const edge = (t0, t1) => {
            const s0 = above(t0);
            while (t1 - t0 > 1000) {
                const mid = (t0 + t1) / 2;
                if (above(mid) === s0) t0 = mid; else t1 = mid;
            }
            return t1;
        };

        const step = STEP_S * 1000, limit = from + SEARCH_HOURS * 3600000;
        let start = null;
        const inProgress = above(from);
        if (inProgress) {
            // МКС уже над горизонтом: идём назад, чтобы найти начало и честный максимум пролёта
            let t = from;
            while (from - t < 30 * 60000 && above(t - 5000)) t -= 5000;
            start = edge(t - 5000, t);
        } else {
            for (let t = from; t < limit; t += step) {
                if (above(t + step)) { start = edge(t, t + step); break; }
            }
            if (start === null) return null;
        }

        // Ведём МКС через пролёт: ищем конец и наибольшую высоту над горизонтом
        let maxEl = -90, maxAt = start, t = start;
        while (t - start < 30 * 60000) {
            const e = el(t);
            if (e > maxEl) { maxEl = e; maxAt = t; }
            if (!(e >= MIN_ELEVATION)) break;
            t += 5000;
        }
        const end = edge(Math.max(start, t - 5000), t);
        return {start: new Date(start), end: new Date(end), maxEl, maxAt: new Date(maxAt), inProgress};
    }

    // ---------- вывод (время московское — пролёт же над Москвой) ----------
    const MSK = 'Europe/Moscow';
    const fmtTime = new Intl.DateTimeFormat('ru-RU', {timeZone: MSK, hour: '2-digit', minute: '2-digit'});
    const fmtDate = new Intl.DateTimeFormat('ru-RU', {timeZone: MSK, day: 'numeric', month: 'long'});
    const dayKey = d => new Intl.DateTimeFormat('en-CA', {timeZone: MSK}).format(d);   // ГГГГ-ММ-ДД

    function dayLabel(d, now) {
        if (dayKey(d) === dayKey(now)) return 'сегодня';
        if (dayKey(d) === dayKey(new Date(now.getTime() + 86400000))) return 'завтра';
        return fmtDate.format(d);
    }

    function untilLabel(ms) {
        const min = Math.max(0, Math.round(ms / 60000));
        if (min < 1) return 'меньше минуты';
        const h = Math.floor(min / 60), m = min % 60;
        return h ? `${h} ч ${m} мин` : `${m} мин`;
    }

    function show(main, details) {
        const el = document.getElementById('next-pass');
        if (el) el.textContent = main;
        const d = document.getElementById('next-pass-details');
        if (d) d.textContent = details || '';
    }

    function render() {
        const now = new Date();
        const epoch = tleEpoch(tle.line1);
        const ageDays = (now - epoch) / 86400000;
        const src = `Расчёт: модель SGP4 по TLE от ${fmtDate.format(epoch)} (${tle.source})` +
            (ageDays > TLE_OLD_DAYS ? ' — данные устарели, прогноз может сдвигаться на минуты' : '');
        if (!pass) {
            show(`нет пролётов выше ${MIN_ELEVATION}° в ближайшие ${SEARCH_HOURS} ч`, src);
            return;
        }
        const dur = untilLabel(pass.end - pass.start);
        const peak = `наивысшая точка ${Math.round(pass.maxEl)}°`;
        if (pass.inProgress || pass.start <= now) {
            show(`МКС сейчас над Москвой — до ${fmtTime.format(pass.end)} МСК`, `${peak} · ${src}`);
        } else {
            show(`${dayLabel(pass.start, now)} в ${fmtTime.format(pass.start)} МСК (через ${untilLabel(pass.start - now)})`,
                `Над горизонтом около ${dur}, ${peak} · ${src}`);
        }
    }

    async function refresh() {
        try {
            const data = await loadTle();
            if (!data || document.hidden) return;
            tle = data;
            satrec = satellite.twoline2satrec(tle.line1, tle.line2);
            pass = findNextPass(Date.now());
            render();
        } catch (e) {
            console.warn('Пролёт МКС не рассчитан:', e.message);
            show('нет данных об орбите МКС', 'Не удалось загрузить TLE: ' + e.message + '. Обновите страницу позже.');
        }
    }

    // Раз в минуту обновляем «через N мин»; новый расчёт — когда пролёт закончился
    // или пора освежить TLE (кэш сам решает, нужно ли идти в сеть)
    function tick() {
        if (document.hidden || pending) return;
        if (!tle || !pass || Date.now() > pass.end.getTime() || Date.now() - tle.fetchedAt > CACHE_MAX_AGE_MS) refresh();
        else render();
    }

    function start() {
        if (!document.getElementById('next-pass')) return;
        if (typeof satellite === 'undefined') {
            show('расчёт недоступен', 'Не загрузилась библиотека satellite.js — проверьте подключение к интернету.');
            return;
        }
        clearInterval(timer);
        tick();
        timer = setInterval(tick, 60000);
    }

    function stop() {
        clearInterval(timer);
        pending?.abort();
        pending = null;
    }

    // _test — только для автотестов: проверка разбора TLE и поиска пролёта без сети
    return {start, stop, _test: {parseTle, checksumOk, tleEpoch, findNextPass, setTle: (l1, l2) => {
        tle = {line1: l1, line2: l2, source: 'test', fetchedAt: Date.now()};
        satrec = satellite.twoline2satrec(l1, l2);
    }}};
})();
