/**
 * public/assets/js/kov-web-notif.js
 * Universal Role-Targeted Web App Notification Center, Real-Time SSE Listener & Browser Web Push Bridge.
 * Loaded on every authenticated portal page via views/partials/sidebar.ejs.
 */
(function (window, document) {
  'use strict';

  const mountEl = document.getElementById('kovWebNotifMount');
  if (!mountEl) return;

  const USER_ID = Number(mountEl.getAttribute('data-user-id') || 0);
  if (!USER_ID) return;

  const USER_ROLE = String(mountEl.getAttribute('data-user-role') || '').toLowerCase().trim();
  const ROLE_LABEL = String(mountEl.getAttribute('data-role-label') || USER_ROLE || 'Staff').trim();

  function getCsrfToken() {
    const inlineTok = String(mountEl.getAttribute('data-csrf') || '').trim();
    if (inlineTok) return inlineTok;
    const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatRelTime(isoOrSql) {
    if (!isoOrSql) return '';
    const norm = String(isoOrSql).includes('T')
      ? String(isoOrSql)
      : String(isoOrSql).replace(' ', 'T') + 'Z';
    const ms = Date.parse(norm);
    if (!Number.isFinite(ms)) return String(isoOrSql);
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return 'Baru saja';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm lalu';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'j lalu';
    const d = new Date(ms + 7 * 3600 * 1000);
    return d.toISOString().slice(0, 10) + ' ' + d.toISOString().slice(11, 16);
  }

  function categoryMeta(cat) {
    switch (String(cat || '').toLowerCase()) {
      case 'absensi':
        return { label: 'Absensi / Ijin', cls: 'absensi' };
      case 'ticket':
        return { label: 'Ticket / JO', cls: 'ticket' };
      case 'rekrutmen':
        return { label: 'Rekrutmen', cls: 'rekrutmen' };
      case 'operasional':
        return { label: 'Operasional', cls: 'operasional' };
      case 'akun':
        return { label: 'Akun RBAC', cls: 'akun' };
      case 'hr':
        return { label: 'HR Core', cls: 'hr' };
      default:
        return { label: 'Sistem', cls: 'sistem' };
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  const state = {
    open: false,
    filter: 'all',
    notifications: [],
    unreadCount: 0,
    roleScopes: [],
    swReg: null,
    subscribing: false,
    pushSupported: Boolean('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)
  };

  let topbarBellBtn = null;
  const sidebarBellBtn = document.getElementById('kovSidebarNotifBtn');

  function injectTopbarBell() {
    if (topbarBellBtn) return;
    const header = document.querySelector('main.kov-main-content > header.atelier-topbar, main.kov-main-content > header.kov-topbar, header.atelier-topbar, header.kov-topbar');
    const bellSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.73 21a2 2 0 0 1-3.46 0" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    if (header) {
      let targetContainer = header.querySelector('.kov-topbar-right');
      if (!targetContainer) {
        const divChildren = Array.from(header.children).filter((el) => el.tagName === 'DIV');
        if (divChildren.length >= 2) {
          targetContainer = divChildren[divChildren.length - 1];
        }
      }
      if (targetContainer) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'kovTopbarBellBtn';
        btn.className = 'kov-notif-bell-btn';
        btn.setAttribute('aria-label', 'Kotak Notifikasi KOV');
        btn.setAttribute('aria-expanded', 'false');
        btn.title = 'Notifikasi (' + ROLE_LABEL + ')';
        btn.innerHTML = bellSvg + '<span class="kov-notif-badge d-none" data-kov-notif-badge>0</span>';
        targetContainer.insertBefore(btn, targetContainer.firstChild);
        topbarBellBtn = btn;
        btn.addEventListener('click', togglePanel);
        return;
      }
    }

    const floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.id = 'kovTopbarBellBtn';
    floatBtn.className = 'kov-notif-bell-btn kov-notif-bell-float';
    floatBtn.setAttribute('aria-label', 'Kotak Notifikasi KOV');
    floatBtn.innerHTML = bellSvg + '<span class="kov-notif-badge d-none" data-kov-notif-badge>0</span>';
    document.body.appendChild(floatBtn);
    topbarBellBtn = floatBtn;
    floatBtn.addEventListener('click', togglePanel);
  }

  let panelEl = null;

  function ensurePanel() {
    if (panelEl) return panelEl;
    const panel = document.createElement('section');
    panel.id = 'kovNotifPanel';
    panel.className = 'kov-notif-panel d-none';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Pusat Notifikasi KOV');
    panel.innerHTML = `
      <div class="kov-notif-head">
        <div>
          <div class="kov-notif-title-row">
            <span class="kov-notif-heading">Notifikasi</span>
            <span class="kov-notif-role-pill">${escapeHtml(ROLE_LABEL)}</span>
          </div>
          <div class="kov-notif-scope-line" id="kovNotifScopeLine">Memuat cakupan role...</div>
        </div>
        <div class="kov-notif-head-actions">
          <button type="button" class="kov-notif-mini-btn" id="kovNotifReadAllBtn" title="Tandai semua sudah dibaca">Tandai dibaca</button>
          <button type="button" class="kov-notif-close-btn" id="kovNotifCloseBtn" aria-label="Tutup">&times;</button>
        </div>
      </div>

      <div class="kov-notif-push-bar" id="kovNotifPushBar">
        <div class="kov-notif-push-copy">
          <strong id="kovPushStatusTitle">Push Browser</strong>
          <span id="kovPushStatusSub">Memeriksa izin notifikasi perangkat...</span>
        </div>
        <div class="kov-notif-push-actions">
          <button type="button" class="kov-notif-push-cta d-none" id="kovPushEnableBtn">Aktifkan</button>
          <button type="button" class="kov-notif-mini-btn" id="kovPushTestBtn" title="Kirim tes notifikasi ke akun ini">Tes</button>
        </div>
      </div>

      <div class="kov-notif-filter-row">
        <button type="button" class="kov-notif-tab active" data-notif-filter="all">Semua</button>
        <button type="button" class="kov-notif-tab" data-notif-filter="unread">
          Belum Dibaca <span class="kov-notif-tab-count" id="kovNotifUnreadTabCount">0</span>
        </button>
      </div>

      <div class="kov-notif-list" id="kovNotifList">
        <div class="kov-notif-empty">Memuat notifikasi...</div>
      </div>
    `;
    document.body.appendChild(panel);
    panelEl = panel;

    panel.querySelector('#kovNotifCloseBtn').addEventListener('click', closePanel);
    panel.querySelector('#kovNotifReadAllBtn').addEventListener('click', markAllRead);
    panel.querySelector('#kovPushEnableBtn').addEventListener('click', enableBrowserWebPush);
    panel.querySelector('#kovPushTestBtn').addEventListener('click', sendTestWebNotification);
    panel.querySelectorAll('[data-notif-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.getAttribute('data-notif-filter') || 'all';
        panel.querySelectorAll('[data-notif-filter]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderList();
      });
    });

    document.addEventListener('click', (evt) => {
      if (!state.open || !panelEl) return;
      const t = evt.target;
      if (panelEl.contains(t)) return;
      if (topbarBellBtn && topbarBellBtn.contains(t)) return;
      if (sidebarBellBtn && sidebarBellBtn.contains(t)) return;
      closePanel();
    });

    document.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape' && state.open) closePanel();
    });

    return panel;
  }

  function updateBadges() {
    const label = state.unreadCount > 99 ? '99+' : String(state.unreadCount || 0);
    document.querySelectorAll('[data-kov-notif-badge]').forEach((el) => {
      el.textContent = label;
      el.classList.toggle('d-none', state.unreadCount <= 0);
    });
    const tabCount = document.getElementById('kovNotifUnreadTabCount');
    if (tabCount) tabCount.textContent = String(state.unreadCount || 0);
  }

  function updatePushStatusBar() {
    const titleEl = document.getElementById('kovPushStatusTitle');
    const subEl = document.getElementById('kovPushStatusSub');
    const btnEl = document.getElementById('kovPushEnableBtn');
    const barEl = document.getElementById('kovNotifPushBar');
    if (!titleEl || !subEl || !btnEl || !barEl) return;

    if (!state.pushSupported) {
      barEl.classList.remove('is-active');
      titleEl.textContent = 'Notifikasi Real-Time Aktif';
      subEl.textContent = 'Browser ini tidak mendukung Push background; notif muncul saat tab portal terbuka.';
      btnEl.classList.add('d-none');
      return;
    }

    const perm = Notification.permission;
    if (perm === 'granted') {
      barEl.classList.add('is-active');
      titleEl.textContent = 'Push Browser Aktif';
      subEl.textContent = 'Notifikasi tembus ke OS meskipun tab diminimalkan.';
      btnEl.classList.add('d-none');
    } else if (perm === 'denied') {
      barEl.classList.remove('is-active');
      titleEl.textContent = 'Push Browser Diblokir';
      subEl.textContent = 'Izinkan notifikasi lewat ikon gembok di address bar browser.';
      btnEl.classList.add('d-none');
    } else {
      barEl.classList.remove('is-active');
      titleEl.textContent = 'Aktifkan Push Notif Browser';
      subEl.textContent = 'Terima peringatan desktop/HP meski tab Web KOV tidak sedang dibuka.';
      btnEl.textContent = state.subscribing ? 'Mengaktifkan...' : 'Aktifkan';
      btnEl.disabled = state.subscribing;
      btnEl.classList.remove('d-none');
    }
  }

  function renderList() {
    const listEl = document.getElementById('kovNotifList');
    const scopeEl = document.getElementById('kovNotifScopeLine');
    if (!listEl) return;

    if (scopeEl) {
      scopeEl.textContent = state.roleScopes.length
        ? 'Fokus role: ' + state.roleScopes.join(' · ')
        : 'Notifikasi khusus akun ini';
    }

    const visible = state.filter === 'unread'
      ? state.notifications.filter((n) => !n.is_read)
      : state.notifications;

    if (!visible.length) {
      listEl.innerHTML = `<div class="kov-notif-empty">${
        state.filter === 'unread' ? 'Semua notifikasi sudah dibaca.' : 'Belum ada notifikasi untuk role Anda.'
      }</div>`;
      return;
    }

    listEl.innerHTML = visible.map((n) => {
      const cat = categoryMeta(n.category);
      const prioTag = n.priority === 'high'
        ? '<span class="kov-notif-prio">Prioritas</span>'
        : '';
      return `
        <div class="kov-notif-item ${n.is_read ? '' : 'is-unread'}" data-notif-id="${n.id}" data-target-url="${escapeHtml(n.target_url || '/')}">
          <span class="kov-notif-dot ${n.is_read ? 'is-read' : ''}"></span>
          <div class="kov-notif-item-body">
            <div class="kov-notif-item-meta">
              <span class="kov-notif-cat cat-${cat.cls}">${escapeHtml(cat.label)}</span>
              ${prioTag}
              <span class="kov-notif-time">${escapeHtml(formatRelTime(n.created_at))}</span>
            </div>
            <div class="kov-notif-item-title">${escapeHtml(n.title)}</div>
            ${n.body ? `<div class="kov-notif-item-desc">${escapeHtml(n.body)}</div>` : ''}
          </div>
          <button type="button" class="kov-notif-del-btn" data-del-id="${n.id}" title="Hapus" aria-label="Hapus notifikasi">&times;</button>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.kov-notif-item').forEach((row) => {
      row.addEventListener('click', (evt) => {
        if (evt.target && evt.target.closest('.kov-notif-del-btn')) return;
        const id = Number(row.getAttribute('data-notif-id'));
        const url = row.getAttribute('data-target-url') || '/';
        openNotificationItem(id, url);
      });
    });

    listEl.querySelectorAll('.kov-notif-del-btn').forEach((btn) => {
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const id = Number(btn.getAttribute('data-del-id'));
        deleteItem(id);
      });
    });
  }

  function positionPanel() {
    if (!panelEl) return;
    if (window.innerWidth <= 640) {
      panelEl.style.left = '12px';
      panelEl.style.right = '12px';
      panelEl.style.top = '64px';
      return;
    }
    const anchor = topbarBellBtn || sidebarBellBtn;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const top = Math.min(window.innerHeight - 180, Math.max(12, rect.bottom + 8));
      const right = Math.max(14, window.innerWidth - rect.right);
      if (right + 390 <= window.innerWidth - 12) {
        panelEl.style.top = top + 'px';
        panelEl.style.right = right + 'px';
        panelEl.style.left = 'auto';
      } else {
        panelEl.style.top = top + 'px';
        panelEl.style.left = Math.max(14, rect.left) + 'px';
        panelEl.style.right = 'auto';
      }
    }
  }

  function openPanel() {
    ensurePanel();
    positionPanel();
    panelEl.classList.remove('d-none');
    state.open = true;
    if (topbarBellBtn) topbarBellBtn.setAttribute('aria-expanded', 'true');
    updatePushStatusBar();
    renderList();
    fetchNotifications();
  }

  function closePanel() {
    if (!panelEl) return;
    panelEl.classList.add('d-none');
    state.open = false;
    if (topbarBellBtn) topbarBellBtn.setAttribute('aria-expanded', 'false');
  }

  function togglePanel() {
    if (state.open) closePanel();
    else openPanel();
  }

  async function fetchNotifications() {
    try {
      const res = await fetch('/api/web-notifications?limit=40', { credentials: 'same-origin' });
      if (!res.ok) return;
      const json = await res.json();
      if (!json.success) return;
      state.notifications = json.notifications || [];
      state.unreadCount = Number(json.unread_count || 0);
      if (json.role_summary && Array.isArray(json.role_summary.scopes)) {
        state.roleScopes = json.role_summary.scopes;
      }
      updateBadges();
      if (state.open) renderList();
    } catch {}
  }

  async function markNotificationRead(id) {
    const item = state.notifications.find((n) => Number(n.id) === Number(id));
    if (item && !item.is_read) {
      item.is_read = true;
      state.unreadCount = Math.max(0, state.unreadCount - 1);
      updateBadges();
    }
    try {
      await fetch('/api/web-notifications/' + encodeURIComponent(id) + '/read', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'x-csrf-token': getCsrfToken() }
      });
    } catch {}
  }

  async function openNotificationItem(id, targetUrl) {
    await markNotificationRead(id);
    if (targetUrl) {
      window.location.href = targetUrl;
    }
  }

  async function markAllRead() {
    state.notifications = state.notifications.map((n) => ({ ...n, is_read: true }));
    state.unreadCount = 0;
    updateBadges();
    renderList();
    try {
      await fetch('/api/web-notifications/read-all', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'x-csrf-token': getCsrfToken() }
      });
    } catch {}
  }

  async function deleteItem(id) {
    const target = state.notifications.find((n) => Number(n.id) === Number(id));
    if (target && !target.is_read) {
      state.unreadCount = Math.max(0, state.unreadCount - 1);
    }
    state.notifications = state.notifications.filter((n) => Number(n.id) !== Number(id));
    updateBadges();
    renderList();
    try {
      await fetch('/api/web-notifications/' + encodeURIComponent(id), {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'x-csrf-token': getCsrfToken() }
      });
    } catch {}
  }

  async function subscribePortalWebPush(requestGesture) {
    if (!state.pushSupported) return false;
    try {
      const reg = state.swReg || await navigator.serviceWorker.register('/sw-absen.js');
      state.swReg = reg;
      await navigator.serviceWorker.ready;

      let perm = Notification.permission;
      if (perm === 'default' && requestGesture) {
        perm = await Notification.requestPermission();
      }
      if (perm !== 'granted') return false;

      const keyRes = await fetch('/api/notifications/vapid-public-key', { credentials: 'same-origin' });
      const keyJson = await keyRes.json();
      if (!keyJson.success || !keyJson.publicKey) return false;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyJson.publicKey)
        });
      }

      const regRes = await fetch('/api/notifications/register-web-push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': getCsrfToken() },
        body: JSON.stringify({ subscription: sub.toJSON(), app_scope: 'portal' })
      });
      return regRes.ok;
    } catch {
      return false;
    }
  }

  async function enableBrowserWebPush() {
    state.subscribing = true;
    updatePushStatusBar();
    const ok = await subscribePortalWebPush(true);
    state.subscribing = false;
    updatePushStatusBar();
    if (window.kovToast) {
      if (ok) {
        window.kovToast.success('Notifikasi Push Browser aktif untuk akun Anda!', 'Push Aktif');
      } else {
        window.kovToast.warning('Izin notifikasi belum diaktifkan atau diblokir oleh browser.', 'Izin Diperlukan');
      }
    }
  }

  async function sendTestWebNotification() {
    try {
      const res = await fetch('/api/web-notifications/test', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': getCsrfToken() },
        body: JSON.stringify({})
      });
      if (!res.ok && window.kovToast) {
        window.kovToast.error('Gagal mengirim notifikasi uji.');
      }
    } catch {}
  }

  function showIncomingFeedback(notif) {
    if (!notif) return;
    if (window.kovToast) {
      const fn = notif.priority === 'high' ? window.kovToast.warning : window.kovToast.info;
      fn(notif.body || 'Ketuk kotak notifikasi untuk membuka.', notif.title || 'Notifikasi Baru', 5200);
    }
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && state.swReg && state.swReg.showNotification) {
      state.swReg.showNotification(notif.title || 'KOV Internal Portal', {
        body: notif.body || '',
        icon: '/logo_kov_2.jpg',
        badge: '/logo_kov_2.jpg',
        tag: (notif.metadata && notif.metadata.tag) || ('kov-web-' + notif.id),
        data: { url: notif.target_url || '/' }
      }).catch(() => {});
    }
  }

  let esInstance = null;
  let fallbackTimer = null;

  function startRealtimeStream() {
    if (typeof window.EventSource !== 'function') {
      if (!fallbackTimer) fallbackTimer = setInterval(fetchNotifications, 25000);
      return;
    }
    if (esInstance) {
      try { esInstance.close(); } catch {}
    }
    try {
      const es = new EventSource('/api/web-notifications/stream');
      esInstance = es;
      es.addEventListener('connected', (evt) => {
        try {
          const payload = JSON.parse(evt.data || '{}');
          if (typeof payload.unread_count === 'number') {
            state.unreadCount = payload.unread_count;
            updateBadges();
          }
        } catch {}
      });
      es.addEventListener('notification', (evt) => {
        try {
          const payload = JSON.parse(evt.data || '{}');
          if (payload.notification) {
            const exists = state.notifications.some((x) => Number(x.id) === Number(payload.notification.id));
            if (!exists) {
              state.notifications = [payload.notification, ...state.notifications].slice(0, 60);
              showIncomingFeedback(payload.notification);
            }
          }
          if (typeof payload.unread_count === 'number') {
            state.unreadCount = payload.unread_count;
          } else {
            state.unreadCount += 1;
          }
          updateBadges();
          if (state.open) renderList();
        } catch {}
      });
      es.onerror = () => {
        if (!fallbackTimer) fallbackTimer = setInterval(fetchNotifications, 30000);
      };
    } catch {
      if (!fallbackTimer) fallbackTimer = setInterval(fetchNotifications, 30000);
    }
  }

  injectTopbarBell();
  if (sidebarBellBtn) {
    sidebarBellBtn.addEventListener('click', togglePanel);
  }
  fetchNotifications();
  startRealtimeStream();

  if (state.pushSupported && Notification.permission === 'granted') {
    subscribePortalWebPush(false).catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) fetchNotifications();
  });

  window.addEventListener('resize', () => {
    if (state.open) positionPanel();
  });
})(window, document);
