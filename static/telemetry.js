// Все показатели берём из единого расчёта computeTelemetry.
const instruments=(()=>{
    const byId=id=>document.getElementById(id);
    const dialog=byId('mathDialog');
    const tabs=dialog.querySelectorAll('[data-formula]');
    const kg=x=>fmt(x,3)+' кг';
    const fuel=x=>x>0 && x<1 ? fmt(1000*x,1)+' г' : kg(x);
    const power=x=>fmt(x,Math.abs(x)<.1?3:1)+' Вт';
    const wh=x=>fmt(x,2)+' Вт·ч';
    const signed=x=>(x>0?'+':'')+power(x);
    const fill=(id,ratio)=>{
        byId(id).style.width=(100*Math.min(1,Math.max(0,ratio)))+'%';
    };
    let orbit,t;
    function render(key,data){
        orbit=key;
        t=data;
        const empty=t.count===0;
        function state(id,bad){
            byId(id).dataset.state=empty?'empty':bad?'bad':'ok';
        }
        state('teleMass',t.overLimit);
        state('teleEnergy',t.balance<0);
        state('teleBattery',!t.batteryOk);
        const advice=(id,show,text)=>{
            byId(id).hidden=!show;
            byId(id).textContent=show?text:'';
        };
        advice('powerAdvice',!empty && t.balance<0,t.pAvg>0?
            'Не хватает '+power(-t.balance)+'. Добавьте панель или снизьте потребление.':
            'Установите солнечную панель для питания спутника.');
        advice('batteryAdvice',!empty && !t.batteryOk,t.capacity>0?
            'Для полёта в тени не хватает '+wh(t.needCap-t.capacity)+'.':
            'Установите аккумулятор для работы в тени Земли.');
        setText('totalMass',kg(t.wetMass));
        setText('massLimit','Лимит '+kg(t.limit));
        byId('massLimit').dataset.limit='/ '+kg(t.limit);
        setText('dryMass',kg(t.dryMass));
        setText('fuelMass',fuel(t.fuel));
        const massScale=Math.max(t.wetMass,t.limit);
        fill('massBar',t.dryMass/massScale);
        fill('fuelBar',t.fuel/massScale);
        byId('massAlert').hidden=!t.overLimit;
        setText('massAlert',t.overLimit?'Превышение на '+fuel(t.wetMass-t.limit):'');
        const peak=Math.max(t.load,t.pAvg,1e-9);
        setText('totalEnergy',signed(t.balance));
        setText('powerStatus',empty?'Только платформа':t.balance<0?'Дефицит':t.balance>0?'Запас мощности':'Баланс');
        setText('solarPower',power(t.pAvg));
        setText('busDraw',power(t.load));
        fill('energyBar',t.pAvg/peak);
        fill('loadBar',t.load/peak);
        setText('eclipseInfo','В тени '+fmt(t.eclipseMin)+' мин');
        setText('batteryInfo',wh(t.capacity));
        setText('batteryNeed',wh(t.needCap));
        setText('batteryStatus',!t.capacity?'Нет батареи':t.batteryOk?'Ёмкости хватит':'Не хватает');
        fill('batteryBar',t.needCap>0?t.capacity/t.needCap:0);
        setText('orbitalVelocity',fmt(t.velocity,2)+' км/с');
        setText('orbitalPeriod',periodText(t.periodMin));
        setText('totalModules',t.count);
    }

    function explain(topic){
        const body=byId('mathSteps');
        body.replaceChildren();
        const preset=orbitPresets[orbit];
        const radius=(R_EARTH+preset.height)/1000;
        const shadow=fmt(t.shadow*100,2)+'%';
        setText('mathContext',CLASS_RU[currentSatelliteType]+' · '+orbit+' · '+fmt(preset.height/1000)+' км');
        tabs.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.formula===topic)));
        function step(title,expression,caption){
            const section=document.createElement('section');
            section.append(el('h3','',title),el('div','equation',expression),el('p','',caption));
            body.append(section);
        }
        if(topic==='mass'){
            const isp=Math.max(300,...installedModules.map(id=>modulesDB[id].isp||0));
            const total=installedModules.map(id=>fmt(modulesDB[id].mass,3)).join(' + ');
            step('Сухая масса',total?total+' = '+kg(t.dryMass):'0 кг',
                'Сумма масс установленных модулей. В этой модели масса пустого корпуса отдельно не учитывается.');
            step('Топливо для манёвров',t.fuel?
                fmt(t.dryMass,3)+' × (exp('+preset.dv+' / ('+fmt(isp)+' × '+fmt(G0,5)+')) − 1) ≈ '+fuel(t.fuel):'0 кг',
                t.fuel?'По формуле Циолковского. Запас скорости для '+orbit+' равен '+preset.dv+' м/с. В расчёте используется удельный импульс '+fmt(isp)+' с.':
                'Двигатель не установлен. Топливо для манёвров не добавляется.');
            step('Стартовая масса',kg(t.dryMass)+' + '+fuel(t.fuel)+' ≈ '+kg(t.wetMass),
                (t.overLimit?'Лимит превышен на ':'До лимита остаётся ')+fuel(Math.abs(t.limit-t.wetMass))+'. Шкала показывает сухую массу и топливо относительно лимита '+kg(t.limit)+'.');
        }else if(topic==='energy'){
            step('Средняя выработка за виток',fmt(t.area,3)+' × '+SOLAR_CONSTANT+' × '+fmt(EFFICIENCY,2)+' × '+fmt(POINTING,2)+' × (1 − '+shadow+') ≈ '+power(t.pAvg),
                'Площадь панелей в м² умножаем на солнечный поток в Вт/м², КПД, коэффициент наведения и долю витка на свету.');
            const base=busPower[currentSatelliteType];
            step('Потребление',power(base)+' + '+power(t.load-base)+' = '+power(t.load),
                'Сама платформа расходует '+power(base)+'. Остальное потребляют установленные модули.');
            step('Баланс мощности',power(t.pAvg)+' − '+power(t.load)+' ≈ '+signed(t.balance),
                t.balance<0?'Выработки не хватает. Добавьте солнечные панели или снимите часть потребителей.':'Выработка покрывает среднюю нагрузку. Для полёта в тени нужна ещё и батарея.');
        }else if(topic==='battery'){
            step('Время в тени Земли',fmt(t.periodMin,2)+' мин × '+shadow+' ≈ '+fmt(t.eclipseMin,2)+' мин',
                'Используем наиболее длинное затмение для круговой орбиты. Доля витка в тени зависит от высоты.');
            const eclipseWh=t.load*t.eclipseMin/60;
            step('Энергия на время затмения',power(t.load)+' × '+fmt(t.eclipseMin,2)+' мин / 60 ≈ '+wh(eclipseWh),
                'В тени панели не дают энергии. Нагрузку полностью питает аккумулятор.');
            step('Необходимая ёмкость',wh(eclipseWh)+' × '+fmt(BATTERY_MARGIN,2)+' / '+fmt(BATTERY_DOD,2)+' ≈ '+wh(t.needCap),
                'Учитываем запас 25% и допустимый разряд до 80%. Установлено '+wh(t.capacity)+'. Шкала показывает, какая часть потребности обеспечена, а не текущий заряд.');
        }else{
            step('Радиус круговой орбиты',fmt(R_EARTH/1000)+' + '+fmt(preset.height/1000)+' = '+fmt(radius)+' км',
                'К радиусу Земли прибавляем высоту полёта. В формулах ниже радиус r берём в метрах.');
            step('Орбитальная скорость','v = √(μ / r) ≈ '+fmt(t.velocity,2)+' км/с',
                'Гравитационный параметр Земли μ в модели равен '+fmt(MU/1e14,3)+' × 10¹⁴ м³/с².');
            step('Период обращения','T = 2π × √(r³ / μ) ≈ '+fmt(t.periodMin,2)+' мин',
                'Один оборот вокруг Земли занимает '+periodText(t.periodMin)+'.');
            step('Доля витка в тени','arcsin('+fmt(R_EARTH/1000)+' / '+fmt(radius)+') / π ≈ '+shadow,
                'Для оценки максимального времени в тени Солнце считается лежащим в плоскости орбиты.');
        }
        dialog.scrollTop=0;
    }
    tabs.forEach(b=>b.onclick=()=>explain(b.dataset.formula));
    byId('mathOpen').onclick=()=>{
        if(!t)return;
        explain('mass');
        dialog.showModal();
    };
    dialog.addEventListener('click',event=>{
        if(event.target!==dialog)return;
        const r=dialog.getBoundingClientRect();
        if(event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom)dialog.close();
    });

    // Отдельная ссылка на демонстрацию макета. Обычная сборка стартует пустой.
    let demo=new URLSearchParams(location.search).get('demo')==='telemetry';
    function preview(type){
        if(!demo || type!=='cubesat')return;
        demo=false;
        for(const id of ['panel_small','battery_li','antenna_uhf','gps_mod','engine_ion'])installModule(id);
        if(matchMedia('(max-width:930px)').matches)chooseView('data');
    }
    return {render,preview};
})();

