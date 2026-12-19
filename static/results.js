// Сводка полёта использует тот же ответ сервера, что и экран запуска.
const launchReport = (() => {
    const at = id => document.getElementById(id);
    const root = at('launchResult');
    const sections = [...root.querySelectorAll('.report-tabs button')];
    const body = root.querySelector('.report-body');
    const analog = at('compareShortcut');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');

    function page(id) {
        for (const button of sections) {
            const panel = button.getAttribute('aria-controls');
            at(panel).hidden = panel !== id;
            button.setAttribute('aria-pressed', String(panel === id));
        }
        body.scrollTop = 0;
    }
    for (const button of sections) button.onclick = () => page(button.getAttribute('aria-controls'));
    analog.onclick = () => {
        page('resultAnalog');
        sections[2].focus({preventScroll:true});
        if (matchMedia('(max-width: 900px)').matches) {
            sections[2].parentElement.scrollIntoView({block:'start',behavior:reduce.matches?'instant':'smooth'});
        }
    };

    const viewport = at('orbitWindow');
    // Вписываем уже работающую сцену в область отчёта, включая высокие орбиты.
    function fitView(){
        const canvas=at('launchScene');
        if(!viewport.contains(canvas)||!viewport.clientWidth)return;
        const r=Math.min(canvas.clientWidth*.16,canvas.clientHeight*.22);
        const rx=Math.min(canvas.clientWidth*.46,r*({LEO:1.38,MEO:1.95,GEO:2.45}[selectedOrbit]||1.38));
        const room=viewport.clientHeight;
        const mobile=matchMedia('(max-width:900px)').matches;
        const safe=mobile ? (root.classList.contains('is-fail') ? 57 : 91) : 113;
        const scale=Math.min(mobile ? 1.18 : 1.08,(viewport.clientWidth/2-24)/(rx+16),
            (room*.5-safe)/(r+27));
        viewport.style.setProperty('--fit',String(Math.max(.45,scale)));
    }
    new ResizeObserver(fitView).observe(viewport);
    window.addEventListener('resize', fitView);

    function stage() {
        // Холст возвращается на прежнее место до старта следующего полёта.
        at('launchScreen').prepend(at('launchScene'));
    }
    function present(data) {
        viewport.append(at('launchScene'));
        root.scrollTop = 0;
        const L = data.launch;
        const hull = document.querySelector('.hull-card[data-type="'+currentSatelliteType+'"] h2').textContent;
        const title = data.success ? 'Спутник на орбите' : data.unavailable ? 'Запуск не подтверждён' : 'Запуск отменён';
        setText('resultTitle', title);
        const site = L?.site_name || siteName();
        const route = [site,selectedOrbit].filter(Boolean).join(' → ');
        at('resultMessage').replaceChildren(el('strong','',route),el('span','',hull));
        at('orbitReadings').hidden = !data.success;
        if(data.success) {
            const d = data.details || {};
            const readings = [
                ['Масса',fmt(data.mass),'кг'],
                ['Скорость',fmt(d.velocity,2),'км/с'],
                ['Период',fmt(d.period>=120 ? d.period/60 : d.period),d.period>=120 ? 'ч' : 'мин']
            ];
            at('orbitReadings').replaceChildren(...readings.map(([label,value,unit])=>{
                const item = el('div','','');
                item.append(el('span','',label),el('b','',value),el('small','',unit));
                return item;
            }));
            setText('moduleCount',String(installedModules.length));
            sections[2].hidden = analog.hidden = !data.analog;
            if(data.analog) {
                setText('relatedName',data.analog.name);
                setText('relatedMatch','Сходство '+at('analogPct').textContent);
            }
            page('resultStats');
        } else {
            root.querySelector('.fail-body').scrollTop = 0;
        }
        fitView();
        at('resultTitle').focus({preventScroll:true});
    }

    function stats(data) {
        const d = data.details || {}, L = data.launch;
        const container = at('reportRows');
        container.replaceChildren();
        function group(label,rows){
            const section = el('section','report-group','');
            section.append(el('h2','',label));
            const list = document.createElement('dl');
            for(const [name,value,note,good] of rows){
                const row = el('div','report-line','');
                const val = el('dd',good?'positive':'',value);
                const term = el('dt','',name);
                if(note){
                    const info=el('small','',note);
                    if(note.startsWith('Данные для площадки'))info.className='source-site';
                    term.append(info);
                }
                row.append(term,val);
                list.append(row);
            }
            section.append(list);container.append(section);
        }
        group('Энергопитание',[
            ['Мощность панелей',fmt(d.power_avg)+' Вт','В среднем за виток'],
            ['Баланс мощности',(data.energy>=0?'+':'')+fmt(data.energy)+' Вт',marginText(d.margin_pct||0),data.energy>=0],
            ['Время в тени',fmt(d.eclipse_min)+' мин','За один виток'],
            ['Ёмкость батарей',fmt(d.battery_wh)+' Вт·ч','На время в тени нужно '+fmt(d.battery_need_wh)+' Вт·ч',d.battery_wh>=d.battery_need_wh]
        ]);
        const mass = d.fuel_mass>0 ? [['Масса без топлива',fmt(data.mass-d.fuel_mass)+' кг'],['Топливо',fmt(d.fuel_mass)+' кг']] : [];
        const rows = [['Высота орбиты',fmt(orbitPresets[selectedOrbit].height/1000,0)+' км'],...mass];
        if(L){
            const launcher = LAUNCH?.launchers[L.launcher];
            const upper = launcher?.upper_stage;
            const sourceSite = launcher?.orbits[selectedOrbit]?.site;
            const source = sourceSite && sourceSite !== siteName() ? 'Данные для площадки «'+sourceSite+'»' : KIND_RU[L.capacity_kind]||L.capacity_kind;
            rows.push(['Носитель',L.launcher_short,upper && !upper.startsWith('без ') ? 'Разгонный блок «'+upper+'»' : upper],['Выпускатель',L.deployer_short],
                ['Грузоподъёмность',L.capacity_kg!=null?fmt(L.capacity_kg,0)+' кг':'Нет данных',source],
                ['Занято спутником',L.share_pct!=null?fmt(L.share_pct,L.share_pct<1?2:1)+'%':'Нет данных']);
        }
        group('Выведение на орбиту',rows);
    }
    return {stage,present,stats};
})();
