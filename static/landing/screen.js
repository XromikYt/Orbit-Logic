'use strict';
const byId = id => document.getElementById(id);
const header = document.querySelector('.mast');
const menu = byId('burger');

function setMenu(open) {
  header.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
}
menu.addEventListener('click', () => setMenu(!header.classList.contains('open')));
document.addEventListener('click', e => {
  if (!menu.contains(e.target)) setMenu(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && header.classList.contains('open')) {
    setMenu(false);
    menu.focus();
  }
});
header.addEventListener('focusout', e => {
  if (!header.contains(e.relatedTarget)) setMenu(false);
});
menu.addEventListener('keydown', e => {
  if (e.key === 'Tab' && !e.shiftKey && header.classList.contains('open')) {
    e.preventDefault();
    byId('links').firstElementChild.focus();
  }
});
matchMedia('(max-width:800px)').addEventListener('change', () => setMenu(false));

const movie = byId('video');
const toggle = byId('toggle');
const scenes = [...document.querySelectorAll('#seeks button')];
const caption = byId('caption');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const lite = navigator.connection?.saveData || /^(slow-)?2g$/.test(navigator.connection?.effectiveType || '');
const mobile = matchMedia('(max-width:800px)');
let buildHasFocus = false;
let playingWanted = !reduced.matches && !lite;
let visible = false;
let scene = -1;
let firstTime = Number(scenes[1].dataset.time);
let opened = false;

// При переходе по якорю браузер плавно прокручивает промежуточные секции.
// Пока прокрутка не закончилась, запускаем видео только в целевой секции.
let destination = '';
let endTimer;
function scheduleEnd() {
  clearTimeout(endTimer);
  // Запасной вариант для браузеров без scrollend и переходов без прокрутки.
  endTimer = setTimeout(endNavigation, 'onscrollend' in document ? 1800 : 350);
}
function cancelNavigation() {
  destination = '';
  clearTimeout(endTimer);
}
function endNavigation() {
  if (!destination) return;
  cancelNavigation();
  visible = byId('intro').getBoundingClientRect().bottom > 0;
  measureBuild();
  reconcileBuild();
  if (onScreen) loadPhotos();
}
function navigateTo(hash) {
  const id = hash.slice(1);
  if (!byId(id)) return;
  destination = id;
  if (id === 'catalog') loadPhotos();
  if (id === 'live' || id === 'footer') loadStation();
  if (id === 'footer') revealImage(document.querySelector('.draft img'));
  if (document.readyState === 'complete') scheduleEnd();
}

// Только первый снимок нужен, когда посетитель пролистывает галерею.
function revealImage(img) {
  if (!img.hasAttribute('src')) img.src = img.dataset.src;
}
function loadPhotos() {
  for (const slide of slides) revealImage(slide.querySelector('img'));
}
function onApproach(node, distance, prepare) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    prepare();
  }, {rootMargin: '0px 0px ' + distance + 'px'});
  observer.observe(node);
}
function loadStation() {
  const assets = byId('station-assets');
  if (!assets) return; // Уже подключены, в том числе в автономной версии.
  assets.remove();
  const style = assets.content.querySelector('link');
  document.head.insertBefore(style, document.querySelector('link[rel="stylesheet"]'));
  // Все три файла загружаются параллельно, но выполняются в порядке объявления.
  for (const source of assets.content.querySelectorAll('script')) {
    const script = document.createElement('script');
    script.async = false;
    script.src = source.getAttribute('src');
    document.head.append(script);
  }
}
function prepareSections() {
  navigateTo(location.hash);
  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest('a[href^="#"]');
    if (link && !link.target) navigateTo(link.hash);
  });
  window.addEventListener('hashchange', () => navigateTo(location.hash));
  document.addEventListener('scrollend', endNavigation);
  onApproach(showcase, 240, () => {
    if (destination && destination !== 'catalog') revealImage(slides[0].querySelector('img'));
    else loadPhotos();
  });
  onApproach(byId('live'), 480, loadStation);
  onApproach(byId('footer'), 340, () => revealImage(document.querySelector('.draft img')));
}

function markScene(i) {
  if (scene === i) return;
  scene = i;
  movie.parentElement.style.setProperty('--focus', ['55%', '69%', '54%', '59%'][i]);
  scenes.forEach((b,j) => j === i ? b.setAttribute('aria-current','true') : b.removeAttribute('aria-current'));
  caption.textContent = scenes[i].getAttribute('aria-label');
}
function track() {
  const t = movie.currentTime;
  markScene(t < 5 || t >= 20.55 ? 0 : t < 10 ? 1 : t < 16 ? 2 : 3);
}
function displayState() {
  const active = !movie.paused && !movie.ended;
  toggle.classList.toggle('playing', active);
  toggle.title = active ? 'Приостановить видео' : 'Воспроизвести видео';
  toggle.setAttribute('aria-label', toggle.title);
}
function startFile() {
  if (opened) return;
  opened = true;
  movie.muted = true;
  movie.src = mobile.matches || lite ? movie.dataset.small : movie.dataset.full;
}
function updateVideo() {
  if ((destination && destination !== 'home' && destination !== 'intro') ||
      buildHasFocus || !playingWanted || document.hidden || !visible || document.querySelector('dialog[open]')) {
    movie.pause();
    return;
  }
  startFile();
  movie.play().catch(e => {
    if (e.name !== 'AbortError') playingWanted = false;
    displayState();
  });
}
movie.addEventListener('loadedmetadata', () => {movie.currentTime = firstTime;});
movie.addEventListener('seeked', () => { movie.classList.add('ready'); track(); });
movie.addEventListener('timeupdate', () => { if (!movie.seeking && movie.readyState >= 2) track(); });
movie.addEventListener('play', displayState);
movie.addEventListener('pause', displayState);
movie.addEventListener('error', () => {
  movie.classList.remove('ready');
  byId('seeks').hidden = true;
  toggle.hidden = true;
  caption.textContent = 'Луна над Атлантикой';
});
toggle.addEventListener('click', () => {
  cancelNavigation();
  if (buildHasFocus) releaseBuild();
  playingWanted = movie.paused;
  updateVideo();
});
scenes.forEach((b,i) => b.addEventListener('click', () => {
  cancelNavigation();
  if (buildHasFocus) { releaseBuild(); updateVideo(); }
  firstTime = Number(b.dataset.time);
  startFile();
  if (movie.readyState >= 1) movie.currentTime = firstTime;
  markScene(i);
}));
reduced.addEventListener('change', () => {
  if (reduced.matches) {playingWanted = false; updateVideo();}
});
document.addEventListener('visibilitychange', updateVideo);
const visibility = new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  updateVideo();
});
visibility.observe(byId('intro'));

// Окна с источниками съёмки и увеличенной фотографией.
function bindDialog(popup, triggers, prepare) {
  for (const trigger of triggers) {
    trigger.addEventListener('click', () => {
      if (prepare) prepare(trigger);
      popup.showModal();
      updateVideo();
    });
  }
  popup.querySelector('.dismiss').addEventListener('click', () => popup.close());
  popup.addEventListener('click', e => {
    if (e.target !== popup) return;
    const rect = popup.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientY < rect.top || e.clientX > rect.right || e.clientY > rect.bottom) popup.close();
  });
  popup.addEventListener('close', updateVideo);
}
bindDialog(byId('source'), [byId('credits')]);
const photo = byId('photo');
bindDialog(photo, document.querySelectorAll('.zoom'), button => {
  const img = button.querySelector('img');
  const big = photo.querySelector('img');
  revealImage(img);
  big.alt = img.alt;
  big.src = img.src;
  const caption = button.closest('figure').querySelector('figcaption');
  byId('photo-credit').replaceChildren(...Array.from(caption.childNodes, node => node.cloneNode(true)));
});

// При увеличении остаёмся на выбранной детали. Панорамирование — обычной прокруткой.
const magnify = byId('magnify');
const viewport = magnify.parentElement;
function resetDetail() {
  magnify.setAttribute('aria-pressed', 'false');
  magnify.title = 'Увеличить детали';
  viewport.style.width = '';
  magnify.style.removeProperty('--zoom-size');
}
magnify.addEventListener('click', e => {
  if (magnify.getAttribute('aria-pressed') === 'true') return resetDetail();
  const box = magnify.getBoundingClientRect();
  const u = e.detail ? (e.clientX-box.left)/box.width : .5;
  const v = e.detail ? (e.clientY-box.top)/box.height : .5;
  viewport.style.width = box.width + 'px';
  magnify.style.setProperty('--zoom-size', Math.round(box.width * 2.35) + 'px');
  magnify.setAttribute('aria-pressed', 'true');
  magnify.title = 'Показать целиком';
  viewport.scrollLeft = viewport.scrollWidth*u - viewport.clientWidth/2;
  viewport.scrollTop = viewport.scrollHeight*v - viewport.clientHeight/2;
});
photo.addEventListener('close', resetDetail);
window.addEventListener('resize', resetDetail);

// Все слайды занимают одну ячейку, чтобы при переключении сохранялась высота.
const gallery = byId('catalog');
const showcase = byId('slides');
const years = [...gallery.querySelectorAll('.years button')];
const slides = years.map(button => byId(button.getAttribute('aria-controls')));
const rotate = byId('rotate');
let selected = 0;
let autoplay = !reduced.matches;
let onScreen = false;
let reading = false;
let finger;

// Кольцо и переключение используют один таймер. Пауза сохраняет остаток времени.
const timer = rotate.querySelector('circle').animate(
  [{strokeDashoffset:100}, {strokeDashoffset:0}],
  {duration:9000, fill:'both'}
);
timer.pause();
function canRotate() {
  return autoplay && onScreen && !reading && !finger && !document.hidden &&
    !document.querySelector('dialog[open]') && !showcase.matches(':focus-visible, :has(:focus-visible)');
}
function syncRotation() {
  if (canRotate()) timer.play();
  else timer.pause();
}
function setAutoplay(enabled) {
  autoplay = enabled;
  rotate.classList.toggle('enabled', enabled);
  rotate.title = enabled ? 'Приостановить автопереключение' : 'Включить автопереключение';
  rotate.setAttribute('aria-label', rotate.title);
  syncRotation();
}
function selectSlide(index, automatic = false) {
  const next = (index + slides.length) % slides.length;
  revealImage(slides[next].querySelector('img'));
  timer.currentTime = 0;
  if (next !== selected) {
    const moveFocus = !automatic && (years.includes(document.activeElement) ||
      slides[selected].contains(document.activeElement));
    showcase.style.setProperty('--entry', index > selected ? '13px' : '-13px');
    slides[selected].inert = true;
    years[selected].setAttribute('aria-pressed', 'false');
    selected = next;
    slides[selected].inert = false;
    years[selected].setAttribute('aria-pressed', 'true');
    byId('num').textContent = String(selected + 1).padStart(2, '0');
    if (moveFocus) years[selected].focus({preventScroll:true});
    if (!automatic) byId('announcement').textContent = years[selected].getAttribute('aria-label');
  }
  syncRotation();
}
timer.onfinish = () => {
  if (timer.playState !== 'finished') return;
  if (canRotate()) selectSlide(selected + 1, true);
  else { timer.pause(); timer.currentTime = 0; }
};
setAutoplay(autoplay);
rotate.addEventListener('click', () => setAutoplay(!autoplay));
const slideObserver = new IntersectionObserver(([entry]) => {
  onScreen = entry.intersectionRatio >= .3;
  if (onScreen && !destination) loadPhotos();
  syncRotation();
}, {threshold:[0, .3]});
slideObserver.observe(showcase);
document.addEventListener('visibilitychange', syncRotation);
new MutationObserver(syncRotation).observe(document.body, {subtree:true, attributes:true, attributeFilter:['open']});
reduced.addEventListener('change', () => { if (reduced.matches) setAutoplay(false); });
gallery.addEventListener('focusin', e => {
  if (e.target !== gallery && e.target.matches(':focus-visible')) setAutoplay(false);
});
showcase.addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse' || reading || !(e.movementX || e.movementY)) return;
  reading = true;
  syncRotation();
});
showcase.addEventListener('pointerleave', () => {
  reading = false;
  syncRotation();
});

years.forEach((button, index) => button.addEventListener('click', () => selectSlide(index)));
byId('prev').addEventListener('click', () => selectSlide(selected - 1));
byId('next').addEventListener('click', () => selectSlide(selected + 1));
gallery.addEventListener('keydown', e => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  setAutoplay(false);
  selectSlide(selected + (e.key === 'ArrowLeft' ? -1 : 1));
});

showcase.addEventListener('touchstart', e => {
  finger = e.touches.length === 1 ? e.touches[0] : null;
  syncRotation();
}, {passive:true});
showcase.addEventListener('touchcancel', () => { finger = null; syncRotation(); });
showcase.addEventListener('touchend', e => {
  if (!finger) return;
  const dx = e.changedTouches[0].clientX - finger.clientX;
  const dy = e.changedTouches[0].clientY - finger.clientY;
  finger = null;
  if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy)*1.5) {
    syncRotation();
    return;
  }
  if (e.cancelable) e.preventDefault();
  selectSlide(selected + (dx > 0 ? -1 : 1));
}, {passive:false});

// Сборка начинает играть только после перехода к модели. При возвращении
// к обложке учитываем, ставил ли посетитель фоновую съёмку на паузу.
const build = byId('build');
const buildToggle = byId('buildToggle');
const timeline = byId('buildProgress');
const clock = byId('buildClock');
const label = byId('buildLabel');
const detail = byId('buildDetail');
const steps = [
  [0, 'Сборка корпуса', 'Корпус защищает приборы.'],
  [1.46, 'Термоизоляция', 'Защищает от перепадов температуры.'],
  [2.77, 'Аккумулятор и гироскоп', 'Запас энергии и контроль вращения.'],
  [4.52, 'Передатчик и антенна', 'Передают снимки на Землю.'],
  [6.11, 'HD-камера', 'Снимает поверхность Земли.'],
  [7.31, 'Солнечные панели', 'Питают приборы и заряжают аккумулятор.'],
  [9.97, 'Спутник собран', 'Все десять модулей на месте.']
];
let followsScroll = !reduced.matches && !lite;
let buildVisible = false;
let scrubbing = false;
let pendingTime = null;
let frame;
function releaseBuild() {
  followsScroll = false;
  buildHasFocus = false;
  build.pause();
}
function loadBuild() {
  if (build.hasAttribute('src')) return;
  build.muted = true;
  build.src = mobile.matches || lite ? build.dataset.small : build.dataset.full;
}
function updateButtons() {
  const mode = build.ended ? 'again' : build.paused ? '' : 'pause';
  if(mode) buildToggle.dataset.state = mode;
  else delete buildToggle.dataset.state;
  const title = mode==='again' ? 'Повторить сборку' : mode==='pause' ? 'Пауза сборки' : 'Смотреть сборку';
  buildToggle.title = title;
  buildToggle.setAttribute('aria-label', title);
}
const stamp = t => Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
function syncBuild() {
  const t = pendingTime ?? build.currentTime;
  const end = Number(timeline.max);
  const [, title, description] = steps.reduce((step,item)=>t>=item[0] ? item : step);
  const changed = label.textContent!==title;
  if (changed) {
    label.textContent=title;
    detail.textContent=description;
  }
  if (!scrubbing) timeline.value = t;
  timeline.style.setProperty('--elapsed', Math.min(100,t/end*100)+'%');
  const elapsed = stamp(t)+' / '+stamp(end);
  if(changed || clock.textContent!==elapsed) {
    clock.textContent=elapsed;
    timeline.setAttribute('aria-valuetext',stamp(t)+' — '+title+'. '+description);
  }
  cancelAnimationFrame(frame);
  if (!build.paused && !build.ended && buildVisible) frame = requestAnimationFrame(syncBuild);
}
function playBuild() {
  loadBuild();
  if (build.ended) build.currentTime = 0;
  buildHasFocus=true;
  updateVideo();
  build.play().catch(err=>{
    if (err.name==='AbortError') return;
    releaseBuild();
    updateButtons();
    updateVideo();
  });
}
function reconcileBuild() {
  const showing = (!destination || destination === 'about') && buildVisible && !document.hidden && !document.querySelector('dialog[open]');
  if (!showing) {
    build.pause();
    buildHasFocus=false;
    updateVideo();
  } else if (followsScroll && !build.ended && !scrubbing) playBuild();
}
function switchBuild() {
  cancelNavigation();
  if (build.paused) { followsScroll=true; playBuild(); }
  else { followsScroll=false; build.pause(); }
}
buildToggle.addEventListener('click',switchBuild);
build.addEventListener('click',switchBuild);
build.addEventListener('loadedmetadata',()=>{
  timeline.max = build.duration;
  if (pendingTime!==null) { build.currentTime=pendingTime; pendingTime=null; }
});
build.addEventListener('play',()=>{updateButtons();syncBuild()});
build.addEventListener('pause',()=>{updateButtons();syncBuild()});
build.addEventListener('seeked',syncBuild);
build.addEventListener('ended',()=>{
  followsScroll=false;
  updateButtons();
  syncBuild();
});
build.addEventListener('error',()=>{
  releaseBuild();
  document.querySelector('.build-tools').hidden=true;
  updateVideo();
});
timeline.addEventListener('input',()=>{
  cancelNavigation();
  scrubbing=true;
  build.pause();
  buildHasFocus=true;
  updateVideo();
  loadBuild();
  const t = Number(timeline.value);
  if (build.readyState || Number.isFinite(build.duration)) build.currentTime=t;
  else pendingTime=t;
  syncBuild();
});
timeline.addEventListener('change',()=>{
  scrubbing=false;
  if (Number(timeline.value)>=Number(timeline.max)) followsScroll=false;
  reconcileBuild();
});
// Верх следующего экрана виден уже под заголовком. Не запускаем сборку,
 // пока читатель не прокрутил страницу к самой модели.
let scheduled = false;
function measureBuild() {
  scheduled = false;
  const r = build.getBoundingClientRect();
  const pixels = Math.min(innerHeight,r.bottom)-Math.max(header.offsetHeight,r.top);
  const fraction = Math.max(0,pixels)/Math.min(r.height,innerHeight-header.offsetHeight);
  const hadFocus = buildVisible;
  if (scrollY<8 || fraction<.40) buildVisible=false;
  else if (fraction>=.59) buildVisible=true;
  if (hadFocus!==buildVisible) reconcileBuild();
}
function requestMeasure() {
  if (destination && !("onscrollend" in document)) scheduleEnd();
  if(scheduled) return;
  scheduled = true;
  requestAnimationFrame(measureBuild);
}
window.addEventListener('scroll',requestMeasure,{passive:true});
window.addEventListener('resize',requestMeasure);
window.addEventListener('pageshow', () => {
  if (destination) scheduleEnd();
  requestMeasure();
});
requestMeasure();
document.addEventListener('visibilitychange',reconcileBuild);
new MutationObserver(reconcileBuild).observe(document.body,{attributes:true,attributeFilter:['open'],subtree:true});
reduced.addEventListener('change',()=>{
  if (reduced.matches) { releaseBuild(); updateVideo(); }
});

prepareSections();
