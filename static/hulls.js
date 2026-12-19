// Список для сравнения читает тот же каталог, что и экран сборки.
(()=>{
    const dialog=document.getElementById('compareDialog');
    const filters=document.getElementById('compareFilters');
    const list=document.getElementById('compareList');
    const cards=document.querySelectorAll('.hull-card');
    function show(category){
        for(const button of filters.children)button.setAttribute('aria-pressed',String(button.dataset.cat===category));
        list.replaceChildren();
        for(const card of cards){
            const type=card.dataset.type;
            const section=document.createElement('section');
            const title=document.createElement('h3');
            title.textContent=card.querySelector('h2').textContent;
            section.append(title);
            const items=Object.entries(CATALOG.modules[type]).filter(([,m])=>m.cat===category);
            for(const [id,m] of items){
                const row=document.createElement('div'),image=new Image(),name=document.createElement('span');
                image.alt='';
                image.onerror=()=>{image.onerror=null;image.src=m.image};
                image.src='img/previews/'+type+'-'+id+'.webp';
                name.textContent=m.name;
                row.append(image,name);
                section.append(row);
            }
            if(!items.length)section.append('Нет модулей в этом разделе');
            list.append(section);
        }
        list.scrollTop=0;
    }
    document.getElementById('compareHulls').onclick=()=>{
        filters.replaceChildren();
        for(const cat of CATALOG.categories){
            const button=document.createElement('button');
            button.dataset.cat=cat.id;
            button.textContent=cat.label.replace(/^\S+\s+/,'');
            button.onclick=()=>show(cat.id);
            filters.append(button);
        }
        show(CATALOG.categories[0].id);
        dialog.showModal();
    };
    dialog.querySelector('.compare-head button').onclick=()=>dialog.close();
    dialog.addEventListener('click',e=>{
        if(e.target!==dialog)return;
        const rect=dialog.getBoundingClientRect();
        if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)dialog.close();
    });
})();
