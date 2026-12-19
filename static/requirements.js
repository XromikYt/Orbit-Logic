// За одну строку отвечает одна потребность. В частности, установленная
// батарея не закрывает требование, пока её ёмкости не хватает на тень.
function preflightChecks(type, ids, orbitKey, t) {
    if(!CATALOG || !ALLOWED_ORBITS[type]?.includes(orbitKey)) return [];
    const needs=CATALOG.orbit_requirements[orbitKey];
    const batteries=Object.keys(modulesDB).filter(id=>modulesDB[id].capacity>0);
    const rules={panel:needs.panel,battery:needs.battery||batteries,...needs};
    const labels={
        panel:['Солнечная панель','Обеспечивает питание на орбите.'],
        battery:['Аккумулятор','Питает спутник в тени Земли.'],
        antenna:['Антенна','Передаёт данные на Землю.'],
        payload:['Полезная нагрузка','Выберите прибор для работы на орбите.'],
        engine:['Двигатель','Нужен для коррекции орбиты.'],
        orient:['Система ориентации','Удерживает нужное направление.'],
        thermal:['Терморегуляция','Защищает аппарат от перепадов температуры.'],
        sband:['Приёмопередатчик S-диапазона','Обеспечивает радиосвязь на этой орбите.']
    };
    const roles=new Set(ids.map(id=>modulesDB[id].role));
    const checks=Object.entries(rules).map(([key,choices])=>{
        const options=choices.filter(id=>modulesDB[id]);
        const installed=options.filter(id=>ids.includes(id));
        const [title,why]=labels[key]||[CATALOG.requirement_labels[key]||key,''];
        let ok=installed.length>0;
        let detail=ok?installed.map(id=>modulesDB[id].name).join(', '):why;
        if(key==='panel' && ok){
            ok=t.balance>=0;
            detail=ok?'Запас мощности '+fmt(t.balance)+' Вт':'Не хватает '+fmt(-t.balance)+' Вт мощности.';
        }
        if(key==='battery'){
            ok=ok && t.batteryOk;
            detail=fmt(t.capacity)+' из '+fmt(t.needCap)+' Вт·ч для полёта в тени';
            if(ok) detail='Ёмкость '+fmt(t.capacity)+' Вт·ч при необходимых '+fmt(t.needCap)+' Вт·ч';
        }
        if(key==='antenna'){
            const blocked=[...new Set(ids)].filter(id=>modulesDB[id].requires?.some(r=>!roles.has(r)));
            if(blocked.length){
                ok=false;
                detail='Без антенны не работает оборудование — '+blocked.map(id=>modulesDB[id].name).join(', ')+'.';
            }
        }
        const available=options.filter(id=>ids.filter(x=>x===id).length<modulesDB[id].maxCopies);
        if(!ok && !available.length) detail+=' Уменьшите потребление в разделе «Состав».';
        return {key,title,detail,ok,available,options};
    });
    checks.push({key:'mass',title:'Стартовая масса',ok:ids.length>0 && !t.overLimit,
        detail:t.overLimit?'Превышение на '+fmt(t.wetMass-t.limit)+' кг с топливом.':
            fmt(t.wetMass)+' кг из допустимых '+t.limit+' кг',available:[]});
    return checks;
}

function renderRequirements(orbitKey,t){
    const checks=preflightChecks(currentSatelliteType,installedModules,orbitKey,t);
    if(!checks.length) return;
    partCatalog.update(orbitKey,checks);
    const passed=checks.filter(c=>c.ok).length;
    const tally=passed+'/'+checks.length;
    const ready=passed===checks.length;
    const summary=studioEl('goChecks');
    summary.textContent='Готовность '+tally+' →';
    summary.classList.toggle('ready',ready);
    studioEl('reqCount').textContent=tally;
    const remaining = checks.length - passed;
    studioEl('requirements').classList.toggle('ready',ready);
    studioEl('reqSummary').textContent=ready?'Все требования для '+orbitKey+' выполнены':
        'Осталось выполнить '+remaining+' '+ruPlural(remaining,['требование','требования','требований']);
    document.querySelector('[data-panel="requirements"]').classList.toggle('ready',ready);
    if(ready)summary.textContent='Готово '+tally+' →';
    studioEl('reqOrbit').textContent=studioEl('telemetryOrbitSelect').selectedOptions[0].textContent;
    studioEl('reqProgress').style.width=(100*passed/checks.length)+'%';
    studioEl('reqProgress').classList.toggle('ready',ready);
    studioEl('reqList').replaceChildren(...checks.map(check=>{
        const row=document.createElement('li');
        row.dataset.rule=check.key;
        row.className=check.ok?'met':check.key==='mass'&&!t.count?'waiting':'missing';
        const actionable=!check.ok && (check.key!=='mass'||t.count>0);
        const item=document.createElement(actionable?'button':'div');
        const icon=el('span','reqMark',check.ok?'✓':actionable?'!':'–');
        icon.setAttribute('aria-hidden','true');
        const body=el('div','reqText');
        body.append(el('strong','',check.title),el('span','',check.detail));
        item.append(icon,body);
        if(actionable){
            const destination=check.available.length?'Подобрать модуль':'Открыть состав';
            item.title=destination;
            item.setAttribute('aria-label',check.title+'. '+check.detail+' '+destination);
            item.append(el('span','reqArrow','›'));
            item.onclick=()=>check.available.length?partCatalog.match(check):chooseView('aboard');
        }else item.setAttribute('aria-label',check.title+(check.ok?' — выполнено':' — ожидает сборки'));
        row.append(item);
        return row;
    }));
}

