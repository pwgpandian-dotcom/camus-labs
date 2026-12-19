// Device health for Camus POS.
// Every minute: checks this device's printers, measures app lag and sends a heartbeat to the server,
// so the tech team sees problems on the live status page and gets alerts.
// Also adds a small help button (WhatsApp / call the tech team) and a red banner when a printer stops.
(() => {
  'use strict';
  const BEAT_MS = 60e3, PROBE_TIMEOUT = 8e3;
  const NUL = btoa('\0\0'); // ESC/POS printers ignore NUL bytes: a silent "are you there?"
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
  let devId = ls.get('aurum.devid', null);
  if (!devId) { devId = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); ls.set('aurum.devid', devId); }
  const st = { bill: { ok: '', err: '', errAt: '', fails: 0 }, kot: { ok: '', err: '', errAt: '', fails: 0 } };
  const now = () => new Date().toISOString();
  const pos = () => { try { return window.__pos ? window.__pos() : null; } catch (_) { return null; } };
  const mark = (role, ok, msg, real) => {
    const r = st[role === 'kot' ? 'kot' : 'bill'];
    if (real) r.printAt = Date.now();
    if (ok) { r.ok = now(); r.fails = 0; } else { r.err = String(msg || 'Printer did not answer').slice(0, 160); r.errAt = now(); r.fails = real ? Math.max(2, r.fails + 1) : r.fails + 1; }
    banner();
  };
  // Called by app.js after every real print on the tablet app. A failed real print shows the banner at once.
  window.__posPrint = (role, ok, msg) => mark(role, ok, msg, true);

  // What each role prints on, read from this device's printer settings.
  const target = (d, role) => {
    const k = role === 'kot';
    let type = k ? (d.kotOut || 'same') : d.out;
    if (k && type === 'same') return null; // kitchen slips go to the bill printer
    const ip = k ? d.netIpK : d.netIp, bt = k ? d.btAddrK : d.btAddr;
    const name = (type === 'net' ? (k ? d.netNameK : d.netName) : type === 'btn' ? (k ? d.btNameK : d.btName) : '') || '';
    return { type, target: type === 'net' ? ip || '' : type === 'btn' ? bt || '' : '', name };
  };
  const timeout = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('Printer did not answer in 8 s')), PROBE_TIMEOUT))]);
  const ping = (P, t) => timeout(Promise.resolve(t.type === 'net' ? P.netPrint({ host: t.target, port: 9100, data: NUL }) : P.btPrint({ address: t.target, data: NUL })));
  const probe = async (P, t, role) => {
    if (!P || !t || !t.target || (t.type !== 'net' && t.type !== 'btn')) return;
    if (Date.now() - (st[role].printAt || 0) < 60e3) return; // printed in the last minute: no need to poke it while it may be busy
    try { await ping(P, t); mark(role, true); } catch (e1) {
      await new Promise((r) => setTimeout(r, 3000)); // one quick retry before calling it a failure
      try { await ping(P, t); mark(role, true); } catch (e) { mark(role, false, e && e.message); }
    }
  };

  // App lag: how late a 1-second timer fires. A frozen or overloaded app shows a big number.
  let lagMax = 0, lastTick = Date.now();
  setInterval(() => { const t = Date.now(); lagMax = Math.max(lagMax, t - lastTick - 1000); lastTick = t; }, 1000);

  let busy = false;
  const beat = async () => {
    const p = pos();
    if (busy || !p || !p.token || !p.user) return;
    busy = true;
    try {
      const d = p.device || {}, bill = target(d, 'bill'), kot = target(d, 'kot');
      if (p.native && p.printer) { await probe(p.printer, bill, 'bill'); if (kot && !(kot.type === bill.type && kot.target === bill.target)) await probe(p.printer, kot, 'kot'); }
      const pr = (t, r) => (t ? { ...t, ok: st[r].ok, err: st[r].err, errAt: st[r].errAt } : null);
      const body = {
        device_id: devId, label: ls.get('aurum.devlabel', '') || (p.native ? 'Tablet app' : /Android|iPad|iPhone/i.test(navigator.userAgent) ? 'Tablet browser' : 'Computer browser'),
        app: p.native ? 'android-app' : 'browser', version: 'h1', view: p.view, visible: !document.hidden, lagMs: lagMax,
        printers: { bill: pr(bill, 'bill'), kot: kot ? pr(kot, 'kot') : { type: 'same', target: '', name: 'Same as bill printer' } },
      };
      lagMax = 0;
      await fetch('/api/device-heartbeat', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + p.token }, body: JSON.stringify(body) });
    } catch (_) { /* offline: the status page shows this device as not seen */ } finally { busy = false; }
  };
  setTimeout(beat, 8e3);
  setInterval(() => { if (!document.hidden) beat(); }, BEAT_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(beat, 1500); });

  // ---- Help: WhatsApp / call the tech team ----
  let support = null;
  const loadSupport = async () => {
    const p = pos(); if (!p || !p.token) return null;
    if (support) return support;
    try { const r = await fetch('/api/support', { headers: { authorization: 'Bearer ' + p.token } }); if (r.ok) support = await r.json(); } catch (_) {}
    return support;
  };
  const statusText = () => {
    const p = pos() || {}, d = p.device || {};
    const line = (role, label) => {
      const t = target(d, role); if (!t) return label + ': same as bill printer';
      const s = st[role], bad = s.errAt && (!s.ok || s.errAt > s.ok);
      return label + ': ' + (t.name || t.type) + (t.target ? ' (' + t.target + ')' : '') + ' - ' + (bad ? 'NOT WORKING: ' + s.err : s.ok ? 'OK' : 'not checked yet');
    };
    return [
      'Camus POS help - ' + ((p.branch && p.branch.name) || 'Aurum Cafe'),
      'Staff: ' + ((p.user && p.user.name) || '-') + ' | Device: ' + (p.native ? 'tablet app' : 'browser'),
      line('bill', 'Bill printer'), line('kot', 'KOT printer'),
      'Time: ' + new Date().toLocaleString('en-IN'),
      'Problem: ',
    ].join('\n');
  };
  const open = (url) => { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); };
  const wa = async () => { const s = await loadSupport(); if (!s || !s.phone) return alert('Tech team number is not set yet. Ask the owner.'); open('https://wa.me/' + s.phone + '?text=' + encodeURIComponent(statusText())); };
  const call = async () => { const s = await loadSupport(); if (!s || !s.phone) return alert('Tech team number is not set yet. Ask the owner.'); open('tel:+' + s.phone); };

  const css = document.createElement('style');
  css.textContent = `
  .cx-help{position:fixed;left:14px;bottom:14px;z-index:900;display:flex;flex-direction:column;align-items:flex-start;gap:8px;font-family:inherit}
  @media (orientation:landscape) and (min-width:900px){.cx-help{left:104px}}
  .cx-fab{width:48px;height:48px;border-radius:50%;border:0;background:#25d366;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.25);display:grid;place-items:center;cursor:pointer}
  .cx-fab svg{width:28px;height:28px}
  .cx-menu{background:#fff;color:#1b1530;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:8px;min-width:230px}
  .cx-menu b{display:block;padding:6px 10px 8px;font-size:13px;color:#6b6880}
  .cx-menu button{display:flex;gap:10px;align-items:center;width:100%;border:0;background:none;padding:12px 10px;font:700 15px/1.2 inherit;color:inherit;border-radius:10px;cursor:pointer;text-align:left}
  .cx-menu button:hover{background:#f3f1f8}
  .cx-dot{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#fff;flex:none}
  .cx-bar{position:fixed;left:0;right:0;top:0;z-index:950;background:#c81e3a;color:#fff;padding:10px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font:700 14.5px/1.35 inherit;box-shadow:0 2px 10px rgba(0,0,0,.2)}
  .cx-bar span{flex:1;min-width:220px}
  .cx-bar button{border:0;border-radius:999px;padding:8px 14px;font:800 13.5px inherit;cursor:pointer}
  .cx-bar .w{background:#25d366;color:#fff}.cx-bar .c{background:#fff;color:#c81e3a}.cx-bar .x{background:transparent;color:#fff;font-size:20px;padding:4px 8px}`;
  const WA = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3Z"/></svg>';
  const PH = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="18" height="18"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1l-2.3 2.2Z"/></svg>';
  let wrap, menuOpen = false;
  const render = () => {
    const p = pos();
    if (!p || !p.user) { if (wrap) wrap.hidden = true; return; }
    if (!wrap) {
      document.head.appendChild(css);
      wrap = document.createElement('div'); wrap.className = 'cx-help';
      wrap.innerHTML = '<div class="cx-menu" hidden><b>Need help? Camus tech team</b><button data-cx="wa"><span class="cx-dot" style="background:#25d366">' + WA.replace('<svg', '<svg width="18" height="18"') + '</span>WhatsApp message</button><button data-cx="call"><span class="cx-dot" style="background:#2a78d6">' + PH + '</span>Call now</button></div><button class="cx-fab" aria-label="Help: WhatsApp or call the tech team">' + WA + '</button>';
      document.body.appendChild(wrap);
      const menu = wrap.querySelector('.cx-menu');
      wrap.querySelector('.cx-fab').onclick = () => { menuOpen = !menuOpen; menu.hidden = !menuOpen; if (menuOpen) loadSupport(); };
      wrap.querySelector('[data-cx="wa"]').onclick = () => { menuOpen = false; menu.hidden = true; wa(); };
      wrap.querySelector('[data-cx="call"]').onclick = () => { menuOpen = false; menu.hidden = true; call(); };
      document.addEventListener('click', (e) => { if (menuOpen && !wrap.contains(e.target)) { menuOpen = false; menu.hidden = true; } });
    }
    wrap.hidden = false;
  };
  setInterval(render, 2000); setTimeout(render, 1500);

  // Red banner while a printer is failing (a check that failed twice in a row, or a failed real print).
  let bar, closedAt = '';
  function banner() {
    const bad = ['bill', 'kot'].filter((r) => st[r].errAt && (!st[r].ok || st[r].errAt > st[r].ok) && st[r].fails >= 1);
    const latest = bad.map((r) => st[r].errAt).sort().pop() || '';
    if (!bad.length || latest <= closedAt) { if (bar) bar.hidden = true; return; }
    if (!bar) {
      bar = document.createElement('div'); bar.className = 'cx-bar'; bar.setAttribute('role', 'alert');
      bar.innerHTML = '<span></span><button class="w">WhatsApp tech team</button><button class="c">Call</button><button class="x" aria-label="Hide">×</button>';
      document.body.appendChild(bar);
      bar.querySelector('.w').onclick = wa; bar.querySelector('.c').onclick = call;
      bar.querySelector('.x').onclick = () => { closedAt = now(); bar.hidden = true; };
    }
    const names = bad.map((r) => (r === 'kot' ? 'Kitchen (KOT) printer' : 'Bill printer')).join(' and ');
    bar.querySelector('span').textContent = '⚠ ' + names + ' not answering. Switch it off and on, check paper and Wi-Fi. Still not working?';
    bar.hidden = false;
  }
})();
