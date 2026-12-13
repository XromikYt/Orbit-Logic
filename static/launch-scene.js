// ====================================================================
//  ORBIT LOGIC — launch-scene.js
//  Анимация запуска на <canvas id="launchScene">: Земля, взлёт ракеты
//  с гравитационным разворотом, отделение ступени, выход на орбиту.
//  Итог анимации зависит от ответа сервера:
//    успех        — спутник раскрывается и остаётся кружить на орбите
//                   (сцена продолжает работать фоном под экраном результата);
//    отказ        — сход с орбиты и падение (красный след);
//    нет сервера  — сигнал теряется (серый след).
//  Размер орбиты и скорость спутника зависят от выбранной орбиты
//  (чем выше орбита, тем медленнее — как по третьему закону Кеплера).
//
//  API: LaunchScene.start({orbit, type}) · LaunchScene.resolve(result) · LaunchScene.stop()
// ====================================================================
const LaunchScene = (() => {
    // Радиус орбиты в радиусах Земли на экране (не в масштабе: GEO в реальности 6,6 R)
    const ORBIT_SCALE = {LEO: 1.38, MEO: 1.95, GEO: 2.45};
    const ORBIT_LABEL = {LEO: 'LEO · 400 км', MEO: 'MEO · 20 200 км', GEO: 'GEO · 35 786 км'};
    const TILT = -0.2;            // наклон плоскости орбиты на экране, рад
    const FLATTEN = 0.32;         // сжатие эллипса: орбита видна «сбоку»
    const ASCENT_S = 2.6;         // длительность взлёта, с
    const LEO_PERIOD_S = 9;
    const FALL_S = 1.5;           // падение при отказе — успевает до появления панели результата       // один виток LEO на экране, с
    const LAUNCH_ANGLE = -1.95;   // точка старта на краю Земли (сверху слева)
    const INSERT_THETA = -0.55;   // точка выхода на орбиту (справа сверху)
    const COLORS = {ok: '#00ff88', main: '#00f0ff', fail: '#ff4d4d', lost: '#8b9bb4', flame: '#ffb347'};

    let canvas, ctx, W = 0, H = 0, dpr = 1;
    let raf = 0, running = false, t0 = 0, last = 0;
    let stars = [];
    let st = null;                 // состояние текущего запуска
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // ---------- геометрия ----------
    function geom() {
        const R = Math.min(W * 0.16, H * 0.22);
        let rx = R * ORBIT_SCALE[st.orbit];
        rx = Math.min(rx, W * 0.46);                       // орбита помещается в экран
        return {cx: W * 0.5, cy: H * 0.56, R, rx, ry: rx * FLATTEN};
    }
    // Точка на эллипсе орбиты (с учётом наклона); back = точка за Землёй
    function orbitPoint(g, th, scale = 1) {
        const x = g.rx * scale * Math.cos(th), y = g.ry * scale * Math.sin(th);
        const c = Math.cos(TILT), s = Math.sin(TILT);
        return {x: g.cx + x * c - y * s, y: g.cy + x * s + y * c, back: Math.sin(th) < 0};
    }
    function orbitTangent(g, th) {
        const x = -g.rx * Math.sin(th), y = g.ry * Math.cos(th);
        const c = Math.cos(TILT), s = Math.sin(TILT), n = Math.hypot(x, y) || 1;
        return {x: (x * c - y * s) / n, y: (x * s + y * c) / n};
    }
    // Угловая скорость: ω ∝ r^(-3/2) (Кеплер), LEO — один виток за LEO_PERIOD_S
    function omega() {
        return (2 * Math.PI / LEO_PERIOD_S) * Math.pow(ORBIT_SCALE.LEO / ORBIT_SCALE[st.orbit], 1.5);
    }
    function bezier(p0, p1, p2, p3, t) {
        const u = 1 - t;
        return {
            x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
            y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
        };
    }
    function ascentPath(g) {
        const a = LAUNCH_ANGLE;
        const L = {x: g.cx + g.R * Math.cos(a), y: g.cy + g.R * Math.sin(a)};
        const up = {x: Math.cos(a), y: Math.sin(a)};
        const I = orbitPoint(g, INSERT_THETA);
        const tan = orbitTangent(g, INSERT_THETA);
        return [L, {x: L.x + up.x * g.R * 0.9, y: L.y + up.y * g.R * 0.9},
            {x: I.x - tan.x * g.rx * 0.55, y: I.y - tan.y * g.rx * 0.55}, I];
    }

    // ---------- размеры и звёзды ----------
    function resize() {
        if (!canvas) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = canvas.clientWidth; H = canvas.clientHeight;
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        stars = Array.from({length: Math.round(W * H / 5000)}, () => ({
            x: rnd() * W, y: rnd() * H, r: rnd() * 1.3 + 0.2, a: rnd() * 0.7 + 0.2, p: rnd() * 6.28
        }));
        if (!running && st) draw(last);   // без анимации всё равно показать кадр
    }

    // ---------- отрисовка ----------
    function drawStars(t) {
        for (const s of stars) {
            ctx.globalAlpha = s.a * (0.65 + 0.35 * Math.sin(t * 1.3 + s.p));
            ctx.fillStyle = '#dfe9ff';
            ctx.fillRect(s.x, s.y, s.r, s.r);
        }
        ctx.globalAlpha = 1;
    }

    function drawEarth(g, t) {
        const {cx, cy, R} = g;
        // атмосфера
        const halo = ctx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.35);
        halo.addColorStop(0, 'rgba(0,240,255,0.35)');
        halo.addColorStop(0.25, 'rgba(0,160,255,0.12)');
        halo.addColorStop(1, 'rgba(0,120,255,0)');
        ctx.fillStyle = halo;
        ctx.beginPath(); ctx.arc(cx, cy, R * 1.35, 0, Math.PI * 2); ctx.fill();
        // шар
        const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
        body.addColorStop(0, '#1f6fb2'); body.addColorStop(0.55, '#0c3a6e'); body.addColorStop(1, '#04122a');
        ctx.fillStyle = body;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
        // «голографическая» сетка: параллели и вращающиеся меридианы
        ctx.save();
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
        ctx.strokeStyle = 'rgba(0,240,255,0.16)'; ctx.lineWidth = 1;
        for (let lat = -60; lat <= 60; lat += 30) {
            const y = cy + R * Math.sin(lat * Math.PI / 180), w = R * Math.cos(lat * Math.PI / 180);
            ctx.beginPath(); ctx.ellipse(cx, y, w, w * 0.12, 0, 0, Math.PI * 2); ctx.stroke();
        }
        const spin = t * 0.15;
        for (let k = 0; k < 6; k++) {
            const lon = spin + k * Math.PI / 6;
            ctx.beginPath(); ctx.ellipse(cx, cy, Math.abs(R * Math.cos(lon)), R, 0, 0, Math.PI * 2); ctx.stroke();
        }
        // ночная сторона
        const night = ctx.createLinearGradient(cx - R * 0.2, cy - R, cx + R, cy + R * 0.6);
        night.addColorStop(0, 'rgba(0,0,0,0)'); night.addColorStop(1, 'rgba(0,0,10,0.72)');
        ctx.fillStyle = night; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
        ctx.restore();
        // тонкий край атмосферы
        ctx.strokeStyle = 'rgba(120,230,255,0.55)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI * 0.95, Math.PI * 1.85); ctx.stroke();
    }

    // Половина орбиты (задняя или передняя), появляется постепенно
    function drawOrbitHalf(g, back, alpha, color) {
        if (alpha <= 0) return;
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = color; ctx.globalAlpha = alpha * (back ? 0.35 : 0.8); ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let i = 0; i <= 80; i++) {
            const th = back ? -Math.PI + (i / 80) * Math.PI : (i / 80) * Math.PI;
            const p = orbitPoint(g, th);
            i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
        }
        ctx.stroke();
        ctx.restore();
    }

    function drawTrail(pts, color, width) {
        for (let i = 1; i < pts.length; i++) {
            const a = i / pts.length;
            ctx.strokeStyle = color; ctx.globalAlpha = a * a * 0.9; ctx.lineWidth = width * (0.3 + 0.7 * a);
            ctx.beginPath(); ctx.moveTo(pts[i - 1].x, pts[i - 1].y); ctx.lineTo(pts[i].x, pts[i].y); ctx.stroke();
        }
        ctx.globalAlpha = 1;
    }

    function glow(x, y, r, color, a = 1) {
        const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, color); gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = a; ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
    }

    function drawRocket(p, dir, flame) {
        const ang = Math.atan2(dir.y, dir.x);
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang);
        if (flame > 0) {
            const len = 10 + 8 * flame + Math.random() * 4;
            const f = ctx.createLinearGradient(-4, 0, -4 - len, 0);
            f.addColorStop(0, 'rgba(255,240,200,0.95)'); f.addColorStop(0.4, 'rgba(255,170,60,0.7)'); f.addColorStop(1, 'rgba(255,80,0,0)');
            ctx.fillStyle = f;
            ctx.beginPath(); ctx.moveTo(-4, -2.4); ctx.lineTo(-4 - len, 0); ctx.lineTo(-4, 2.4); ctx.fill();
        }
        ctx.fillStyle = '#e6ecf5';
        ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(2, -2.6); ctx.lineTo(-5, -2.6); ctx.lineTo(-5, 2.6); ctx.lineTo(2, 2.6); ctx.closePath(); ctx.fill();
        ctx.restore();
        glow(p.x, p.y, 16, 'rgba(255,190,90,0.55)', flame > 0 ? 1 : 0.3);
    }

    // Маленький спутник: форма зависит от типа (куб, цилиндр, шар) + солнечные панели
    function drawSatellite(p, dir, color) {
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(dir.y, dir.x) + Math.PI / 2);
        ctx.fillStyle = 'rgba(40,90,190,0.95)'; ctx.strokeStyle = color; ctx.lineWidth = 0.8;
        if (st.type !== 'spherical') {                         // панели
            ctx.fillRect(-13, -2, 8, 4); ctx.strokeRect(-13, -2, 8, 4);
            ctx.fillRect(5, -2, 8, 4); ctx.strokeRect(5, -2, 8, 4);
        }
        ctx.fillStyle = '#dfe7f2';
        if (st.type === 'spherical') {
            ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#c9d6e8';
            ctx.beginPath(); ctx.moveTo(2, 2); ctx.lineTo(12, 9); ctx.moveTo(-2, 2); ctx.lineTo(-12, 9); ctx.stroke();
        } else if (st.type === 'cylindrical') {
            ctx.fillRect(-4, -5, 8, 10);
        } else {
            ctx.fillRect(-3.5, -3.5, 7, 7);
        }
        ctx.restore();
        glow(p.x, p.y, 18, color === COLORS.ok ? 'rgba(0,255,136,0.45)' : 'rgba(0,240,255,0.4)');
    }

    // Подпись орбиты — под нижней (ближней к нам) точкой эллипса, по центру: не наезжает на Землю
    function drawLabel(g, alpha) {
        if (alpha <= 0) return;
        const p = orbitPoint(g, Math.PI / 2);
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = COLORS.main;
        ctx.font = '600 12px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(ORBIT_LABEL[st.orbit], p.x, Math.max(p.y, g.cy + g.R) + 22);   // ниже и орбиты, и Земли
        ctx.globalAlpha = 1; ctx.textAlign = 'left';
    }

    // ---------- шаг анимации ----------
    function draw(t) {
        const g = geom();
        ctx.clearRect(0, 0, W, H);
        const bg = ctx.createRadialGradient(W * 0.5, H * 0.56, 0, W * 0.5, H * 0.56, Math.max(W, H) * 0.75);
        bg.addColorStop(0, '#0b1426'); bg.addColorStop(1, '#000');
        ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
        drawStars(t);

        const e = t - st.start;             // секунд с начала запуска
        const path = ascentPath(g);
        let obj = null, dir = {x: 1, y: 0}, flame = 0, behind = false;

        if (e < ASCENT_S) {
            // взлёт: ускорение, затем плавный выход на касательную к орбите
            const u = e / ASCENT_S, s = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
            obj = bezier(...path, s);
            const ahead = bezier(...path, Math.min(1, s + 0.01));
            dir = {x: ahead.x - obj.x, y: ahead.y - obj.y};
            flame = 1;
            if (!st.staged && u > 0.45) {     // отделение первой ступени
                st.staged = true;
                st.debris.push({x: obj.x, y: obj.y, vx: -dir.x * 4, vy: 18, born: t});
            }
        } else {
            // орбитальный полёт; после ответа сервера — успех, сход с орбиты или потеря сигнала
            if (st.theta === null) st.theta = INSERT_THETA;
            // ответ сервера, пришедший во время взлёта, применяем на первом орбитальном кадре
            if (st.pending) { st.outcome = st.pending; st.pending = null; st.outcomeAt = t; st.fresh = true; }
            const dt = Math.min(0.05, t - last);
            st.theta += omega() * dt;
            let scale = 1;
            if (st.outcome && st.outcome !== 'ok') {
                const k = Math.min(1, (t - st.outcomeAt) / FALL_S);
                scale = 1 - k * (1 - g.R / g.rx * 0.98);       // спираль внутрь, до поверхности
                if (k >= 1 && !st.crashed) { st.crashed = true; st.crashAt = t; st.crashPoint = st.trail.at(-1) || null; }
            }
            const p = orbitPoint(g, st.theta, scale);
            if (st.fresh) { st.fresh = false; if (st.outcome === 'ok') st.burstAt = {x: p.x, y: p.y}; }
            obj = p; behind = p.back && Math.hypot(p.x - g.cx, p.y - g.cy) < g.R * 1.02;
            dir = orbitTangent(g, st.theta);
            flame = st.outcome ? 0 : 0.25;
        }

        // след
        if (obj && !st.crashed) {
            st.trail.push({x: obj.x, y: obj.y});
            if (st.trail.length > (st.outcome === 'ok' ? 70 : 140)) st.trail.shift();
        } else if (st.crashed && st.trail.length > 1) {
            st.trail.splice(0, 3);                       // след после падения постепенно исчезает
        }
        const trailColor = st.outcome === 'fail' ? COLORS.fail : st.outcome === 'lost' ? COLORS.lost
            : st.outcome === 'ok' ? COLORS.ok : COLORS.flame;

        // порядок слоёв: задняя половина орбиты → объект за Землёй → Земля → передняя половина → объект спереди
        const orbitAlpha = st.outcome === 'ok' ? Math.min(1, (t - st.outcomeAt) / 1.2) : (e > ASCENT_S ? 0.35 : 0);
        const orbitColor = st.outcome === 'ok' ? COLORS.ok : COLORS.main;
        drawOrbitHalf(g, true, orbitAlpha, orbitColor);
        if (behind) drawObject();
        drawEarth(g, t);
        // площадка старта
        const L = path[0];
        glow(L.x, L.y, 10 + 4 * Math.sin(t * 4), 'rgba(0,240,255,0.7)', e < ASCENT_S ? 1 : 0.4);
        drawOrbitHalf(g, false, orbitAlpha, orbitColor);
        drawLabel(g, st.outcome === 'ok' ? orbitAlpha : 0);
        drawTrail(st.trail, trailColor, 2.2);
        if (!behind) drawObject();

        // отработавшая ступень падает и гаснет
        st.debris = st.debris.filter(d => t - d.born < 1.6);
        for (const d of st.debris) {
            const k = t - d.born;
            glow(d.x + d.vx * k, d.y + d.vy * k + 20 * k * k, 6, 'rgba(255,170,60,0.8)', 1 - k / 1.6);
        }
        // вспышки: раскрытие спутника или удар о Землю
        if (st.outcome === 'ok') {
            const k = (t - st.outcomeAt) / 0.9;
            if (k >= 0 && k < 1 && st.burstAt) { ctx.strokeStyle = COLORS.ok; ctx.globalAlpha = 1 - k; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(st.burstAt.x, st.burstAt.y, 6 + 40 * k, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1; }
        }
        if (st.crashed) {
            const k = (t - st.crashAt) / 1.2;
            if (k < 1 && st.crashPoint) glow(st.crashPoint.x, st.crashPoint.y, 10 + 40 * k,
                st.outcome === 'fail' ? 'rgba(255,77,77,0.9)' : 'rgba(139,155,180,0.8)', 1 - k);
        }

        function drawObject() {
            if (!obj || st.crashed) return;
            if (st.outcome === 'ok') drawSatellite(obj, dir, COLORS.ok);
            else if (st.outcome === 'lost') { ctx.globalAlpha = Math.max(0, 1 - (t - st.outcomeAt) / 2); drawRocket(obj, dir, 0); ctx.globalAlpha = 1; }
            else drawRocket(obj, dir, flame);
        }
    }

    function frame(now) {
        if (!running) return;
        const t = (now - t0) / 1000;
        draw(t);
        last = t;
        raf = requestAnimationFrame(frame);
    }

    // При возврате продолжаем тот же запуск с исходным временем старта и результатом.
    function syncFrame() {
        if (raf) cancelAnimationFrame(raf);
        raf = running && !document.hidden ? requestAnimationFrame(frame) : 0;
    }

    // ---------- API ----------
    function start({orbit, type}) {
        canvas = document.getElementById('launchScene');
        if (!canvas) return;
        ctx = canvas.getContext('2d');
        stop();
        st = {orbit: ORBIT_SCALE[orbit] ? orbit : 'LEO', type, start: 0, theta: null, trail: [], debris: [],
            staged: false, outcome: null, outcomeAt: 0, crashed: false, burstAt: null};
        t0 = performance.now(); last = 0;
        resize();
        window.addEventListener('resize', resize);
        if (reduceMotion) {
            // без анимации: сразу показываем ракету на орбите
            st.start = -ASCENT_S - 0.1; last = 0; draw(0);
            return;
        }
        running = true;
        document.addEventListener('visibilitychange', syncFrame);
        syncFrame();
    }

    // result: {success, unavailable}
    function resolve(result) {
        if (!st) return;
        const outcome = result.success ? 'ok' : result.unavailable ? 'lost' : 'fail';
        if (reduceMotion) {
            // без анимации: сразу конечное состояние (орбита нарисована или спутник «упал»)
            st.outcome = outcome; st.outcomeAt = -10;
            if (outcome !== 'ok') { st.crashed = true; st.crashAt = -10; st.trail = []; }
            draw(0);
            return;
        }
        st.pending = outcome;   // применится, когда ракета выйдет на орбиту
    }

    function stop() {
        running = false;
        cancelAnimationFrame(raf);
        raf = 0;
        document.removeEventListener('visibilitychange', syncFrame);
        window.removeEventListener('resize', resize);
    }

    return {start, resolve, stop};
})();
