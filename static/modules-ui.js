// Выбор и история привязаны к экземпляру, включая одинаковые модули в разных гнёздах.
const assemblyTools=(()=>{
    const el=studioEl, studio=viewport.parentElement, tip=el('partTip'), dock=el('partDock');
    const targetDot=el('mountTarget'), controls=el('draftControls'), status=el('partNotice');
    const past=[],future=[],pointers=new Map(),tinted=new Map();
    const idOf=uid=>uid.split('#')[0];
    const hint=studio.querySelector('.hint');
    const originalHint=hint.textContent;
    let selected=null,hovered=null,dragged=null,painted=null,noticeTimer,gesture;
    function label(uid){
        const id=idOf(uid), copies=Object.keys(moduleMeshes).filter(k=>idOf(k)===id);
        return modulesDB[id].name+(copies.length>1?' №'+(copies.indexOf(uid)+1):'');
    }
    function paint(){
        const uid=hovered||selected;
        if(painted===uid)return;
        painted=uid;
        for(const [mat,color] of tinted)mat.emissive.copy(color);
        tinted.clear();
        moduleMeshes[uid]?.traverse(obj=>{
            for(const mat of [].concat(obj.material||[])){
                if(!mat.emissive || tinted.has(mat))continue;
                tinted.set(mat,mat.emissive.clone());
                mat.emissive.add(new THREE.Color(selected===uid ? 0x117d95 : 0x145a70));
            }
        });
        for(const row of el('aboard').querySelectorAll('.component'))row.classList.toggle('picked',row.dataset.uid===uid);
    }
    function hover(uid){
        hovered=uid;
        if(!uid){
            tip.hidden=true;
            viewport.classList.remove('over-part');
        }
        paint();
    }
    function select(uid){
        selected=uid;
        hover(null);
        dock.hidden=!uid;
        studio.classList.toggle('has-part',!!uid);
        if(!uid)return;
        notice('');
        setSpin(false);
        const id=idOf(uid);
        partCatalog.picture(dock.querySelector('img'),id);
        dock.querySelector('strong').textContent=label(uid);
        dock.querySelector('small').textContent=moduleShortStats(modulesDB[id]);
        el('partDetails').setAttribute('aria-label','Характеристики модуля «'+label(uid)+'»');
    }
    el('partDetails').onclick=()=>{if(selected)openModuleInfo(idOf(selected),selected)};
    el('takeOff').onclick=()=>{if(selected)removeModuleByUid(selected)};
    el('closePart').onclick=()=>select(null);
    function notice(message){
        clearTimeout(noticeTimer);
        status.textContent=message;
        if(message)noticeTimer=setTimeout(()=>status.textContent='',2100);
    }
    function snapshot(){
        return Object.keys(moduleMeshes).map(uid=>({uid,slot:moduleMeshes[uid]?.userData.slotIndex}));
    }
    function sync(){
        el('undoPart').disabled=!past.length;
        el('redoPart').disabled=!future.length;
        hint.textContent=installedModules.length?'Нажмите на модуль, чтобы посмотреть характеристики':originalHint;
    }
    function reset(){
        past.length=future.length=0;
        pointers.clear();
        gesture=null;
        select(null);
        drag(null);
        notice('');
        sync();
    }
    function changed(before,message){
        if(before){
            past.push(before);
            if(past.length>50)past.shift();
            future.length=0;
        }
        select(null);
        installedModules=Object.keys(moduleMeshes).map(idOf);
        if(is3DInitialized)requestFit();
        refreshWarehouseBadges();
        updateTelemetry();
        sync();
        notice(message);
    }
    // Не храним геометрию в истории, восстанавливаем только изменившиеся экземпляры.
    function restore(items){
        select(null);
        const keep=new Set(items.map(item=>item.uid));
        for(const uid of Object.keys(moduleMeshes))if(!keep.has(uid))detachInstance(uid);
        const ordered={};
        for(const {uid,slot} of items){
            if(!Object.hasOwn(moduleMeshes,uid))attachInstance(uid,null,false,slot);
            ordered[uid]=moduleMeshes[uid];
        }
        moduleMeshes=ordered;
    }
    function travel(redo){
        const [from,to]=redo?[future,past]:[past,future];
        if(!from.length || dragged)return;
        to.push(snapshot());
        restore(from.pop());
        changed(null,redo?'Действие повторено':'Действие отменено');
    }
    el('undoPart').onclick=()=>travel(false);
    el('redoPart').onclick=()=>travel(true);
    document.addEventListener('keydown',e=>{
        if(e.defaultPrevented || !root.getClientRects().length || document.querySelector('dialog[open]') ||
            e.target.closest('input,textarea,select,[contenteditable]') || e.altKey || dragged)return;
        if(e.ctrlKey||e.metaKey){
            if(e.code!=='KeyZ' && e.code!=='KeyY')return;
            e.preventDefault();
            travel(e.shiftKey||e.code==='KeyY');
        }else if(selected && e.key==='Escape')select(null);
        else if(selected && e.key==='Delete' && !e.repeat)removeModuleByUid(selected);
    });
    // В браузере сохраняется только состав текущего корпуса и номера креплений.
    const saveKey=()=> 'orbit-logic.assembly.v1.'+currentSatelliteType;
    const parts=()=>snapshot().map(({uid,slot})=>({id:idOf(uid),slot}));
    function read(){
        const data=JSON.parse(localStorage.getItem(saveKey()));
        if(!Array.isArray(data)||!data.length)return null;
        const counts=new Map();
        for(const {id,slot} of data){
            if(typeof id!=='string'||!Object.hasOwn(modulesDB,id))return null;
            counts.set(id,(counts.get(id)||0)+1);
            if(counts.get(id)>modulesDB[id].maxCopies)return null;
            if(slot!==undefined && (!Number.isSafeInteger(slot)||slot<0||slot>256))return null;
        }
        return data;
    }
    const save=el('saveParts'), load=el('loadParts'), note=controls.querySelector('small');
    function syncSave(){
        save.disabled=!installedModules.length;
        try{
            const data=read(),same=data && JSON.stringify(data)===JSON.stringify(parts());
            save.disabled=save.disabled||!!same;
            load.disabled=!data||!!same;
            note.textContent=same?'Состав сохранён в этом браузере':data?'Сохранено в этом браузере · '+data.length+' шт.':'Для каждого корпуса своё сохранение в этом браузере';
        }catch{
            load.disabled=true;
            note.textContent='Не удалось прочитать сохранение';
        }
    }
    save.onclick=async()=>{
        try{
            if(localStorage.getItem(saveKey()) && !await missionUI.ask('Обновить сохранение?', 'Текущий состав заменит предыдущую запись для этого корпуса в браузере.', 'Заменить'))return;
            localStorage.setItem(saveKey(),JSON.stringify(parts()));
            notice('Состав сохранён в этом браузере');
            syncSave();
        }catch{note.textContent='Браузер не разрешил сохранить состав'}
    };
    load.onclick=async()=>{
        let data;
        try{data=read()}catch{}
        if(!data)return syncSave();
        const before=snapshot();
        if(before.length && !await missionUI.ask('Загрузить состав?', 'Сохранённые модули заменят текущие. Действие можно отменить.', 'Загрузить'))return;
        restore(data.map(({id,slot})=>({uid:id+'#'+(++instanceSeq),slot})));
        changed(before,'Состав загружен');
    };
    window.addEventListener('storage',e=>{if(e.key===saveKey())syncSave()});
    function hideTarget(){targetDot.hidden=true}
    function drag(id){
        dragged=id;
        hover(null);
        hideTarget();
        if(id)select(null);
        studio.classList.toggle('placing',!!id);
        if(id)hint.textContent='Подведите модуль к подсвеченному креплению';
        else sync();
    }
    function target(e){
        hideTarget();
        if(!dragged||!is3DInitialized)return null;
        const box=viewport.getBoundingClientRect();
        let best=null, limit=24;
        for(const local of freeMounts(dragged,modulesDB[dragged])){
            const v=local.clone().applyMatrix4(satelliteGroup.matrixWorld).project(camera);
            const x=box.width*(1+v.x)/2, y=box.height*(1-v.y)/2;
            const distance=Math.hypot(x+box.left-e.clientX,y+box.top-e.clientY);
            if(distance>=limit)continue;
            limit=distance;
            best=local;
            targetDot.style.left=(viewport.offsetLeft+x)+'px';
            targetDot.style.top=(viewport.offsetTop+y)+'px';
        }
        targetDot.hidden=!best;
        return best;
    }
    function pick(e){
        if(!installedModules.length)return null;
        const box=viewport.getBoundingClientRect();
        mouse.set((e.clientX-box.left)*2/box.width-1,1-(e.clientY-box.top)*2/box.height);
        raycaster.setFromCamera(mouse,camera);
        // Корпус перекрывает детали за ним.
        let obj=raycaster.intersectObjects(satelliteGroup.children,true)[0]?.object;
        while(obj&&!obj.userData.uid)obj=obj.parent;
        return obj?.userData.uid||null;
    }
    function point(e){
        const uid=pick(e);
        hover(uid);
        if(!uid)return;
        viewport.classList.add('over-part');
        if(uid===selected){tip.hidden=true;return}
        tip.textContent=label(uid);
        tip.hidden=false;
        const rect=studio.getBoundingClientRect();
        tip.style.left=Math.max(6,Math.min(e.clientX-rect.left+14,rect.width-tip.offsetWidth-8))+'px';
        tip.style.top=Math.max(5,e.clientY-rect.top-tip.offsetHeight-12)+'px';
    }
    const distance=(a,b)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
    viewport.addEventListener('pointerdown',e=>{
        if(!is3DInitialized||e.button!==0||dragged)return;
        viewport.setPointerCapture(e.pointerId);
        setSpin(false);
        hover(null);
        pointers.set(e.pointerId,e);
        gesture=pointers.size===1?{start:e,uid:pick(e)}:null;
    });
    viewport.addEventListener('pointermove',e=>{
        if(!is3DInitialized||dragged)return;
        const previous=pointers.get(e.pointerId);
        if(!previous){
            if(!pointers.size&&e.pointerType!=='touch')point(e);
            return;
        }
        if(gesture && distance(gesture.start,e)<5)return;
        gesture=null;
        if(pointers.size===1){
            satelliteGroup.rotation.y+=(e.clientX-previous.clientX)*.01;
            satelliteGroup.rotation.x+=(e.clientY-previous.clientY)*.01;
        }else if(pointers.size===2){
            const other=[...pointers.values()].find(p=>p.pointerId!==e.pointerId);
            if(distance(e,other)>1)zoomAssembly(distance(previous,other)/distance(e,other));
        }
        pointers.set(e.pointerId,e);
    });
    viewport.addEventListener('pointerup',e=>{
        if(!pointers.delete(e.pointerId))return;
        if(gesture && distance(gesture.start,e)<5)select(gesture.uid);
        gesture=null;
    });
    viewport.addEventListener('lostpointercapture',e=>{
        if(pointers.delete(e.pointerId))gesture=null;
    });
    viewport.addEventListener('pointerleave',()=>hover(null));
    viewport.addEventListener('dblclick',e=>{
        if(selected && selected===pick(e))removeModuleByUid(selected);
    });
    return {snapshot,changed,reset,select,hover,label,controls,syncSave,drag,dragId:()=>dragged,
        target,hideTarget,paused:()=>!!(dragged||hovered)};
})();
