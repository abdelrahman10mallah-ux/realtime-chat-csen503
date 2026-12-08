/**
 * public/js/ui.js
 * ------------------------------------------------------------------
 * Pure rendering helpers: they turn application state into DOM.
 * No networking here — app.js decides WHAT to show, ui.js decides HOW.
 *
 * All user-provided text goes through escapeHtml() so a message like
 * "<script>…" is displayed as text, never executed (XSS protection).
 */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Stable colour per name so each person is recognisable. */
  function colorFor(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `hsl(${h} 55% 42%)`;
  }

  function initials(name) {
    return String(name || '?').replace(/[^a-z0-9]/gi, ' ').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  }

  function paintAvatar(el, name, isGroup) {
    el.textContent = isGroup ? '#' : initials(name);
    el.style.background = colorFor(name);
  }

  function formatTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
  }

  /** Linkify-free, newline-preserving message text. */
  function formatBody(text) {
    return escapeHtml(text).replace(/\n/g, '<br>');
  }

  const STATUS_ICON = {
    pending: '<span class="status pending" title="Waiting for server acknowledgement">🕓</span>',
    sent: '<span class="status sent" title="Stored on the server">✓</span>',
    failed: '<span class="status failed" title="Rejected by the server">⚠</span>',
  };

  const UI = {
    $,
    escapeHtml,
    colorFor,
    paintAvatar,

    /**
     * Sidebar: one row per conversation (groups + one DM per user).
     * @param {Array<{id,title,isGroup,online,preview,time,unread,subtitle}>} items
     */
    renderConversationList(items, activeId) {
      const el = $('#conv-list');
      if (!items.length) {
        el.innerHTML = '<p class="muted pad">No other users yet. Ask your teammates to create accounts.</p>';
        return;
      }
      el.innerHTML = items.map((c) => `
        <button class="conv ${c.id === activeId ? 'active' : ''}" data-conv="${escapeHtml(c.id)}">
          <span class="avatar" style="background:${colorFor(c.title)}">${c.isGroup ? '#' : escapeHtml(initials(c.title))}${c.isGroup ? '' : `<i class="dot ${c.online ? 'on' : ''}"></i>`}</span>
          <span class="conv-text">
            <span class="conv-top"><b>${escapeHtml(c.title)}</b><time>${escapeHtml(c.time || '')}</time></span>
            <span class="conv-bottom"><span class="preview">${escapeHtml(c.preview || c.subtitle || '')}</span>${c.unread ? `<span class="badge">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}</span>
          </span>
        </button>`).join('');
    },

    /** The chat log of the active conversation. */
    renderMessages(list, me, isGroup) {
      const box = $('#messages');
      const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      if (!list.length) {
        box.innerHTML = '<div class="empty-state"><p>No messages yet — say hi 👋</p></div>';
        return;
      }
      let html = '';
      let prevDay = '';
      let prevFrom = '';
      for (const m of list) {
        const day = new Date(m.sts || m.ts).toDateString();
        if (day !== prevDay) {
          html += `<div class="day-sep"><span>${escapeHtml(new Date(m.sts || m.ts).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }))}</span></div>`;
          prevDay = day;
          prevFrom = '';
        }
        const mine = m.from === me;
        const showName = isGroup && !mine && m.from !== prevFrom;
        html += `
          <div class="msg ${mine ? 'mine' : 'theirs'} ${m.status === 'failed' ? 'failed' : ''}" data-id="${m.id || ''}" data-cid="${escapeHtml(m.cid)}">
            ${showName ? `<span class="sender" style="color:${colorFor(m.from)}">${escapeHtml(m.from)}</span>` : ''}
            <span class="body">${formatBody(m.body)}</span>
            <span class="meta">${escapeHtml(formatTime(m.sts || m.ts))}${mine ? STATUS_ICON[m.status || 'sent'] : ''}</span>
          </div>`;
        prevFrom = m.from;
      }
      box.innerHTML = html;
      if (nearBottom || list[list.length - 1].from === me) box.scrollTop = box.scrollHeight;
    },

    setHeader({ title, subtitle, isGroup }) {
      $('#chat-title').textContent = title;
      $('#chat-sub').textContent = subtitle || '';
      paintAvatar($('#chat-avatar'), title, isGroup);
      $('#chat-avatar').style.visibility = 'visible';
    },

    setConnectionState(state, protocol) {
      const el = $('#conn-status');
      const label = { online: `online · ${protocol.toUpperCase()}`, offline: 'offline — reconnecting…', connecting: 'connecting…' }[state] || state;
      el.textContent = label;
      el.className = `conn conn-${state}`;
      $('#offline-banner').classList.toggle('hidden', state !== 'offline');
    },

    setProtocolButtons(protocol) {
      document.querySelectorAll('[data-protocol]').forEach((b) => b.classList.toggle('active', b.dataset.protocol === protocol));
    },

    setRtt(ms) {
      $('#rtt').textContent = `${Math.round(ms)} ms`;
    },

    setOutboxCount(n) {
      const el = $('#outbox-count');
      el.textContent = `${n} queued`;
      el.classList.toggle('hidden', n === 0);
    },

    setTyping(text) {
      $('#typing').textContent = text || '';
    },

    toast(text, ms = 2500) {
      const el = $('#toast');
      el.textContent = text;
      el.classList.remove('hidden');
      clearTimeout(UI._toastTimer);
      UI._toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
    },

    renderGroupMembers(usernames) {
      $('#group-members').innerHTML = usernames.length
        ? usernames.map((u) => `<label class="member"><input type="checkbox" value="${escapeHtml(u)}" /> <span class="avatar small" style="background:${colorFor(u)}">${escapeHtml(initials(u))}</span> ${escapeHtml(u)}</label>`).join('')
        : '<p class="muted">No other users registered yet.</p>';
    },

    formatTime,
  };

  window.UI = UI;
})();
