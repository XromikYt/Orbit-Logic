// Неподвижный фон перерисовывается только при изменении размеров сцены.
const studioView = (() => {
    const studio = document.querySelector('.studio');
    const stars = document.getElementById('starField');
    const axes = document.getElementById('axisView');
    const expand = document.getElementById('expandView');
    function paintSky(){
        const width=studio.clientWidth, height=studio.clientHeight;
        if(!width || !height || studio.closest('.fallback')) return;
        const ratio=Math.min(2,window.devicePixelRatio || 1);
        stars.width=Math.round(width*ratio);
        stars.height=Math.round(height*ratio);
        const ctx=stars.getContext('2d');
        ctx.scale(ratio,ratio);
        let seed=34157;
        const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
        const count=Math.floor(width*height/400);
        for(let i=0;i<count;i++){
            const x=rand()*width, y=rand()*height;
            const size=rand()**7;
            const color=rand()<.16?'#ffebcc':rand()<.4?'#b3d5ff':'#f1f7ff';
            ctx.fillStyle=color;
            ctx.globalAlpha=.12+size*.66;
            if(size>.975){
                const halo=ctx.createRadialGradient(x,y,0,x,y,5);
                halo.addColorStop(0,'#83bdff60');
                halo.addColorStop(1,'#579aff00');
                ctx.fillStyle=halo;
                ctx.fillRect(x-5,y-5,10,10);
                ctx.fillStyle=color;
            }
            ctx.beginPath();
            ctx.arc(x,y,.38+.7*size,0,Math.PI*2);
            ctx.fill();
        }
    }
    new ResizeObserver(paintSky).observe(studio);
    // Вращение осей относительно камеры совпадает с ориентацией корпуса.
    const lines=['X','Y','Z'].map((name,i)=>{
        const group=document.createElementNS(axes.namespaceURI,'g');
        group.setAttribute('color',['#ff838a','#76dcbe','#86bbff'][i]);
        group.innerHTML='<line x1="40" y1="40" stroke="currentColor" stroke-width="1.5"/><text fill="currentColor" text-anchor="middle" dominant-baseline="central">'+name+'</text>';
        axes.append(group);
        return group;
    });
    let relative,direction,last;
    function projectAxes(){
        if(!relative){
            relative=new THREE.Quaternion();
            direction=new THREE.Vector3();
            last=new THREE.Quaternion(0,0,0,0);
        }
        relative.copy(camera.quaternion).invert().multiply(satelliteGroup.quaternion);
        if(last.angleTo(relative)<.007) return;
        last.copy(relative);
        lines.forEach((g,i)=>{
            direction.set(i===0?1:0,i===1?1:0,i===2?1:0).applyQuaternion(relative);
            const {x,y,z}=direction;
            const [line,text]=g.children;
            line.setAttribute('x2',40+22*x);
            line.setAttribute('y2',40-22*y);
            text.setAttribute('x',40+30*x);
            text.setAttribute('y',40-30*y);
            g.setAttribute('opacity',Math.hypot(x,y)<.27 ? 0 : .82+z*.18);
        });
    }
    function syncExpand(){
        const full=document.fullscreenElement===studio || studio.classList.contains('large-view');
        expand.setAttribute('aria-pressed',String(full));
        expand.title=full?'Свернуть модель':'На весь экран';
        expand.setAttribute('aria-label',expand.title);
        document.getElementById('mainScreen').classList.toggle('view-open',full);
        document.querySelector('.mission').inert=full;
        for(const panel of document.querySelectorAll('#mainScreen > :not(.studio)')) panel.inert=full;
    }
    function collapse(){
        if(document.fullscreenElement===studio) return document.exitFullscreen();
        studio.classList.remove('large-view');
        syncExpand();
    }
    expand.onclick=async()=>{
        if(expand.getAttribute('aria-pressed')==='true') return collapse();
        try{
            if(!studio.requestFullscreen || !document.fullscreenEnabled) throw Error();
            await studio.requestFullscreen();
        }catch{
            studio.classList.add('large-view');
            syncExpand();
        }
    };
    document.addEventListener('fullscreenchange',syncExpand);
    document.addEventListener('keydown',e=>{
        if(e.key==='Escape' && studio.classList.contains('large-view')) collapse();
    });
    function light(){
        const sun=new THREE.DirectionalLight(0xfff1de,1.18);
        sun.position.set(6,9,5);
        const rim=new THREE.DirectionalLight(0xa6ceff,.85);
        rim.position.set(-5,3,-4);
        const earth=new THREE.HemisphereLight(0xe0edff,0x658bbd,.72);
        scene.add(sun,rim,earth);
        renderer.toneMapping=THREE.ReinhardToneMapping;
        renderer.toneMappingExposure=2.15;
        renderer.shadowMap.enabled=true;
        renderer.shadowMap.type=THREE.PCFSoftShadowMap;
        sun.castShadow=true;
        const resolution=matchMedia('(pointer:coarse)').matches?512:1024;
        sun.shadow.mapSize.set(resolution,resolution);
        Object.assign(sun.shadow.camera,{left:-3.7,right:3.7,top:3.7,bottom:-3.7,near:6,far:18});
        sun.shadow.camera.updateProjectionMatrix();
        sun.shadow.bias=-.00015;
        sun.shadow.normalBias=.008;
    }
    function shade(group){
        group.traverse(part=>{
            if(!part.isMesh || part.material.transparent) return;
            part.castShadow=part.receiveShadow=true;
        });
    }
    return {projectAxes,light,shade};
})();
