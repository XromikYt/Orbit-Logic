// ====================================================================
//  ORBIT LOGIC — globe3d.js
//  Большая Земля: снимок NASA Blue Marble, космодромы, кольцо орбиты и подлёт камеры.
//
//  Единица сцены — радиус Земли. Долгота/широта переводятся в точку так, чтобы снимок
//  (равнопромежуточная проекция, долгота −180…+180 слева направо) совпал с точками:
//      x = cos φ · cos λ,   y = sin φ,   z = −cos φ · sin λ
//  Кольцо орбиты не вращается вместе с Землёй (плоскость орбиты в пространстве почти неподвижна),
//  поэтому на общем виде видно, как Земля поворачивается под орбитой.
//  Высота низкой орбиты нарисована в масштабе, средняя и геостационарная — сжато (об этом подпись).
//
//  Полотно занимает весь экран. Когда поверх выезжает панель, setInset() сообщает, сколько
//  пикселей она закрыла, и Земля плавно переезжает в середину свободной части.
//
//  Интерфейс (window.GlobeScene):
//    preload(textureUrl), mount(element, textureUrl), setData(cosmodromes), showAll(), focus(id),
//    setOrbit({inclination, radius, site}), setInset({right, bottom, top}, immediate), start(), stop(),
//    onPick(id), onTap({lat, lon, x, y} | null — мимо Земли), onHover({lat, lon, x, y} | null)
// ====================================================================
(function () {
    'use strict';

    const D2R = Math.PI / 180, TAU = Math.PI * 2;
    const llToVec = (lat, lon, r) => new THREE.Vector3(
        r * Math.cos(lat * D2R) * Math.cos(lon * D2R),
        r * Math.sin(lat * D2R),
        -r * Math.cos(lat * D2R) * Math.sin(lon * D2R));
    const vecToLL = v => ({lat: Math.asin(v.y / v.length()) / D2R, lon: Math.atan2(-v.z, v.x) / D2R});
    const spinFor = lon => -Math.PI / 2 - lon * D2R;       // поворот Земли, при котором долгота lon смотрит на камеру
    const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
    const ALL_DIST = 4.4, SITE_DIST = 2.55;              // расстояние камеры: вся Земля и подлёт к космодрому
    const inset = {right: 0, bottom: 0, top: 0};         // сколько пикселей закрыто поверх Земли
    const shown = {right: 0, bottom: 0, top: 0};         // то же, но догоняет плавно

    let host = null, labelBox = null, renderer = null, scene = null, camera = null;
    let view = null, spinGroup = null, orbitGroup = null, earthMesh = null;
    let orbitPath = null, orbitGap = null;
    let sites = {};
    const markers = Object.create(null), labels = Object.create(null);
    let raf = 0, last = 0, time = 0;
    let spin = spinFor(75), viewYaw = 0, pitch = 40 * D2R, dist = ALL_DIST, zoom = 1;
    let goal = null;                       // куда плывёт камера: {spin, yaw, pitch, dist}
    let focused = null, satAngle = 0;
    let down = null, dragging = false, lastDrag = -1e9, hovering = false;
    const ray = new THREE.Raycaster(), pointer = new THREE.Vector2(), tmp = new THREE.Vector3();

    // снимок весит около мегабайта: его можно начать качать заранее, а экран заберёт тот же самый
    let texture = null;                     // {url, ready: Promise}
    function loadTexture(url) {
        if (!texture || texture.url !== url) {
            const job = {url};
            job.ready = new Promise((resolve, reject) => new THREE.TextureLoader().load(url, resolve, undefined, reject));
            job.ready.catch(() => { if (texture === job) texture = null; });        // не скачался — при открытии экрана попробуем ещё раз
            texture = job;
        }
        return texture.ready;
    }

    // Для приближения есть исходный снимок NASA. На общем плане достаточно основной карты.
    const BASE_MAP = 'img/earth/earth_4096.jpg';
    const DETAIL_MAP = 'img/earth/earth_5400.jpg';  // NASA Blue Marble, август 2004, та же проекция
    let detailRequested = false;

    function useDetail() {
        const caps = renderer.capabilities, network = navigator.connection;
        if (detailRequested || !window.createImageBitmap || !caps.isWebGL2 || caps.maxTextureSize < 5400 ||
            network?.saveData || ['slow-2g', '2g', '3g'].includes(network?.effectiveType) ||
            texture?.url !== BASE_MAP || !earthMesh.material.map) return;

        detailRequested = true;
        // Декодируем JPEG заранее, чтобы не делать это в кадре анимации.
        const loader = new THREE.ImageBitmapLoader();
        loader.setOptions({imageOrientation: 'flipY', premultiplyAlpha: 'none'});
        loader.load(DETAIL_MAP, bitmap => {
            const tex = new THREE.Texture(bitmap);
            tex.flipY = false;
            tex.needsUpdate = true;
            const material = earthMesh.material;
            tex.anisotropy = caps.getMaxAnisotropy();
            material.map.dispose();
            material.map = tex;
            texture.ready = Promise.resolve(tex);   // больше не удерживаем исходную карту
        }, undefined, () => {
            // Основная карта остаётся на экране. Новая попытка возможна при следующем подлёте.
            detailRequested = false;
        });
    }

    // Локально восстанавливаем мелкие детали, сглаженные при выборе уровня текстуры.
    // Мип-карты и анизотропная фильтрация остаются включёнными.
    function surfaceDetail(shader) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
            #ifdef USE_MAP
                vec4 surface = texture2D(map, vUv, -0.32);
                vec3 soft = texture2D(map, vUv, 1.15).rgb;
                surface.rgb += 0.32 * clamp(surface.rgb - soft, -0.14, 0.14);
                diffuseColor *= mapTexelToLinear(clamp(surface, 0.0, 1.0));
            #endif
        `);
    }

    function atmosphere() {
        return new THREE.Mesh(new THREE.SphereGeometry(1.14, 64, 48), new THREE.ShaderMaterial({
            vertexShader: 'varying vec3 vN; void main() { vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
            fragmentShader: 'varying vec3 vN; void main() { float k = pow(max(0.0, 0.64 - dot(vN, vec3(0.0, 0.0, 1.0))), 3.2); gl_FragColor = vec4(0.36, 0.62, 1.0, 1.0) * k; }',
            side: THREE.BackSide, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false
        }));
    }

    function stars() {
        const pts = [];
        let seed = 17;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;    // одно и то же небо при каждом открытии
        for (let i = 0; i < 1100; i++) {
            const u = rnd() * 2 - 1, a = rnd() * TAU, s = Math.sqrt(1 - u * u);
            pts.push(new THREE.Vector3(s * Math.cos(a), u, s * Math.sin(a)).multiplyScalar(40));
        }
        return new THREE.Points(new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.PointsMaterial({color: 0xcfe0ff, size: 0.09, sizeAttenuation: true, transparent: true, opacity: 0.85}));
    }

    function makeMarker() {
        const g = new THREE.Group();
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.011, 20, 16), new THREE.MeshBasicMaterial({color: 0xff3d4f}));
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 12, 10), new THREE.MeshBasicMaterial({color: 0xffffff}));
        core.position.z = 0.009;
        const halo = new THREE.Mesh(new THREE.RingGeometry(0.019, 0.025, 40),
            new THREE.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false}));
        g.add(dot, core, halo);
        g.userData.halo = halo;
        return g;
    }

    // ---------- орбита ----------
    function createOrbit(radius) {
        const node = new THREE.Group(), tilt = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.0035, 8, 220),
            new THREE.MeshBasicMaterial({color: 0x7fe9ff, transparent: true, opacity: 0.95}));
        ring.rotation.x = Math.PI / 2;
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.016, 14, 12), new THREE.MeshBasicMaterial({color: 0xffffff}));
        tilt.add(ring, dot);
        node.add(tilt);
        orbitGroup.add(node);
        return {radius, node, tilt, ring, dot};
    }

    function clearGap() {
        if (!orbitGap) return;
        orbitGroup.remove(orbitGap.holder);
        // Все точки используют одну геометрию и один материал.
        orbitGap.shape.dispose();
        orbitGap.paint.dispose();
        orbitGap = null;
    }

    // inclination — наклонение, градусы; radius — радиус кольца в радиусах Земли; site — {lat, lon}, над которым провести плоскость
    function setOrbit(o) {
        if (!orbitGroup) return;
        if (orbitPath && (!o || orbitPath.radius !== o.radius)) {
            orbitGroup.remove(orbitPath.node);
            for (const mesh of [orbitPath.ring, orbitPath.dot]) {
                mesh.geometry.dispose();
                mesh.material.dispose();
            }
            orbitPath = null;
            clearGap();
        }
        if (!o) return;
        const inc = o.inclination, r = o.radius;
        if (!orbitPath) orbitPath = createOrbit(r);
        if (!focused && goal) goal.dist = ALL_DIST + (r - 1.063) * 1.6;             // для высоких орбит чуть дальше, чтобы кольцо поместилось
        const baseSpin = o.site ? spinFor(o.site.lon) : spin;
        let node = -30;                                                            // долгота восходящего узла в земных координатах
        if (o.site && inc > 0.01) {
            const k = Math.tan(o.site.lat * D2R) / Math.tan(inc * D2R);
            node = Math.abs(k) <= 1 ? o.site.lon - Math.asin(k) / D2R              // плоскость проходит над космодромом
                : o.site.lon - (inc <= 90 ? 90 : -90);                             // не достаёт: верхняя точка на его меридиане
        }
        orbitPath.node.rotation.y = baseSpin + node * D2R;
        orbitPath.tilt.rotation.x = inc * D2R;

        // орбита не дотягивается до широты космодрома: показываем зазор по меридиану цепочкой мелких точек
        if (o.site && Math.abs(o.site.lat) > Math.min(inc, 180 - inc) + 0.6) {
            const top = Math.min(inc, 180 - inc), span = o.site.lat - top;
            const count = Math.max(2, Math.round(Math.abs(span) * D2R / 0.018));
            if (!orbitGap) {
                orbitGap = {
                    holder: new THREE.Group(),
                    shape: new THREE.SphereGeometry(0.0028, 10, 8),
                    paint: new THREE.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: 0.85})
                };
                orbitGroup.add(orbitGap.holder);
            }
            const {holder, shape, paint} = orbitGap;
            holder.rotation.y = baseSpin;
            while (holder.children.length > count - 1) holder.remove(holder.children[holder.children.length - 1]);
            for (let i = 1; i < count; i++) {                                       // концы заняты кольцом и меткой
                if (holder.children.length < i) holder.add(new THREE.Mesh(shape, paint));
                holder.children[i - 1].position.copy(llToVec(top + span * i / count, o.site.lon, r));
            }
        } else clearGap();
    }

    // ---------- данные ----------
    function setData(cosmodromes) {
        if (!spinGroup) return;
        sites = cosmodromes || {};

        // У каждой метки свои геометрии и материалы. Удаление из сцены их не освобождает.
        Object.entries(markers).forEach(([id, m]) => {
            if (Object.prototype.hasOwnProperty.call(sites, id)) return;
            spinGroup.remove(m);
            m.children.forEach(mesh => {
                mesh.geometry.dispose();
                mesh.material.dispose();
            });
            labels[id].remove();
            delete labels[id];
            delete markers[id];
        });

        Object.entries(sites).forEach(([id, c], i) => {
            if (!markers[id]) {
                markers[id] = makeMarker();
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'gl-label';
                b.onclick = () => api.onPick && api.onPick(id);
                labels[id] = b;
            }
            const m = markers[id], b = labels[id];
            if (m.userData.lat !== c.lat || m.userData.lon !== c.lon) {
                // Задаём направление в координатах Земли, без поворота родительской группы.
                spinGroup.remove(m);
                m.position.copy(llToVec(c.lat, c.lon, 1.006));
                m.lookAt(llToVec(c.lat, c.lon, 2));
                spinGroup.add(m);
                m.userData.lat = c.lat;
                m.userData.lon = c.lon;
            }
            if (b.textContent !== c.name) b.textContent = c.name;
            const current = labelBox.children[i];
            if (current !== b) labelBox.insertBefore(b, current || null);
        });
    }

    function showAll() {
        focused = null;
        zoom = 1;
        goal = {spin: null, yaw: 0, pitch: 40 * D2R, dist: ALL_DIST};
        Object.values(labels).forEach(b => b.classList.remove('active'));
    }

    // immediate — без переезда: нужно при открытии экрана
    function setInset(o, immediate) {
        Object.keys(inset).forEach(key => { inset[key] = (o && o[key]) || 0; });
        if (immediate) Object.assign(shown, inset);
    }

    function focus(id) {
        const c = sites[id];
        if (!c) return;
        focused = id;
        useDetail();
        zoom = 1;
        goal = {spin: spinFor(c.lon), yaw: 0, pitch: c.lat * D2R, dist: SITE_DIST};
        Object.entries(labels).forEach(([k, b]) => b.classList.toggle('active', k === id));
    }

    // ---------- кадр ----------
    function placeLabels() {
        const w = host.clientWidth, h = host.clientHeight;
        // подписи не показываем под панелью, под заголовком и под кнопками внизу
        const right = w - inset.right, top = Math.max(inset.top, 132), bottom = h - (inset.bottom || 70);
        const placed = [];
        Object.entries(markers).forEach(([id, m]) => {
            m.getWorldPosition(tmp);
            const normal = tmp.clone().normalize();
            const facing = normal.dot(camera.position.clone().sub(tmp).normalize());
            const b = labels[id];
            tmp.project(camera);
            const x = (tmp.x + 1) / 2 * w, y = (1 - tmp.y) / 2 * h;
            const visible = facing > 0.12 && x > -20 && x < right && y > top && y < bottom;
            b.style.visibility = visible ? 'visible' : 'hidden';
            if (visible) placed.push({b, x, y});
        });
        placed.sort((a, b) => a.y - b.y);
        let floor = -1e9;
        placed.forEach(p => {                                                      // подписи не налезают друг на друга
            const bw = p.b.offsetWidth || 90, bh = p.b.offsetHeight || 26;
            const y = Math.max(floor, p.y - bh - 12);
            floor = y + bh + 3;
            const x = Math.max(4, Math.min(right - bw - 4, p.x + 12));
            p.b.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        });
    }

    function frame(now) {
        raf = requestAnimationFrame(frame);
        const elapsed = (now - last) / 1000 || 0.016;
        const dt = Math.min(0.05, elapsed);
        last = now;
        time += dt;
        const k = 1 - Math.exp(-Math.min(0.3, elapsed) * 2.7);                      // подлёт по настоящему времени: не растягивается при редких кадрах
        if (goal) {
            if (goal.spin !== null) spin += wrapAngle(goal.spin - spin) * k;
            viewYaw += wrapAngle(goal.yaw - viewYaw) * k;
            pitch += (goal.pitch - pitch) * k;
            dist += (goal.dist - dist) * k;
        }
        const idle = now - lastDrag > 2500 && !dragging && !hovering;
        if (!focused && idle) spin += dt * 0.07;                                    // Земля медленно вращается
        view.rotation.set(pitch, viewYaw, 0);
        spinGroup.rotation.y = spin;
        Object.entries(markers).forEach(([id, m]) => {
            const halo = m.userData.halo, pulse = (time * (id === focused ? 1.3 : 0.8)) % 1;
            halo.scale.setScalar(0.8 + pulse * (id === focused ? 1.4 : 0.8));
            halo.material.opacity = 1 - pulse;
        });
        if (orbitPath) {
            satAngle += dt * 0.55;
            const {dot, radius} = orbitPath;
            dot.position.set(Math.cos(satAngle) * radius, 0, -Math.sin(satAngle) * radius);
        }
        Object.keys(shown).forEach(key => { shown[key] += (inset[key] - shown[key]) * k; });
        const w = host.clientWidth || 1, h = host.clientHeight || 1;
        const freeW = Math.max(80, w - shown.right), freeH = Math.max(80, h - shown.bottom - shown.top);
        const fit = h / Math.max(80, Math.min(freeH, freeW / 1.08));                // чтобы Земля помещалась в свободную часть
        // сдвигаем кадр, а не камеру: Земля встаёт в середину свободной части без перекоса
        camera.setViewOffset(w, h, shown.right / 2, (shown.bottom - shown.top) / 2, w, h);
        camera.position.set(0, 0, 1 + (dist - 1) * fit * zoom);
        camera.lookAt(0, 0, 0);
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

    // ---------- мышь и палец ----------
    function hit(e) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        ray.setFromCamera(pointer, camera);
        const found = ray.intersectObject(earthMesh, false)[0];
        if (!found) return null;
        const local = spinGroup.worldToLocal(found.point.clone());
        return Object.assign(vecToLL(local), {x: e.clientX - rect.left, y: e.clientY - rect.top});
    }
    function nearestSite(ll) {
        const p = llToVec(ll.lat, ll.lon, 1);
        let best = null, bestAngle = (focused ? 1.6 : 4.5) * D2R;                   // насколько близко нужно нажать
        Object.entries(sites).forEach(([id, c]) => {
            const a = p.angleTo(llToVec(c.lat, c.lon, 1));
            if (a < bestAngle) { best = id; bestAngle = a; }
        });
        return best;
    }

    function bindPointer(canvas) {
        canvas.style.touchAction = 'none';
        canvas.addEventListener('pointerdown', e => {
            down = {x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY};
            dragging = true;
            canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', e => {
            if (dragging && down) {
                if (goal) {                                                          // потянули — камера больше не плывёт сама
                    goal = {spin: null, yaw: viewYaw, pitch, dist: goal.dist};
                }
                viewYaw += (e.clientX - down.px) * 0.005 * (focused ? 0.45 : 1);
                pitch = Math.max(-1.35, Math.min(1.35, pitch + (e.clientY - down.py) * 0.004 * (focused ? 0.45 : 1)));
                if (goal) { goal.yaw = viewYaw; goal.pitch = pitch; }
                down.px = e.clientX;
                down.py = e.clientY;
                if (api.onHover) api.onHover(null);
                return;
            }
            const ll = hit(e);
            hovering = !!ll;
            canvas.style.cursor = ll ? (nearestSite(ll) ? 'pointer' : 'crosshair') : 'grab';
            if (api.onHover) api.onHover(ll);
        });
        const end = e => {
            if (down && e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) {
                const ll = hit(e), id = ll && nearestSite(ll);
                if (id && api.onPick) api.onPick(id);
                else if (api.onTap) api.onTap(ll || null);
            }
            if (down) lastDrag = performance.now();
            down = null;
            dragging = false;
        };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        canvas.addEventListener('pointerleave', () => { hovering = false; if (api.onHover) api.onHover(null); });
        canvas.addEventListener('wheel', e => {
            e.preventDefault();
            const previousZoom = zoom;
            zoom = Math.max(0.6, Math.min(1.45, zoom * (e.deltaY > 0 ? 1.08 : 0.92)));
            if (previousZoom >= 1 && zoom < 1) useDetail();
        }, {passive: false});
    }

    const api = {
        onPick: null,
        onTap: null,
        onHover: null,

        mount(el, textureUrl) {
            if (renderer) return true;
            if (!window.THREE) return false;
            try {
                renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
            } catch (e) {
                console.warn('Глобус: WebGL недоступен', e);
                renderer = null;
                return false;
            }
            host = el;
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setClearColor(0x000000, 0);
            host.insertBefore(renderer.domElement, host.firstChild);
            labelBox = document.createElement('div');
            labelBox.className = 'gl-labels';
            host.appendChild(labelBox);

            scene = new THREE.Scene();
            camera = new THREE.PerspectiveCamera(34, 1.2, 0.05, 200);
            scene.add(new THREE.AmbientLight(0xffffff, 0.92));
            const sun = new THREE.DirectionalLight(0xfff3df, 0.55);
            sun.position.set(-2.2, 1.6, 2.4);
            scene.add(sun);
            scene.add(stars());

            view = new THREE.Group();
            spinGroup = new THREE.Group();
            orbitGroup = new THREE.Group();
            view.add(spinGroup, orbitGroup);
            scene.add(view);

            const material = new THREE.MeshPhongMaterial({color: 0x1b3f73, shininess: 7, specular: 0x14202f});
            material.onBeforeCompile = surfaceDetail;
            earthMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 192, 128), material);
            spinGroup.add(earthMesh);
            loadTexture(textureUrl).then(tex => {
                tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
                material.map = tex;
                material.color.set(0xffffff);
                material.needsUpdate = true;
                host.classList.add('textured');
                if (focused || zoom < 1) useDetail();
            }, () => {
                console.warn('Глобус: снимок Земли не загрузился', textureUrl);
                host.classList.add('no-texture');
            });
            scene.add(atmosphere());

            bindPointer(renderer.domElement);
            if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
            window.addEventListener('resize', resize);
            resize();
            return true;
        },

        preload(textureUrl) { return window.THREE ? loadTexture(textureUrl) : Promise.resolve(); },
        setData, setOrbit, setInset, showAll, focus,

        start() {
            if (raf || !renderer) return;
            last = performance.now();
            resize();
            raf = requestAnimationFrame(frame);
        },
        stop() { if (raf) cancelAnimationFrame(raf); raf = 0; },
        get focused() { return focused; }
    };
    window.GlobeScene = api;
})();
