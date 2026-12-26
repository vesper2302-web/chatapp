const f = document.querySelector('form'), i = f.code, b = f.querySelector('button'), bad = f.querySelector('.bad');
const code = () => i.value.replace(/\D/g, '');
i.oninput = () => { b.disabled = code().length !== 6; bad.textContent = ''; if (code().length === 6) f.requestSubmit(); };
f.onsubmit = async e => {
  e.preventDefault(); if (b.disabled) return; b.disabled = true;
  try {
    const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code() }) }), o = await r.json();
    if (r.ok) return location.replace('/'); bad.textContent = o.error || '没有连上'; i.select();
  } catch { bad.textContent = '没有连上主机，确认在同一个 Wi-Fi 下'; }
  b.disabled = false;
};
