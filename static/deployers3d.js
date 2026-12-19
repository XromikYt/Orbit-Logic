// ====================================================================
//  ORBIT LOGIC — deployers3d.js
//  Три выпускателя в 3D и анимация отделения спутника от ракеты.
//
//    cubesat_container — контейнер для CubeSat: ящик на рельсах, откидная крышка, пружина-толкатель
//    ring_adapter      — кольцо-адаптер: конус с хомутом, который раскрывается, и пружины-отталкиватели
//    spring_pusher     — люлька с лепестками-замками и четырьмя пружинами под шаром
//
//  Размеры у цилиндра и шара условные (это игра), у контейнера пропорции формата 3U
//  (100 × 100 × 340,5 мм). Подключается в index.html перед app.js. Своя сцена и свой renderer:
//  с основной 3D-сценой сборки ничего не делится, поэтому модуль можно остановить и запустить заново.
//
//  Интерфейс (window.DeployerScene):
//    mount(element)      — создать холст в элементе (один раз)
//    show(id)            — показать выпускатель по id из launchers.json
//    separate()          — запустить отделение; reset() — вернуть всё на место
//    start() / stop()    — запустить / остановить цикл рисования (останавливайте на скрытых экранах)
//    onState             — функция (state) → 'idle' | 'playing' | 'done'
// ====================================================================
(function () {
    'use strict';

    const D2R = Math.PI / 180, TAU = Math.PI * 2;
    const UP = new THREE.Vector3(0, 1, 0);

    const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);
    const seg = (t, a, b) => clamp01((t - a) / (b - a));      // 0…1 внутри окна [a, b]
    const E = {                                                // кривые разгона
        io: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
        out: t => 1 - Math.pow(1 - t, 3),
        back: t => { const c1 = 1.25, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
    };
    const END_TIME = 7.5;                                      // секунда, на которой анимация считается законченной

    // ---------- мелкие помощники (как в models3d.js) ----------
    const mat = (color, metal, rough, extra) =>
        new THREE.MeshStandardMaterial(Object.assign({color, metalness: metal, roughness: rough}, extra || {}));
    function add(parent, geometry, material, x, y, z, rx, ry, rz) {
        const m = new THREE.Mesh(geometry, material);
        m.position.set(x || 0, y || 0, z || 0);
        m.rotation.set(rx || 0, ry || 0, rz || 0);
        parent.add(m);
        return m;
    }
    const cyl = (rt, rb, h, seg_, open, ts, tl) => new THREE.CylinderGeometry(rt, rb, h, seg_ || 24, 1, !!open, ts || 0, tl === undefined ? TAU : tl);
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const ball = (r, ws, hs) => new THREE.SphereGeometry(r, ws || 24, hs || 16);
    const ring = (r, t, rs, ts) => new THREE.TorusGeometry(r, t, rs || 8, ts || 48);
    const steel = () => mat(0xaab6c9, 0.9, 0.25);
    const dark = () => mat(0x2b3448, 0.7, 0.4);

    // ---------- окружение: без него металл выглядит чёрным ----------
    function makeEnv() {
        const S = 128;
        const face = fn => { const c = document.createElement('canvas'); c.width = c.height = S; fn(c.getContext('2d')); return c; };
        const side = bright => face(x => {
            const g = x.createLinearGradient(0, 0, 0, S);
            g.addColorStop(0, '#7f9fd8'); g.addColorStop(0.5, '#2a3a60'); g.addColorStop(1, '#1b4a8a');
            x.fillStyle = g; x.fillRect(0, 0, S, S);
            if (bright) { x.fillStyle = 'rgba(255,255,255,0.92)'; x.fillRect(22, 22, 84, 22); x.fillRect(22, 70, 40, 8); }
        });
        const top = face(x => {
            x.fillStyle = '#9db6e6'; x.fillRect(0, 0, S, S);
            const g = x.createRadialGradient(S * 0.7, S * 0.3, 2, S * 0.7, S * 0.3, S * 0.4);
            g.addColorStop(0, '#ffffff'); g.addColorStop(1, 'rgba(255,255,255,0)');
            x.fillStyle = g; x.fillRect(0, 0, S, S);
        });
        const bottom = face(x => { x.fillStyle = '#1f5fae'; x.fillRect(0, 0, S, S); });
        const tex = new THREE.CubeTexture([side(true), side(false), top, bottom, side(true), side(false)]);
        tex.needsUpdate = true;
        return tex;
    }

    // ---------- текстуры (рисуются один раз) ----------
    const texCache = {};
    function cached(key, make) { return texCache[key] || (texCache[key] = make()); }

    function solarTex(cols, rows) {
        return cached('solar' + cols + 'x' + rows, () => {
            const cw = 40, ch = 40, c = document.createElement('canvas');
            c.width = cols * cw; c.height = rows * ch;
            const x = c.getContext('2d');
            x.fillStyle = '#c9a64a'; x.fillRect(0, 0, c.width, c.height);
            for (let i = 0; i < cols; i++) {
                for (let j = 0; j < rows; j++) {
                    const g = x.createLinearGradient(i * cw, j * ch, (i + 1) * cw, (j + 1) * ch);
                    g.addColorStop(0, '#2a5bc4'); g.addColorStop(1, '#10296b');
                    x.fillStyle = g; x.fillRect(i * cw + 2, j * ch + 2, cw - 4, ch - 4);
                    x.strokeStyle = 'rgba(150,190,255,0.5)'; x.lineWidth = 1;
                    for (let k = 1; k < 4; k++) {
                        const lx = i * cw + 2 + k * (cw - 4) / 4;
                        x.beginPath(); x.moveTo(lx, j * ch + 2); x.lineTo(lx, (j + 1) * ch - 2); x.stroke();
                    }
                }
            }
            const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
        });
    }

    function roundRect(x, px, py, w, h, r) {
        x.beginPath();
        x.moveTo(px + r, py); x.arcTo(px + w, py, px + w, py + h, r); x.arcTo(px + w, py + h, px, py + h, r);
        x.arcTo(px, py + h, px, py, r); x.arcTo(px, py, px + w, py, r); x.closePath();
    }

    // стенка контейнера: сплошной металл с тремя окнами (прозрачные места отсекаются alphaTest)
    function wallTex() {
        return cached('wall', () => {
            const W = 256, H = 768, c = document.createElement('canvas');
            c.width = W; c.height = H;
            const x = c.getContext('2d');
            const g = x.createLinearGradient(0, 0, W, 0);
            g.addColorStop(0, '#9fb0cc'); g.addColorStop(0.5, '#cdd7e8'); g.addColorStop(1, '#9fb0cc');
            x.fillStyle = g; x.fillRect(0, 0, W, H);
            const wh = 192, gap = 36, top = 60;
            x.globalCompositeOperation = 'destination-out';
            for (let i = 0; i < 3; i++) { roundRect(x, 46, top + i * (wh + gap), W - 92, wh, 22); x.fill(); }
            x.globalCompositeOperation = 'source-over';
            x.strokeStyle = '#4b5f86'; x.lineWidth = 7;
            for (let i = 0; i < 3; i++) { roundRect(x, 46, top + i * (wh + gap), W - 92, wh, 22); x.stroke(); }
            const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
        });
    }

    // конус адаптера: ряд овальных облегчающих отверстий
    function holesTex() {
        return cached('holes', () => {
            const W = 1024, H = 128, c = document.createElement('canvas');
            c.width = W; c.height = H;
            const x = c.getContext('2d');
            x.fillStyle = '#c9d1de'; x.fillRect(0, 0, W, H);
            x.globalCompositeOperation = 'destination-out';
            const n = 16, cell = W / n;
            for (let i = 0; i < n; i++) { x.beginPath(); x.ellipse(cell * (i + 0.5), H / 2, 20, 38, 0, 0, TAU); x.fill(); }
            x.globalCompositeOperation = 'source-over';
            x.strokeStyle = '#51648a'; x.lineWidth = 4;
            for (let i = 0; i < n; i++) { x.beginPath(); x.ellipse(cell * (i + 0.5), H / 2, 20, 38, 0, 0, TAU); x.stroke(); }
            const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.anisotropy = 4; return t;
        });
    }

    // ---------- пружина: геометрия пересобирается, когда меняется длина ----------
    function makeSpring(radius, coils, wire, material) {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
        mesh.userData = {len: -1, radius, coils, wire};
        springSet(mesh, 0.3);
        return mesh;
    }
    function springSet(mesh, len) {
        const u = mesh.userData;
        if (Math.abs(len - u.len) < 0.003) return;
        u.len = len;
        const n = u.coils * 12, pts = [];
        for (let i = 0; i <= n; i++) {
            const a = i / n * u.coils * TAU;
            pts.push(new THREE.Vector3(Math.cos(a) * u.radius, i / n * len, Math.sin(a) * u.radius));
        }
        mesh.geometry.dispose();
        mesh.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 2, u.wire, 5, false);
    }

    // ====================================================================
    //  ОБЩЕЕ: площадка на ступени ракеты, к которой крепится любой выпускатель
    // ====================================================================
    function stage() {
        const g = new THREE.Group();
        const skirt = mat(0xd9dee8, 0.3, 0.55), stripe = mat(0xff8a3d, 0.4, 0.5);
        add(g, cyl(2.0, 2.0, 0.5, 72), skirt, 0, -0.39, 0);
        add(g, cyl(2.012, 2.012, 0.07, 72), stripe, 0, -0.3, 0);
        add(g, cyl(2.0, 1.96, 0.14, 72), dark(), 0, -0.07, 0);
        add(g, ring(1.55, 0.014, 6, 72), steel(), 0, 0.004, 0, Math.PI / 2, 0, 0);
        for (let i = 0; i < 24; i++) {
            const a = i / 24 * TAU;
            add(g, cyl(0.045, 0.045, 0.04, 6), steel(), Math.cos(a) * 1.78, 0.015, Math.sin(a) * 1.78);
        }
        return g;
    }

    // ====================================================================
    //  1. КОНТЕЙНЕР CUBESAT (стандарт CDS, формат 3U)
    // ====================================================================
    function makeCubeSat(W, L) {
        const g = new THREE.Group();
        const cells = mat(0xffffff, 0.55, 0.3, {map: solarTex(2, 6), emissive: 0x0b2a70, emissiveIntensity: 0.3});
        const grey = mat(0xdfe6f2, 0.5, 0.45), rail = mat(0x8f9db3, 0.9, 0.25);
        add(g, box(W, L, W), [cells, cells, grey, grey, grey, grey]);                // грани +x, −x, +y, −y, +z, −z
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(s => add(g, box(0.05, L + 0.02, 0.05), rail, s[0] * W / 2, 0, s[1] * W / 2));
        [-1, 1].forEach(s => add(g, box(W + 0.04, 0.035, W + 0.04), rail, 0, s * (L / 2 + 0.01), 0));
        [-L / 6, L / 6].forEach(y => add(g, box(W + 0.012, 0.012, W + 0.012), mat(0x3a4458, 0.6, 0.5), 0, y, 0));
        add(g, cyl(0.07, 0.07, 0.04, 20), dark(), 0, L / 2 + 0.05, 0);                // основание антенны
        add(g, cyl(0.075, 0.075, 0.03, 24), dark(), 0, L * 0.28, W / 2 + 0.012, Math.PI / 2, 0, 0);
        add(g, cyl(0.05, 0.05, 0.034, 24), mat(0x0f1d33, 0.9, 0.1, {emissive: 0x061a3a, emissiveIntensity: 0.6}), 0, L * 0.28, W / 2 + 0.014, Math.PI / 2, 0, 0);
        return g;
    }

    function buildContainer() {
        const g = new THREE.Group(), root = new THREE.Group();
        g.add(stage()); g.add(root);
        const anod = mat(0x2f6fd6, 0.85, 0.32), anodD = mat(0x234f9e, 0.85, 0.35), st = steel(), dk = dark();
        const wallMat = new THREE.MeshStandardMaterial({color: 0xffffff, map: wallTex(), alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.7, roughness: 0.38});
        const TOP = 3.15, FLOOR = 0.18, SW = 0.68, SL = 0.68 * 3.405;               // верх ящика, пол, ширина и длина спутника (3U: 100 × 340,5 мм)

        add(root, box(1.5, 0.12, 1.5), dk, 0, 0.06, 0);                               // фланец
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(s => add(root, cyl(0.075, 0.075, 0.05, 6), st, s[0] * 0.63, 0.145, s[1] * 0.63));
        add(root, box(0.92, 0.06, 0.92), st, 0, 0.15, 0);                             // пол
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(s => {                           // рельсы по углам
            add(root, box(0.1, TOP - 0.12, 0.1), anod, s[0] * 0.41, (TOP + 0.12) / 2, s[1] * 0.41);
            add(root, box(0.115, 0.05, 0.115), anodD, s[0] * 0.41, TOP + 0.005, s[1] * 0.41);
        });
        const wallH = TOP - 0.12, wy = (TOP + 0.12) / 2;                              // четыре стенки с окнами
        [[0, 0.45, 0], [Math.PI, -0.45, 0], [Math.PI / 2, 0, 0.45], [-Math.PI / 2, 0, -0.45]].forEach(w => {
            const p = new THREE.Mesh(new THREE.PlaneGeometry(0.82, wallH), wallMat);
            p.rotation.y = w[0];
            p.position.set(w[0] === Math.PI / 2 ? 0.45 : w[0] === -Math.PI / 2 ? -0.45 : 0, wy, w[0] === 0 ? 0.45 : w[0] === Math.PI ? -0.45 : 0);
            root.add(p);
        });
        add(root, box(0.92, 0.07, 0.1), anodD, 0, TOP - 0.03, 0.41);                  // рамка вокруг крышки
        add(root, box(0.92, 0.07, 0.1), anodD, 0, TOP - 0.03, -0.41);
        add(root, box(0.1, 0.07, 0.72), anodD, 0.41, TOP - 0.03, 0);
        add(root, box(0.1, 0.07, 0.72), anodD, -0.41, TOP - 0.03, 0);
        add(root, box(0.14, 0.1, 0.2), dk, -0.43, TOP + 0.03, 0);                     // замок крышки

        // крышка на пружинной петле (по +x)
        const door = new THREE.Group();
        door.position.set(0.47, TOP + 0.07, 0);
        add(door, box(0.96, 0.05, 0.96), anod, -0.46, 0, 0);
        add(door, box(0.84, 0.03, 0.84), anodD, -0.46, 0.035, 0);
        add(door, box(0.12, 0.08, 0.2), dk, -0.92, -0.05, 0);
        [-0.32, 0.32].forEach(z => add(door, cyl(0.045, 0.045, 0.26, 14), st, 0, 0, z, Math.PI / 2, 0, 0));
        root.add(door);

        // индикатор команды на фланце
        add(root, box(0.34, 0.09, 0.1), dk, 0, 0.15, 0.74);
        const led = new THREE.Mesh(ball(0.04, 14, 10), new THREE.MeshBasicMaterial({color: 0x35ff9a}));
        led.position.set(0, 0.2, 0.74);
        root.add(led);

        // пружина и плита-толкатель
        const spring = makeSpring(0.2, 9, 0.03, mat(0xdde4ee, 0.95, 0.2));
        spring.position.set(0, FLOOR, 0);
        root.add(spring);
        const plate = add(root, box(0.66, 0.04, 0.66), st, 0, 0.62, 0);

        const sat = makeCubeSat(SW, SL);
        const satY0 = 0.64 + SL / 2;
        sat.position.y = satY0;
        root.add(sat);

        const TRAVEL = SL + 0.18;
        return {
            group: g, cam: {ty0: 1.75, d0: 8.8, ty1: 2.7, d1: 11.8},
            update(t) {
                const idle = t < 0, tt = Math.max(t, 0);
                led.material.color.setHex(idle ? 0x35ff9a : tt < 0.5 ? 0xffc933 : tt < 1.3 ? (Math.floor(tt * 12) % 2 ? 0xff4d6d : 0x55111f) : 0x55111f);
                door.rotation.z = idle ? 0 : -E.back(seg(tt, 0.5, 1.5)) * 108 * D2R;
                const travel = E.io(seg(tt, 1.4, 3.3)) * TRAVEL;
                const drift = tt > 3.3 ? 0.45 * (1 - Math.exp(-(tt - 3.3) * 0.8)) : 0;
                sat.position.y = satY0 + travel + drift;
                plate.position.y = 0.62 + travel;
                springSet(spring, 0.44 + travel);
                sat.rotation.y = tt > 2.2 ? (tt - 2.2) * 0.75 : 0;
                sat.rotation.x = 0.1 * Math.sin((tt - 3) * 1.4) * seg(tt, 3.2, 4.2);
            }
        };
    }

    // ====================================================================
    //  2. КОЛЬЦО-АДАПТЕР С РАЗЪЁМНЫМ ЗАМКОМ (хомут)
    // ====================================================================
    function lathe(points, segs) {
        return new THREE.LatheGeometry(points.map(p => new THREE.Vector2(p[0], p[1])), segs || 72);
    }

    function makeCylSat() {                                                           // начало координат — основание кольца спутника
        const g = new THREE.Group();
        const alum = mat(0xc9d1de, 0.85, 0.3), silver = mat(0xc4cddb, 0.85, 0.32), dk = dark();
        add(g, lathe([[0.7, 0], [1.12, 0], [1.12, 0.1], [0.7, 0.1], [0.7, 0]]), alum);
        add(g, cyl(0.98, 0.98, 1.9, 64), silver, 0, 1.04, 0);
        [0.2, 1.04, 1.9].forEach(y => add(g, ring(0.985, 0.022, 8, 64), dk, 0, y, 0, Math.PI / 2, 0, 0));
        const cells = mat(0xffffff, 0.55, 0.3, {map: solarTex(5, 5), emissive: 0x0b2a70, emissiveIntensity: 0.32, side: THREE.DoubleSide});
        for (let i = 0; i < 4; i++) add(g, cyl(0.994, 0.994, 1.3, 24, true, i * Math.PI / 2 + 0.2, 1.17), cells, 0, 1.06, 0);
        add(g, cyl(0.98, 0.66, 0.2, 64), dk, 0, 2.09, 0);
        add(g, cyl(0.42, 0.42, 0.05, 32), mat(0x0f1d33, 0.9, 0.1, {emissive: 0x061a3a, emissiveIntensity: 0.6}), 0, 2.21, 0);
        add(g, ring(0.42, 0.03, 8, 32), steel(), 0, 2.2, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.012, 0.012, 1.1, 8), mat(0xe6edf7, 0.95, 0.15), 0.32, 2.75, 0.1);
        add(g, ball(0.03, 10, 8), steel(), 0.32, 3.3, 0.1);
        return g;
    }

    function buildRing() {
        const g = new THREE.Group(), root = new THREE.Group();
        g.add(stage()); g.add(root);
        const st = steel(), dk = dark(), brass = mat(0xc8962f, 0.95, 0.25), band = mat(0xdde3ee, 0.95, 0.2);
        const FL = 0.72;                                                              // верхняя плоскость фланца адаптера

        add(root, cyl(1.1, 1.55, 0.62, 72, true),                                   // конус с облегчающими отверстиями
            new THREE.MeshStandardMaterial({color: 0xffffff, map: holesTex(), alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.75, roughness: 0.35}), 0, 0.31, 0);
        add(root, lathe([[1.4, 0], [1.62, 0], [1.62, 0.09], [1.4, 0.09], [1.4, 0]]), st);               // нижний фланец
        for (let i = 0; i < 28; i++) {
            const a = i / 28 * TAU;
            add(root, cyl(0.04, 0.04, 0.03, 6), mat(0x8794ab, 0.9, 0.3), Math.cos(a) * 1.5, 0.105, Math.sin(a) * 1.5);
        }
        add(root, lathe([[0.7, FL - 0.2], [1.12, FL - 0.2], [1.12, FL], [0.7, FL], [0.7, FL - 0.2]]), mat(0xc9d1de, 0.85, 0.3));   // фланец адаптера

        // хомут: две половины, раскрываются как лепестки
        const halves = [];
        [{c: 1, thetaStart: 0.07, px: 1.2, sign: -1}, {c: -1, thetaStart: Math.PI + 0.07, px: -1.2, sign: 1}].forEach(h => {
            const pivot = new THREE.Group(), inner = new THREE.Group();
            pivot.position.set(h.px, 0.58, 0);
            inner.position.set(-h.px, -0.58, 0);
            pivot.add(inner);
            add(inner, cyl(1.2, 1.2, 0.27, 48, true, h.thetaStart, Math.PI - 0.14), new THREE.MeshStandardMaterial({color: 0xdde3ee, metalness: 0.95, roughness: 0.2, side: THREE.DoubleSide}), 0, 0.71, 0);
            for (let k = 0; k <= 8; k++) {                                          // башмаки клина по хомуту
                const th = h.thetaStart + (Math.PI - 0.14) * k / 8;
                add(inner, box(0.13, 0.34, 0.08), mat(0x95a3ba, 0.9, 0.3), Math.sin(th) * 1.23, 0.71, Math.cos(th) * 1.23, 0, th, 0);
            }
            [-1, 1].forEach(e => {                                                  // ушки замка на концах
                const th = e < 0 ? h.thetaStart : h.thetaStart + Math.PI - 0.14;
                add(inner, box(0.12, 0.3, 0.12), brass, Math.sin(th) * 1.25, 0.71, Math.cos(th) * 1.25, 0, th, 0);
            });
            root.add(pivot);
            halves.push({pivot, sign: h.sign});
        });
        [1.28, -1.28].forEach(z => add(root, cyl(0.04, 0.04, 0.36, 12), mat(0xd4a82a, 0.9, 0.3), 0, 0.71, z, 0, 0, Math.PI / 2));   // разрывные болты
        const flash = new THREE.Mesh(ball(0.3, 16, 12), new THREE.MeshBasicMaterial({color: 0xffd36b, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending}));
        const flash2 = flash.clone();
        flash.position.set(0, 0.71, 1.28); flash2.position.set(0, 0.71, -1.28);
        root.add(flash); root.add(flash2);

        // пружины-отталкиватели: прячутся во фланце, пока спутник на месте
        const pushers = [];
        for (let i = 0; i < 4; i++) {
            const a = (45 + 90 * i) * D2R, x = Math.cos(a) * 0.9, z = Math.sin(a) * 0.9;
            const spring = makeSpring(0.07, 6, 0.016, mat(0xdde4ee, 0.95, 0.2));
            spring.position.set(x, FL - 0.18, z);
            const rod = add(root, cyl(0.022, 0.022, 1, 10), st, x, FL, z);
            const pad = add(root, cyl(0.1, 0.1, 0.03, 20), brass, x, FL - 0.015, z);
            root.add(spring);
            pushers.push({spring, rod, pad});
        }

        const sat = makeCylSat();
        sat.position.y = FL;
        root.add(sat);

        return {
            group: g, cam: {ty0: 1.85, d0: 9.4, ty1: 2.8, d1: 11.8},
            update(t) {
                const tt = Math.max(t, 0);
                const f = seg(tt, 0.5, 0.95);
                [flash, flash2].forEach(m => { m.material.opacity = f > 0 && f < 1 ? 1 - f : 0; m.scale.setScalar(0.3 + f * 2.4); });
                const open = E.back(seg(tt, 0.75, 1.8)) * 50 * D2R;
                halves.forEach(h => { h.pivot.rotation.z = h.sign * open; });
                const ext = 0.34 * E.out(seg(tt, 0.95, 1.55));
                const drift = tt > 1.4 ? 0.9 * (1 - Math.exp(-(tt - 1.4) * 0.75)) : 0;
                sat.position.y = FL + ext + drift;
                pushers.forEach(p => {
                    const padY = FL - 0.015 + Math.min(ext, 0.34);
                    p.pad.position.y = padY;
                    springSet(p.spring, padY - (FL - 0.18) - 0.015);
                    p.rod.scale.y = Math.max(0.01, padY - FL + 0.2);
                    p.rod.position.y = FL - 0.1 + (padY - FL) / 2;
                });
                sat.rotation.y = tt > 1.2 ? (tt - 1.2) * 0.5 : 0;
                sat.rotation.x = 0.045 * Math.sin((tt - 1.5) * 1.3) * seg(tt, 1.6, 3);
            }
        };
    }

    // ====================================================================
    //  3. ПРУЖИННЫЕ ТОЛКАТЕЛИ: люлька под шар
    // ====================================================================
    function buildSpring() {
        const g = new THREE.Group(), root = new THREE.Group();
        g.add(stage()); g.add(root);
        const st = steel(), dk = dark(), brass = mat(0xc8962f, 0.95, 0.25);
        const R = 0.75, YC = 1.152, PLATE = 0.38;

        for (let i = 0; i < 4; i++) {                                                  // стойки и плита
            const a = (45 + 90 * i) * D2R;
            add(root, cyl(0.06, 0.07, 0.3, 14), st, Math.cos(a) * 1.0, 0.15, Math.sin(a) * 1.0);
        }
        add(root, cyl(1.3, 1.3, 0.08, 64), mat(0xc4cddb, 0.85, 0.32), 0, 0.34, 0);
        add(root, ring(1.3, 0.03, 8, 64), dk, 0, 0.34, 0, Math.PI / 2, 0, 0);
        for (let i = 0; i < 8; i++) {
            const a = i / 8 * TAU + Math.PI / 8;
            add(root, cyl(0.11, 0.11, 0.006, 24), dk, Math.cos(a) * 1.0, PLATE + 0.002, Math.sin(a) * 1.0);
        }

        // четыре пружины-толкателя
        const pushers = [];
        for (let i = 0; i < 4; i++) {
            const a = (45 + 90 * i) * D2R, x = Math.cos(a) * 0.62, z = Math.sin(a) * 0.62;
            const spring = makeSpring(0.1, 7, 0.026, mat(0xdde4ee, 0.95, 0.2));
            spring.position.set(x, PLATE, z);
            root.add(spring);
            const guide = add(root, cyl(0.03, 0.03, 1, 10), st, x, PLATE, z);
            const pad = add(root, cyl(0.13, 0.13, 0.05, 24), brass, x, PLATE + 0.35, z);
            pushers.push({spring, guide, pad, x, z});
        }

        // шар с четырьмя штыревыми антеннами
        const sat = new THREE.Group();
        sat.position.y = YC;
        root.add(sat);
        add(sat, ball(R, 56, 36), mat(0xd8dee8, 0.9, 0.18));
        add(sat, ring(R * 1.001, 0.008, 6, 72), mat(0x8a94a6, 0.9, 0.3), 0, 0, 0, Math.PI / 2, 0, 0);
        add(sat, ring(0.22, 0.02, 8, 32), mat(0x8a94a6, 0.9, 0.3), 0, -R * 0.97, 0, Math.PI / 2, 0, 0);
        const rodMat = mat(0xe6edf7, 0.95, 0.15);
        const rods = [45, 135, 225, 315].map((deg, i) => {
            const phi = deg * D2R, th = 75 * D2R, len = i % 2 ? 1.45 : 1.7;
            const P = new THREE.Vector3(Math.sin(th) * Math.cos(phi), Math.cos(th), Math.sin(th) * Math.sin(phi)).multiplyScalar(R);
            const fold = new THREE.Vector3(-Math.cos(th) * Math.cos(phi), Math.sin(th), -Math.cos(th) * Math.sin(phi)).normalize();
            const dep = new THREE.Vector3(Math.sin(30 * D2R) * Math.cos(phi), -Math.cos(30 * D2R), Math.sin(30 * D2R) * Math.sin(phi)).normalize();
            const mesh = add(sat, cyl(0.013, 0.013, len, 8), rodMat);
            add(sat, ball(0.034, 10, 8), st, P.x, P.y, P.z);
            return {mesh, P, fold, dep, len, cur: new THREE.Vector3()};
        });
        const setRods = s => rods.forEach(r => {
            r.cur.copy(r.fold).lerp(r.dep, s).normalize();
            r.mesh.quaternion.setFromUnitVectors(UP, r.cur);
            r.mesh.position.copy(r.P).addScaledVector(r.cur, r.len / 2);
        });
        setRods(0);

        // четыре лепестка-замка, которые раскрываются наружу
        const petalMat = new THREE.MeshStandardMaterial({color: 0xdfe6f2, metalness: 0.85, roughness: 0.28, side: THREE.DoubleSide});
        const petals = [0, 90, 180, 270].map(deg => {
            const pivot = new THREE.Group(), inner = new THREE.Group();
            pivot.position.set(0.98, PLATE, 0);
            inner.position.set(-0.98, -PLATE, 0);
            pivot.add(inner);
            add(inner, new THREE.SphereGeometry(R + 0.04, 18, 8, Math.PI - 0.3, 0.6, 0.45, 0.95), petalMat, 0, YC, 0);
            [-0.17, 0.17].forEach(zz => {
                const a = new THREE.Vector3(0.98, PLATE, zz), b = new THREE.Vector3(0.8, 1.27, zz * 0.9), d = b.clone().sub(a);
                const arm = add(inner, cyl(0.032, 0.032, d.length(), 10), st);
                arm.quaternion.setFromUnitVectors(UP, d.clone().normalize());
                arm.position.copy(a).addScaledVector(d, 0.5);
            });
            add(inner, box(0.2, 0.08, 0.5), dk, 0.98, PLATE + 0.04, 0);
            const wrap = new THREE.Group();
            wrap.rotation.y = -deg * D2R;
            wrap.position.set(0, 0, 0);
            wrap.add(pivot);
            root.add(wrap);
            return pivot;
        });

        return {
            group: g, cam: {ty0: 1.6, d0: 8.6, ty1: 2.5, d1: 11.8},
            update(t) {
                const tt = Math.max(t, 0);
                const open = E.back(seg(tt, 0.7, 1.7)) * 58 * D2R;
                petals.forEach(p => { p.rotation.z = -open; });
                const ext = 0.55 * E.out(seg(tt, 1.2, 1.95));
                const drift = tt > 1.8 ? 1.3 * (1 - Math.exp(-(tt - 1.8) * 0.65)) : 0;
                sat.position.y = YC + ext + drift;
                pushers.forEach(p => {
                    const len = 0.35 + ext;
                    springSet(p.spring, len);
                    p.pad.position.y = PLATE + len + 0.02;
                    p.guide.scale.y = len;
                });
                setRods(E.back(seg(tt, 2.3, 3.4)));
                sat.rotation.y = tt > 1.3 ? (tt - 1.3) * 0.85 : 0;
                sat.rotation.z = 0.06 * Math.sin((tt - 2) * 1.2) * seg(tt, 2.2, 3.4);
            }
        };
    }

    const BUILDERS = {cubesat_container: buildContainer, ring_adapter: buildRing, spring_pusher: buildSpring};

    // ====================================================================
    //  СЦЕНА: камера, свет, цикл рисования
    // ====================================================================
    let host = null, renderer = null, scene = null, camera = null, current = null, currentId = null;
    let raf = 0, last = 0, playT = -1, state = 'idle';
    let az = 0.7, el = 0.27, zoom = 1, ty = 1.7, dist = 9;
    let dragging = false, lastDrag = -1e9, px = 0, py = 0, ro = null;

    function setState(s) {
        if (s === state) return;
        state = s;
        if (typeof api.onState === 'function') api.onState(s);
    }

    function disposeModel(m) {
        if (!m) return;
        m.group.traverse(o => {
            if (o.geometry) o.geometry.dispose();
            if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(x => x.dispose());
        });
    }

    function resize() {
        if (!renderer || !host) return;
        const w = host.clientWidth, h = host.clientHeight;
        if (w < 2 || h < 2) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }

    function camGoal() {
        const c = current ? current.cam : {ty0: 1.7, d0: 9, ty1: 2.5, d1: 12};
        const s = playT < 0 ? 0 : E.io(seg(playT, 1.0, 3.6));
        const narrow = camera ? Math.max(1, 1.35 / camera.aspect) : 1;
        return {ty: c.ty0 + (c.ty1 - c.ty0) * s - .32*(1-s), d: (c.d0 + (c.d1 - c.d0) * s) * narrow * zoom * 1.08};
    }

    function frame(now) {
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
        last = now;
        if (!dragging && now - lastDrag > 1800) az += dt * 0.2;

        if (playT >= 0 && !api.hold) {
            playT += dt;
            if (playT >= END_TIME) { playT = END_TIME; setState('done'); }
        }
        if (!host.clientWidth) return;
        if (current) current.update(playT);

        const goal = camGoal(), k = 1 - Math.exp(-dt * 3.2);
        ty += (goal.ty - ty) * k;
        dist += (goal.d - dist) * k;
        camera.position.set(Math.sin(az) * Math.cos(el) * dist, ty + Math.sin(el) * dist, Math.cos(az) * Math.cos(el) * dist);
        camera.lookAt(0, ty, 0);
        renderer.render(scene, camera);
    }

    function bindPointer(canvas) {
        canvas.style.touchAction = 'none';
        canvas.addEventListener('pointerdown', e => { dragging = true; px = e.clientX; py = e.clientY; canvas.setPointerCapture(e.pointerId); });
        canvas.addEventListener('pointermove', e => {
            if (!dragging) return;
            az -= (e.clientX - px) * 0.008;
            el = Math.max(-0.1, Math.min(1.1, el + (e.clientY - py) * 0.006));
            px = e.clientX; py = e.clientY;
        });
        const end = () => { dragging = false; lastDrag = performance.now(); };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        canvas.addEventListener('wheel', e => {
            e.preventDefault();
            zoom = Math.max(0.6, Math.min(1.5, zoom * (e.deltaY > 0 ? 1.07 : 0.93)));
        }, {passive: false});
    }

    const api = {
        onState: null,
        hold: false,        // true — время отделения стоит на месте (для проверки кадров вместе с seek)

        mount(el_) {
            if (renderer) return true;
            if (!window.THREE) return false;
            host = el_;
            try {
                renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
            } catch (e) {
                console.warn('3D выпускателя: WebGL недоступен', e);
                renderer = null;
                return false;
            }
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setClearColor(0x000000, 0);
            host.appendChild(renderer.domElement);
            scene = new THREE.Scene();
            camera = new THREE.PerspectiveCamera(36, 1.3, 0.1, 100);
            scene.environment = makeEnv();
            scene.add(new THREE.HemisphereLight(0xaac8ff, 0x20243a, 0.55));
            const key = new THREE.DirectionalLight(0xfff4e0, 0.9); key.position.set(4, 7, 5); scene.add(key);
            const rim = new THREE.DirectionalLight(0x6aa8ff, 0.55); rim.position.set(-5, 3, -4); scene.add(rim);
            bindPointer(renderer.domElement);
            if (window.ResizeObserver) { ro = new ResizeObserver(resize); ro.observe(host); }
            window.addEventListener('resize', resize);
            resize();
            return true;
        },

        show(id) {
            if (!scene || !BUILDERS[id]) return false;
            // Повторный выбор сбрасывает анимацию и камеру, модель остаётся той же.
            if (currentId !== id || !current) {
                if (current) { scene.remove(current.group); disposeModel(current); }
                current = BUILDERS[id]();
                currentId = id;
                scene.add(current.group);
            }
            playT = -1;
            setState('idle');
            current.update(-1);
            const goal=camGoal(); ty=goal.ty; dist=goal.d;
            return true;
        },

        separate() { if (current) { playT = 0; setState('playing'); } },
        seek(t) { if (current && t >= 0) { playT = Math.min(t, END_TIME); setState(playT >= END_TIME ? 'done' : 'playing'); } },   // перемотка (для проверки)
        reset() { playT = -1; setState('idle'); if (current) current.update(-1); },

        start() {
            if (raf || !renderer) return;
            last = performance.now();
            resize();
            raf = requestAnimationFrame(frame);
        },
        stop() { if (raf) cancelAnimationFrame(raf); raf = 0; },
        get id() { return currentId; },
        get state() { return state; }
    };
    window.DeployerScene = api;
})();
