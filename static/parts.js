const partCatalog=(()=>{
    const search=studioEl('partSearch'),type=studioEl('partType'),need=studioEl('partNeed');
    const panel=studioEl('warehouseColumn'),list=studioEl('partList'),empty=studioEl('noParts');
    const narrowed=panel.querySelector('.catalog-filter');
    let filter=null,checks=[],orbit='',dragging=false,markers;
    const normalize=s=>s.toLowerCase().replaceAll('ё','е').replace(/[^а-яa-z0-9]/g,'');
    const missing=id=>checks.filter(c=>!c.ok && c.available.includes(id));
    const deps=m=>(m.requires||[]).filter(role=>!installedModules.some(id=>modulesDB[id].role===role));
    const needed=()=>need.getAttribute('aria-pressed')==='true';
    function picture(img,id){
        img.onerror=()=>{img.onerror=null;img.src=modulesDB[id].image};
        img.src='img/previews/'+currentSatelliteType+'-'+id+'.webp';
    }
    function clear(){
        filter=null;
        search.value='';
        type.value='';
        need.setAttribute('aria-pressed','false');
        narrowed.hidden=true;
    }
    function reset(){
        hideMounts();
        type.replaceChildren(new Option('Все разделы',''));
        for(const cat of CATALOG.categories){
            if(Object.values(modulesDB).some(m=>m.cat===cat.id)){
                type.add(new Option(cat.label.replace(/^\S+ /,''),cat.id));
            }
        }
        checks=[];
        clear();
        panel.scrollTop=0;
    }
    function apply(fromControl=false){
        hideMounts();
        const q=search.value.split(/\s+/).map(normalize).filter(Boolean);
        let total=0;
        for(const section of list.children){
            let found=0;
            for(const card of section.querySelectorAll('.module-card')){
                const id=card.dataset.module,m=modulesDB[id];
                const matches=(!filter || filter.available.includes(id)) &&
                    (!type.value || m.cat===type.value) &&
                    q.every(term=>card.dataset.keywords.includes(term)) &&
                    (!needed() || missing(id).length>0);
                card.hidden=!matches;
                if(matches)found++;
            }
            section.hidden=!found;
            section.querySelector('h3').dataset.count=found;
            if(found && fromControl && section.querySelector('.category-content.collapsed')){
                toggleCategory(section.querySelector('.category-header'));
            }
            total+=found;
        }
        empty.hidden=total>0;
        empty.querySelector('strong').textContent=needed()&&!checks.some(c=>!c.ok && c.available.length)
            ?'Дополнительные модули не нужны':'Модули не найдены';
        if(fromControl)panel.scrollTop=0;
    }
    function match(check){
        chooseView('catalog');
        clear();
        filter=check;
        narrowed.hidden=false;
        narrowed.querySelector('strong').textContent=check.title;
        apply(true);
        narrowed.querySelector('button').focus({preventScroll:true});
    }
    function leave(){
        hideMounts();
        if(filter){clear();apply(true)}
    }
    search.oninput=type.onchange=()=>apply(true);
    need.onclick=()=>{
        need.setAttribute('aria-pressed',String(!needed()));
        apply(true);
    };
    narrowed.querySelector('button').onclick=empty.querySelector('button').onclick=()=>{
        clear();apply(true);
    };
    function update(key,items){
        if(orbit!==key && filter)clear();
        orbit=key;
        checks=items;
        need.textContent='Нужны для '+key;
        for(const card of list.querySelectorAll('.module-card')){
            const id=card.dataset.module,m=modulesDB[id],status=card.querySelector('.partStatus');
            const count=installedModules.filter(x=>x===id).length;
            const required=missing(id);
            const blocked=deps(m).length>0;
            const label=required.some(c=>c.options.length===1)?'Требуется для '+key:
                required.length?'На выбор для '+key:'';
            status.textContent=blocked?'Нужна антенна':label;
            card.dataset.need=blocked?'blocked':required.length?(required.some(c=>c.options.length===1)?'required':'choice'):'none';
            status.classList.toggle('blocked',blocked);
            if(count){
                const badge=el('span','partCount',count+' из '+m.maxCopies);
                badge.title='Установлено';
                status.prepend(badge);
            }
            const plus=card.querySelector('.quick');
            plus.title=plus.disabled?'Установлен максимум':'Установить '+m.name;
            plus.textContent=plus.disabled?'✓':'+';
            card.draggable=!plus.disabled;
        }
        apply();
    }
    function detail(id,count){
        const m=modulesDB[id],tags=studioEl('mdTags');
        tags.replaceChildren();
        const required=[],alternatives=[];
        for(const key of ALLOWED_ORBITS[currentSatelliteType]){
            const rules=Object.values(CATALOG.orbit_requirements[key]||{}).filter(ids=>ids.includes(id));
            if(m.capacity>0 || rules.some(ids=>ids.filter(x=>modulesDB[x]).length===1))required.push(key);
            else if(rules.length)alternatives.push(key);
        }
        if(required.length)tags.append(el('span','module-tag need','Требуется для '+required.join(', ')));
        if(alternatives.length)tags.append(el('span','module-tag need','Один из вариантов для '+alternatives.join(', ')));
        if(m.requires?.includes('antenna')){
            const blocked=deps(m).length>0;
            tags.append(el('span','module-tag '+(blocked?'warn':'need'),blocked?'Требуется антенна':'Антенна установлена'));
        }
        const impact=studioEl('partImpact');
        impact.replaceChildren();
        const max=count>=m.maxCopies;
        const t=computeTelemetry(currentSatelliteType,max?installedModules:[...installedModules,id],modulesDB,orbit);
        impact.append(el('strong','',max?'Текущая сборка':'После установки'));
        const values=el('div','forecast');
        values.append(el('span',t.overLimit?'limit':'',fmt(t.wetMass,2)+' / '+t.limit+' кг'),
            el('span',t.balance<0?'limit':'',(t.balance>=0?'+':'')+fmt(t.balance)+' Вт'));
        impact.append(values);
        if(t.overLimit)impact.append(el('small','limit','Превышен лимит массы'));
    }
    function hideMounts(){
        if(markers)markers.visible=false;
    }
    function showMounts(id){
        hideMounts();
        if(!is3DInitialized || !window.freeMounts || !modulesDB[id])return;
        if(installedModules.filter(x=>x===id).length>=modulesDB[id].maxCopies)return;
        const points=freeMounts(id,modulesDB[id]);
        if(!points.length)return;
        if(!markers){
            const c=document.createElement('canvas');c.width=c.height=64;
            const ctx=c.getContext('2d');
            ctx.fillStyle='#063337';ctx.strokeStyle='#9dffe5';ctx.lineWidth=5;
            ctx.shadowColor='#08dcb6';ctx.shadowBlur=6;
            ctx.beginPath();ctx.arc(32,32,25,0,Math.PI*2);ctx.fill();ctx.stroke();
            ctx.shadowBlur=0;ctx.strokeStyle="#ffffff";ctx.beginPath();ctx.moveTo(20,32);ctx.lineTo(44,32);ctx.moveTo(32,20);ctx.lineTo(32,44);ctx.stroke();
            markers=new THREE.Points(new THREE.BufferGeometry(),new THREE.PointsMaterial({
                map:new THREE.CanvasTexture(c),size:23,sizeAttenuation:false,transparent:true,depthWrite:false,depthTest:false
            }));
            markers.renderOrder=10;
            markers.frustumCulled=false;
            scene.add(markers);
        }
        const attr=markers.geometry.getAttribute('position');
        if(!attr || attr.count<points.length){
            markers.geometry.dispose();
            markers.geometry=new THREE.BufferGeometry().setFromPoints(points);
        }else{
            points.forEach((v,i)=>attr.setXYZ(i,v.x,v.y,v.z));
            attr.needsUpdate=true;
        }
        markers.geometry.setDrawRange(0,points.length);
        markers.visible=true;
    }
    function orient(){
        if(markers?.visible)markers.quaternion.copy(satelliteGroup.quaternion);
    }
    function wire(card,m){
        card.dataset.keywords=normalize([m.name,m.id,CATALOG.roles[m.role],type.querySelector('option[value="'+m.cat+'"]')?.textContent].join(' '));
        card.onmouseenter=()=>{if(!dragging)showMounts(m.id)};
        card.onmouseleave=()=>{if(!dragging)hideMounts()};
        card.onfocusin=()=>showMounts(m.id);
        card.onfocusout=()=>{if(!dragging)hideMounts()};
        card.ondragstart=()=>{dragging=true;assemblyTools.drag(m.id);showMounts(m.id)};
        card.ondragend=()=>{dragging=false;assemblyTools.drag(null);hideMounts()};
    }
    return {picture,reset,update,match,leave,detail,wire,orient};
})();
