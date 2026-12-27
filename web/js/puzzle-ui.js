// The End's original three-digit keypad, separated from movement input.
export function setupPuzzleUI({ net, game, toast, onNoteDiscovered, getLang = () => document.documentElement.lang }) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay hidden';
  overlay.id = 'puzzle-screen';
  const panel = document.createElement('div');
  panel.className = 'puzzle-panel';
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  let revision = null, input = null;
  const zh = () => getLang() === 'zh-CN';
  const close = (look = false) => {
    overlay.classList.add('hidden');
    panel.classList.remove('shake', 'ok');
    game.inputSuppressed = false;
    game.resetInput();
    revision = null;
    input = null;
    if (look && game.state === 'playing' && !game.dead) { game.setPaused(false); if (!game.touchActive) game.requestLook(); }
  };
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close(true);
  });
  const button = (text, onClick, cls = 'btn') => {
    const element = document.createElement('button');
    element.className = cls; element.textContent = text; element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
  };
  const begin = message => {
    close();
    revision = message.revision;
    game.inputSuppressed = true;
    game.resetInput();
    document.exitPointerLock?.();
    panel.replaceChildren();
    overlay.classList.remove('hidden');
  };
  const submit = () => {
    if (revision === null || !input) return;
    net.interact(revision, { action: 'code', value: input.value });
  };
  net.on('puzzle', message => {
    if (message.revision !== game.revision || message.kind !== 'keypad') return;
    begin(message);
    const title = document.createElement('h2'); title.textContent = zh() ? '输入密码' : 'PASS CODE'; panel.appendChild(title);
    input = document.createElement('input'); input.id = 'passcode-input'; input.maxLength = 3; input.inputMode = 'numeric';
    input.autocomplete = 'off'; input.setAttribute('aria-label', zh() ? '三位数字密码' : 'Three-digit pass code');
    input.className = 'passcode-input';
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 3); });
    panel.appendChild(input);
    const keys = document.createElement('div');
    keys.className = 'keypad-grid';
    for (const digit of ['1','2','3','4','5','6','7','8','9']) keys.appendChild(button(digit, () => { if (input.value.length < 3) input.value += digit; }));
    keys.appendChild(button(zh() ? '清空' : 'CLEAR', () => { input.value = ''; }, 'btn ghost'));
    keys.appendChild(button('0', () => { if (input.value.length < 3) input.value += '0'; }));
    keys.appendChild(button(zh() ? '确认' : 'ENTER', submit, 'btn primary')); panel.appendChild(keys);
    const cancel = button(zh() ? '关闭' : 'CLOSE', () => close(true), 'btn ghost small'); cancel.style.marginTop = '14px'; panel.appendChild(cancel);
    input.focus();
  });
  net.on('note', message => {
    if (message.revision !== game.revision) return;
    const idx = Number(message.index);
    const val = String(message.value ?? '');
    if (Number.isInteger(idx) && idx >= 0 && idx < 3 && val) onNoteDiscovered?.(idx, val);
    begin(message); input = null;
    const value = document.createElement('div'); value.textContent = val || '—';
    value.className = 'note-sheet';
    panel.appendChild(value);
    const caption = document.createElement('p');
    caption.textContent = idx < 3 ? (zh() ? `密码第 ${idx + 1} 位` : `CODE DIGIT ${idx + 1}`) : (zh() ? '空白纸条' : 'NOTE');
    panel.appendChild(caption);
    panel.appendChild(button(zh() ? '关闭' : 'CLOSE', () => close(true), 'btn primary'));
  });
  net.on('codeResult', message => {
    if (message.revision !== game.revision) return;
    if (message.ok) {
      panel.classList.add('ok');
      setTimeout(() => close(), 220);
    } else {
      game.audio?.denied?.();
      panel.classList.remove('shake');
      void panel.offsetWidth;
      panel.classList.add('shake');
      if (input) { input.value = ''; input.focus(); }
      toast(zh() ? '密码错误' : 'INCORRECT CODE', 1800);
    }
  });
  overlay.addEventListener('keydown', event => {
    if (event.code === 'Enter') { event.preventDefault(); submit(); }
    if (event.code === 'Escape') { event.preventDefault(); close(true); }
    event.stopPropagation();
  });
  for (const type of ['level', 'left', 'win', '__close']) net.on(type, () => close());
  return { close, isOpen: () => !overlay.classList.contains('hidden') };
}
