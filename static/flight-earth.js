// Отдельный глобус для карты орбит. Сцена космодромов не меняется.
const flightEarth=(()=>{
    const canvas=document.getElementById('mapPlanet');
    const still=document.getElementById('staticPlanet');
    let ready=false,pending=false,scene,camera,renderer,globe;
    let turn=0,lastPaint=0,startAngle=null,drag=null;
    const host=document.getElementById('orbitEarth');
    const picture=document.getElementById('orbitDiagram');
    const initial=-Math.PI/2-.99;
    function draw(now=0){
        if(!ready|| (now&&now-lastPaint<48))return;
        lastPaint=now;
        globe.rotation.y=initial+turn;
        renderer.render(scene,camera);
    }
    function advance(dt,period,now){
        if(!drag)turn+=dt*2*Math.PI/period;
        draw(now);
    }
    function fail(){
        ready=false;
        canvas.style.visibility='hidden';
        still.style.visibility='visible';
    }
    async function init(){
        if(pending||!window.THREE)return;
        pending=true;
        const fetchTexture=url=>new Promise((resolve,reject)=>new THREE.TextureLoader().load(url,resolve,undefined,reject));
        try{
            const [tex,cloud]=await Promise.all(['img/earth/earth_4096.jpg','img/earth/weather.webp'].map(fetchTexture));
            renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'low-power'});
            renderer.setSize(matchMedia('(pointer:coarse)').matches?512:832,matchMedia('(pointer:coarse)').matches?512:832,false);
            scene=new THREE.Scene();
            camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,12);
            camera.position.z=4;
            const shader=new THREE.ShaderMaterial({
                uniforms:{surface:{value:tex},weather:{value:cloud}},
                vertexShader:`
                    varying vec3 normalView;
                    varying vec2 tc;
                    void main(){
                        tc=uv;
                        normalView=normalMatrix*normal;
                        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
                    }`,
                fragmentShader:`
                    uniform sampler2D surface,weather;
                    varying vec3 normalView;
                    varying vec2 tc;
                    float random(vec2 p){
                        vec3 p3=fract(vec3(p.xyx)*.1031);
                        p3+=dot(p3,p3.yzx+33.33);
                        return fract((p3.x+p3.y)*p3.z);
                    }
                    void main(){
                        vec3 n=normalize(normalView);
                        vec3 light=normalize(vec3(-.67,.88,-.09));
                        float sun=dot(n,light);
                        float day=smoothstep(-.14,.20,sun);
                        float edge=1.-clamp(n.z,0.,1.);
                        vec3 land=texture2D(surface,tc).rgb;
                        float water=smoothstep(.01,.13,land.b-land.r);
                        float polar=smoothstep(.87,.982,tc.y);
                        float layer=texture2D(weather,tc).r;
                        float shadow=texture2D(weather,tc+vec2(.001,-.002)).r;
                        vec3 albedo=mix(land*vec3(.98,1.12,1.13),vec3(.018,.135,.35)+land*.4,water);
                        albedo*=1.-.33*shadow;
                        albedo=mix(albedo,vec3(.31,.52,.73),polar*.91);
                        float lightSpot=pow(max(0.,dot(n,normalize(vec3(0.,0.,1.)+light))),54.);
                        albedo+=vec3(.6,.81,1.)*lightSpot*water*.48;
                        albedo=mix(albedo,vec3(.94,.965,1.),layer*.86*(1.-polar));
                        vec3 lit=albedo*(.48+.92*max(0.,sun))+vec3(.01,.045,.095);
                        vec3 dark=land*.083+vec3(.004,.016,.047)+layer*vec3(.025,.046,.09);
                        // Условные пятна ночной подсветки только над сушей.
                        float towns=random(floor(tc*vec2(180.,90.)));
                        float lamp=pow(random(floor(tc*vec2(1960.,980.))),9.);
                        float cities=lamp*smoothstep(.41,.90,towns)*(1.-water)*(1.-layer)*smoothstep(.15,.55,tc.y)*(1.-smoothstep(.79,.88,tc.y));
                        dark+=vec3(1.,.61,.21)*cities*1.15*smoothstep(.045,.15,land.r);
                        vec3 col=mix(dark,lit,day);
                        col+=vec3(.02,.23,.58)*pow(edge,1.8)*(.34+day);
                        col+=vec3(.61,.97,1.)*pow(edge,6.)*(.25+.94*day);
                        gl_FragColor=vec4(col,1.);
                    }`
            });
            globe=new THREE.Mesh(new THREE.SphereGeometry(1,192,128),shader);
            globe.rotation.order='ZXY';
            globe.rotation.set(.54,initial,19*Math.PI/180);
            scene.add(globe);
            ready=true;draw();
            still.style.visibility='hidden';
            canvas.style.visibility='visible';
            canvas.addEventListener('webglcontextlost',fail);
            canvas.addEventListener('webglcontextrestored',()=>{
                ready=true;draw();still.style.visibility='hidden';canvas.style.visibility='visible';
            });
        }catch(e){fail()}
    }
    host.addEventListener('pointerdown',e=>{
        if(!ready||e.button!==0||drag)return;
        const width=canvas.getBoundingClientRect().width;
        drag={id:e.pointerId,x:e.clientX,width};
        startAngle=turn;
        picture.setPointerCapture(e.pointerId);
        host.classList.add('spinning');
    });
    picture.addEventListener('pointermove',e=>{
        if(drag?.id!==e.pointerId)return;
        turn=startAngle+(e.clientX-drag.x)*3.2/drag.width;
        draw();
    });
    picture.addEventListener('lostpointercapture',()=>{drag=null;host.classList.remove('spinning')});
    // Снимок для сцены запуска, без изменения ракурса карты орбит.
    function paintFlight(context,longitude){
        if(!ready)return false;
        const saved=globe.rotation.clone();
        globe.rotation.set(.47,initial+longitude,.27);
        renderer.render(scene,camera);
        context.clearRect(0,0,832,832);
        context.drawImage(canvas,0,0,832,832);
        globe.rotation.copy(saved);
        lastPaint=0;
        return true;
    }
    return {init,advance,paintFlight};
})();
