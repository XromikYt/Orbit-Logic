// ====================================================================
//  ORBIT LOGIC — rockets3d.js
//  Четыре ракеты-носителя в 3D, все в ОДНОМ масштабе, и разборка по ступеням.
//
//  Модель строится по числам из launchers.json (раздел vehicle): длины и диаметры из источников
//  (length_m, diameter_m). Где источник размер не называет, стоит model_length_m / model_diameter_m —
//  это условный размер только для модели. Форма деталей (сопла, ферма, рули, раскраска) упрощена.
//  Единица внутри сцены — метр; вся сцена уменьшается в M раз.
//
//  Интерфейс (window.RocketScene):
//    mount(element)             — создать холст
//    setData(launchers)         — данные носителей из GET /launchers
//    showAll() / show(id)       — все четыре рядом или одна ракета
//    explode(bool)              — разобрать по ступеням (только для одной ракеты)
//    highlight(stageKey|null)   — подсветить ступень
//    start() / stop()           — цикл рисования (на скрытых экранах останавливайте)
//    onPickRocket(id), onPickStage(key) — нажатия по 3D
// ====================================================================
(function () {
    'use strict';

    const M = 0.2;                       // 1 метр = 0,2 единицы сцены
    const TAU = Math.PI * 2, D2R = Math.PI / 180;
    const UP = new THREE.Vector3(0, 1, 0);
    const SPACING = 17;                // метры между ракетами «в ряд»

    // Только внешний вид: раскраска и особенности формы
    const STYLE = {
        soyuz21b: {paint: 0xc9cfc4, second: 0x97a38b, band: 0x3f4a3a, accent: 0xff8a3d, waist: true, booster: 'cone', fins: 5.15, az: 0},
        angara12: {paint: 0xe8ecf4, second: 0xe8ecf4, band: 0x27406e, accent: 0x2f6fd6, az: 45},
        angara_a5: {paint: 0xe8ecf4, second: 0xdde3ee, band: 0x27406e, accent: 0x2f6fd6, booster: 'nose', az: 45},
        proton_m: {paint: 0xd9d6c8, second: 0xe4e1d4, band: 0x4a4f58, accent: 0xb8422e, az: 0}
    };
    // число сопел в модели по ступеням (форма, не чертёж)
    const NOZZLES = {
        soyuz21b: {s1: 4, s2: 4, s3: 4, ub: 1},
        angara12: {s1: 1, s2: 4},
        angara_a5: {s1: 1, s2: 1, s3: 4, ub: 1},
        proton_m: {s1: 1, s2: 4, s3: 1, ub: 1}
    };

    // ---------- помощники ----------
    const mat = (color, metal, rough, extra) =>
        new THREE.MeshStandardMaterial(Object.assign({color, metalness: metal, roughness: rough}, extra || {}));
    function add(parent, geometry, material, x, y, z, rx, ry, rz) {
        const m = new THREE.Mesh(geometry, material);
        m.position.set(x || 0, y || 0, z || 0);
        m.rotation.set(rx || 0, ry || 0, rz || 0);
        parent.add(m);
        return m;
    }
    const cyl = (rt, rb, h, seg, open) => new THREE.CylinderGeometry(rt, rb, h, seg || 32, 1, !!open);
    const lathe = (pts, seg, a, l) => new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), seg || 40, a || 0, l === undefined ? TAU : l);
    const size = (o, name) => (o[name] !== undefined ? o[name] : o['model_' + name]);
    const ringBand = (parent, r, y, h, material) => add(parent, cyl(r * 1.012, r * 1.012, h, 40, true), material, 0, y, 0);

    function makeEnv() {
        const S = 64;
        const face = fn => { const c = document.createElement('canvas'); c.width = c.height = S; fn(c.getContext('2d')); return c; };
        const side = bright => face(x => {
            const g = x.createLinearGradient(0, 0, 0, S);
            g.addColorStop(0, '#8fb0e8'); g.addColorStop(0.55, '#33466e'); g.addColorStop(1, '#24406a');
            x.fillStyle = g; x.fillRect(0, 0, S, S);
            if (bright) { x.fillStyle = 'rgba(255,255,255,0.9)'; x.fillRect(10, 8, 18, 48); }
        });
        const flat = c => face(x => { x.fillStyle = c; x.fillRect(0, 0, S, S); });
        const tex = new THREE.CubeTexture([side(true), side(false), flat('#b4c8ee'), flat('#1c3a66'), side(true), side(false)]);
        tex.needsUpdate = true;
        return tex;
    }

    // колокол сопла: верх в точке (x, y, z), раструб свисает вниз
    function nozzle(parent, r, x, y, z) {
        const h = r * 1.5;
        add(parent, lathe([[r * 0.42, 0], [r * 0.5, -h * 0.25], [r * 0.78, -h * 0.65], [r, -h]], 18),
            mat(0x3b4150, 0.85, 0.35, {side: THREE.DoubleSide}), x, y, z);
    }
    function nozzles(parent, count, R, y) {
        if (count <= 1) { nozzle(parent, R * 0.55, 0, y, 0); return; }
        for (let i = 0; i < count; i++) {
            const a = i / count * TAU + Math.PI / 4;
            nozzle(parent, R * 0.3, Math.cos(a) * R * 0.52, y, Math.sin(a) * R * 0.52);
        }
    }

    // ферма между ступенями («горячее» разделение): два кольца и косые стержни
    function lattice(parent, r0, r1, y0, h) {
        const m = mat(0x8a93a3, 0.85, 0.35);
        add(parent, new THREE.TorusGeometry(r0, 0.09, 8, 48), m, 0, y0, 0, Math.PI / 2);
        add(parent, new THREE.TorusGeometry(r1, 0.09, 8, 48), m, 0, y0 + h, 0, Math.PI / 2);
        const n = 14;
        for (let i = 0; i < n; i++) {
            const a = i / n * TAU, b = (i + 0.5) / n * TAU, c = (i + 1) / n * TAU;
            const low = new THREE.Vector3(Math.cos(b) * r0, y0, Math.sin(b) * r0);
            [a, c].forEach(t => {
                const high = new THREE.Vector3(Math.cos(t) * r1, y0 + h, Math.sin(t) * r1);
                const d = high.clone().sub(low);
                const rod = add(parent, cyl(0.07, 0.07, d.length(), 6), m);
                rod.quaternion.setFromUnitVectors(UP, d.clone().normalize());
                rod.position.copy(low).addScaledVector(d, 0.5);
            });
        }
    }

    // ---------- разгонные блоки ----------
    function upperStage(g, s, count) {
        const L = size(s, 'length_m'), R = size(s, 'diameter_m') / 2;
        if (s.shape === 'spheres') {                                      // «Фрегат»: кольцо из шести сфер
            const Rc = R * 2 / 3, r = R / 3, fuel = mat(0xd6a93a, 0.9, 0.28), other = mat(0xc9d1de, 0.85, 0.3);
            for (let i = 0; i < 6; i++) {
                const a = i / 6 * TAU;
                const ball = add(g, new THREE.SphereGeometry(r, 28, 20), i % 3 === 0 ? other : fuel, Math.cos(a) * Rc, L / 2, Math.sin(a) * Rc);
                ball.scale.y = Math.min(1.5, L / (2 * r));
            }
            add(g, cyl(Rc * 0.45, Rc * 0.45, L * 0.5, 24), mat(0x6d778a, 0.8, 0.4), 0, L / 2, 0);
        } else {                                                          // «Бриз-М»: центральный блок и бак-тор
            const tube = R * 0.27;
            add(g, cyl(R * 0.6, R * 0.6, L, 40), mat(0xc9d1de, 0.85, 0.3), 0, L / 2, 0);
            add(g, new THREE.TorusGeometry(R - tube, tube, 20, 56), mat(0xd6a93a, 0.9, 0.28), 0, L * 0.45, 0, Math.PI / 2);
        }
        nozzles(g, count, R * 0.55, 0.05);
    }

    // ---------- головной обтекатель: две створки ----------
    function fairingHalves(len, R, lowerR, style) {
        const k = Math.min(1.6, len * 0.14);
        const pts = [[lowerR, 0], [R, k], [R, len * 0.62], [R * 0.93, len * 0.73], [R * 0.74, len * 0.84], [R * 0.45, len * 0.93], [R * 0.2, len * 0.985], [0.01, len]];
        return [0, 1].map(i => {
            const g = new THREE.Group();
            add(g, lathe(pts, 24, i * Math.PI, Math.PI), mat(0xf1f4fa, 0.45, 0.38, {side: THREE.DoubleSide}));
            add(g, new THREE.CylinderGeometry(R * 1.008, R * 1.008, len * 0.035, 24, 1, true, i * Math.PI, Math.PI),
                mat(style.accent, 0.4, 0.45, {side: THREE.DoubleSide}), 0, len * 0.45, 0);
            return g;
        });
    }

    // ====================================================================
    //  СБОРКА РАКЕТЫ ПО ДАННЫМ
    // ====================================================================
    function buildRocket(id, launcher) {
        const v = launcher.vehicle, style = STYLE[id] || STYLE.angara12, noz = NOZZLES[id] || {};
        const root = new THREE.Group();
        root.userData.rocketId = id;
        const parts = [];          // {key, group, off: смещение при разборке, anchors: точки подписей, title}
        const stages = v.stages;
        const base = stages.find(s => s.layout === 'base' || s.layout === 'tanks6');
        const side = stages.find(s => s.layout === 'side');
        const tandem = stages.filter(s => s.layout === 'tandem');
        const upper = stages.find(s => s.layout === 'upper');
        const fairLen = size(v.fairing_model, 'length_m'), fairR = size(v.fairing_model, 'diameter_m') / 2;
        const baseLen = size(base, 'length_m'), baseR = size(base, 'diameter_m') / 2;
        const tandemLen = tandem.reduce((a, s) => a + size(s, 'length_m'), 0);
        const interLen = v.interstage_model_m !== undefined ? v.interstage_model_m : Math.max(0, v.height_m - baseLen - tandemLen - fairLen);
        const GAP = 5;

        function part(key, title, off) {
            const group = new THREE.Group();
            group.userData.stageKey = key;
            root.add(group);
            const p = {key, group, off: off || new THREE.Vector3(), anchors: [], title};
            parts.push(p);
            return p;
        }
        const anchor = (p, x, y, z, parent) => {
            const o = new THREE.Object3D();
            o.position.set(x, y, z);
            (parent || p.group).add(o);
            p.anchors.push(o);
        };

        // --- нижняя ступень ---
        const bp = part(base.key, base.title);
        let baseTopR = baseR;
        if (base.layout === 'tanks6') {                          // «Протон»: центральный бак и шесть боковых блоков
            const coreR = base.core_diameter_m / 2, sideR = (size(base, 'diameter_m') - base.core_diameter_m) / 4;
            baseTopR = coreR;
            add(bp.group, cyl(coreR, coreR, baseLen, 48), mat(style.paint, 0.55, 0.4), 0, baseLen / 2, 0);
            [0.3, 0.88].forEach(f => ringBand(bp.group, coreR, baseLen * f, 0.45, mat(style.band, 0.6, 0.45)));
            for (let i = 0; i < 6; i++) {
                const a = i / 6 * TAU + Math.PI / 6, x = Math.cos(a) * (coreR + sideR), z = Math.sin(a) * (coreR + sideR), H = baseLen * 0.86;
                add(bp.group, lathe([[0, 0.4], [sideR, 0.4], [sideR, H - sideR * 2.2], [sideR * 0.55, H - sideR * 0.6], [0.02, H]], 28),
                    mat(style.paint, 0.55, 0.4), x, 0, z);
                add(bp.group, cyl(sideR * 1.04, sideR * 1.04, 0.4, 28, true), mat(style.accent, 0.4, 0.45), x, H * 0.72, z);
                nozzle(bp.group, sideR * 0.72, x, 0.42, z);
            }
            anchor(bp, size(base, 'diameter_m') / 2, baseLen * 0.45, 0);
        } else if (style.waist) {                                // «Союз», блок А: внизу узкий, вверху широкий
            const low = baseR * 0.7;
            add(bp.group, lathe([[0, 0], [low, 0], [low, baseLen * 0.62], [baseR, baseLen * 0.73], [baseR, baseLen], [0, baseLen]]),
                mat(style.second, 0.5, 0.45));
            [0.8, 0.97].forEach(f => ringBand(bp.group, baseR, baseLen * f, 0.4, mat(style.band, 0.6, 0.45)));
            nozzles(bp.group, noz[base.key] || 4, low, 0.05);
            anchor(bp, baseR, baseLen * 0.86, 0);
        } else {                                                 // УРМ-1 «Ангары»
            add(bp.group, cyl(baseR, baseR, baseLen, 40), mat(style.paint, 0.5, 0.4), 0, baseLen / 2, 0);
            [0.06, 0.55, 0.93].forEach(f => ringBand(bp.group, baseR, baseLen * f, f === 0.55 ? 1.5 : 0.5, mat(f === 0.55 ? style.accent : style.band, 0.5, 0.45)));
            nozzles(bp.group, noz[base.key] || 1, baseR, 0.05);
            anchor(bp, baseR, baseLen * (side ? 0.9 : 0.45), 0);
        }

        // --- боковые блоки ---
        if (side) {
            const sp = part(side.key, side.title);
            const L = size(side, 'length_m'), R = size(side, 'diameter_m') / 2;
            const cone = style.booster === 'cone';
            const lowCore = style.waist ? baseR * 0.7 : baseR;
            const dBottom = lowCore + R + (cone ? 0 : 0.04), dTop = cone ? baseR + 0.25 : dBottom;
            const movers = [];
            for (let i = 0; i < side.count; i++) {
                const a = (style.az + i * 360 / side.count) * D2R;
                const holder = new THREE.Group();                 // локальная ось X смотрит от оси ракеты наружу
                holder.rotation.y = -a;
                const b = new THREE.Group();
                b.position.x = dBottom;
                b.rotation.z = Math.atan((dBottom - dTop) / L);
                holder.add(b);
                sp.group.add(holder);
                const paint = mat(style.paint, 0.5, 0.42);
                if (cone) {
                    add(b, lathe([[0, 0], [R, 0], [R * 0.98, L * 0.17], [R * 0.74, L * 0.6], [R * 0.3, L * 0.96], [0.02, L]], 32), paint);
                    add(b, cyl(R * 1.005, R * 0.995, 0.5, 32, true), mat(style.accent, 0.4, 0.45), 0, L * 0.15, 0);
                    const finW = style.fins - dBottom - R;        // воздушные рули: до наибольшего диаметра из источника
                    const fin = new THREE.Shape();
                    fin.moveTo(0, 0); fin.lineTo(finW + 0.2, 0); fin.lineTo(finW + 0.2, 1.3); fin.lineTo(0, 3.8); fin.closePath();
                    add(b, new THREE.ExtrudeGeometry(fin, {depth: 0.16, bevelEnabled: false}), mat(style.second, 0.55, 0.45), R - 0.2, 0.7, -0.08);
                } else {
                    add(b, lathe([[0, 0], [R, 0], [R, L - 3.4], [R * 0.78, L - 1.8], [R * 0.34, L - 0.35], [0.02, L]], 32), paint);
                    [0.06, 0.55].forEach(f => add(b, cyl(R * 1.012, R * 1.012, f > 0.5 ? 1.5 : 0.5, 32, true), mat(f > 0.5 ? style.accent : style.band, 0.5, 0.45), 0, L * f, 0));
                }
                nozzles(b, noz[side.key] || 1, R, 0.05);
                movers.push({holder, b, d: dBottom, tilt: b.rotation.z, spread: cone ? 3.4 : 5.2});
                anchor(sp, R, L * 0.36, 0, b);
            }
            sp.movers = movers;
        }

        // --- ступени друг над другом ---
        let y = baseLen, lowerR = baseTopR;
        tandem.forEach((s, i) => {
            const L = size(s, 'length_m'), R = size(s, 'diameter_m') / 2;
            const p = part(s.key, s.title, new THREE.Vector3(0, GAP * (i + 1), 0));
            if (i === 0 && interLen > 0.05) {                     // переходный отсек над нижней ступенью
                if (v.lattice_after) lattice(p.group, lowerR * 0.97, R * 0.97, y, interLen);
                else {
                    add(p.group, cyl(R, lowerR, interLen, 40), mat(0x9aa6bd, 0.65, 0.4), 0, y + interLen / 2, 0);
                    [0.12, 0.9].forEach(f => ringBand(p.group, lowerR + (R - lowerR) * f, y + interLen * f, 0.22, mat(style.band, 0.6, 0.45)));
                }
                y += interLen;
            }
            add(p.group, cyl(R, R, L, 40), mat(i === 0 && style.waist ? style.paint : style.second, 0.5, 0.42), 0, y + L / 2, 0);
            ringBand(p.group, R, y + 0.25, 0.45, mat(style.band, 0.6, 0.45));
            ringBand(p.group, R, y + L - 0.3, 0.45, mat(style.band, 0.6, 0.45));
            nozzles(p.group, noz[s.key] || 1, R, y + 0.05);
            anchor(p, R, y + L / 2, 0);
            y += L;
            lowerR = R;
        });

        // --- под обтекателем: разгонный блок и место спутника ---
        const stackTop = y, lift = GAP * (tandem.length + 1);
        let payloadY = stackTop + 1.6;
        if (upper) {
            const L = size(upper, 'length_m');
            const p = part(upper.key, upper.title, new THREE.Vector3(0, lift, 0));
            const holder = new THREE.Group();
            holder.position.y = stackTop + 1.0;
            p.group.add(holder);
            upperStage(holder, upper, noz[upper.key] || 1);
            anchor(p, size(upper, 'diameter_m') / 2, stackTop + 1.0 + L / 2, 0);
            payloadY = stackTop + 1.0 + L + 1.7;
        }
        const payload = part('payload', 'Здесь ваш спутник (метка, не в масштабе)', new THREE.Vector3(0, lift + (upper ? 2.4 : 0), 0));
        add(payload.group, new THREE.OctahedronGeometry(0.85), new THREE.MeshBasicMaterial({color: 0x3dffa0, wireframe: true}), 0, payloadY, 0);
        add(payload.group, new THREE.OctahedronGeometry(0.4), new THREE.MeshBasicMaterial({color: 0x9dffd0}), 0, payloadY, 0);
        anchor(payload, 0.9, payloadY, 0);

        const fp = part('fairing', `Головной обтекатель Ø ${String(+(fairR * 2).toFixed(2)).replace('.', ',')} м`, new THREE.Vector3(0, lift + (upper ? 9 : 6), 0));
        const halves = fairingHalves(fairLen, fairR, Math.min(lowerR, fairR), style);
        halves.forEach(h => { h.position.y = stackTop; fp.group.add(h); });
        fp.halves = halves;
        anchor(fp, fairR, fairLen * 0.45, 0, halves[0]);          // створка уже поднята на stackTop

        const explodedTop = stackTop + fairLen + lift + (upper ? 9 : 6);
        return {id, root, parts, explodedTop, height: v.height_m};
    }

    // применяет долю разборки e (0…1)
    function applyExplode(r, e) {
        r.parts.forEach(p => {
            p.group.position.copy(p.off).multiplyScalar(e);
            if (p.movers) p.movers.forEach(m => {                  // боковые блоки отходят от оси и чуть вниз
                m.b.position.x = m.d + m.spread * e;
                m.b.position.y = -3.5 * e;
                m.b.rotation.z = m.tilt * (1 - e);
            });
            if (p.halves) p.halves.forEach((h, i) => {             // створки расходятся в стороны
                const dir = i === 0 ? 1 : -1;
                h.position.x = dir * 4.2 * e;
                h.rotation.z = -dir * 0.12 * e;
            });
            if (p.key === 'payload') p.group.visible = e > 0.05;
        });
    }

    function setGlow(group, on) {
        group.traverse(o => {
            const m = o.material;
            if (!m || !m.emissive) return;
            m.emissive.setHex(on ? 0x1e7bff : 0x000000);
            m.emissiveIntensity = on ? 0.55 : 0;
        });
    }

    // ---------- линейка высоты, человек, площадка ----------
    function textSprite(text, color) {
        const c = document.createElement('canvas');
        c.width = 256; c.height = 64;
        const x = c.getContext('2d');
        x.font = '700 34px "Exo 2", "Segoe UI", sans-serif';
        x.textAlign = 'right'; x.textBaseline = 'middle';
        x.fillStyle = color || '#9fb8e8';
        x.fillText(text, 250, 34);
        const s = new THREE.Sprite(new THREE.SpriteMaterial({map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false}));
        s.scale.set(11, 2.75, 1);
        s.center.set(1, 0.5);
        return s;
    }
    function makeRuler() {
        const g = new THREE.Group(), line = new THREE.MeshBasicMaterial({color: 0x6f8fc8});
        add(g, new THREE.BoxGeometry(0.12, 60, 0.12), line, 0, 30, 0);
        for (let h = 0; h <= 60; h += 5) {
            const big = h % 10 === 0;
            add(g, new THREE.BoxGeometry(big ? 1.6 : 0.8, 0.1, 0.1), line, big ? 0.8 : 0.4, h, 0);
            if (big && h > 0) { const s = textSprite(h + ' м'); s.position.set(-0.5, h, 0); g.add(s); }
        }
        // человек 1,8 м для масштаба
        const skin = mat(0xffc933, 0.2, 0.7);
        add(g, cyl(0.24, 0.3, 1.35, 10), skin, 2.4, 0.675, 0);
        add(g, new THREE.SphereGeometry(0.24, 12, 10), skin, 2.4, 1.56, 0);
        const label = textSprite('человек 1,8 м', '#ffd866');
        label.position.set(3.6, -1.9, 0);
        g.add(label);
        return g;
    }
    function makeGround() {
        const g = new THREE.Group();
        add(g, new THREE.CircleGeometry(34, 64), new THREE.MeshBasicMaterial({color: 0x101a36}), 0, -2.9, 0, -Math.PI / 2);
        [10, 20, 33].forEach(r => add(g, new THREE.RingGeometry(r, r + 0.18, 64), new THREE.MeshBasicMaterial({color: 0x2b4478, side: THREE.DoubleSide}), 0, -2.85, 0, -Math.PI / 2));
        return g;
    }

    // ====================================================================
    //  СЦЕНА
    // ====================================================================
    let host = null, labelBox = null, renderer = null, scene = null, camera = null, world = null, ruler = null;
    let data = null, rockets = {}, mode = 'all', currentId = null;
    let exploded = false, eAmount = 0, highlighted = null;
    let raf = 0, last = 0, yaw = 0.5, zoom = 1, panY = 0, cx = 0, cy = 28 * M, dist = 28;
    let down = null, dragging = false, lastDrag = -1e9;
    const ray = new THREE.Raycaster(), pointer = new THREE.Vector2(), vec = new THREE.Vector3();

    function clearRockets() {
        Object.values(rockets).forEach(r => {
            world.remove(r.root);
            r.root.traverse(o => {
                if (o.geometry) o.geometry.dispose();
                if (o.material) o.material.dispose();
            });
        });
        rockets = {};
    }

    function visibleIds() { return mode === 'all' ? Object.keys(rockets) : [currentId]; }

    // ракеты «в ряд» (метры): их может быть от одной до четырёх — смотря какой космодром выбран
    const rowX = (index, count) => (index - (count - 1) / 2) * SPACING;

    function layout() {
        const count = Object.keys(rockets).length;
        Object.values(rockets).forEach((r, i) => {
            r.root.visible = mode === 'all' || r.id === currentId;
            r.root.position.x = mode === 'all' ? rowX(i, count) : 0;
            if (r.id !== currentId || mode === 'all') applyExplode(r, 0);
        });
        ruler.position.x = mode === 'all' ? rowX(0, count) - 10 : (exploded ? -15 : -10);
        buildLabels();
    }

    // ---------- подписи поверх холста ----------
    let labels = [];
    function buildLabels() {
        if (!labelBox) return;
        labelBox.replaceChildren();
        labels = [];
        const make = (cls, text, onClick) => {
            const el = document.createElement('button');
            el.type = 'button';
            el.className = cls;
            el.textContent = text;
            el.onclick = onClick;
            labelBox.appendChild(el);
            return el;
        };
        if (mode === 'all') {
            Object.values(rockets).forEach(r => {
                const l = data[r.id];
                const el = make('rk-name', `${l.short}\n${String(r.height.toFixed(1)).replace('.', ',')} м`, () => api.onPickRocket && api.onPickRocket(r.id));
                labels.push({el, type: 'name', rocket: r});
            });
        } else if (exploded && rockets[currentId]) {
            rockets[currentId].parts.forEach(p => {
                const clickable = p.key !== 'payload' && p.key !== 'fairing';
                const el = make('rk-label' + (clickable ? '' : ' plain') + (p.key === highlighted ? ' active' : ''), p.title,
                    () => clickable && api.onPickStage && api.onPickStage(p.key));
                el.dataset.key = p.key;
                labels.push({el, type: 'stage', part: p});
            });
        }
    }

    function placeLabels() {
        if (!labels.length) return;
        const w = host.clientWidth, h = host.clientHeight;
        const project = obj => {
            obj.getWorldPosition(vec).project(camera);
            return {x: (vec.x + 1) / 2 * w, y: (1 - vec.y) / 2 * h};
        };
        if (labels[0].type === 'name') {
            // Раздвигаем подписи в экранных координатах, когда модель уменьшена.
            const positions=labels.map(({rocket})=>{
                vec.set(rocket.root.position.x*M,-3.2*M,0).project(camera);
                return (vec.x+1)*w/2;
            });
            const count=labels.length, gap=4;
            const size=Math.max(...labels.map(l=>l.el.offsetWidth));
            const step=Math.min((w-size-4)/Math.max(1,count-1),Math.max(size+gap,(positions[1]||positions[0])-positions[0]));
            const half=(count-1)*step/2;
            const center=Math.max(half+size/2+2,Math.min(w-half-size/2-2,(positions[0]+positions[count-1])/2));
            labels.forEach((l,i)=>{
                const x=Math.round(center-half+i*step);
                const y=Math.min(h-l.el.offsetHeight-4,Math.round((1-vec.y)*h/2));
                l.el.style.transform='translate('+x+'px,'+y+'px) translateX(-50%)';
            });
            return;
        }
        const list = labels.map(l => {
            const points = l.part.anchors.map(project);
            const best = points.reduce((a, b) => (b.x > a.x ? b : a), points[0]);   // самая правая точка (боковые блоки вращаются)
            l.el.style.visibility = l.part.group.visible ? 'visible' : 'hidden';
            return {l, x: best.x, y: best.y};
        }).sort((a, b) => a.y - b.y);
        // Оставляем место последующим подписям даже у нижнего края сцены.
        const sizes=list.map(it=>it.l.el.offsetHeight||24);
        let floor=4, remaining=sizes.reduce((sum,size)=>sum+size+4,0);
        list.forEach((it,i)=>{
            const height=sizes[i];
            const y=Math.max(floor,Math.min(it.y-height/2,h-remaining));
            floor=y+height+4;
            remaining-=height+4;
            const x=Math.min(w-(it.l.el.offsetWidth||150)-6,Math.max(w*.5,it.x+18));
            it.l.el.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px)';
        });
    }

    function camGoal() {
        const tanV = Math.tan(camera.fov * D2R / 2), tanH = tanV * camera.aspect;
        let yMin = -4, yMax = 60.5, halfW = 13, shift = -1.5;        // один и тот же масштаб для любой ракеты
        if (mode === 'all') {
            const count = Object.keys(rockets).length, left = rowX(0, count) - 15, right = rowX(count - 1, count) + 7;
            halfW = Math.max(15, (right - left) / 2); shift = (left + right) / 2; yMin = host.clientHeight<355 ? -13 : -10; yMax = 62;
        }
        else if (exploded && rockets[currentId]) {
            yMax = rockets[currentId].explodedTop + 3; yMin = -7; halfW = 17; shift = 6.5;     // справа остаётся место под подписи
        }
        const need = Math.max((yMax - yMin) / 2 / tanV, halfW / tanH) * M;
        return {x: shift * M, y: (yMin + yMax) / 2 * M + panY, d: need * 1.02 * zoom + 0.5};
    }

    function frame(now) {
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
        last = now;
        if (!host.clientWidth) return;
        if (!dragging && now - lastDrag > 1800 && !exploded) yaw += dt * 0.22;
        const k = 1 - Math.exp(-dt * 3.4);
        eAmount += ((exploded ? 1 : 0) - eAmount) * k;
        if (mode === 'one' && rockets[currentId]) applyExplode(rockets[currentId], eAmount);
        visibleIds().forEach(id => { if (rockets[id]) rockets[id].root.rotation.y = yaw; });

        const goal = camGoal();
        cx += (goal.x - cx) * k; cy += (goal.y - cy) * k; dist += (goal.d - dist) * k;
        camera.position.set(cx, cy + dist * 0.07, dist);
        camera.lookAt(cx, cy, 0);
        scene.updateMatrixWorld();
        renderer.render(scene, camera);
        placeLabels();
    }

    function resize() {
        if (!renderer || !host) return;
        const w = host.clientWidth, h = host.clientHeight;
        if (w < 2 || h < 2) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }

    function pick(e) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        ray.setFromCamera(pointer, camera);
        const targets = visibleIds().map(id => rockets[id] && rockets[id].root).filter(Boolean);
        const hit = ray.intersectObjects(targets, true)[0];
        if (!hit) return;
        let o = hit.object, stageKey = null, rocketId = null;
        while (o) {
            stageKey = stageKey || o.userData.stageKey;
            rocketId = rocketId || o.userData.rocketId;
            o = o.parent;
        }
        if (mode === 'all') { if (rocketId && api.onPickRocket) api.onPickRocket(rocketId); }
        else if (stageKey && stageKey !== 'payload' && stageKey !== 'fairing' && api.onPickStage) api.onPickStage(stageKey);
    }

    function bindPointer(canvas) {
        canvas.style.touchAction = 'none';
        canvas.addEventListener('pointerdown', e => { down = {x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY}; dragging = true; canvas.setPointerCapture(e.pointerId); });
        canvas.addEventListener('pointermove', e => {
            if (!dragging || !down) return;
            yaw += (e.clientX - down.px) * 0.01;
            if (zoom < 0.98) panY = Math.max(-5, Math.min(5, panY + (e.clientY - down.py) * 0.025));   // при приближении можно двигать вверх-вниз
            down.px = e.clientX; down.py = e.clientY;
        });
        const end = e => {
            if (down && e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) pick(e);
            down = null; dragging = false; lastDrag = performance.now();
        };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        canvas.addEventListener('wheel', e => {
            e.preventDefault();
            zoom = Math.max(0.4, Math.min(1.35, zoom * (e.deltaY > 0 ? 1.08 : 0.92)));
            if (zoom >= 0.98) panY = 0;
        }, {passive: false});
    }

    function resetView() { zoom = 1; panY = 0; }

    const api = {
        onPickRocket: null,
        onPickStage: null,

        mount(el) {
            if (renderer) return true;
            if (!window.THREE) return false;
            try {
                renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
            } catch (e) {
                console.warn('3D ракет: WebGL недоступен', e);
                renderer = null;
                return false;
            }
            host = el;
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setClearColor(0x000000, 0);
            host.insertBefore(renderer.domElement, host.firstChild);
            labelBox = document.createElement('div');
            labelBox.className = 'rk-labels';
            host.appendChild(labelBox);
            scene = new THREE.Scene();
            camera = new THREE.PerspectiveCamera(28, 0.8, 0.1, 300);
            scene.environment = makeEnv();
            scene.add(new THREE.HemisphereLight(0xbcd2ff, 0x1c2238, 0.65));
            const key = new THREE.DirectionalLight(0xfff2dc, 0.95); key.position.set(8, 14, 12); scene.add(key);
            const rim = new THREE.DirectionalLight(0x6aa8ff, 0.5); rim.position.set(-12, 6, -8); scene.add(rim);
            world = new THREE.Group();
            world.scale.setScalar(M);
            scene.add(world);
            ruler = makeRuler();
            world.add(ruler);
            world.add(makeGround());
            bindPointer(renderer.domElement);
            if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
            window.addEventListener('resize', resize);
            resize();
            return true;
        },

        setData(launchers) {
            if (!scene) return false;
            // При возврате к тому же набору и порядку носителей showAll() сам сбросит вид.
            const ids = Object.keys(launchers), built = Object.keys(rockets);
            if (data && ids.length === built.length &&
                ids.every((id, i) => id === built[i] && launchers[id] === data[id])) return true;

            clearRockets();
            data = launchers;
            Object.entries(launchers).forEach(([id, l]) => {
                if (!l.vehicle) return;
                try {
                    rockets[id] = buildRocket(id, l);
                    world.add(rockets[id].root);
                    applyExplode(rockets[id], 0);
                } catch (e) { console.warn('3D: ракета не построена', id, e); }
            });
            return true;
        },

        has(id) { return !!rockets[id]; },

        showAll() {
            if (!scene) return;
            this.highlight(null);
            mode = 'all'; exploded = false; eAmount = 0; resetView(); layout();
        },

        show(id) {
            if (!scene || !rockets[id]) return false;
            this.highlight(null);
            mode = 'one'; currentId = id; exploded = false; eAmount = 0; resetView(); layout();
            return true;
        },

        explode(on) {
            if (!scene || mode !== 'one') return;
            exploded = !!on; resetView();
            if (exploded) yaw = 0.35;
            ruler.position.x = exploded ? -15 : -10;
            buildLabels();
        },

        highlight(key) {
            highlighted = key;
            const r = rockets[currentId];
            if (r) r.parts.forEach(p => { if (p.key !== 'payload') setGlow(p.group, p.key === key); });
            labels.forEach(l => { if (l.type === 'stage') l.el.classList.toggle('active', l.part.key === key); });
        },

        start() {
            if (raf || !renderer) return;
            last = performance.now();
            resize();
            raf = requestAnimationFrame(frame);
        },
        stop() { if (raf) cancelAnimationFrame(raf); raf = 0; },
        get mode() { return mode; },
        get exploded() { return exploded; }
    };
    window.RocketScene = api;
})();
