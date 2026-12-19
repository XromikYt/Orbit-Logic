const studioEl = id => document.getElementById(id);
const root = studioEl('mainScreen');
const views = root.querySelectorAll('[data-panel]');
function chooseView(view) {
    if(view!=='catalog') partCatalog.leave();
    if(view!=='aboard') for(const row of studioEl('aboard').children) row.resetHighlight?.();
    root.dataset.view = view;
    for (const tab of views) tab.setAttribute('aria-pressed',String(tab.dataset.panel===view));
}
views.forEach(tab=>tab.onclick=()=>chooseView(tab.dataset.panel));
matchMedia('(max-width: 930px)').addEventListener('change',e=>{
    if(!e.matches && root.dataset.view==='data') chooseView('catalog');
});
function setSpin(value){
    autoRotate=value;
    studioEl('rotate').setAttribute('aria-pressed',String(value));
}
function startStudio(type){
    chooseView(new URLSearchParams(location.search).get('panel')==='requirements'?'requirements':'catalog');
    studioEl('hull').textContent={cubesat:'CubeSat',cylindrical:'Цилиндр',spherical:'Сфера'}[type];
    setSpin(!matchMedia('(prefers-reduced-motion: reduce)').matches);
    root.querySelectorAll('aside').forEach(panel=>panel.scrollTop=0);
    root.classList.toggle('fallback',!is3DInitialized);
    if(!is3DInitialized) studioEl('satellite3d').textContent='3D недоступно. Сборка работает через каталог.';
}

studioEl('rotate').onclick=()=>setSpin(!autoRotate);
studioEl('closer').onclick=()=>zoomAssembly(.86);
studioEl('farther').onclick=()=>zoomAssembly(1.16);
studioEl('fit').onclick=()=>centerAssembly();
studioEl('mdRemove').onclick=()=>{
    const uid=moduleInfoUid || Object.keys(moduleMeshes).reverse().find(key=>key.split('#')[0]===moduleInfoId);
    if(uid) removeModuleByUid(uid);
    if(moduleInfoUid) closeModuleInfo();
};
function wireCard(card,mod){
    const info=card.querySelector('.module-info-btn');
    info.textContent='';
    info.setAttribute('aria-label','О модуле «'+mod.name+'»');
    const add=document.createElement('button');
    add.className='quick';
    add.textContent='+';
    add.title='Установить '+mod.name;
    add.setAttribute('aria-label',add.title);
    add.onclick=()=>installModule(mod.id);
    card.append(add);
    partCatalog.wire(card,mod);
}
function updateManifest(){
    const list=studioEl('aboard');
    studioEl('qty').textContent=installedModules.length;
    studioEl('toOrbit').disabled=!installedModules.length;
    for(const row of list.children) row.resetHighlight?.();
    list.replaceChildren();
    if(!installedModules.length) list.textContent='Пока нет модулей. Добавьте первый из каталога.';
    list.prepend(studioEl('draftControls') || assemblyTools.controls);
    assemblyTools.syncSave();
    for(const uid of Object.keys(moduleMeshes)){
        const id=uid.split('#')[0], m=modulesDB[id];
        const row=document.createElement('div');
        row.className='component';
        const about=document.createElement('button');
        row.dataset.uid=uid;
        about.textContent=assemblyTools.label(uid);
        about.onclick=()=>openModuleInfo(id,uid);
        const remove=document.createElement('button');
        remove.textContent='Снять';
        remove.setAttribute('aria-label','Снять '+about.textContent);
        remove.onclick=()=>removeModuleByUid(uid);
        const img=new Image();
        partCatalog.picture(img,id);
        img.alt='';
        row.append(img,about,remove);
        row.onmouseenter=row.onfocusin=()=>assemblyTools.hover(uid);
        row.resetHighlight=row.onmouseleave=row.onfocusout=()=>assemblyTools.hover(null);
        list.append(row);
    }
}
const viewport=studioEl('satellite3d');
new ResizeObserver(()=>{
    if(is3DInitialized && viewport.clientWidth){
        resize3D();
        requestFit();
    }
}).observe(viewport);
window.addEventListener('load',()=>{
    const type=new URLSearchParams(location.search).get('type');
    if(['cubesat','cylindrical','spherical'].includes(type))selectSatelliteType(type);
});


studioEl('goChecks').onclick=()=>{chooseView('requirements');studioEl('requirements').scrollTop=0;};
