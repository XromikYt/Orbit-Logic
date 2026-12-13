// Светлая тема — основная; старый неон включается адресом ?theme=dark (см. start.html)
const LIGHT = document.documentElement.dataset.theme === 'light';
const ACCENT = '#EF3443';

// === НАВИГАЦИЯ ===
const navbar = document.getElementById('navbar');
const burger = document.getElementById('burger');
const navLinks = document.querySelector('.nav-links');

// Скролл навигации
window.addEventListener('scroll', () => {
    if (window.scrollY > 50) {
        navbar.classList.add('scrolled');
    } else {
        navbar.classList.remove('scrolled');
    }
});

// Мобильное меню
function setMenu(open) {
    navbar.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
}

if (LIGHT) {
    burger.addEventListener('click', () => setMenu(!navbar.classList.contains('open')));
    navLinks.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
    window.addEventListener('resize', () => { if (window.innerWidth > 900) setMenu(false); });
} else {
    burger.addEventListener('click', () => {
        navLinks.style.display = navLinks.style.display === 'flex' ? 'none' : 'flex';
    });
}

// === ПАРАЛЛАКС ЭФФЕКТ ===
const hero = document.querySelector('.hero');
const earthContainer = document.querySelector('.earth-container');
const stars = document.querySelector('.stars');

if (!LIGHT && hero && earthContainer && stars) {
    hero.addEventListener('mousemove', (e) => {
        const xAxis = (window.innerWidth / 2 - e.pageX) / 50;
        const yAxis = (window.innerHeight / 2 - e.pageY) / 50;

        earthContainer.style.transform = `rotateY(${xAxis}deg) rotateX(${yAxis}deg) scale(1.05)`;
        stars.style.transform = `translateX(${xAxis * 2}px) translateY(${yAxis * 2}px)`;
    });

    hero.addEventListener('mouseleave', () => {
        earthContainer.style.transform = '';
        stars.style.transform = '';
    });
}

// === ЭФФЕКТ СВЕЧЕНИЯ КАРТОЧЕК ===
if (!LIGHT) document.querySelectorAll('.feature-card, .live-card').forEach(card => {
    card.addEventListener('mousemove', (e) => {
        const rect = card.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        card.style.setProperty('--mouse-x', `${x}px`);
        card.style.setProperty('--mouse-y', `${y}px`);
    });
});

// === АНИМАЦИИ ПОЯВЛЕНИЯ ===
const reveals = document.querySelectorAll('.reveal');
const revealOnScroll = () => {
    reveals.forEach(element => {
        const elementTop = element.getBoundingClientRect().top;
        const elementVisible = 150;
        if (elementTop < window.innerHeight - elementVisible) {
            element.classList.add('active');
        }
    });
};

window.addEventListener('scroll', revealOnScroll);
revealOnScroll();

// === СЧЁТЧИКИ ===
const counters = document.querySelectorAll('.counter');
const animateCounter = (counter) => {
    if (counter.dataset.animated) return;     // каждое число считаем один раз, иначе оно дёргается
    counter.dataset.animated = '1';
    const target = +counter.getAttribute('data-target');
    const duration = 2000;
    const startTime = performance.now();

    const updateCounter = (currentTime) => {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const easeOut = 1 - Math.pow(1 - progress, 3);
        const current = Math.floor(target * easeOut);
        counter.textContent = current.toLocaleString('ru-RU');

        if (progress < 1) {
            requestAnimationFrame(updateCounter);
        } else {
            counter.textContent = target.toLocaleString('ru-RU');
        }
    };

    requestAnimationFrame(updateCounter);
};

const counterObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            animateCounter(entry.target);
            counterObserver.unobserve(entry.target);
        }
    });
}, {threshold: 0.5});

counters.forEach(counter => counterObserver.observe(counter));

// === КАЛЬКУЛЯТОР ОРБИТ ===
const slider = document.getElementById('alt-slider');
const altValue = document.getElementById('alt-value');
const v1Speed = document.getElementById('v1-speed');
const orbitPeriod = document.getElementById('orbit-period');
const orbitType = document.getElementById('orbit-type');

if (slider) {
    const R = 6371;
    const GM = 398600.4418;

    // Закрашенная часть дорожки ползунка (светлая тема)
    const paintSlider = () => {
        const fill = (slider.value - slider.min) / (slider.max - slider.min) * 100;
        slider.style.setProperty('--fill', fill + '%');
    };
    if (LIGHT) paintSlider();

    slider.addEventListener('input', (e) => {
        if (LIGHT) paintSlider();
        const h = parseInt(e.target.value);
        altValue.textContent = h.toLocaleString('ru-RU');

        const r = R + h;
        const v = Math.sqrt(GM / r);
        const T = (2 * Math.PI * Math.sqrt(Math.pow(r, 3) / GM)) / 60;

        v1Speed.textContent = v.toFixed(2);
        orbitPeriod.textContent = T.toFixed(1);

        // В светлой теме цвет не меняем: текст остаётся чёрным
        if (h < 2000) {
            orbitType.textContent = 'LEO (НОО)';
            if (!LIGHT) orbitType.style.color = '#00f0ff';
        } else if (h < 35786) {
            orbitType.textContent = 'MEO (Средняя)';
            if (!LIGHT) orbitType.style.color = '#ffaa00';
        } else {
            orbitType.textContent = 'GEO (Геостационарная)';
            if (!LIGHT) orbitType.style.color = '#ff0055';
        }
    });
}

// === ЧИСЛО МОДУЛЕЙ ===
// Число берём из каталога сервера, чтобы оно не расходилось с modules.json; без ответа остаётся запасной текст
const modulesCountEl = document.getElementById('modules-count');
if (modulesCountEl && window.fetch) {
    fetch('/modules/count')
        .then(r => (r.ok ? r.json() : Promise.reject(new Error('catalog'))))
        .then(({count: n}) => {
            if (!Number.isInteger(n) || n < 0) return;
            const m10 = n % 10, m100 = n % 100;
            const word = m10 === 1 && m100 !== 11 ? 'модуль'
                : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) ? 'модуля' : 'модулей';
            modulesCountEl.textContent = `${n} ${word}`;
        })
        .catch(() => {});
}

// === TELEMETRY ISS ===
let issMap;
let issMarker;
let issTrack = [];
let trackLine;          // линия пройденного пути МКС
let issCircle;          // круг вокруг МКС

// Трасса пересекает 180-й меридиан: долгота прыгает с +180 на −180, и линия
// прочерчивалась через всю карту. Разбиваем путь на отрезки в месте скачка.
function splitTrack(points) {
    const segments = [];
    let current = [];
    points.forEach((p, i) => {
        if (i > 0 && Math.abs(p[1] - points[i - 1][1]) > 180) {
            segments.push(current);
            current = [];
        }
        current.push(p);
    });
    if (current.length) segments.push(current);
    return segments;
}

// Подложки карты по порядку. Esri (спутниковые снимки) из России сейчас не отдаёт тайлы,
// поэтому, если они не грузятся, переключаемся на OpenStreetMap и запоминаем выбор.
const BASEMAPS = [
    {
        id: 'esri',
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        attribution: 'Tiles © Esri'
    },
    {
        id: 'osm',
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        attribution: '© <a href="https://www.openstreetmap.org/copyright">участники OpenStreetMap</a>',
        maxZoom: 19,
        dark: true          // светлую карту затемняем под стиль сайта
    }
];
const BASEMAP_KEY = 'orbitlogic.basemap';
// Как перекрасить светлую OpenStreetMap под тёмный сайт:
//   invert + hue-rotate — тёмная карта с прежними оттенками; brightness — яркость (1 = как есть);
//   contrast — контраст; saturate — насыщенность цветов. Подбирать удобно прямо в браузере (F12).
const MAP_DARK_FILTER = 'invert(1) hue-rotate(180deg) brightness(1.35) contrast(1.1) saturate(1.6)';
const BASEMAP_FAIL_LIMIT = 3;   // столько ошибок подряд без единого тайла — подложка недоступна

function addBaseMap(map, index) {
    if (index === undefined) {               // первый вызов: начинаем с той, что сработала в прошлый раз
        let saved = null;
        try { saved = localStorage.getItem(BASEMAP_KEY); } catch (_) { /* приватный режим */ }
        index = Math.max(0, BASEMAPS.findIndex(b => b.id === saved));
    }
    const base = BASEMAPS[index];
    if (!base) {
        console.warn('Карта: ни одна подложка не загрузилась — показываем только МКС и её трек');
        return;
    }
    const layers = [L.tileLayer(base.url, {attribution: base.attribution, maxZoom: base.maxZoom || 18})];
    if (base.labels) layers.push(L.tileLayer(base.labels, {maxZoom: 18, opacity: 0.7}));

    let loaded = 0, failed = 0, switched = false;
    layers[0].on('tileload', () => {
        loaded++;
        try { localStorage.setItem(BASEMAP_KEY, base.id); } catch (_) { /* приватный режим */ }
    });
    layers[0].on('tileerror', () => {
        failed++;
        if (switched || loaded > 0 || failed < BASEMAP_FAIL_LIMIT) return;
        switched = true;
        layers.forEach(layer => map.removeLayer(layer));
        console.warn(`Карта: подложка ${base.id} недоступна, переключаюсь на следующую`);
        addBaseMap(map, index + 1);
    });
    layers.forEach(layer => layer.addTo(map));
    if (base.dark && !LIGHT) {
        const pane = layers[0].getContainer();
        if (pane) pane.style.filter = MAP_DARK_FILTER;
    }
}

function initMap() {
    const mapEl = document.getElementById('iss-map');
    if (!mapEl) return;
    // Leaflet грузится из интернета (unpkg). Если его нет — честно пишем об этом, а не роняем страницу
    if (typeof L === 'undefined') {
        const note = document.createElement('p');
        note.className = 'map-info';
        note.style.padding = '40px 20px';
        note.textContent = (LIGHT ? '' : '🗺️ ') + 'Карта недоступна: не загрузилась библиотека карт (нужен интернет). Координаты МКС выше обновляются.';
        mapEl.appendChild(note);
        return;
    }

    issMap = L.map('iss-map', {
        center: [0, 0],
        zoom: 2,
        zoomControl: true,
        minZoom: 2,
        maxZoom: 18
    });

    // Подпись библиотеки без флажка: оставляем только ссылку на Leaflet
    issMap.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    addBaseMap(issMap);

    const issIcon = L.divIcon({
        html: LIGHT
            ? '<span class="iss-dot"></span>'
            : '<div style="font-size:28px;filter:drop-shadow(0 0 15px #00f0ff);animation:issPulse 2s infinite;">🛰️</div>',
        className: 'iss-icon-custom',
        iconSize: LIGHT ? [18, 18] : [35, 35],
        iconAnchor: LIGHT ? [9, 9] : [17, 17]
    });

    issMarker = L.marker([0, 0], {icon: issIcon}).addTo(issMap);
    const mapColor = LIGHT ? ACCENT : '#00f0ff';
    trackLine = L.polyline([], {
        color: mapColor,
        weight: 2,
        opacity: 0.7,
        dashArray: '5, 10'
    }).addTo(issMap);

    issCircle = L.circle([0, 0], {
        color: mapColor,
        fillColor: mapColor,
        fillOpacity: LIGHT ? 0.08 : 0.1,
        radius: 2000000,
        weight: 1
    }).addTo(issMap);
}

let positionTimer = 0, positionUpdates = null;

async function fetchISSPosition() {
    if (document.hidden || !positionUpdates) return;
    const {signal} = positionUpdates;
    const badge = document.getElementById('iss-live-badge');
    try {
        const response = await fetch('https://api.wheretheiss.at/v1/satellites/25544', {signal});
        if (!response.ok) throw new Error('API error');
        const data = await response.json();
        if (signal.aborted) return;
        const lat = parseFloat(data.latitude);
        const lon = parseFloat(data.longitude);
        const altitude = parseFloat(data.altitude).toFixed(0);
        const velocity = parseFloat(data.velocity).toFixed(0);

        const coordsEl = document.getElementById('iss-coords');
        if (coordsEl) coordsEl.textContent = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;

        const altEl = document.getElementById('iss-altitude');
        const velEl = document.getElementById('iss-velocity');
        if (altEl) altEl.textContent = `${altitude} км`;
        if (velEl) velEl.textContent = `${velocity} км/ч`;

        if (badge) {
            badge.textContent = 'LIVE ●';
            badge.classList.remove('offline');
        }

        if (issMarker && issMap && issCircle) {
            issMarker.setLatLng([lat, lon]);
            issCircle.setLatLng([lat, lon]);
            issTrack.push([lat, lon]);
            if (issTrack.length > 100) issTrack.shift();
            trackLine.setLatLngs(splitTrack(issTrack));
        }
    } catch (error) {
        if (signal.aborted) return;
        console.warn('ISS API недоступен:', error);
        if (badge) {
            badge.textContent = 'НЕТ СВЯЗИ';
            badge.classList.add('offline');
        }
        ['iss-coords', 'iss-altitude', 'iss-velocity'].forEach(id => {
            const el = document.getElementById(id);
            if (el && el.textContent === 'Загрузка...') el.textContent = 'нет данных';
        });
    }
}

// Следующий пролёт МКС над Москвой считает iss-pass.js (TLE + модель SGP4)
function syncISSUpdates() {
    clearInterval(positionTimer);
    positionUpdates?.abort();
    if (document.hidden) {
        positionUpdates = null;
        IssPass.stop();
        return;
    }
    positionUpdates = new AbortController();
    fetchISSPosition();
    IssPass.start();
    positionTimer = setInterval(fetchISSPosition, 5000);
}

window.addEventListener('load', () => {
    initMap();
    document.addEventListener('visibilitychange', syncISSUpdates);
    syncISSUpdates();
});

// === ПЛАВНЫЙ СКРОЛЛ ===
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
        e.preventDefault();
        const target = document.querySelector(this.getAttribute('href'));
        if (target) {
            target.scrollIntoView({behavior: 'smooth', block: 'start'});
        }
    });
});

// === АНИМАЦИЯ ЗАПУСКА ===
document.querySelectorAll('a[href="index.html"]').forEach(link => {
    link.addEventListener('click', function(e) {
        e.preventDefault();
        const overlay = document.getElementById('launchOverlay');
        const text = document.getElementById('launchText');
        const url = this.href;

        overlay.classList.add('active');
        let count = 3;
        text.textContent = count;

        const interval = setInterval(() => {
            count--;
            if (count > 0) {
                text.textContent = count;
            } else {
                text.textContent = 'ЗАПУСК!';
                if (LIGHT) text.classList.add('go');
                else text.style.color = '#00ff88';
                clearInterval(interval);
                setTimeout(() => {
                    window.location.href = url;
                }, 800);
            }
        }, 1000);
    });
});

// === КАРУСЕЛЬ СПУТНИКОВ ===
const carouselTrack = document.getElementById('carouselTrack');
const cards = document.querySelectorAll('.satellite-card');
const indicators = document.querySelectorAll('.indicator');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
let currentIndex = 0;
let autoPlayInterval;

function showCard(index) {
    cards.forEach(card => card.classList.remove('active', 'prev'));
    indicators.forEach(ind => ind.classList.remove('active'));

    cards[index].classList.add('active');
    indicators[index].classList.add('active');

    const prevIndex = (index - 1 + cards.length) % cards.length;
    cards[prevIndex].classList.add('prev');
}

function nextCard() {
    currentIndex = (currentIndex + 1) % cards.length;
    showCard(currentIndex);
}

function prevCard() {
    currentIndex = (currentIndex - 1 + cards.length) % cards.length;
    showCard(currentIndex);
}

// Карусели может не быть на странице — тогда кнопок нет, и вешать обработчики не на что
if (nextBtn && prevBtn) {
    nextBtn.addEventListener('click', () => {
        nextCard();
        resetAutoPlay();
    });

    prevBtn.addEventListener('click', () => {
        prevCard();
        resetAutoPlay();
    });
}

indicators.forEach((indicator, index) => {
    indicator.addEventListener('click', () => {
        currentIndex = index;
        showCard(currentIndex);
        resetAutoPlay();
    });
});

function startAutoPlay() {
    autoPlayInterval = setInterval(nextCard, 5000);
}

function resetAutoPlay() {
    clearInterval(autoPlayInterval);
    startAutoPlay();
}

if (cards.length > 0) {
    showCard(0);
    startAutoPlay();
}

if (carouselTrack) {
    carouselTrack.addEventListener('mouseenter', () => clearInterval(autoPlayInterval));
    carouselTrack.addEventListener('mouseleave', () => startAutoPlay());
}

let touchStartX = 0;
let touchEndX = 0;

if (carouselTrack) {
    carouselTrack.addEventListener('touchstart', (e) => {
        touchStartX = e.changedTouches[0].screenX;
    });

    carouselTrack.addEventListener('touchend', (e) => {
        touchEndX = e.changedTouches[0].screenX;
        handleSwipe();
    });
}

function handleSwipe() {
    const diff = touchStartX - touchEndX;
    if (Math.abs(diff) > 50) {
        if (diff > 0) {
            nextCard();
        } else {
            prevCard();
        }
        resetAutoPlay();
    }
}
