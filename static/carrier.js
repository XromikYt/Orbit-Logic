// Панель сведений не меняет выбранную ракету и выпускатель.
const carrierView=(()=>{
    const at=id=>document.getElementById(id);
    const screen=at('carrierScreen'), sheet=at('baySheet'), close=sheet.querySelector('.sheet-close');
    const body=at('sheetBody'), narrow=matchMedia('(max-width:950px)');
    const tabs=screen.querySelectorAll('[data-bay]'), links=screen.querySelectorAll('[data-sheet]');
    const alertText=el('p','bay-alert','');
    screen.querySelector('.bay-switch').append(alertText);
    const compare=el('button','bay-link','Сравнить носители');
    compare.type='button';
    compare.id='compareFallback';
    compare.hidden=true;
    at('rocketTools').before(compare);
    compare.onclick=()=>{
        renderRocketData(null);
        sync();
        show('rocketData',at('specButton'));
    };
    let page='rocket', topic=null, returnTo=null;
    function panels(){
        const mobile=narrow.matches;
        for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab.dataset.bay===page));
        at('bayRocket').hidden=mobile && page!=='rocket';
        at('bayRelease').hidden=mobile && page!=='release';
        at('bayRocket').inert=mobile && !!topic;
        at('bayRelease').inert=!!topic;
        screen.dataset.page=page;
        for(const link of links){
            link.setAttribute('aria-expanded',String(link.dataset.sheet===topic));
            link.setAttribute('aria-controls','baySheet');
        }
    }
    function dismiss(focus=true){
        const wasOpen=topic!==null;
        topic=null;
        sheet.hidden=true;
        panels();
        if(focus && wasOpen && returnTo?.getClientRects().length)returnTo.focus({preventScroll:true});
    }
    function sync(){
        const single=!!at('rocketData').querySelector('.rk-head');
        compare.hidden=!single || rocketsReady();
        const title=single?'Характеристики':'Сравнить носители';
        at('specButton').textContent=title;
        if(topic==='rocketData')at('sheetTitle').textContent=title;
        if(rocketsReady()){
            at('rocketAllBtn').setAttribute('aria-pressed',String(RocketScene.mode==='all'));
            at('rocketStagesBtn').setAttribute('aria-pressed',String(RocketScene.exploded));
        }
    }
    function show(key,from){
        topic=key;
        returnTo=from;
        sheet.hidden=false;
        for(const child of body.children)child.hidden=child.id!==key;
        at('sheetTitle').textContent={rocketData:at('specButton').textContent,releaseFacts:'Выпускатель',carrierRules:'Правила запуска'}[key];
        panels();
        body.scrollTop=0;
        close.focus({preventScroll:true});
        if(narrow.matches)screen.scrollTop=innerHeight>=510 ? 0 : Math.max(0,sheet.getBoundingClientRect().top-screen.getBoundingClientRect().top+screen.scrollTop-10);
    }
    for(const link of links)link.onclick=()=>topic===link.dataset.sheet?dismiss():show(link.dataset.sheet,link);
    for(const tab of tabs)tab.onclick=()=>{page=tab.dataset.bay;dismiss(false);screen.scrollTop=0};
    close.onclick=()=>dismiss();
    document.addEventListener('keydown',e=>{
        if(e.key==='Escape' && topic && screen.getClientRects().length && !document.querySelector('dialog[open]')){
            e.preventDefault();dismiss();
        }
    });
    narrow.addEventListener('change',panels);
    function start(){
        page='rocket';
        dismiss(false);
        const name=document.querySelector('.hull-card[data-type="'+currentSatelliteType+'"] h2').textContent;
        const path=el('strong','',[siteName(),selectedOrbit].filter(Boolean).join(' → '));
        at('carrierIntro').replaceChildren(path,el('span','',name+' · '+fmt(carrierMass,3)+' кг'));
    }
    function stage(row){
        if(topic!=='rocketData')show('rocketData',at('rocketStagesBtn'));
        requestAnimationFrame(()=>{
            if(topic==='rocketData'&&row.isConnected)body.scrollTop+=row.getBoundingClientRect().top-body.getBoundingClientRect().top-10;
        });
    }
    function summary(box){
        const l=LAUNCH.launchers[selectedLauncher],d=LAUNCH.deployers[selectedDeployer];
        const rec=l?.orbits[selectedOrbit];
        const warnings=[];
        if(!d.fits.includes(currentSatelliteType))warnings.push('Выпускатель не подходит для корпуса.');
        else if(carrierMass>d.max_mass_kg)warnings.push('Превышен лимит массы выпускателя.');
        if(l && !rec)warnings.push('Носитель не выводит на '+selectedOrbit+'.');
        if(rec?.capacity_kg!=null && carrierMass>rec.capacity_kg)warnings.push('Масса выше грузоподъёмности.');
        alertText.hidden=!warnings.length;
        alertText.textContent=warnings.join(' ');
        box.classList.toggle('has-warning',warnings.length>0);
        const launch=at('carrierFlyBtn');
        launch.classList.toggle('launch-warning',!!l && warnings.length>0);
        launch.dataset.tip=warnings.length?warnings.join(' '):'Запустить спутник';
        const status=el('div',l?'bay-line':'bay-line pending');
        status.append(el('strong','',l?.short||'Выберите носитель'),el('span','',l?d.short:'Выпускатель — '+d.short));
        box.replaceChildren(status);
        if(warnings.length)box.append(el('p','',warnings.join(' ')));
    }
    return {start,stage,sync,summary};
})();
