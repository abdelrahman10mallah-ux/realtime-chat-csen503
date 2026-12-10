/**
 * public/js/stats.js
 * ------------------------------------------------------------------
 * Monitoring dashboard. Connects to the Socket.IO "/monitor" namespace;
 * the server pushes a full statistics snapshot every second, which we
 * render as cards, tables and a small canvas line chart.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function bytes(n) {
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1048576).toFixed(2)} MB`;
  }
  function duration(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
  }

  function render(s) {
    $('activeConnections').textContent = s.activeConnections;
    $('peakConnections').textContent = s.peakConnections;
    $('onlineUsers').textContent = s.onlineUsers;
    $('messagesPerSec').textContent = s.rates.messagesPerSec;
    $('msgAvg').textContent = s.rates.avg10s.messagesPerSec;
    $('bytesIn').textContent = `${bytes(s.rates.bytesInPerSec)}/s`;
    $('bytesOut').textContent = `${bytes(s.rates.bytesOutPerSec)}/s`;
    $('framesIn').textContent = s.rates.framesInPerSec;
    $('framesOut').textContent = s.rates.framesOutPerSec;
    $('procAvg').textContent = `${s.processingMs.avg} ms`;
    $('procP95').textContent = s.processingMs.p95;
    $('procMax').textContent = s.processingMs.max;
    $('rttAvg').textContent = s.clientRttMs.avg ? `${s.clientRttMs.avg} ms` : '— ms';

    const t = s.totals;
    const rows = [
      ['Uptime', duration(s.uptimeSec)],
      ['Chat messages stored', t.chatMessages],
      ['Duplicates suppressed', t.duplicatesSuppressed],
      ['Messages replayed on reconnect', `${t.syncedMessages} (${t.syncRequests} sync requests)`],
      ['Frames in / out', `${t.framesIn} / ${t.framesOut}`],
      ['Bytes in / out', `${bytes(t.bytesIn)} / ${bytes(t.bytesOut)}`],
      ['Connections / disconnections', `${t.connections} / ${t.disconnections}`],
      ['Malformed frames rejected', t.decodeErrors],
      ['Handler errors (isolated)', t.handlerErrors],
      ['Server memory (RSS)', `${s.memoryMB} MB`],
    ];
    $('totals').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');

    $('protocols').querySelector('tbody').innerHTML = Object.entries(s.byProtocol).map(([name, p]) => {
      const frames = p.framesIn + p.framesOut;
      const avg = frames ? Math.round((p.bytesIn + p.bytesOut) / frames) : 0;
      return `<tr><td><b>${esc(name.toUpperCase())}</b></td><td>${p.clients}</td><td>${p.chatMessages}</td><td>${p.framesIn} / ${p.framesOut}</td><td>${bytes(p.bytesIn)} / ${bytes(p.bytesOut)}</td><td>${avg} B</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="muted">No traffic yet</td></tr>';

    $('clients').querySelector('tbody').innerHTML = s.clients.map((c) => `
      <tr><td><b>${esc(c.user)}</b></td><td>${esc(c.address)}</td><td>${esc(c.protocol.toUpperCase())}</td><td>${esc(c.transport)}</td>
      <td>${duration(c.connectedForSec)}</td><td>${c.framesIn} / ${c.framesOut}</td><td>${c.rtt === null ? '—' : `${c.rtt} ms`}</td></tr>`).join('')
      || '<tr><td colspan="7" class="muted">No clients connected</td></tr>';

    $('events').innerHTML = s.events.map((e) => `<li class="${esc(e.kind)}"><time>${new Date(e.t).toLocaleTimeString()}</time> ${esc(e.text)}</li>`).join('');

    drawChart(s.history);
  }

  /** Minimal line chart: two byte series on the left scale, messages/s on the right. */
  function drawChart(history) {
    const canvas = $('chart');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const pad = 28;
    const n = 60;
    const maxBytes = Math.max(1, ...history.map((x) => Math.max(x.bytesIn, x.bytesOut)));
    const maxMsgs = Math.max(1, ...history.map((x) => x.chatMessages));
    const x = (i) => pad + (i + (n - history.length)) * ((w - pad * 2) / (n - 1));

    ctx.strokeStyle = '#e3e8e7';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = pad / 2 + g * ((h - pad) / 4);
      ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
    }
    ctx.fillStyle = '#6b7b79';
    ctx.font = '11px system-ui';
    ctx.fillText(bytes(maxBytes), 2, 12);
    ctx.fillText(`${maxMsgs}/s`, w - pad + 2, 12);

    const line = (key, max, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      history.forEach((p, i) => {
        const y = h - pad / 2 - (p[key] / max) * (h - pad);
        if (i === 0) ctx.moveTo(x(i), y); else ctx.lineTo(x(i), y);
      });
      ctx.stroke();
    };
    line('bytesIn', maxBytes, '#1f7a6d');
    line('bytesOut', maxBytes, '#e8a33d');
    line('chatMessages', maxMsgs, '#3d5a98');
  }

  const socket = io('/monitor');
  socket.on('connect', () => { $('live').textContent = 'live'; $('live').className = 'live on'; });
  socket.on('disconnect', () => { $('live').textContent = 'disconnected'; $('live').className = 'live off'; });
  socket.on('stats', render);

  // Show something immediately, before the first push arrives.
  fetch('/api/stats').then((r) => r.json()).then(render).catch(() => {});
})();
