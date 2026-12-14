// Орбита и пролёты. Разбор TLE и поиск пересечения горизонта взяты из static/iss-pass.js проекта.
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const root = $('live'), select = $('city');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const seed = {line1:'1 25544U 98067A   26347.83891784  .00004977  00000+0  95561-4 0  9996',line2:'2 25544  51.6312 130.9590 0007120 126.1271 234.0378 15.49864811599600',source:'CelesTrak',fetchedAt:0};
    const cities={
        msk:[55.7558,37.6173,'Europe/Moscow',.15],
        spb:[59.939,30.316,'Europe/Moscow'],
        kzn:[55.79,49.12,'Europe/Moscow'],
        ekb:[56.86,60.62,'Asia/Yekaterinburg'],
        nsk:[55.02,82.93,'Asia/Novosibirsk'],
        vvo:[43.128,131.901,'Asia/Vladivostok'],
        gdx:[59.567,150.8,'Asia/Magadan']
    };
    let PLACE, visible=false, inView=false, lastPass=0, nextRequest=0, connection='';
    const MIN_ELEVATION = 10;                 // °: ниже пролёт теряется за домами и в дымке
    const SEARCH_HOURS = 48;                  // насколько вперёд ищем
    const STEP_S = 20;                        // основной шаг поиска, у порога уточняем максимум
    const CACHE_KEY = 'orbitlogic.iss-tle.landing.v1';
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
        return /[0-9]/.test(line[68]) && sum % 10 === +line[68];
    }

    // Ищем обе строки в ответе: подходит и обычный текст, и JSON с полями line1/line2
    function parseTle(text) {
        const line1 = (text.match(/1 25544U[ -~]{61}/) || [])[0];
        const line2 = (text.match(/2 25544 [ -~]{61}/) || [])[0];
        if (!line1 || !line2 || line1.slice(9,17).trim() !== '98067A' ||
            !/^\d{5}\.\d{8}$/.test(line1.slice(18,32)) ||
            !checksumOk(line1) || !checksumOk(line2)) throw new Error('некорректный TLE');
        return {line1, line2};
    }

    // Эпоха TLE (на какой момент измерена орбита): год и день года в символах 19–32
    function tleEpoch(line1) {
        const yy = +line1.slice(18, 20);
        const day = parseFloat(line1.slice(20, 32));
        const year = yy < 57 ? 2000 + yy : 1900 + yy;
        const start = Date.UTC(year, 0, 1);
        const epoch = start + (day - 1) * 86400000;
        return new Date(epoch >= start && epoch < Date.UTC(year+1, 0, 1) ? epoch : NaN);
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
        const el = t => {
            const angle = elevationAt(observer, t);
            if (!Number.isFinite(angle)) throw Error('SGP4');
            return angle;
        };
        // Ищем вершину дуги локально, в том числе у коротких пролётов.
        const peak = (a,b) => {
            while (b-a > 100) {
                const d = (b-a)/3;
                if (el(a+d) < el(b-d)) a+=d; else b-=d;
            }
            return (a+b)/2;
        };
        const above = t => el(t) >= MIN_ELEVATION;
        // Делим отрезок пополам, пока граница «над горизонтом / под ним» не найдена с точностью до 0,1 с
        const edge = (t0, t1) => {
            const s0 = above(t0);
            while (t1 - t0 > 100) {
                const mid = (t0 + t1) / 2;
                if (above(mid) === s0) t0 = mid; else t1 = mid;
            }
            return t1;
        };

        const step = STEP_S * 1000, limit = from + SEARCH_HOURS * 3600000;
        let start = null;
        const initial = el(from);
        const inProgress = initial >= MIN_ELEVATION;
        if (inProgress) {
            // МКС уже над горизонтом: идём назад, чтобы найти начало и честный максимум пролёта
            let t = from;
            while (from - t < 30 * 60000 && above(t - 5000)) t -= 5000;
            start = edge(t - 5000, t);
        } else {
            let prev=initial;
            for (let t = from; t < limit; t += step) {
                const next=el(t+step);
                if (next >= MIN_ELEVATION) { start = edge(t, t+step); break; }
                // Оба конца шага могут оказаться ниже 10°, а середина — выше.
                if (Math.max(prev,next) > MIN_ELEVATION-0.5) {
                    const top=peak(t,t+step);
                    if (above(top)) { start=edge(t,top); break; }
                }
                prev=next;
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
        maxAt=peak(Math.max(start,maxAt-5000),Math.min(end,maxAt+5000));
        return {start: new Date(start), end: new Date(end), maxEl:el(maxAt), maxAt: new Date(maxAt), inProgress};
    }


    let map, fallback, base, labelLayer, station, cityPin, footprint;
    const TRACK_MINUTES = 30, TRACK_STEP_MS = 30000;
    const TRACK_POINTS = 1 + TRACK_MINUTES * 60000 / TRACK_STEP_MS;
    let tracks = [], current, trail = [], trackAt = 0, following = false;
    const centerButton = $('locate');
    // Сохраняем Leaflet и порядок подложек действующей главной страницы.
    const basemaps = [
        ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
         '© Esri, Maxar, Earthstar Geographics, GIS User Community'],
        ['https://tile.openstreetmap.org/{z}/{x}/{y}.png',
         '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">участники OpenStreetMap</a>']
    ];
    // Без внешних тайлов отображаем локальный снимок Земли на той же сетке Меркатора.
    function localMap() {
        const image = new Image();
        const layer = L.gridLayer({maxNativeZoom:4, attribution:'Blue Marble · NASA', zIndex:1});
        layer.createTile = ({x,y,z}) => {
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            if (!image.naturalWidth) return tile;
            const ctx = tile.getContext('2d'), n = 2 ** z;
            const row = p => (.5 - Math.atan(Math.sinh(Math.PI*(1-2*p/n)))/Math.PI)*image.height;
            for (let j = 0; j < 256; j++) {
                const sy = row(y+j/256), end = row(y+(j+1)/256);
                ctx.drawImage(image, x*image.width/n, sy, image.width/n, end-sy, 0,j,256,1);
            }
            return tile;
        };
        image.onload = () => layer.redraw();
        image.src = 'img/earth/earth_4096.jpg';
        return layer;
    }
    let baseTimer, lastAttempt = 0;
    function loadBase(i=0) {
        clearTimeout(baseTimer);
        if (base) map.removeLayer(base);
        if (labelLayer) map.removeLayer(labelLayer);
        base = labelLayer = null;
        if (i===basemaps.length || !navigator.onLine) {
            if (!map.hasLayer(fallback)) fallback.addTo(map);
            $('iss-map').dataset.layer = 'local';
            return;
        }
        lastAttempt = Date.now();
        const [url, attribution] = basemaps[i];
        const layer = L.tileLayer(url, {attribution, zIndex:2, maxZoom:18, updateWhenIdle:true});
        base = layer;
        let ok=0, failed=0;
        function fail() {
            if (base!==layer || ok || !visible) return;
            loadBase(i+1);
        }
        layer.on('loading', () => {ok=0; failed=0; clearTimeout(baseTimer); baseTimer=setTimeout(fail,6500);});
        layer.on('tileerror', () => { failed++; });
        layer.on('tileload', () => {
            if (base!==layer || ++ok>1) return;
            clearTimeout(baseTimer);
            $('iss-map').dataset.layer = i ? 'osm' : 'esri';
            if (!i && !labelLayer) {
                labelLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
                   {maxZoom:18,zIndex:3,opacity:.7,updateWhenIdle:true}).addTo(map);
            }
        });
        layer.on('load', () => {
            if (base!==layer) return;
            if (!ok) { if (failed) queueMicrotask(fail); return; }
            if (!failed && map.hasLayer(fallback)) map.removeLayer(fallback);
            if (failed && !map.hasLayer(fallback)) fallback.addTo(map);
        });
        layer.addTo(map);
    }
    const nearest = (lon,ref) => lon+360*Math.round((ref-lon)/360);
    function initMap() {
        const root = $('iss-map');
        if (!window.L) { root.textContent='Не удалось открыть карту.'; return; }
        const start = Math.max(1.25, Math.min(2.5, Math.log2(root.clientWidth/256)+.12));
        map = L.map(root,{zoomControl:false,scrollWheelZoom:false,worldCopyJump:true,fadeAnimation:false,
            minZoom:.6,maxZoom:18,zoomSnap:.05,zoomDelta:1,zoomAnimation:!reduced.matches,
            maxBounds:[[-85,-10000],[85,10000]],attributionControl:false});
        // Источники активных слоёв обновляются вместе с картой в подписи под ней.
        const credits = L.control.attribution({prefix:false}).addTo(map);
        $('map-credit').append(credits.getContainer());
        L.control.zoom({zoomInTitle:'Приблизить',zoomOutTitle:'Отдалить'}).addTo(map);
        map.setView([10,0],start);
        fallback=localMap();
        fallback.addTo(map);
        map.on('moveend', drawMarkers);
        map.on('dragstart', () => { following=false; });
        centerButton.addEventListener('click', () => {
            if (!current) return;
            following=true;
            map.setView([current.lat,nearest(current.lon,map.getCenter().lng)],Math.max(3,map.getZoom()),{animate:false});
        });
        new ResizeObserver(()=>map.invalidateSize({pan:false})).observe(root);
        loadBase();
    }
    function pin(point,kind,size,title,side) {
        return L.marker(point, {interactive:false,keyboard:false,zIndexOffset:kind==='station'?500:100,
            icon:L.divIcon({className:kind+'-pin',iconSize:[size,size]})}).addTo(map)
            .bindTooltip(title,{permanent:true,opacity:1,direction:side,className:kind+'-tag',
                offset:[0,side==='top'?-10:5]});
    }
    function clearStation() {
        if (map) for (const layer of [station,footprint,...tracks]) if (layer) map.removeLayer(layer);
        station = footprint = current = null;
        tracks=[]; trail=[]; trackAt=0; centerButton.disabled=true;
    }
    function drawMarkers() {
        if (!map) return;
        const ref=map.getCenter().lng;
        const city=[PLACE.lat,nearest(PLACE.lon,ref)];
        if (!cityPin) cityPin=pin(city,'city',11,PLACE.name,'bottom');
        cityPin.setLatLng(city);
        if (!current) return;
        const point=[current.lat,nearest(current.lon,ref)];
        if (!station) {
            station=pin(point,'station',19,'МКС','top');
            footprint=L.circle(point,{color:'#e92840',fillOpacity:.085,weight:1,opacity:.78,interactive:false}).addTo(map);
            centerButton.disabled=false;
        }
        const R=6371, e=MIN_ELEVATION*Math.PI/180;
        footprint.setLatLng(point).setRadius(1000*R*(Math.acos(R*Math.cos(e)/(R+current.height))-e));
        station.setLatLng(point);
        // Долготу продолжаем за краем мира, чтобы не было хорды через всю карту.
        trail.forEach((path, i) => {
            let at = point[1];
            const line=path.map(([lat,lon])=>[lat, at=nearest(lon,at)]);
            const copies=[-360,0,360].map(shift=>line.map(([lat,lon])=>[lat,lon+shift]));
            const style={interactive:false,lineCap:'round',lineJoin:'round',dashArray:i?'5 7':null,smoothFactor:.25};
            for (const j of [0,1]) {
                const k=i*2+j;
                if (!tracks[k]) tracks[k]=L.polyline([],{...style,color:j?'#ec2038':'white',opacity:j?1:.8,weight:j?2:3.5}).addTo(map);
                tracks[k].setLatLngs(copies);
            }
        });
    }
    function position(t) {
        const date = new Date(t);
        const pv = satellite.propagate(satrec,date);
        if (!pv?.position || !pv.velocity) throw Error('SGP4');
        const geo=satellite.eciToGeodetic(pv.position,satellite.gstime(date));
        const {x,y,z} = pv.velocity;
        return {lat:satellite.degreesLat(geo.latitude),lon:satellite.degreesLong(geo.longitude),
                height:geo.height,speed:Math.hypot(x,y,z)*3600};
    }
    function updateMap(t) {
        if (!map) return;
        if (Math.abs(t-trackAt)>=TRACK_STEP_MS) {
            trail=[-1,1].map(sign => Array.from({length:TRACK_POINTS},(_,i) => {
                const p=position(t+i*TRACK_STEP_MS*sign);
                return [p.lat,p.lon];
            }));
            trackAt=t;
        }
        // Между обновлениями сетки уточняем обе границы относительно текущей секунды.
        trail.forEach((path,i)=>{
            path[0]=[current.lat,current.lon];
            const end=position(t+(i ? 1 : -1)*TRACK_MINUTES*60000);
            path[TRACK_POINTS-1]=[end.lat,end.lon];
        });
        if (!station || following) {
            const ref = map.getCenter().lng;
            const lon = nearest(current.lon,ref);
            if (!station && map.getSize().x<600) {
                const end=nearest(PLACE.lon,lon);
                const bounds=L.latLngBounds([current.lat,lon],[PLACE.lat,end]);
                if (map.getBoundsZoom(bounds,false,[120,95])>=.6) {
                    map.fitBounds(bounds,{paddingTopLeft:[61,54],paddingBottomRight:[53,46],maxZoom:1.65,animate:false});
                } else map.panTo([current.lat*.64,lon],{animate:false});
            } else if (following || Math.abs(lon-ref)>140) {
                map.panTo([current.lat*(following?1:.5),lon],{animate:false});
            }
        }
        drawMarkers();
    }

    const fmt=(zone,opts)=>new Intl.DateTimeFormat('ru-RU',{timeZone:zone,...opts});
    const clock=fmt('Europe/Moscow',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const epochFmt=fmt('UTC',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
    const coord=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
    const write = (id,val) => {if ($(id).textContent!==val) $(id).textContent=val;};
    function cityChanged() {
        const [lat,lon,zone,heightKm=0]=cities[select.value];
        PLACE={lat,lon,zone,heightKm,name:select.selectedOptions[0].textContent,
            date:fmt(zone,{day:'numeric',month:'long'}),time:fmt(zone,{hour:'2-digit',minute:'2-digit'})};
        lastPass=0; pass=null;
        if (cityPin) {
            cityPin.setTooltipContent(PLACE.name);
            if (current) {
                following=false;
                const end=nearest(PLACE.lon,current.lon);
                const bounds=L.latLngBounds([current.lat,current.lon],[PLACE.lat,end]);
                map.fitBounds(bounds,{paddingTopLeft:[62,45],paddingBottomRight:[48,50],maxZoom:3,animate:false});
            }
            drawMarkers();
        }
        if (visible && tle) drawPass(Date.now());
    }
    function drawPass(now) {
        if (!lastPass || (pass && +pass.end<=now) || Math.abs(now-lastPass)>3600000) {
            pass=findNextPass(now);
            lastPass=now;
        }
        if (!pass) {
            write('next-pass','Нет пролётов в ближайшие 48 ч');
            write('pass-info','');
            return;
        }
        const {date,time}=PLACE, start=pass.start, end=pass.end;
        const day = date.format(start)===date.format(now) ? 'Сегодня' :
            date.format(start)===date.format(now+86400000) ? 'Завтра' : date.format(start);
        const underway=now>=start;
        write('next-pass',underway?'Сейчас, до '+time.format(end):day+', '+time.format(start)+'–'+time.format(end));
        const duration=Math.round((end-start)/1000);
        const minutes=Math.floor(duration/60),seconds=duration%60;
        const dur=(minutes?minutes+' мин ':'')+seconds+' с';
        write('pass-info',dur+' · Максимальная высота '+Math.round(pass.maxEl)+'°');
    }
    function isFresh(item,now) {
        if (!item) return false;
        const age=now-tleEpoch(item.line1);
        return age>=-3600000 && age<=TLE_OLD_DAYS*86400000;
    }
    function decode(data) {
        if (!data || !SOURCES.some(s=>s.name===data.source)) return null;
        try {
            const lines=parseTle(data.line1+'\n'+data.line2);
            if (!isFresh(lines,Date.now())) return null;
            return {...lines,source:data.source,fetchedAt:Number(data.fetchedAt)||0};
        } catch {return null;}
    }
    function adopt(item) {
        if (!item || (tle && tleEpoch(item.line1)<tleEpoch(tle.line1))) return false;
        let rec;
        try {
            rec=satellite.twoline2satrec(item.line1,item.line2);
            if (!rec || rec.error || rec.satnum!=='25544') return false;
            // Не заменяем рабочую орбиту, пока не проверили новый набор элементов.
            const test=satellite.propagate(rec,new Date(Date.now()));
            if (!test?.position || !test.velocity || rec.error) return false;
            const radius=Math.hypot(test.position.x,test.position.y,test.position.z);
            const speed=Math.hypot(test.velocity.x,test.velocity.y,test.velocity.z);
            if (!(radius>6450 && radius<7600 && speed>7 && speed<8.5)) return false;
        } catch {return false;}
        satrec=rec; tle=item; trackAt=lastPass=0;
        return true;
    }
    function noOrbit() {
        root.removeAttribute('data-ready');
        clearStation();
        write('orbit-state',pending?'Обновление…':'Нет данных');
        for (const id of ['iss-altitude','iss-velocity','iss-lat','iss-lon','next-pass']) write(id,'—');
        for (const id of ['lat-side','lon-side','pass-info','orbit-now']) write(id,'');
        write('orbit-source',pending?'Проверяем данные об орбите МКС…':
            'Нет свежих данных об орбите. Положение станции и прогноз временно недоступны.');
    }
    function tick() {
        if (!visible) return;
        const t=Date.now();
        if (!isFresh(tle,t)) {
            if (tle) {tle=null;nextRequest=0;}
            noOrbit();
        }
        if (!pending && t>=nextRequest && navigator.onLine) refresh();
        $('retry-iss').hidden=!!pending || (!connection && !!tle);
        if (!tle) return;
        try {
            current=position(t);
            if (![current.lat,current.lon,current.speed,current.height].every(Number.isFinite) ||
                 current.height<100 || current.height>1200) throw Error('Ошибка орбиты');
            drawPass(t);
        } catch {
            tle=null;noOrbit();return;
        }
        root.dataset.ready='true';
        write('iss-altitude',number.format(current.height));
        write('iss-velocity',number.format(current.speed));
        write('iss-lat',coord.format(Math.abs(current.lat))+'°');
        write('iss-lon',coord.format(Math.abs(current.lon))+'°');
        write('lat-side',current.lat>=0?'с. ш.':'ю. ш.');
        write('lon-side',current.lon>=0?'в. д.':'з. д.');
        write('orbit-state','Расчёт на');
        write('orbit-now',clock.format(t)+' МСК');
        $('orbit-now').dateTime=new Date(t).toISOString();
        const saved=connection || !navigator.onLine || !tle.fetchedAt;
        write('orbit-source','SGP4 · '+(saved?'Сохранённые данные':'Данные')+' '+tle.source+' от '+epochFmt.format(tleEpoch(tle.line1))+' UTC'+
            (connection?' · '+connection:''));
        updateMap(t);
    }
    async function refresh() {
        const ctrl = new AbortController();
        pending = ctrl;
        for (const src of SOURCES) {
            const req=new AbortController();
            const cancel=()=>req.abort();
            ctrl.signal.addEventListener('abort',cancel,{once:true});
            const timeout=setTimeout(cancel,15000);
            try {
                const r=await fetch(src.url,{signal:req.signal,credentials:'omit',cache:'no-store'});
                if (!r.ok) continue;
                const data=parseTle(await r.text());
                if (ctrl.signal.aborted) return;
                const fresh=decode({...data,source:src.name,fetchedAt:Date.now()});
                if (!adopt(fresh)) continue;
                connection='';
                nextRequest=Date.now()+CACHE_MAX_AGE_MS;
                writeCache(fresh);
                pending=null;
                tick();
                return;
            } catch {
                if (ctrl.signal.aborted) return;
            } finally {
                clearTimeout(timeout);
                ctrl.signal.removeEventListener('abort',cancel);
            }
        }
        pending=null;
        connection='Не удалось обновить орбиту';
        nextRequest=Date.now()+10*60000;
        tick();
    }
    function cancelFetch() {
        pending?.abort();
        pending=null;
    }
    function sync() {
        const active=inView && !document.hidden;
        if (visible===active) return;
        visible=active;
        clearInterval(timer);
        if (!visible) {
            cancelFetch();
            return;
        }
        if (!map) initMap();
        else if (!base && navigator.onLine && Date.now()-lastAttempt>60000) loadBase();
        if (!window.satellite) {
            noOrbit();
            write('orbit-source','Не загрузилась библиотека расчёта орбиты.');
            return;
        }
        if (!tle) {
            adopt(decode(seed));
            adopt(decode(readCache()));
            if (tle && tle.fetchedAt<=Date.now()) nextRequest=tle.fetchedAt+CACHE_MAX_AGE_MS;
        }
        tick();
        timer=setInterval(tick,1000);
    }
    function reconnect() {
        if (!visible || pending) return;
        if (map && !base && Date.now()-lastAttempt>10000) loadBase();
        if (connection || !tle || !tle.fetchedAt) nextRequest=0;
        tick();
    }
    select.addEventListener('change',cityChanged);
    $('retry-iss').addEventListener('click',reconnect);
    cityChanged();
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('online',reconnect);
    window.addEventListener('offline',()=>{cancelFetch();connection='Нет сети';tick();});
    new IntersectionObserver(([entry])=>{
        inView=entry.isIntersecting;
        sync();
    }).observe(root);
})();

