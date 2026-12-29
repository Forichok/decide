// Static demo. The three settings are the only data a shared link can carry.
(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const ru = document.documentElement.lang === 'ru';
  const m = (en, localized) => ru ? localized : en;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const deck = $('#demo');
  const card = $('.card', deck);
  const question = $('#question');
  const result = $('#result');
  const title = $('h2',question);
  const choices = all('.choice',deck);
  const undo = $('#undo');
  const spoken = $('#spoken');
  const hint = $('#hint');
  const pageTitle = document.title;
  const marks = all('.meter i', deck);
  const lang = $('.lang');
  const langUrl = lang.getAttribute('href');
  const icon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('i');
    svg.append(use);
    return svg;
  };
  const labels = [
    [title.textContent, ...choices.map(b => $('.answer span',b).textContent)],
    [m('How should time look?', 'Как показывать время?'), m('Digits', 'Цифры'), m('Progress ring', 'Шкала')],
    [m('How long is one session?', 'Сколько работать за раз?'), m('25 minutes', '25 минут'), m('50 minutes', '50 минут')],
  ];
  const backgrounds = choices.map(b => $('img',b).src);
  const names = [['sunset','midnight'],['digits','ring'],['25','50']];
  const picked = [];
  const share = $('#share');
  const restart = m('Try again','Заново');
  const copyBrief = $('#copy-brief');
  const button = $('[data-timer="play"]');
  const reset = $('[data-timer="reset"]');
  const clock = $('.clock');
  const face = $('.clock span');
  const shareLabel = m('Copy link','Ссылка');
  const copyLabel = m('Copy brief','Скопировать бриф');
  const step = $('.step');
  let toastId;

  function notify(message) {
    clearTimeout(toastId);
    $('.toast').textContent = message;
    toastId = setTimeout(() => { $('.toast').textContent = ''; }, 2500);
  }

  function manualCopy(text) {
    const dialog = document.createElement('dialog');
    dialog.id = 'manual';
    const label = document.createElement('label');
    label.textContent = m('Select and copy the text','Выделите и скопируйте текст');
    const input = document.createElement('textarea');
    input.readOnly = true;
    input.value = text;
    label.append(input);
    const close = document.createElement('button');
    close.append(icon('x'));
    close.setAttribute('aria-label', m('Close','Закрыть'));
    close.onclick = () => dialog.close();
    dialog.append(label,close);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    input.focus();
    input.select();
  }

  async function copy(text, target, message) {
    try { await navigator.clipboard.writeText(text); }
    catch { manualCopy(text); return; }
    notify(message);
    const symbol = $('use',target);
    if (!symbol || target.classList.contains('success')) return;
    const previous = symbol.getAttribute('href');
    target.classList.add('success');
    symbol.setAttribute('href','#i-done');
    setTimeout(() => {
      symbol.setAttribute('href',previous);
      target.classList.remove('success');
    }, 1800);
  }

  all('[data-copy]').forEach(target => {
    target.onclick = () => copy($('code',target.parentNode).textContent,target,m('Copied','Скопировано'));
  });

  // Keep the end time across background tabs and delayed animation frames.
  const length = () => picked[2] ? 50 : 25;
  let wake, remaining = 0, end = 0;
  let timerActive = false;
  function paintTime() {
    clearTimeout(wake);
    if (timerActive) remaining = Math.max(0, end - Date.now());
    const seconds = Math.ceil(remaining / 1000);
    const pad = x => String(x).padStart(2, '0');
    const value = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
    if (timerActive && !remaining) {
      timerActive = false;
      notify(m('Session complete','Время вышло'));
    }
    face.textContent = value;
    clock.style.setProperty('--ratio', (remaining / (length() * 600)) + '%');
    const command = timerActive ? m('Pause','Пауза') : remaining && remaining < length()*60000 ? m('Resume','Продолжить') : m('Start','Старт');
    if(button.textContent !== command) button.replaceChildren(icon(timerActive ? 'pause' : 'play'),command);
    document.title = timerActive || remaining === 0 ? value + ' · decide' : pageTitle;
    if (timerActive) wake = setTimeout(paintTime, (remaining % 1000 || 1000) + 10);
  }
  function stopTime() {
    clearTimeout(wake);
    timerActive = false;
    document.title = pageTitle;
  }
  function newTime() {
    stopTime();
    remaining = length() * 60000;
    paintTime();
  }
  button.onclick = () => {
    if (timerActive) {
      remaining = Math.max(0, end - Date.now());
      timerActive = false;
    } else {
      if (!remaining) remaining = length() * 60000;
      end = Date.now() + remaining;
      timerActive = true;
    }
    paintTime();
  };
  reset.setAttribute('aria-label',m('Reset timer','Сбросить таймер'));
  reset.title = reset.getAttribute('aria-label');
  reset.onclick = () => {
    newTime();
    notify(m('Timer reset','Таймер сброшен'));
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && timerActive) paintTime();
  });
  const resultHash = () => '#timer=' + picked.map((c,i) => names[i][c]).join('-');
  const makeBrief = () => ru ?
    'Сделай таймер на ' + length() + ' минут. Фон — ' + (picked[0] ? 'ночное озеро' : 'закат в горах') + '. ' +
    (picked[1] ? 'Покажи остаток времени на круговой шкале.' : 'Покажи оставшееся время цифрами.') + ' Нужны старт, пауза и сброс.' :
    'Build a ' + length() + '-minute focus timer with ' + (picked[0] ? 'a moonlit lake' : 'a mountain sunset') + ' behind ' +
    (picked[1] ? 'a countdown ring.' : 'large digits.') + ' Include start, pause and reset.';
  copyBrief.replaceChildren(icon('copy'),copyLabel);
  share.replaceChildren(icon('share'),shareLabel);
  copyBrief.onclick = () => copy(makeBrief(),copyBrief,m('Brief copied. Paste it into your agent chat.','Бриф скопирован. Вставьте его в чат агента.'));
  share.onclick = () => {
    const url = new URL(location.protocol === 'file:' ? 'https://forichok.github.io/decide/' + (ru ? 'ru/' : '') : location.href);
    url.pathname = url.pathname.replace(/index\.html$/, '');
    url.search = '';
    url.hash = resultHash();
    copy(url.href,share,m('Timer link copied','Ссылка на таймер скопирована'));
  };

  function render(focus = -1) {
    const i = picked.length;
    const done = i === labels.length;
    deck.classList.toggle('complete',done);
    question.hidden = done;
    result.hidden = !done;
    undo.hidden = i === 0;
    hint.hidden = done;
    marks.forEach((s,j) => s.classList.toggle('on',j <= i));
    undo.replaceChildren(icon(done ? 'restart' : 'undo'),done ? restart : m('Undo','Назад'));
    lang.setAttribute('href',langUrl + (done ? resultHash() : ''));
    if (done) {
      $('.timer').style.setProperty('--scene','url("' + backgrounds[picked[0]] + '")');
      clock.classList.toggle('dial',Boolean(picked[1]));
      $('#brief').textContent = makeBrief();
      newTime();
      spoken.textContent = m('Timer ready. ','Таймер готов. ') + makeBrief();
      if (focus >= 0) button.focus({preventScroll:true});
      return;
    }
    stopTime();
    step.textContent = String(i + 1);
    title.textContent = labels[i][0];
    choices.forEach((b,j) => {
      $('.answer span',b).textContent = labels[i][j+1];
      $('img',b).src = backgrounds[i === 0 ? j : picked[0]];
      const shade = $('.overlay',b);
      shade.classList.toggle('dial',Boolean(i === 1 ? j : picked[1]));
      shade.replaceChildren();
      if (i > 0) {
        const digits = document.createElement('span');
        digits.className = 'face';
        digits.textContent = i === 2 && j ? '50:00' : '25:00';
        shade.append(digits);
      }
    });
    spoken.textContent = (i+1) + '/3. ' + labels[i].join('. ');
    if (focus >= 0) choices[focus].focus({preventScroll:true});
  }

  // Let vertical movement scroll. Lock to the horizontal axis only after intent.
  let drag = null, suppress = false;
  function cancelDrag() {
    drag = null;
    card.style.transform = '';
    choices.forEach(b => b.classList.remove('picking'));
  }
  function change(index, keyboard = false) {
    if (picked.length >= labels.length) return;
    if (location.hash.startsWith('#timer=')) history.replaceState(null,'','#demo');
    const start = card.style.transform;
    cancelDrag();
    if (!reduced.matches && card.animate) {
      const ghost = card.cloneNode(true);
      ghost.setAttribute('aria-hidden','true');
      ghost.inert = true;
      all('[id]',ghost).forEach(el => el.removeAttribute('id'));
      const dir = index === 0 ? -1 : 1;
      all('.choice',ghost)[index].classList.add('picking');
      Object.assign(ghost.style,{position:'absolute',inset:'0 0 auto',pointerEvents:'none',zIndex:'3'});
      card.after(ghost);
      const transition = ghost.animate([
        { transform:start || 'none',opacity:1 },
        { transform:'translateX(' + (dir*35) + '%) rotate(' + (dir*8) + 'deg)',opacity:0 }
      ],{ duration:235, easing:'cubic-bezier(.25,.55,.3,1)' });
      transition.onfinish = transition.oncancel = () => ghost.remove();
      card.animate([{transform:'scale(.966)',opacity:.5},{transform:'scale(1)',opacity:1}],{duration:225,easing:'ease-out'});
    }
    picked.push(index);
    render(keyboard ? index : -1);
    if (picked.length === labels.length && deck.offsetHeight + 54 < innerHeight) {
      deck.scrollIntoView({block:'nearest'});
    }
  }
  function goBack(keyboard = false) {
    if (!picked.length) return;
    const wasDone = picked.length === labels.length;
    const last = picked.pop();
    if (wasDone && !keyboard) picked.length = 0;
    if (location.hash.startsWith('#timer=')) history.replaceState(null,'','#demo');
    cancelDrag();
    render(keyboard || undo === document.activeElement ? last : -1);
  }
  undo.onclick = () => goBack();
  choices.forEach((b,j) => b.addEventListener('click',e => {
    if (e.detail && suppress) return;
    change(j, e.detail === 0);
  }));
  card.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || picked.length === labels.length) return;
    suppress = false;
    drag = {id:e.pointerId,x:e.clientX,y:e.clientY,dx:0,time:e.timeStamp,active:false};
  });
  card.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX-drag.x, dy = e.clientY-drag.y;
    if (!drag.active) {
      if (Math.max(Math.abs(dx),Math.abs(dy)) < 8) return;
      suppress = true;
      if (Math.abs(dy) > Math.abs(dx)) { cancelDrag(); return; }
      drag.active = true;
      card.setPointerCapture(e.pointerId);
    }
    drag.dx = dx;
    const distance = Math.min(1,Math.max(-1,dx/card.clientWidth));
    if (!reduced.matches) card.style.transform = 'translateX('+ distance*55 +'%) rotate('+ distance*13 +'deg)';
    choices.forEach((b,j) => b.classList.toggle('picking',Math.abs(dx)>20 && j===Number(dx>0)));
  });
  card.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const {dx,time,active} = drag;
    const threshold = Math.min(74,card.clientWidth * .17);
    if(active && (Math.abs(dx) >= threshold || (e.timeStamp - time < 280 && Math.abs(dx)>34))) {
      change(Number(dx>0));
    } else cancelDrag();
  });
  card.addEventListener('pointercancel',e => {
    if (drag?.id === e.pointerId) cancelDrag();
  });
  // Touch first captures the artwork. Transferring that capture to the
  // card also fires a bubbling lostpointercapture from the child.
  card.addEventListener('lostpointercapture',e => {
    if (e.target === card && drag?.id === e.pointerId) cancelDrag();
  });
  window.addEventListener('blur',cancelDrag);
  document.addEventListener('keydown',e => {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented || drag || $('dialog[open]')) return;
    if (e.target !== document.body && !deck.contains(e.target)) return;
    const rect = card.getBoundingClientRect();
    if (rect.top < -40 || rect.bottom > innerHeight + 40) return;
    if (e.key === 'Backspace' && picked.length && picked.length < labels.length) {
      e.preventDefault(); goBack(true); return;
    }
    if (!['ArrowLeft','ArrowRight'].includes(e.key) || picked.length === labels.length) return;
    e.preventDefault();
    change(Number(e.key === 'ArrowRight'),true);
  });

  // Screenshots and commands have permanent anchors and usable no-script fallbacks.
  const examples = all('figure[data-example]');
  const gallery = all('[data-mode]');
  const clients = all('.tabs a');
  function select(links, panels, idx) {
    links.forEach((a,i) => {
      if(i === idx) a.setAttribute('aria-current','true');
      else a.removeAttribute('aria-current');
      panels[i].hidden = i !== idx;
    });
  }
  function openScreen(idx) { select(gallery,examples,idx); }
  function showInstall(idx) { select(clients,clients.map(a => $(a.hash)),idx); }
  function controls(links, activate) {
    links.forEach((a,i) => {
      a.addEventListener('click',e => {
        if(e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.button !== 0) return;
        e.preventDefault();
        activate(i);
        history.replaceState(null,'',a.hash);
      });
      a.addEventListener('keydown',e => {
        const d = e.key==='ArrowRight' || e.key==='ArrowDown' ? 1 :
          e.key==='ArrowLeft' || e.key==='ArrowUp' ? -1 : 0;
        if(!d || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        const next = links[(i+d+links.length)%links.length];
        next.focus({preventScroll:true});
        next.click();
      });
    });
  }
  controls(gallery,openScreen);
  controls(clients,showInstall);
  const viewer = $('#zoom');
  examples.forEach(block => {
    const link = $('a',block);
    link.addEventListener('click',e => {
      if(e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || !viewer.showModal) return;
      e.preventDefault();
      const shot = $('img',block).cloneNode();
      shot.loading = 'eager';
      const frame = $('div',viewer);
      frame.replaceChildren(shot);
      viewer.showModal();
      frame.scrollTop = 0;
      frame.scrollLeft = (frame.scrollWidth-frame.clientWidth)/2;
    });
  });
  $('button',viewer).onclick = () => viewer.close();
  viewer.onclick = e => { if(e.target === viewer) viewer.close(); };

  function route(initial = false) {
    const hash = location.hash;
    const preset = /^#timer=(sunset|midnight)-(digits|ring)-(25|50)$/.exec(hash);
    // Returning from Install to the same shared preset must keep a
    // running or paused clock. Only a different preset starts over.
    if (initial || (preset && hash !== resultHash())) {
      if(preset) picked.splice(0,3,...names.map((values,i) => values.indexOf(preset[i+1])));
      render();
    }
    const viewIdx = gallery.findIndex(a => a.hash === hash);
    const clientIdx = clients.findIndex(a => a.hash === hash);
    if(initial || viewIdx >= 0) openScreen(Math.max(0,viewIdx));
    if(initial || clientIdx >= 0) showInstall(Math.max(0,clientIdx));
    const section = clientIdx>=0 ? $('#install') : viewIdx>=0 ? $('#screens') : preset ? deck : null;
    if (section) requestAnimationFrame(() => section.scrollIntoView({block:preset?'nearest':'start',behavior:'instant'}));
  }
  document.documentElement.classList.add('live');
  route(true);
  window.addEventListener('hashchange',() => route(false));
})();
