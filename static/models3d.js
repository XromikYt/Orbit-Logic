// ====================================================================
//  ORBIT LOGIC — models3d.js
//  3D-модели корпусов и модулей, точки крепления (слоты) и подгонка камеры.
//
//  Договорённость: каждая модель модуля нарисована «от основания вверх» — основание в (0,0,0),
//  наружу смотрит ось +Y. Слот корпуса задаёт точку и нормаль поверхности; модуль поворачивается
//  так, чтобы его +Y совпало с нормалью. Поэтому любой модуль можно поставить на любую грань.
//
//  Подключается в index.html перед app.js. Использует глобальные переменные app.js
//  (scene, camera, satelliteGroup, currentSatelliteType) только внутри функций.
// ====================================================================
(function () {
    'use strict';

    const UP = new THREE.Vector3(0, 1, 0);
    const D2R = Math.PI / 180;

    let HULL = null;            // {type, slots, hs, tilt}: текущий корпус
    const slotOf = {};          // uid -> {group, idx}: какой слот занял модуль
    let fitDist = 9;            // дистанция камеры, при которой спутник целиком в кадре
    let userZoom = 1;           // приближение колесом мыши
    let sceneReady = false, zoomBound = false;

    // ---------- мелкие помощники ----------
    const mat = (color, metal, rough, extra) =>
        new THREE.MeshStandardMaterial(Object.assign({color, metalness: metal, roughness: rough}, extra || {}));
    const glow = (color, opacity) =>
        new THREE.MeshBasicMaterial({color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide});

    function add(parent, geometry, material, x, y, z, rx, ry, rz) {
        const m = new THREE.Mesh(geometry, material);
        m.position.set(x || 0, y || 0, z || 0);
        m.rotation.set(rx || 0, ry || 0, rz || 0);
        parent.add(m);
        return m;
    }
    const cyl = (rt, rb, h, seg, open) => new THREE.CylinderGeometry(rt, rb, h, seg || 24, 1, !!open);
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const ball = (r, ws, hs) => new THREE.SphereGeometry(r, ws || 24, hs || 16);
    const ring = (r, t, rs, ts) => new THREE.TorusGeometry(r, t, rs || 8, ts || 32);

    const STEEL = () => mat(0xaab6c9, 0.9, 0.25);
    const DARK = () => mat(0x2b3448, 0.7, 0.4);

    // ---------- освещение и отражения ----------
    // Металл без окружения выглядит чёрным. Рисуем крошечный «космос»: мягкий свет сверху,
    // синее свечение Земли снизу — этого хватает, чтобы блестели шар и золотая плёнка.
    function makeEnv() {
        const S = 128;
        const face = fn => {
            const c = document.createElement('canvas');
            c.width = c.height = S;
            fn(c.getContext('2d'));
            return c;
        };
        const side = bright => face(x => {
            const g = x.createLinearGradient(0, 0, 0, S);
            g.addColorStop(0, '#95a5c1'); g.addColorStop(0.5, '#17243a'); g.addColorStop(.73, '#385076'); g.addColorStop(1, '#213147');
            x.fillStyle = g; x.fillRect(0, 0, S, S);
            if(bright){
                const band=x.createLinearGradient(0,8,0,70);
                band.addColorStop(0,'#ffffff00');
                band.addColorStop(.4,'#ffffffe6');
                band.addColorStop(.48,'#ffffff66');
                band.addColorStop(1,'#ffffff00');
                x.fillStyle=band;
                x.fillRect(0,8,S,62);
            }
        });
        const top = face(x => {
            x.fillStyle = '#9db6e6'; x.fillRect(0, 0, S, S);
            const g = x.createRadialGradient(S * 0.7, S * 0.3, 2, S * 0.7, S * 0.3, S * 0.4);
            g.addColorStop(0, '#ffffff'); g.addColorStop(1, 'rgba(255,255,255,0)');
            x.fillStyle = g; x.fillRect(0, 0, S, S);
        });
        const bottom = face(x => { x.fillStyle = '#213147'; x.fillRect(0, 0, S, S); });
        // порядок граней: +x, -x, +y, -y, +z, -z
        const tex = new THREE.CubeTexture([side(true), side(false), top, bottom, side(true), side(false)]);
        tex.needsUpdate = true;
        return tex;
    }

    function ensureScene() {
        if (sceneReady || !scene) return;
        try { scene.environment = makeEnv(); } catch (e) { console.warn('3D: окружение не создано', e); }
        // Освещение устанавливается в studioView.light().
        sceneReady = true;
    }

    // ---------- текстура солнечных элементов (одна картинка вместо десятков кубиков) ----------
    const texCache = {};
    function solarTex(cols, rows) {
        const key = cols + 'x' + rows;
        if (texCache[key]) return texCache[key];
        const cw = 48, ch = 48;
        const c = document.createElement('canvas');
        c.width = cols * cw; c.height = rows * ch;
        const x = c.getContext('2d');
        x.fillStyle = '#957e4d';                                   // золотая рамка между элементами
        x.fillRect(0, 0, c.width, c.height);
        for (let i = 0; i < cols; i++) {
            for (let j = 0; j < rows; j++) {
                const g = x.createLinearGradient(i * cw, j * ch, (i + 1) * cw, (j + 1) * ch);
                g.addColorStop(0, '#254897'); g.addColorStop(1, '#0f245a');
                x.fillStyle = g;
                x.fillRect(i * cw + 2, j * ch + 2, cw - 4, ch - 4);
                x.strokeStyle = 'rgba(121,160,230,0.38)';
                x.lineWidth = 1;
                for (let k = 1; k < 4; k++) {
                    const lx = i * cw + 2 + k * (cw - 4) / 4;
                    x.beginPath(); x.moveTo(lx, j * ch + 2); x.lineTo(lx, (j + 1) * ch - 2); x.stroke();
                }
            }
        }
        const t = new THREE.CanvasTexture(c);
        t.anisotropy = 4;
        texCache[key] = t;
        return t;
    }

    function solarPlate(w, l, cols, rows) {
        const edge = mat(0xdfe5ef, 0.7, 0.3);
        const face = mat(0xffffff, 0.55, 0.3, {map: solarTex(cols, rows), emissive: 0x0b2053, emissiveIntensity: 0.35});
        return new THREE.Mesh(box(w, l, 0.035), [edge, edge, edge, edge, face, face]);   // грани +z/-z — с элементами
    }
    function put(parent, obj, x, y, z) {
        obj.position.set(x || 0, y || 0, z || 0);
        parent.add(obj);
        return obj;
    }

    // ====================================================================
    //  МОДУЛИ
    // ====================================================================
    // Какая форма у какого модуля. Новые модули без записи получают форму по роли (ROLE_KIND).
    const KIND = {
        panel_small: 'accordion', panel_large: 'frame', panel_flex: 'fan',
        battery_li: 'batBlock', battery_nih2: 'batCells', battery_agzn: 'batPack',
        pdu_mini: 'pdu', pdu_std: 'pdu', pdu_sci: 'pdu',
        antenna_uhf: 'dish', antenna_comm: 'dish', antenna_dipole: 'dish', antenna_sband: 'dish',
        gps_mod: 'gps', gps: 'gps', gps_mini: 'gps',
        radio_lora: 'radio', sband: 'radio', uhf: 'radio', transmitter_sci: 'radio', telemetry_sci: 'radio', sband_mini: 'radio',
        camera_cmos: 'camera', camera_hd: 'camera',
        magnetometer: 'boom', magnetometer_cyl: 'boom', magnetometer_sci: 'boom',
        particle_detector: 'detector', particle_det: 'detector', dosimeter: 'detector',
        spectrometer: 'prism', radiometer_cyl: 'prism', radiometer: 'prism',
        temp_sensor: 'probe', ir_therm: 'probe',
        flywheel: 'flywheel', spin_stab: 'flywheel', gyroscope: 'gimbal', gyro_large: 'gimbal', mag_coil: 'coil',
        solar_sensor: 'sunsensor', startracker: 'starTracker',
        engine_chem: 'chem', engine_ion: 'ion', engine_resisto: 'resisto',
        radiator: 'radPanel', radiator_flex: 'louver'
    };
    const ROLE_KIND = {
        solar: 'frame', battery: 'batBlock', pdu: 'pdu', antenna: 'dish', radio: 'radio', nav: 'gps',
        camera: 'camera', sensor: 'detector', orient: 'gimbal', thermal: 'radPanel', engine: 'ion'
    };
    // Размер модуля относительно «обычного» (панели считаются отдельно — по площади)
    const SIZE = {
        antenna_uhf: 0.8, antenna_comm: 1.35, antenna_dipole: 0.7, antenna_sband: 0.95,
        camera_cmos: 0.8, camera_hd: 1.4, particle_detector: 1.2, dosimeter: 0.7, temp_sensor: 0.7, ir_therm: 0.8,
        spectrometer: 1.1, radiometer_cyl: 1.1, magnetometer: 0.9, magnetometer_cyl: 1.2, magnetometer_sci: 1.1,
        gyro_large: 1.3, gyroscope: 0.8, flywheel: 1.2, mag_coil: 0.9, engine_chem: 1.3,
        battery_li: 0.8, battery_nih2: 1.2, pdu_mini: 0.7, radiator: 1.1, radiator_flex: 0.9, solar_sensor: 0.8,
        radio_lora: 0.7, startracker: 0.9
    };
    function sizeFor(id) {
        if (id === 'engine_ion') return HULL && HULL.type === 'cubesat' ? 0.65 : 1;   // один id и у кубсата, и у цилиндра
        return SIZE[id] || 1;
    }

    // ---- солнечные панели ----
    const REF_AREA = {cubesat: 0.1, cylindrical: 2.0, spherical: 0.5};
    function areaK(mod) {
        const ref = REF_AREA[HULL ? HULL.type : 'cylindrical'] || 1;
        return Math.min(1.35, Math.max(0.7, Math.sqrt((mod.area || ref) / ref)));
    }

    // А: прямоугольная рама на штанге (классика)
    function panelFrame(mod) {
        const g = new THREE.Group(), k = areaK(mod), L = 1.9 * k, W = 1.0;
        add(g, cyl(0.03, 0.03, 0.32, 10), STEEL(), 0, 0.16, 0);
        add(g, cyl(0.055, 0.055, W * 0.5, 12), STEEL(), 0, 0.02, 0, 0, 0, Math.PI / 2);
        put(g, solarPlate(W, L, 3, 6), 0, 0.32 + L / 2, 0);
        return g;
    }
    // Б: гармошка из трёх секций (кубсат)
    function panelAccordion(mod) {
        const g = new THREE.Group(), W = 1.1, seg = 0.55, gap = 0.045;
        add(g, cyl(0.02, 0.02, 0.2, 8), STEEL(), 0, 0.1, 0);
        for (let i = 0; i < 3; i++) {
            const y0 = 0.2 + i * (seg + gap);
            put(g, solarPlate(W, seg, 3, 3), 0, y0 + seg / 2, 0);
            add(g, cyl(0.022, 0.022, W, 8), STEEL(), 0, y0 + seg + gap / 2, 0, 0, 0, Math.PI / 2);
        }
        return g;
    }
    // В: веер из пяти лепестков (шар)
    function panelFan(mod) {
        const g = new THREE.Group(), R = 1.0 * areaK(mod);
        add(g, cyl(0.02, 0.02, 0.18, 8), STEEL(), 0, 0.09, 0);
        const fan = new THREE.Group();
        fan.position.y = 0.18;
        const face = mat(0xffffff, 0.5, 0.3, {map: solarTex(2, 6), emissive: 0x0b2053, emissiveIntensity: 0.35, side: THREE.DoubleSide});
        for (let i = 0; i < 5; i++) {
            const start = (40 + i * 20) * D2R;
            add(fan, new THREE.CircleGeometry(R, 10, start, 18 * D2R), face);
        }
        add(fan, ball(0.05, 12, 8), STEEL());
        g.add(fan);
        return g;
    }

    // ---- батареи ----
    function batBlock() {
        const g = new THREE.Group();
        add(g, box(0.5, 0.2, 0.34), mat(0x1f7a4a, 0.5, 0.45), 0, 0.1, 0);
        add(g, box(0.07, 0.05, 0.07), mat(0xc9d6e8, 0.9, 0.2), -0.14, 0.225, 0);
        add(g, box(0.07, 0.05, 0.07), mat(0xc9d6e8, 0.9, 0.2), 0.14, 0.225, 0);
        [-0.15, 0, 0.15].forEach(x =>
            add(g, box(0.02, 0.006, 0.3), mat(0x6be3a0, 0.3, 0.4, {emissive: 0x1d6b45, emissiveIntensity: 0.5}), x, 0.203, 0));
        return g;
    }
    function batCells() {
        const g = new THREE.Group();
        add(g, box(0.5, 0.03, 0.34), DARK(), 0, 0.015, 0);
        [-0.16, 0, 0.16].forEach(x => [-0.085, 0.085].forEach(z => {
            add(g, cyl(0.075, 0.075, 0.28, 18), mat(0xc5cfdd, 0.85, 0.3), x, 0.17, z);
            add(g, cyl(0.05, 0.05, 0.02, 14), mat(0xf2c94c, 0.9, 0.25), x, 0.32, z);
        }));
        return g;
    }
    function batPack() {
        const g = new THREE.Group();
        add(g, box(0.52, 0.17, 0.36), mat(0x14213d, 0.6, 0.35), 0, 0.085, 0);
        [-0.17, -0.057, 0.057].forEach(x =>
            add(g, box(0.09, 0.01, 0.24), mat(0x00ff88, 0.2, 0.4, {emissive: 0x00ff88, emissiveIntensity: 0.6}), x, 0.175, 0));
        add(g, box(0.09, 0.01, 0.24), mat(0x1c3a2e, 0.2, 0.5), 0.17, 0.175, 0);
        add(g, box(0.04, 0.07, 0.1), mat(0x7fe9ff, 0.8, 0.3), 0.28, 0.09, 0);
        return g;
    }
    function pdu() {
        const g = new THREE.Group();
        add(g, box(0.42, 0.14, 0.3), mat(0xc9822a, 0.5, 0.45), 0, 0.07, 0);
        [-0.1, -0.033, 0.033, 0.1].forEach(z =>
            add(g, cyl(0.02, 0.02, 0.1, 8), mat(0xdfe5ef, 0.9, 0.2), 0.26, 0.07, z, 0, 0, Math.PI / 2));
        add(g, ball(0.022, 8, 6), mat(0x00ff66, 0.2, 0.4, {emissive: 0x00ff66, emissiveIntensity: 0.9}), -0.13, 0.15, 0.08);
        return g;
    }

    // ---- антенны и связь ----
    // Б: тарелка на мачте (одна форма для всех антенн; различаются размером)
    function dish() {
        const g = new THREE.Group(), R = 0.3;
        add(g, cyl(0.06, 0.08, 0.04, 14), STEEL(), 0, 0.02, 0);
        add(g, cyl(0.02, 0.02, 0.5, 8), STEEL(), 0, 0.29, 0);
        const d = new THREE.Group();
        d.position.y = 0.56;
        d.rotation.z = 0.4;
        const bowl = new THREE.SphereGeometry(R, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2);
        add(d, bowl, mat(0xdde4ee, 0.85, 0.25, {side: THREE.DoubleSide}), 0, 0, 0, Math.PI, 0, 0);
        add(d, cyl(0.01, 0.01, R * 0.9, 6), STEEL(), 0, R * 0.45, 0);
        add(d, ball(0.03, 10, 8), mat(0xff6a1e, 0.4, 0.4, {emissive: 0xff6a1e, emissiveIntensity: 0.7}), 0, R * 0.9, 0);
        g.add(d);
        return g;
    }
    function radio() {
        const g = new THREE.Group();
        add(g, box(0.34, 0.1, 0.24), mat(0x2b3448, 0.6, 0.4), 0, 0.05, 0);
        add(g, box(0.3, 0.012, 0.2), mat(0x0f7a4a, 0.3, 0.5), 0, 0.106, 0);
        add(g, box(0.07, 0.02, 0.07), DARK(), -0.05, 0.12, 0);
        add(g, ball(0.015, 8, 6), mat(0x00ff66, 0.2, 0.4, {emissive: 0x00ff66, emissiveIntensity: 1}), 0.1, 0.12, 0.07);
        add(g, cyl(0.008, 0.008, 0.28, 6), STEEL(), 0.12, 0.24, -0.06);
        return g;
    }
    function gps() {
        const g = new THREE.Group();
        add(g, cyl(0.17, 0.19, 0.05, 28), mat(0x5b667c, 0.7, 0.4), 0, 0.025, 0);
        add(g, cyl(0.13, 0.13, 0.03, 28), mat(0xe9e4d0, 0.1, 0.7), 0, 0.065, 0);
        add(g, ring(0.15, 0.01, 6, 28), mat(0xf2c94c, 0.9, 0.25), 0, 0.05, 0, Math.PI / 2, 0, 0);
        return g;
    }

    // ---- камера: Б — телескоп с блендой ----
    function camera3d() {
        const g = new THREE.Group();
        add(g, box(0.26, 0.3, 0.26), mat(0x2a2f3a, 0.7, 0.35), 0, 0.15, 0);
        add(g, cyl(0.095, 0.095, 0.22, 24), mat(0x3a4150, 0.8, 0.3), 0, 0.41, 0);
        add(g, cyl(0.19, 0.11, 0.24, 28, true), mat(0x14181f, 0.5, 0.5, {side: THREE.DoubleSide}), 0, 0.64, 0);
        add(g, cyl(0.09, 0.09, 0.015, 24), mat(0x1c7be0, 0.3, 0.1, {emissive: 0x0b3c7a, emissiveIntensity: 0.8}), 0, 0.55, 0);
        return g;
    }

    // ---- датчики: все три формы ----
    function boom() {          // штанга с магнитометром на конце
        const g = new THREE.Group();
        add(g, box(0.2, 0.08, 0.2), mat(0x3a4458, 0.7, 0.4), 0, 0.04, 0);
        add(g, cyl(0.012, 0.012, 0.85, 8), STEEL(), 0, 0.5, 0);
        add(g, box(0.1, 0.1, 0.1), mat(0x9b5cff, 0.5, 0.4, {emissive: 0x3a1d7a, emissiveIntensity: 0.5}), 0, 0.95, 0);
        return g;
    }
    function detector() {      // цилиндр с окном для частиц
        const g = new THREE.Group();
        add(g, cyl(0.16, 0.16, 0.32, 24), mat(0x4a5468, 0.8, 0.35), 0, 0.16, 0);
        add(g, ring(0.165, 0.012, 6, 28), STEEL(), 0, 0.08, 0, Math.PI / 2, 0, 0);
        add(g, ring(0.165, 0.012, 6, 28), STEEL(), 0, 0.24, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.135, 0.135, 0.02, 24), mat(0x7fe9ff, 0.2, 0.1, {emissive: 0x2a9ab0, emissiveIntensity: 0.9}), 0, 0.33, 0);
        return g;
    }
    function prism() {         // спектрометр: блок и стеклянная призма
        const g = new THREE.Group();
        add(g, box(0.34, 0.12, 0.26), mat(0x3a4458, 0.7, 0.4), 0, 0.06, 0);
        add(g, cyl(0.11, 0.11, 0.22, 3), mat(0xcfe8ff, 0.2, 0.05, {transparent: true, opacity: 0.55}), 0, 0.22, 0, Math.PI / 2, 0, 0);
        add(g, box(0.04, 0.04, 0.1), mat(0x0b0d17, 0.5, 0.5), -0.18, 0.12, 0);
        return g;
    }
    function probe() {         // термометр: стержень с красным наконечником
        const g = new THREE.Group();
        add(g, box(0.14, 0.05, 0.14), mat(0x3a4458, 0.7, 0.4), 0, 0.025, 0);
        add(g, cyl(0.012, 0.012, 0.38, 8), STEEL(), 0, 0.24, 0);
        add(g, ball(0.05, 12, 10), mat(0xff6a3a, 0.3, 0.4, {emissive: 0x7a1d0a, emissiveIntensity: 0.6}), 0, 0.45, 0);
        return g;
    }

    // ---- ориентация: все три формы ----
    function flywheel(mod) {
        const g = new THREE.Group(), gold = mod && mod.name && /вращ/i.test(mod.name);
        add(g, cyl(0.04, 0.05, 0.05, 12), STEEL(), 0, 0.025, 0);
        add(g, cyl(0.06, 0.06, 0.1, 14), STEEL(), 0, 0.1, 0);
        add(g, cyl(0.22, 0.22, 0.025, 28), mat(0x3a4458, 0.7, 0.4), 0, 0.1, 0);
        add(g, ring(0.24, 0.03, 8, 32), gold ? mat(0xf2c94c, 0.9, 0.25) : STEEL(), 0, 0.1, 0, Math.PI / 2, 0, 0);
        add(g, box(0.44, 0.02, 0.03), STEEL(), 0, 0.115, 0);
        add(g, box(0.03, 0.02, 0.44), STEEL(), 0, 0.115, 0);
        return g;
    }
    function gimbal() {
        const g = new THREE.Group();
        add(g, cyl(0.04, 0.05, 0.1, 12), STEEL(), 0, 0.05, 0);
        add(g, ring(0.2, 0.014, 8, 36), STEEL(), 0, 0.32, 0);
        add(g, ring(0.17, 0.014, 8, 36), STEEL(), 0, 0.32, 0, Math.PI / 2, 0, 0);
        add(g, ring(0.14, 0.014, 8, 36), STEEL(), 0, 0.32, 0, 0, Math.PI / 2, 0);
        add(g, ball(0.06, 14, 10), mat(0xf2c94c, 0.9, 0.25), 0, 0.32, 0);
        return g;
    }
    function coil() {
        const g = new THREE.Group();
        add(g, box(0.55, 0.03, 0.18), DARK(), 0, 0.015, 0);
        add(g, cyl(0.04, 0.04, 0.5, 12), mat(0x888d99, 0.8, 0.35), 0, 0.1, 0, 0, 0, Math.PI / 2);
        for (let i = 0; i < 9; i++) {
            add(g, ring(0.075, 0.018, 8, 20), mat(0xd98a3d, 0.8, 0.3), -0.2 + i * 0.05, 0.1, 0, 0, Math.PI / 2, 0);
        }
        return g;
    }
    function sunSensor() {
        const g = new THREE.Group();
        add(g, cyl(0.1, 0.11, 0.03, 20), mat(0x3a4458, 0.7, 0.4), 0, 0.015, 0);
        add(g, new THREE.SphereGeometry(0.08, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(0x222a3a, 0.5, 0.3), 0, 0.03, 0);
        add(g, cyl(0.04, 0.04, 0.01, 14), mat(0xffd24d, 0.3, 0.2, {emissive: 0xb88a00, emissiveIntensity: 0.7}), 0, 0.11, 0);
        return g;
    }
    function starTracker() {
        const g = new THREE.Group();
        add(g, box(0.15, 0.14, 0.15), mat(0x1c2540, 0.7, 0.35), 0, 0.07, 0);
        add(g, cyl(0.065, 0.065, 0.2, 20), mat(0x2a3556, 0.8, 0.3), 0, 0.24, 0);
        add(g, cyl(0.1, 0.07, 0.18, 22, true), mat(0x0a0d18, 0.5, 0.5, {side: THREE.DoubleSide}), 0, 0.43, 0);
        add(g, cyl(0.06, 0.06, 0.01, 18), mat(0x0a1a3a, 0.2, 0.1, {emissive: 0x04122a, emissiveIntensity: 1}), 0, 0.31, 0);
        return g;
    }

    // ---- двигатели: все три формы ----
    function engineChem() {
        const g = new THREE.Group();
        add(g, ball(0.2, 20, 14), mat(0x8f9db3, 0.9, 0.25), 0, 0.2, 0);
        add(g, cyl(0.1, 0.12, 0.25, 18), mat(0x666d7a, 0.8, 0.35), 0, 0.52, 0);
        add(g, cyl(0.34, 0.11, 0.5, 28, true), mat(0x444a56, 0.9, 0.25, {side: THREE.DoubleSide}), 0, 0.9, 0);
        add(g, cyl(0.02, 0.26, 0.55, 18, true), glow(0xff8a3d, 0.5), 0, 1.4, 0);
        add(g, cyl(0.01, 0.13, 0.4, 14, true), glow(0xffd24d, 0.75), 0, 1.33, 0);
        return g;
    }
    function engineIon() {
        const g = new THREE.Group();
        add(g, cyl(0.17, 0.17, 0.4, 24), mat(0x4488cc, 0.8, 0.3), 0, 0.2, 0);
        add(g, ring(0.175, 0.015, 6, 28), STEEL(), 0, 0.12, 0, Math.PI / 2, 0, 0);
        add(g, ring(0.175, 0.015, 6, 28), STEEL(), 0, 0.28, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.17, 0.17, 0.025, 24), mat(0x151a28, 0.9, 0.3), 0, 0.413, 0);
        add(g, ring(0.17, 0.015, 6, 28), mat(0x9cc0ff, 0.9, 0.25), 0, 0.42, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.22, 0.12, 0.8, 20, true), glow(0x4fc3ff, 0.25), 0, 0.83, 0);
        return g;
    }
    function engineResisto() {
        const g = new THREE.Group();
        add(g, box(0.3, 0.18, 0.3), mat(0x884422, 0.6, 0.45), 0, 0.09, 0);
        add(g, ring(0.09, 0.02, 8, 20), mat(0xff8a3d, 0.5, 0.4, {emissive: 0xff5a1e, emissiveIntensity: 0.9}), 0, 0.2, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.17, 0.09, 0.28, 20, true), mat(0x444a56, 0.9, 0.25, {side: THREE.DoubleSide}), 0, 0.34, 0);
        add(g, cyl(0.2, 0.03, 0.4, 14, true), glow(0xff8a3d, 0.35), 0, 0.68, 0);
        return g;
    }

    // ---- тепло: радиатор и жалюзи (золотая плёнка надевается на корпус, см. thermalWrap) ----
    function radPanel() {
        const g = new THREE.Group();
        add(g, box(0.9, 0.03, 0.5), mat(0xcdd3dc, 0.7, 0.35), 0, 0.08, 0);
        [[-0.4, -0.2], [0.4, -0.2], [-0.4, 0.2], [0.4, 0.2]].forEach(p =>
            add(g, cyl(0.015, 0.015, 0.07, 8), STEEL(), p[0], 0.035, p[1]));
        for (let i = 0; i < 5; i++) {
            add(g, cyl(0.012, 0.012, 0.86, 8), mat(0xff7a5a, 0.5, 0.4, {emissive: 0x3a1208, emissiveIntensity: 0.6}),
                0, 0.105, -0.2 + i * 0.1, 0, 0, Math.PI / 2);
        }
        add(g, cyl(0.025, 0.025, 0.5, 8), mat(0x5b667c, 0.8, 0.3), -0.44, 0.105, 0, Math.PI / 2, 0, 0);
        add(g, cyl(0.025, 0.025, 0.5, 8), mat(0x5b667c, 0.8, 0.3), 0.44, 0.105, 0, Math.PI / 2, 0, 0);
        return g;
    }
    function louver() {
        const g = new THREE.Group();
        add(g, box(0.8, 0.04, 0.46), mat(0x1a2030, 0.7, 0.4), 0, 0.02, 0);
        for (let i = 0; i < 6; i++) {
            add(g, box(0.7, 0.01, 0.06), mat(0xcdd3dc, 0.8, 0.3), 0, 0.07, -0.2 + i * 0.08, 0.6, 0, 0);
        }
        return g;
    }
    function generic() {
        const g = new THREE.Group();
        add(g, box(0.38, 0.38, 0.38), mat(0x666666, 0.6, 0.4), 0, 0.19, 0);
        return g;
    }

    const BUILDERS = {
        frame: panelFrame, accordion: panelAccordion, fan: panelFan,
        batBlock, batCells, batPack, pdu, dish, radio, gps, camera: camera3d,
        boom, detector, prism, probe, flywheel, gimbal, coil, sunsensor: sunSensor, starTracker,
        chem: engineChem, ion: engineIon, resisto: engineResisto, radPanel, louver
    };

    function buildModuleModel(id, mod) {
        const kind = KIND[id] || ROLE_KIND[mod.role];
        const build = BUILDERS[kind] || generic;
        const g = build(mod);
        if (mod.role !== 'solar') g.scale.setScalar((HULL ? HULL.hs : 1) * sizeFor(id));   // панели имеют свои размеры
        return g;
    }

    // Золотая плёнка (термоизоляция) — не отдельный блок, а накладка на корпус
    function thermalWrap() {
        const g = new THREE.Group();
        const gold = mat(0xd4a82a, 0.9, 0.3, {emissive: 0x2e2200, emissiveIntensity: 0.35});
        const type = HULL ? HULL.type : 'cylindrical';
        if (type === 'cubesat') {
            add(g, box(0.84, 0.95, 0.84), gold, 0, -0.5, 0);
            for (let i = 0; i < 4; i++) add(g, box(0.86, 0.025, 0.86), gold, 0, -0.1 - i * 0.25, 0);
        } else if (type === 'spherical') {
            add(g, new THREE.SphereGeometry(0.765, 40, 14, 0, Math.PI * 2, 1.0, 1.14), mat(0xd4a82a, 0.9, 0.3, {emissive: 0x2e2200, emissiveIntensity: 0.35, side: THREE.DoubleSide}));
        } else {
            [-1.3, 1.3].forEach(x => {
                add(g, cyl(0.525, 0.525, 1.0, 36), gold, x, 0, 0, 0, 0, Math.PI / 2);
                for (let i = 0; i < 4; i++) add(g, ring(0.53, 0.016, 6, 36), gold, x - 0.36 + i * 0.24, 0, 0, 0, Math.PI / 2, 0);
            });
        }
        return g;
    }

    // ====================================================================
    //  КОРПУСА
    // ====================================================================
    const slot = (p, n) => ({p: new THREE.Vector3(p[0], p[1], p[2]), n: new THREE.Vector3(n[0], n[1], n[2]).normalize()});

    // ---- CubeSat 3U: высокий корпус, грани ±X в солнечных элементах ----
    // Панель из анодированного алюминия. Детали крепежа нанесены на текстуру.
    function sidePlate(){
        if(texCache.plate) return texCache.plate;
        const c=document.createElement('canvas');
        c.width=256; c.height=768;
        const x=c.getContext('2d');
        x.fillStyle='#414b5a'; x.fillRect(0,0,256,768);
        for(let i=0;i<3;i++){
            x.save();
            x.translate(0,i*256);
            const g=x.createLinearGradient(0,0,240,180);
            g.addColorStop(0,'#939fab');g.addColorStop(.45,'#ced4da');g.addColorStop(1,'#a1aebf');
            x.fillStyle=g;x.fillRect(6,3,244,250);
            x.strokeStyle='#768397';x.lineWidth=2;
            x.strokeRect(22,12,212,232);
            x.fillStyle='#5e697c';
            for(const px of [33,223]) for(const py of [23,128,233]){
                x.beginPath();x.arc(px,py,4.7,0,2*Math.PI);x.fill();
                x.strokeStyle='#d5dce2';x.stroke();
                x.fillRect(px-2,py-1,4,2);
            }
            if(i===1){
                x.fillStyle='#273443';x.fillRect(55,70,146,69);
                x.fillStyle='#e6ebf0';x.font='bold 17px Arial';x.fillText('ORBIT LOGIC',70,98);
                x.fillStyle='#ff4757';x.fillRect(70,108,20,5);
                x.fillStyle='#d5dce7';x.font='12px monospace';x.fillText('CUBESAT 3U',99,117);
                x.fillStyle='#3a4659';
                for(let j=0;j<7;j++) x.fillRect(72+j*17,173,8,27);
            }else{
                x.strokeStyle='#8995a7';
                x.strokeRect(52,42,152,172);
                x.fillStyle='#536076';
                for(let j=0;j<4;j++) x.fillRect(80,78+j*17,96,6);
                x.fillStyle='#8491a2';x.fillRect(78,180,100,2);
            }
            x.restore();
        }
        const t=new THREE.CanvasTexture(c);
        t.anisotropy=4;
        texCache.plate=t;
        return t;
    }

    function hullCubesat() {
        const g = new THREE.Group(), W = 0.8, H = 2.4;
        const cells = mat(0xffffff, 0.55, 0.3, {map: solarTex(2, 6), emissive: 0x0b2053, emissiveIntensity: 0.3});
        const plate = mat(0xe4e9f1,0.37,0.49,{map:sidePlate()});
        const grey = mat(0xdfe6f2, 0.5, 0.45);
        const rail = mat(0x8f9db3, 0.9, 0.25);
        add(g, box(W, H, W), [cells, cells, grey, grey, plate, plate]);               // грани: +x, -x, +y, -y, +z, -z
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(s =>
            add(g, box(0.05, H + 0.02, 0.05), rail, s[0] * W / 2, 0, s[1] * W / 2));
        add(g, box(W + 0.04, 0.04, W + 0.04), rail, 0, H / 2 + 0.02, 0);
        add(g, box(W + 0.04, 0.04, W + 0.04), rail, 0, -H / 2 - 0.02, 0);
        [-0.4, 0.4].forEach(y => add(g, box(W + 0.012, 0.012, W + 0.012), mat(0x3a4458, 0.6, 0.5), 0, y, 0));   // стыки модулей U

        const top = H / 2 + 0.04;
        const back = [], front = [];
        [0.85, 0.3, -0.25, -0.8].forEach(y => [-0.2, 0.2].forEach(x => back.push(slot([x, y, -W / 2], [0, 0, -1]))));
        [-0.3, -0.85].forEach(y => [-0.2, 0.2].forEach(x => front.push(slot([x, y, W / 2], [0, 0, 1]))));
        return {
            group: g, hs: 0.55, tilt: 0.28,
            slots: {
                top: [slot([0, top, 0], [0, 1, 0]), slot([0.2, top, 0.2], [0, 1, 0]), slot([-0.2, top, -0.2], [0, 1, 0])],
                front: [slot([0, 0.5, W / 2], [0, 0, 1])],
                side: [slot([W / 2, 0.95, 0], [1, 0, 0]), slot([-W / 2, 0.95, 0], [-1, 0, 0])],
                solar: [slot([W / 2, 0.15, 0], [1, 0, 0]), slot([-W / 2, 0.15, 0], [-1, 0, 0])],
                bottom: [slot([0, -H / 2 - 0.04, 0], [0, -1, 0])],
                body: back.concat(front)
            }
        };
    }

    // ---- «Классика»: вытянутый цилиндр вдоль X — две ребристые бочки, хаб с поворотным кругом ----
    function hullCylinder() {
        const g = new THREE.Group();
        const silver = mat(0xc4cddb, 0.85, 0.32), hubMat = mat(0xaeb9c9, 0.85, 0.3), dark = mat(0x5d6779, 0.85, 0.35);
        const X = Math.PI / 2;
        [-1.25, 1.25].forEach(cx => add(g, cyl(0.5, 0.5, 1.7, 40), silver, cx, 0, 0, 0, 0, X));
        [-1.95, -1.55, -1.15, -0.75, 0.75, 1.15, 1.55, 1.95].forEach(x => add(g, ring(0.512, 0.024, 8, 40), dark, x, 0, 0, 0, X, 0));
        [-1.7, 1.7].forEach(x => add(g, cyl(0.52, 0.52, 0.1, 36), dark, x, 0, 0, 0, 0, X));
        add(g, cyl(0.62, 0.62, 0.8, 40), hubMat, 0, 0, 0, 0, 0, X);
        [-0.36, 0.36].forEach(x => add(g, ring(0.625, 0.03, 8, 40), dark, x, 0, 0, 0, X, 0));
        add(g, cyl(0.3, 0.34, 0.08, 32), dark, 0, 0.66, 0);                              // поворотный круг
        add(g, cyl(0.2, 0.2, 0.02, 24), mat(0x2b3448, 0.8, 0.4), 0, 0.71, 0);
        add(g, cyl(0.52, 0.52, 0.12, 40), dark, -2.16, 0, 0, 0, 0, X);                   // корма
        add(g, ring(0.47, 0.04, 10, 40), mat(0x9fb0c8, 0.9, 0.25), 2.12, 0, 0, 0, X, 0); // носовой иллюминатор
        add(g, cyl(0.46, 0.46, 0.03, 40), mat(0x0f1d33, 0.9, 0.1, {emissive: 0x061a3a, emissiveIntensity: 0.6}), 2.12, 0, 0, 0, 0, X);
        [[-1.95, 60], [-1.95, -60], [1.95, 60], [1.95, -60]].forEach(a => {              // декоративные штыри
            const f = a[1] * D2R, n = new THREE.Vector3(0, Math.cos(f), Math.sin(f));
            const rod = add(g, cyl(0.007, 0.007, 0.45, 6), STEEL());
            rod.quaternion.setFromUnitVectors(UP, n);
            rod.position.set(a[0], 0.5 * n.y + 0.225 * n.y, 0.5 * n.z + 0.225 * n.z);
        });

        const radial = (x, phi) => {
            const f = phi * D2R, r = Math.abs(x) < 0.4 ? 0.62 : 0.5;
            return slot([x, r * Math.cos(f), r * Math.sin(f)], [0, Math.cos(f), Math.sin(f)]);
        };
        const body = [];
        [-1.55, -1.15, 1.15, 1.55].forEach(x => [180, 140, -140].forEach(phi => body.push(radial(x, phi))));
        return {
            group: g, hs: 0.85, tilt: 0.1,
            slots: {
                top: [slot([0, 0.72, 0], [0, 1, 0]), radial(-0.9, 0), radial(0.9, 0), radial(-1.6, 0), radial(1.6, 0)],
                front: [slot([2.14, 0, 0], [1, 0, 0]), radial(1.85, 50)],
                side: [radial(-0.9, 90), radial(0.9, -90), radial(0, 180)],
                solar: [slot([-0.5, 0, 0.5], [0, 0, 1]), slot([-0.5, 0, -0.5], [0, 0, -1]),
                    slot([0.5, 0, 0.5], [0, 0, 1]), slot([0.5, 0, -0.5], [0, 0, -1])],
                rad: [radial(-1.25, 60), radial(1.25, -60)],
                bottom: [slot([-2.22, 0, 0], [-1, 0, 0]), radial(-1.9, 180)],
                body: body
            }
        };
    }

    // ---- «Ретро»: полированный шар с четырьмя штырями-антеннами, как у Спутника-1 ----
    function hullSphere() {
        const g = new THREE.Group(), R = 0.75;
        add(g, ball(R, 48, 32), mat(0xc9d0da, 0.85, 0.22));
        add(g, ring(R * 1.001, 0.008, 6, 64), mat(0x8a94a6, 0.9, 0.3), 0, 0, 0, Math.PI / 2, 0, 0);     // шов по экватору
        add(g, ring(0.24, 0.02, 8, 32), mat(0x8a94a6, 0.9, 0.3), -R * 0.96, 0, 0, 0, Math.PI / 2, 0);    // люк сзади
        const rodMat = mat(0xe6edf7, 0.95, 0.15);
        [[45, 2.0], [135, 2.0], [225, 1.7], [315, 1.7]].forEach(r => {
            const th = r[0] * D2R, a = 12 * D2R, b = 32 * D2R, len = r[1];
            const base = new THREE.Vector3(-Math.cos(a), Math.sin(a) * Math.cos(th), Math.sin(a) * Math.sin(th)).multiplyScalar(R);
            const dir = new THREE.Vector3(-Math.cos(b), Math.sin(b) * Math.cos(th), Math.sin(b) * Math.sin(th)).normalize();
            const rod = add(g, cyl(0.012, 0.012, len, 8), rodMat);
            rod.quaternion.setFromUnitVectors(UP, dir);
            rod.position.copy(base).addScaledVector(dir, len / 2);
            add(g, ball(0.03, 10, 8), STEEL(), base.x, base.y, base.z);
        });

        const sph = (lon, lat) => {
            const lo = lon * D2R, la = lat * D2R;
            const n = [Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo)];
            return slot([n[0] * R, n[1] * R, n[2] * R], n);
        };
        const body = [[-60, 0], [-30, 0], [30, 0], [60, 0], [-35, 32], [35, 32], [-35, -32], [35, -32], [0, 50], [0, -50]]
            .map(a => sph(a[0], a[1]));
        return {
            group: g, hs: 0.7, tilt: 0.1,
            fit: 0.72,      // шар — главное в кадре: концы тонких штырей при вращении могут слегка выходить за рамку
            slots: {
                top: [sph(0, 90), sph(90, 65), sph(-90, 65), sph(180, 65)],
                front: [sph(0, 0)],
                side: [sph(120, 40), sph(-120, 40), sph(120, -40), sph(-120, -40)],
                solar: [sph(90, 0), sph(-90, 0)],
                bottom: [sph(0, -90)],
                body: body
            }
        };
    }

    // ====================================================================
    //  СЛОТЫ, УСТАНОВКА, КАМЕРА
    // ====================================================================
    function slotGroup(mod) {
        if (mod.role === 'solar') return 'solar';
        if (mod.role === 'thermal') return 'rad';
        return mod.zone || 'body';
    }

    function occupied(group) {
        const set = new Set();
        Object.keys(slotOf).forEach(uid => { if (slotOf[uid].group === group) set.add(slotOf[uid].idx); });
        return set;
    }

    // snap=true — модуль бросили на спутник: берём ближайший свободный слот своей зоны;
    // иначе (кнопка «Установить») — первый свободный
    function pickSlot(group, list, hint, snap) {
        const used = occupied(group);
        let best = -1, bestD = Infinity;
        for (let i = 0; i < list.length; i++) {
            if (used.has(i)) continue;
            if (!snap || !hint) { best = i; break; }
            const d = list[i].p.distanceToSquared(hint);
            if (d < bestD) { bestD = d; best = i; }
        }
        if (best >= 0) return best;
        let i = list.length;                                    // мест нет — ставим «вторым этажом» над первыми
        while (used.has(i)) i++;
        return i;
    }

    function mountGroup(mod){
        const group=slotGroup(mod);
        if(HULL.slots[group]?.length) return group;
        return group==='rad' && HULL.slots.side ? 'side':'body';
    }

    window.freeMounts = (id,mod) => {
        if(!HULL || id==='thermal')return [];
        const group=mountGroup(mod), used=occupied(group);
        const slots=HULL.slots[group];
        const free=slots.filter((_,index)=>!used.has(index));
        if(free.length)return free.map(s=>s.p.clone().addScaledVector(s.n,.024));
        const next=pickSlot(group,slots,null,false),s=slots[next%slots.length];
        return [s.p.clone().addScaledVector(s.n,Math.floor(next/slots.length)*.3+.024)];
    };

    window.placeModule = function (uid, moduleId, mod, hint, snap, preferred) {
        if (!HULL) return null;
        if (moduleId === 'thermal') return {mesh: thermalWrap()};
        const group = mountGroup(mod);
        const list = HULL.slots[group];
        const idx = Number.isSafeInteger(preferred) && preferred>=0 && !occupied(group).has(preferred)
            ? preferred : pickSlot(group, list, hint, snap);
        const s = list[idx % list.length], lap = Math.floor(idx / list.length);
        const mesh = buildModuleModel(moduleId, mod);
        mesh.quaternion.setFromUnitVectors(UP, s.n);
        mesh.position.copy(s.p).addScaledVector(s.n, lap * 0.3);
        mesh.userData.slotIndex=idx;
        mesh.userData.normal=s.n.clone();
        slotOf[uid] = {group, idx};
        return {mesh};
    };
    window.releaseModuleSlot = function (uid) { delete slotOf[uid]; };
    window.resetModuleSlots = function () { Object.keys(slotOf).forEach(k => delete slotOf[k]); };

    window.rebuildSatelliteBase = function (type) {
        if (!satelliteGroup) return;
        clearSatellite();
        ensureScene();
        const h = type === 'cubesat' ? hullCubesat() : (type === 'spherical' ? hullSphere() : hullCylinder());
        h.group.name = 'satellite-body';
        studioView.shade(h.group);
        satelliteGroup.add(h.group);
        HULL = {type, slots: h.slots, hs: h.hs, tilt: h.tilt, fit: h.fit || 1};
        satelliteGroup.rotation.set(0, 0.6, h.tilt);
        userZoom = 1;
        window.requestFit();
        bindZoom();
    };

    // Подгонка камеры: спутник вращается вокруг вертикали, поэтому по горизонтали нужен радиус
    // в плоскости XZ, по вертикали — максимальная высота. Считаем по габаритам модели без поворота.
    window.requestFit = function () {
        if (!satelliteGroup || !camera) return;
        const saved = satelliteGroup.rotation.clone();
        satelliteGroup.rotation.set(0, 0, 0);
        satelliteGroup.updateMatrixWorld(true);
        // Габариты считаем по каждой детали отдельно: общий ящик вокруг всего спутника сильно завышает радиус
        let ax = 0, ay = 0, rxz = 0;
        const box = new THREE.Box3();
        satelliteGroup.traverse(o => {
            if (!o.isMesh) return;
            box.setFromObject(o);
            if (box.isEmpty()) return;
            const mx = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
            const mz = Math.max(Math.abs(box.min.z), Math.abs(box.max.z));
            ax = Math.max(ax, mx);
            ay = Math.max(ay, Math.abs(box.min.y), Math.abs(box.max.y));
            rxz = Math.max(rxz, Math.hypot(mx, mz));
        });
        satelliteGroup.rotation.copy(saved);
        satelliteGroup.updateMatrixWorld(true);
        if (rxz === 0) return;
        const tilt = HULL ? HULL.tilt : 0;
        const ayT = ay * Math.cos(tilt) + ax * Math.sin(tilt);
        const tanV = Math.tan(camera.fov * D2R / 2), tanH = tanV * camera.aspect;
        const need = Math.max(ayT / tanV, rxz / tanH) + rxz;
        // Для CubeSat ограничиваем отдаление после раскрытия боковых панелей.
        const framing = HULL?.type==='cubesat' && installedModules.includes('panel_small')
            ? (camera.aspect>=1.25 ? .75 : .83) : HULL?.fit || 1;
        fitDist = Math.min(26, Math.max(4.5, need * 1.15 * framing));
    };

    // Вызывается каждый кадр из animate(): плавно подводит камеру
    window.fitCameraStep = function () {
        if (!camera) return;
        const target = fitDist * userZoom;
        camera.position.z += (target - camera.position.z) * 0.08;
        camera.position.y += (target * 0.42 - camera.position.y) * 0.08;    // взгляд сверху под ~23°: панели видны плашмя, а не ребром
        camera.lookAt(0, 0, 0);
    };


    window.zoomAssembly = factor => {
        userZoom = factor ? Math.min(1.8,Math.max(0.45,userZoom*factor)) : 1;
    };
    window.centerAssembly = () => {
        satelliteGroup.rotation.set(0,0.6,HULL.tilt);
        userZoom=1;
        requestFit();
    };
    function bindZoom() {
        if (zoomBound) return;
        const c = document.getElementById('satellite3d');
        if (!c) return;
        c.addEventListener('wheel', e => {
            e.preventDefault();
            userZoom = Math.min(1.8, Math.max(0.45, userZoom * (e.deltaY > 0 ? 1.08 : 0.92)));
        }, {passive: false});
        zoomBound = true;
    }
})();
