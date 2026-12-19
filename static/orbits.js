// Сравнение использует высоты, телеметрию и проверки из конструктора.
const orbitView=(()=>{
    const byId=id=>document.getElementById(id);
    const screen=byId('orbitScreen'),diagram=byId('orbitDiagram');
    const before=byId('beforeEarth'),behind=byId('behindEarth');
    const forecast=byId('telemetryOrbitSelect');
    const shortView=matchMedia('(max-width:640px)');
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const degrees=Math.PI/180, tilt=-19*degrees, projection=Math.sin(.54);
    const minutesPerSecond=10;
    let scaled=false,paused=motion.matches,visible=false,frame=0,last=0;
    const example=new URLSearchParams(location.search).get('demo');
    const launchDemo=example==='launch'||example==='failure';
    let demo=launchDemo||example==='orbits'||example==='sites'||example==='carrier';

    function svg(tag,attrs,parent){
        const node=document.createElementNS(diagram.namespaceURI,tag);
        for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
        parent.append(node);
        return node;
    }
    function arc(parent,front,key){
        const path=svg('g',{'data-orbit':key,class:'flight-path',transform:'rotate(-19)'},parent);
        const d='M-1 0 A1 1 0 0 '+(front?0:1)+' 1 0';
        svg('path',{d,class:'orbit-light','vector-effect':'non-scaling-stroke'},path);
        svg('path',{d,class:'orbit-stroke','vector-effect':'non-scaling-stroke'},path);
        svg('path',{d,class:'orbit-hit','vector-effect':'non-scaling-stroke'},path);
        return path;
    }
    const tracks=[...byId('orbitChoices').children].map((card,i)=>{
        const key=card.dataset.orbit;
        const back=arc(behind,false,key),front=arc(before,true,key);
        const label=svg('g',{'data-orbit':key,class:'orbit-tag'},byId('orbitLabels'));
        const side=i===0?-1:1;
        const stem=svg('g',{class:'signal',transform:'scale('+side+' 1)'},label);
        // Маркер, линия-выноска и текст работают как одна цель, в том числе при касании.
        svg('path',{d:'M-10 6 V-19 L13 -49 H85 V-11 H32 L9 10 Z',fill:'transparent'},stem);
        svg('path',{d:'M0 0 L17 -17 H80',class:'lead'},stem);
        svg('path',{d:'M17 -17 V-44 H71 L80 -35 V-17 Z',class:'tag-plate'},stem);
        svg('text',{x:side*48,y:-25,'text-anchor':'middle'},label).textContent=key;
        svg('circle',{r:17,class:'tag-hit'},label);
        svg('circle',{r:10,class:'tag-lock'},label);
        svg('circle',{r:11,class:'tag-pulse'},label);
        svg('circle',{r:4,class:'tag-core'},label);
        const dot=svg('g',{'data-orbit':key,class:'orbit-point'},before);
        svg('circle',{r:11,opacity:'.14'},dot);
        svg('circle',{r:3.2,stroke:'#f9fdff','stroke-width':1.5},dot);
        const nodes=[front,back,label,dot];
        const activate=()=>{if(!card.disabled)selectOrbit(key)};
        const emphasis=value=>{
            for(const node of nodes)node.classList.toggle('pointed',value);
            card.classList.toggle('pointed',value);
        };
        for(const node of [card,front,back,label]){
            node.addEventListener('click',activate);
            node.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch'&&!card.disabled)emphasis(true)});
            node.addEventListener('pointerleave',()=>emphasis(false));
        }
        card.onfocus=()=>{if(card.matches(':focus-visible'))emphasis(true)};
        card.onblur=()=>emphasis(false);
        return {key,card,nodes,front,back,label,dot,angle:[50,146,304][i]*degrees,emphasis};
    });
    function xy(r,a){
        const x=r*Math.cos(a),y=r*projection*Math.sin(a);
        return 'translate('+(x*Math.cos(tilt)-y*Math.sin(tilt))+','+(x*Math.sin(tilt)+y*Math.cos(tilt))+')';
    }
    function move(track){
        const layer=Math.sin(track.angle)>0?before:behind;
        if(track.dot.parentNode!==layer)layer.append(track.dot);
        track.dot.setAttribute('transform',xy(track.radius,track.angle));
    }
    function layout(real){
        if(!tracks[0].data)return;
        scaled=real;
        byId('diagramMode').setAttribute('aria-pressed',String(!real));
        byId('scaleMode').setAttribute('aria-pressed',String(real));
        const maxRadius=R_EARTH+Math.max(...tracks.map(tr=>orbitPresets[tr.key].height));
        const unit=304/maxRadius;
        byId('orbitEarth').setAttribute('transform','scale('+(real?R_EARTH*unit:136)+')');
        tracks.forEach((tr,i)=>{
            const r=real?(R_EARTH+orbitPresets[tr.key].height)*unit:[178,236,304][i];
            tr.radius=r;
            for(const arc of [tr.front,tr.back])arc.setAttribute('transform','rotate(-19) scale('+r+' '+r*projection+')');
            const point=xy(r,[169,319,56][i]*degrees);
            tr.label.setAttribute('transform',point+' scale('+(shortView.matches?1.32:1)+')');
            move(tr);
        });
    }
    function loop(now){
        const dt=last?Math.min((now-last)/1000,.08):0;
        last=now;
        flightEarth.advance(dt*minutesPerSecond,tracks[2].data.periodMin,now);
        for(const tr of tracks){
            if(tr.card.disabled)continue;
            tr.angle=(tr.angle-dt*minutesPerSecond*2*Math.PI/tr.data.periodMin)%(Math.PI*2);
            move(tr);
        }
        frame=requestAnimationFrame(loop);
    }
    function sync(){
        if(frame)cancelAnimationFrame(frame);
        frame=last=0;
        if(!paused&&visible&&!document.hidden&&tracks[0].data)frame=requestAnimationFrame(loop);
        const pause=byId('orbitPause');
        pause.dataset.paused=String(paused);
        pause.title=paused?'Запустить движение':'Приостановить движение';
        pause.setAttribute('aria-label',pause.title);
        byId('orbitTime').textContent=paused?'Пауза':'1 с = '+minutesPerSecond+' мин';
    }
    new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync()}).observe(diagram);
    document.addEventListener('visibilitychange',sync);
    motion.addEventListener('change',()=>{paused=motion.matches;sync()});
    shortView.addEventListener('change',()=>layout(scaled));
    byId('orbitPause').onclick=()=>{paused=!paused;sync()};
    byId('diagramMode').onclick=()=>layout(false);
    byId('scaleMode').onclick=()=>layout(true);
    function update(){
        const key=selectedOrbit||forecast.value;
        for(const tr of tracks){
            const active=selectedOrbit===tr.key;
            tr.card.classList.toggle('selected',active);
            tr.card.setAttribute('aria-pressed',String(active));
            for(const node of tr.nodes)node.classList.toggle('active-track',active);
        }
        screen.dataset.target=key;
        byId('flyBtn').disabled=!selectedOrbit;
        const {data:t}=tracks.find(tr=>tr.key===key);
        byId('forecastLabel').textContent='Расчёт для '+key;
        byId('flightMass').textContent=fmt(t.wetMass,3)+' кг';
        byId('flightMass').classList.toggle('bad',t.overLimit);
        byId('flightPower').textContent=(t.balance>0?'+':'')+fmt(t.balance,Math.abs(t.balance)<.1?3:1)+' Вт';
        byId('flightPower').classList.toggle('bad',t.balance<0);
        byId('flightShadow').textContent=fmt(t.eclipseMin)+' мин';
        byId('reviewOrbit').setAttribute('aria-label','Открыть требования для '+key+' в сборке');
    }
    function open(){
        flightEarth.init();
        const hull=document.querySelector('.hull-card[data-type="'+currentSatelliteType+'"]');
        const name=hull.querySelector('h2').textContent;
        const qty=installedModules.length;
        byId('flightHull').querySelector('img').src=hull.querySelector('img').src;
        byId('flightHull').querySelector('span').textContent=name+' · '+qty+' '+ruPlural(qty,['модуль','модуля','модулей']);
        const allowed=ALLOWED_ORBITS[currentSatelliteType];
        if(!allowed.includes(selectedOrbit))selectedOrbit=null;
        for(const tr of tracks){
            const {key,card,nodes}=tr;
            const data=computeTelemetry(currentSatelliteType,installedModules,modulesDB,key);
            tr.data=data;
            tr.emphasis(false);
            card.disabled=!allowed.includes(key);
            card.classList.toggle('disabled',card.disabled);
            for(const node of nodes)node.classList.toggle('locked-track',card.disabled);
            card.querySelector('[data-var="height"]').textContent=fmt(orbitPresets[key].height/1000,0)+' км';
            card.querySelector('[data-var="period"]').textContent=periodText(data.periodMin);
            card.querySelector('[data-var="speed"]').textContent=fmt(data.velocity,2)+' км/с';
            const checks=preflightChecks(currentSatelliteType,installedModules,key,data);
            const passed=checks.filter(check=>check.ok).length;
            const state=card.querySelector('.track-state');
            state.classList.toggle('all-met',passed===checks.length&&!card.disabled);
            state.textContent=card.disabled?'Недоступна для '+name:'Готовность '+passed+'/'+checks.length;
            card.title=card.disabled?state.textContent:checks.filter(c=>!c.ok).map(c=>c.title).join(', ');
        }
        screen.scrollTop=0;
        layout(scaled);
        update();
        sync();
    }
    byId('reviewOrbit').onclick=()=>{
        backToAssembly();
        chooseView('requirements');
        byId('requirements').scrollTop=0;
        document.querySelector('[data-panel="requirements"]').focus({preventScroll:true});
    };
    forecast.addEventListener('change',()=>{
        if(selectedOrbit&&forecast.value!==selectedOrbit){
            selectedOrbit=null;
            selectedSite=null;
        }
    });
    function preview(type){
        if(!demo)return;
        demo=false;
        const samples={
            cylindrical:['panel_large','battery_nih2','antenna_comm','camera_hd'],
            cubesat:['panel_small','battery_li','antenna_uhf','gps_mod'],
            spherical:['panel_flex','battery_agzn','antenna_dipole','radiometer','engine_resisto']
        };
        for(const id of samples[type])installModule(id);
        assemblyTools.reset();
        showOrbitScreen();
        // Только прямая ссылка для просмотра макета космодромов.
        if(example==='carrier'||launchDemo){
            selectOrbit('LEO');
            const visit=missionNav.visit;
            loadLaunchers().then(data=>{
                if(visit===missionNav.visit && data?.cosmodromes?.plesetsk){
                    selectedSite='plesetsk';
                    showCarrierScreen();
                    if(launchDemo&&availableLaunchers().soyuz21b){
                        selectLauncher('soyuz21b');
                        if(example==='failure'){
                            const other=Object.keys(data.deployers).find(id=>!data.deployers[id].fits.includes(type));
                            if(other)selectDeployer(other);
                        }
                        launchSatellite();
                    }
                }
            });
        }else if(example==='sites'){
            selectOrbit('LEO');
            proceedFromOrbit();
        }
    }
    return {open,update,preview};
})();
