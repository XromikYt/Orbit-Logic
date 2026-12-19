// Общие элементы интерфейса конструктора. Состояние сборки хранит приложение.
const missionUI = (() => {
    const byId = id => document.getElementById(id);
    const dialog = byId('choiceDialog'), message = byId('uiNotice'), tip = byId('uiTip');
    let timer, delay, source, originalTitle;
    function ask(heading, detail, action) {
        if (dialog.open) return Promise.resolve(false);
        byId('choiceTitle').textContent = heading;
        byId('choiceText').textContent = detail;
        byId('choiceAccept').textContent = action;
        dialog.returnValue = '';
        const decision = new Promise(resolve => {
            dialog.addEventListener('close', () => resolve(dialog.returnValue === 'accept'), {once:true});
        });
        dialog.showModal();
        return decision;
    }
    function notify(text) {
        clearTimeout(timer);
        message.textContent = text;
        timer = setTimeout(() => { message.textContent = ''; }, 3800);
    }
    function hideTip() {
        clearTimeout(delay);
        if (source && originalTitle && !source.hasAttribute('title')) source.title = originalTitle;
        source = null;
        tip.hidden = true;
        if (tip.hidePopover && tip.matches(':popover-open')) tip.hidePopover();
        tip.removeAttribute('popover');
    }
    function explain(target, keyboard) {
        const owner = target.closest('button[title],button[data-tip],[data-tip],.lc-badge[title],.partCount[title],.analog-match[title],[data-panel="data"],#closer,#farther');
        if (!owner || owner === source || owner.disabled || owner.matches('.module-info-btn, .launcher-card') || owner.closest('#reqList')) return;
        const text = owner.dataset.tip || owner.title || owner.getAttribute('aria-label');
        if (!text || (owner.closest('#route') && owner.querySelector('.step-label')?.offsetWidth)) return;
        hideTip();
        originalTitle = owner.title;
        source = owner;
        owner.removeAttribute('title');
        delay = setTimeout(() => {
            if (!owner.getClientRects().length || source !== owner) return hideTip();
            const r = owner.getBoundingClientRect();
            const host = owner.closest('dialog') || document.fullscreenElement || document.body;
            if(tip.parentNode !== host)host.append(tip);
            tip.textContent = text;
            tip.hidden = false;
            if (tip.showPopover) { tip.setAttribute('popover','manual'); tip.showPopover(); }
            const x = (r.left+r.right-tip.offsetWidth)/2;
            const y = r.top-tip.offsetHeight-9;
            tip.style.left = Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,x))+'px';
            tip.style.top = Math.min(innerHeight-tip.offsetHeight-6,y<8 ? r.bottom+9 : y)+'px';
        }, keyboard ? 220 : 520);
    }
    document.addEventListener('pointerover',e => { if(e.pointerType==='mouse') explain(e.target,false); });
    document.addEventListener('pointerout',e => { if(source && !source.contains(e.relatedTarget)) hideTip(); });
    document.addEventListener('focusin',e => { if(e.target.matches(':focus-visible')) explain(e.target,true); });
    for(const event of ['pointerdown','focusout','scroll','close','keydown']) document.addEventListener(event,hideTip,true);
    window.addEventListener('resize',hideTip);
    window.addEventListener('blur',hideTip);
    return {ask,notify};
})();
