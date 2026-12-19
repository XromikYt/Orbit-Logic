const missionNav = (() => {
    const byId = id => document.getElementById(id);
    const labels = ['Корпус','Сборка','Орбита','Космодром','Носитель','Запуск'];
    const actions = ['resumeBuild','toOrbit','flyBtn','toCarrier','carrierFlyBtn'].map(byId);
    const back = byId('missionBack');
    const status = byId('missionStatus');
    let step = 0, visit = 0, launching = false;
    const steps = labels.map((name,i)=>{
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.innerHTML = '<span class="step-index"><b>'+(i+1)+'</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg></span><span class="step-label">'+name+'</span>';
        button.onclick = ()=>goBack(i);
        item.append(button);
        byId('route').append(item);
        return button;
    });
    function previous(){
        return step===4 && !selectedSite ? 2 : step-1;
    }
    function draw(){
        steps.forEach((button,i)=>{
            const past = i<step && (i!==3 || selectedSite);
            const current = i===step;
            button.disabled=!past || launching;
            button.classList.toggle('passed',Boolean(past));
            if(current) button.setAttribute('aria-current','step');
            else button.removeAttribute('aria-current');
            button.title = (past && !launching?'Вернуться · ':'')+labels[i];
            button.setAttribute('aria-label',(i+1)+'. '+labels[i]+(past?', пройдено':''));
        });
        back.hidden=step===0;
        back.disabled=launching;
        if(step){
            back.title='Назад · '+labels[previous()];
            back.setAttribute('aria-label',back.title);
        }
        actions.forEach((btn,i)=>btn.hidden=step!==i || (i===0 && !currentSatelliteType));
        status.hidden=step!==5;
        back.closest('.mission').classList.toggle('choosing-hull',step===0 && !currentSatelliteType);
        if(step===0){
            byId('typeScreen').scrollTop=0;
            byId('resumeBuild').disabled=!currentSatelliteType;
            document.querySelectorAll('.hull-card').forEach(card=>{
                const selected=card.dataset.type===currentSatelliteType;
                card.classList.toggle('current-hull',selected);
                const action=selected?'Продолжить сборку':'Выбрать';
                card.querySelector('.hull-action').textContent=action;
                card.querySelector('button').setAttribute('aria-label',action+' · '+card.querySelector('h2').textContent);
                const badge=card.querySelector('.hull-current');
                badge.hidden=!selected;
                if(selected){
                    const n=installedModules.length;
                    badge.textContent='В сборке'+(n?' · '+n+' '+ruPlural(n,['модуль','модуля','модулей']):'');
                }
            });
        }
    }
    function enter(next){
        step=next;
        visit++;
        launching=step===5;
        if(launching) status.textContent='Идёт запуск';
        draw();
        if(visit>1) steps[step].closest('nav').focus({preventScroll:true});
    }
    function finish(success){
        launching=false;
        status.textContent=success?'На орбите':'Запуск не удался';
        draw();
    }
    function rememberHull(type){
        const url=new URL(location.href);
        if(type) url.searchParams.set('type',type);
        else url.searchParams.delete('type');
        history.replaceState(null,'',url);
    }
    function resume(){
        if(!currentSatelliteType || step!==0) return;
        byId('typeScreen').style.display='none';
        showAssembly(true);
        resize3D();
    }
    function goBack(target){
        if(launching || target<0 || target>=step) return;
        if(step===5){
            LaunchScene.stop();
            byId('launchScreen').style.display='none';
            if(target===4) return showCarrierScreen();
        }
        if(step===4){
            stopCarrierScenes();
            byId('carrierScreen').style.display='none';
        }
        if(target===3) return Cosmo.open(selectedSite);
        if(step===3) Cosmo.close();
        if(target===2){
            byId('orbitScreen').style.display='flex';
            enter(2);
            return;
        }
        if(target===1) return backToAssembly();
        byId('orbitScreen').style.display='none';
        showAssembly(false);
        byId('typeScreen').style.display='flex';
        enter(0);
    }
    back.onclick=()=>goBack(previous());
    byId('route').parentElement.tabIndex=-1;
    enter(0);
    return {enter,finish,rememberHull,resume,get visit(){return visit}};
})();
