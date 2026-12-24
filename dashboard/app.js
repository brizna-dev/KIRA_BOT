(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    view: 'dashboard',
    apis: [],
    commands: [],
    logs: [],
    ws: null,
    keyModalApiId: null
  };

  const VIEW_META = {
    dashboard: ['Dashboard', 'Real-time system overview & telemetry'],
    apis: ['API Manager', 'Autonomous provider catalog, health probes & credentials'],
    ai: ['AI Settings', 'Multi-provider orchestration with automatic fallback'],
    settings: ['Bot Settings', 'Prefix, language, group rules & registered commands'],
    plugins: ['Plugin Manager', 'Enable, disable and inspect modular extensions'],
    logs: ['System Logs', 'Live WebSocket event & error stream']
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    if (res.status === 401 && !url.includes('/api/auth/')) {
      showLogin();
      throw new Error('Session expired');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function statusBadge(status) {
    const map = {
      online: ['badge-online', 'Online'],
      needs_key: ['badge-warn', 'Needs Key'],
      rate_limited: ['badge-warn', 'Rate Limited'],
      auth_error: ['badge-danger', 'Auth Error'],
      deprecated: ['badge-danger', 'Deprecated'],
      degraded: ['badge-warn', 'Degraded'],
      down: ['badge-danger', 'Down'],
      unknown: ['badge-neutral', 'Untested']
    };
    const [cls, label] = map[status] || ['badge-neutral', status || 'Unknown'];
    return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
  }

  function showLogin() {
    $('login-view').classList.remove('hidden');
    $('app-shell').classList.add('hidden');
  }

  function showApp() {
    $('login-view').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    connectWebSocket();
    loadView(state.view);
  }

  function connectWebSocket() {
    if (state.ws && state.ws.readyState <= 1) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;
    ws.onopen = () => {
      $('ws-dot').classList.add('live');
      $('ws-label').textContent = 'Live stream';
    };
    ws.onclose = () => {
      $('ws-dot').classList.remove('live');
      $('ws-label').textContent = 'Reconnecting...';
    };
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'log' && state.view === 'logs') {
          state.logs.unshift(msg.data);
          renderLogs();
        }
        if (msg.type === 'whatsapp_status') {
          updateWaBadge(msg.data);
        }
      } catch { /* ignore */ }
    };
  }

  function updateWaBadge(wa) {
    const label = wa.connected ? 'Connected' : (wa.state || 'standalone');
    const badge = $('wa-badge');
    badge.textContent = `WhatsApp: ${label}`;
    badge.className = `badge ${wa.connected ? 'badge-online' : wa.state === 'awaiting_authorization' ? 'badge-warn' : 'badge-accent'}`;
  }

  function switchView(view) {
    state.view = view;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    const [title, subtitle] = VIEW_META[view] || ['Dashboard', ''];
    $('view-title').textContent = title;
    $('view-subtitle').textContent = subtitle;
    $('sidebar').classList.remove('open');
    loadView(view);
  }

  async function loadView(view) {
    try {
      if (view === 'dashboard') await loadOverview();
      else if (view === 'apis') await loadApis();
      else if (view === 'ai') await loadAi();
      else if (view === 'settings') await loadSettings();
      else if (view === 'plugins') await loadPlugins();
      else if (view === 'logs') await loadLogs();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function loadOverview() {
    const data = await api('/api/overview');
    updateWaBadge(data.whatsapp);
    $('kpi-wa-state').textContent = data.whatsapp.connected ? 'Connected' : (data.whatsapp.state === 'standalone' ? 'Standalone' : data.whatsapp.state);
    $('kpi-wa-meta').textContent = data.whatsapp.pairingCode
      ? `Pairing code: ${data.whatsapp.pairingCode}`
      : (data.whatsapp.user?.id || 'Pairing Code ready');
    $('kpi-uptime').textContent = data.bot.uptimeFormatted;
    $('kpi-runtime').textContent = `Node ${data.bot.nodeVersion} · ${data.bot.memoryRss}`;
    $('kpi-messages').textContent = data.stats.messagesProcessed;
    $('kpi-commands').textContent = `${data.stats.commandsExecuted} commands · ${data.stats.aiRequests} AI`;
    $('kpi-groups').textContent = data.stats.groupsConnected;
    $('kpi-users').textContent = `${data.stats.usersCount} users tracked`;
    $('api-summary-label').textContent = `${data.apisSummary.online} / ${data.apisSummary.total} online`;

    renderActivityChart(data.metrics || [], data.stats);
    renderDonutChart(data.apisSummary);

    const eventsEl = $('recent-events');
    if (!data.recentEvents.length) {
      eventsEl.innerHTML = `<li class="event-item"><span class="muted">No events recorded yet.</span></li>`;
    } else {
      eventsEl.innerHTML = data.recentEvents.map((e) => `
        <li class="event-item">
          <div><strong>${escapeHtml(e.event_type)}</strong><div class="muted small">${escapeHtml(e.details || e.group_jid || '')}</div></div>
          <span class="muted small">${escapeHtml((e.created_at || '').slice(11, 19))}</span>
        </li>
      `).join('');
    }
  }

  function renderActivityChart(metrics, stats) {
    const container = $('activity-chart');
    const items = metrics.length ? metrics : [
      { bucket: 'Now', messages: stats.messagesProcessed || 1, commands: stats.commandsExecuted || 0, api_calls: stats.apiCalls || 0 }
    ];
    const maxVal = Math.max(4, ...items.map((m) => Math.max(m.messages, m.commands, m.api_calls)));
    const w = 520;
    const h = 190;
    const padX = 24;
    const padB = 26;
    const usableH = h - padB - 14;
    const groupW = (w - padX * 2) / items.length;
    const barW = Math.min(18, Math.max(5, groupW * 0.24));

    const bars = items.map((m, idx) => {
      const gx = padX + idx * groupW + groupW / 2;
      const b1 = Math.max(2, (m.messages / maxVal) * usableH);
      const b2 = Math.max(2, (m.commands / maxVal) * usableH);
      const b3 = Math.max(2, (m.api_calls / maxVal) * usableH);
      const label = (m.bucket || '').slice(11, 16) || m.bucket;
      return `
        <rect x="${gx - barW * 1.6}" y="${h - padB - b1}" width="${barW}" height="${b1}" rx="3" fill="#8b5cf6" />
        <rect x="${gx - barW * 0.5}" y="${h - padB - b2}" width="${barW}" height="${b2}" rx="3" fill="#a78bfa" />
        <rect x="${gx + barW * 0.6}" y="${h - padB - b3}" width="${barW}" height="${b3}" rx="3" fill="#22c55e" opacity="0.85" />
        <text x="${gx}" y="${h - 8}" text-anchor="middle" fill="#9898ad" font-size="10">${escapeHtml(label)}</text>
      `;
    }).join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Activity bar chart">
        <line x1="${padX}" y1="${h - padB}" x2="${w - padX}" y2="${h - padB}" stroke="#252534" />
        ${bars}
      </svg>
    `;
  }

  function renderDonutChart(summary) {
    const container = $('api-donut-chart');
    const total = Math.max(1, summary.total);
    const segments = [
      { label: 'Online', value: summary.online, color: '#22c55e' },
      { label: 'Needs Key', value: summary.needsKey, color: '#8b5cf6' },
      { label: 'Rate Limited', value: summary.rateLimited, color: '#f59e0b' },
      { label: 'Down / Other', value: Math.max(0, summary.total - summary.online - summary.needsKey - summary.rateLimited), color: '#ef4444' }
    ];
    const r = 64;
    const c = 2 * Math.PI * r;
    let offset = 0;
    const arcs = segments.map((s) => {
      const len = (s.value / total) * c;
      const arc = `<circle cx="80" cy="80" r="${r}" fill="none" stroke="${s.color}" stroke-width="16" stroke-dasharray="${len} ${c}" stroke-dashoffset="-${offset}" transform="rotate(-90 80 80)" />`;
      offset += len;
      return arc;
    }).join('');

    const legend = segments.map((s) => `
      <div class="legend-row">
        <span class="legend-swatch" style="background:${s.color}"></span>
        <span>${escapeHtml(s.label)}</span>
        <strong style="margin-left:auto">${s.value}</strong>
      </div>
    `).join('');

    container.innerHTML = `
      <svg width="160" height="160" viewBox="0 0 160 160" role="img" aria-label="API health breakdown">
        <circle cx="80" cy="80" r="${r}" fill="none" stroke="#252534" stroke-width="16" />
        ${arcs}
        <text x="80" y="76" text-anchor="middle" fill="#f4f4f7" font-size="22" font-weight="700">${summary.online}</text>
        <text x="80" y="95" text-anchor="middle" fill="#9898ad" font-size="11">ONLINE</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    `;
  }

  async function loadApis() {
    const data = await api('/api/apis');
    state.apis = data.integrations || [];
    if (data.lastDiscovery) {
      const d = data.lastDiscovery;
      $('discovery-banner').classList.remove('hidden');
      $('discovery-banner').textContent = `Last Discovery Scan (${d.finishedAt.slice(0, 19).replace('T', ' ')} UTC): ${d.onlineCount}/${d.totalCatalog} online · ${d.needsKeyCount} need keys · ${d.rateLimitedCount} rate-limited · ${d.alerts?.length || 0} alerts.`;
    }
    renderApis();
  }

  function renderApis() {
    const q = $('api-search').value.toLowerCase();
    const cat = $('api-cat-filter').value;
    const rows = state.apis.filter((a) => {
      if (cat && a.category !== cat) return false;
      if (q && !`${a.name} ${a.provider} ${a.endpoint}`.toLowerCase().includes(q)) return false;
      return true;
    });
    $('api-table-body').innerHTML = rows.map((a) => `
      <tr>
        <td>
          <strong>${escapeHtml(a.name)}</strong>
          <div class="endpoint-sub" title="${escapeHtml(a.endpoint)}">${escapeHtml(a.provider)} · ${escapeHtml(a.endpoint)}</div>
        </td>
        <td><span class="badge badge-neutral">${escapeHtml(a.category)}</span></td>
        <td>${a.auth_type === 'none' ? '<span class="badge badge-online">No Key</span>' : `<span class="badge badge-accent">${a.keyConfigured ? escapeHtml(a.keyPreview || 'Configured') : 'Key Required'}</span>`}</td>
        <td>${statusBadge(a.status)}</td>
        <td class="muted small">${a.last_latency_ms ? `${a.last_latency_ms} ms` : '—'}</td>
        <td>
          <label class="switch">
            <input type="checkbox" data-toggle-api="${escapeHtml(a.id)}" ${a.enabled ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </td>
        <td>
          <div class="actions-cell">
            <button class="btn btn-secondary btn-sm" data-test-api="${escapeHtml(a.id)}">Test</button>
            ${a.env_key ? `<button class="btn btn-ghost btn-sm" data-key-api="${escapeHtml(a.id)}">Key</button>` : ''}
          </div>
        </td>
      </tr>
    `).join('') || `<tr><td colspan="7" class="muted">No matching APIs.</td></tr>`;

    document.querySelectorAll('[data-toggle-api]').forEach((el) => {
      el.onchange = async () => {
        await api(`/api/apis/${el.dataset.toggleApi}`, { method: 'PATCH', body: JSON.stringify({ enabled: el.checked }) });
        showToast(`${el.dataset.toggleApi} ${el.checked ? 'enabled' : 'disabled'}`);
      };
    });
    document.querySelectorAll('[data-test-api]').forEach((el) => {
      el.onclick = async () => {
        el.disabled = true;
        el.textContent = '...';
        try {
          const r = await api(`/api/apis/${el.dataset.testApi}/test`, { method: 'POST' });
          showToast(`${r.id}: ${r.status}${r.latencyMs ? ` (${r.latencyMs}ms)` : ''}`);
          await loadApis();
        } finally {
          el.disabled = false;
          el.textContent = 'Test';
        }
      };
    });
    document.querySelectorAll('[data-key-api]').forEach((el) => {
      el.onclick = () => openKeyModal(el.dataset.keyApi);
    });
  }

  function openKeyModal(id) {
    const item = state.apis.find((a) => a.id === id);
    if (!item) return;
    state.keyModalApiId = id;
    $('key-modal-title').textContent = `Configure ${item.name}`;
    $('key-modal-desc').textContent = `Environment variable: ${item.env_key}. ${item.keyConfigured ? `Currently set (${item.keyPreview}).` : 'Not configured yet.'}`;
    $('key-modal-input').value = '';
    $('key-modal-signup').href = item.signup_url || item.docs_url || '#';
    $('key-modal').classList.remove('hidden');
  }

  async function loadAi() {
    const data = await api('/api/ai');
    $('ai-active-provider').innerHTML = data.providers.map((p) =>
      `<option value="${escapeHtml(p.id)}" ${p.id === data.activeProvider ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
    ).join('');
    $('ai-fallback-order').value = (data.fallbackOrder || []).join(' → ');
    $('ai-system-prompt').value = data.systemPrompt || '';

    $('ai-providers-grid').innerHTML = data.providers.map((p) => `
      <article class="panel">
        <div class="panel-header">
          <h3>${escapeHtml(p.name)}</h3>
          ${p.configured ? `<span class="badge badge-online">${escapeHtml(p.keyPreview)}</span>` : `<span class="badge badge-warn">Needs Key</span>`}
        </div>
        <label class="field">
          <span>Model</span>
          <input type="text" data-ai-model="${escapeHtml(p.id)}" value="${escapeHtml(p.model)}" list="models-${escapeHtml(p.id)}" />
          <datalist id="models-${escapeHtml(p.id)}">
            ${(p.availableModels || []).map((m) => `<option value="${escapeHtml(m)}"></option>`).join('')}
          </datalist>
        </label>
        <label class="field">
          <span>Base URL</span>
          <input type="url" data-ai-url="${escapeHtml(p.id)}" value="${escapeHtml(p.baseUrl)}" />
        </label>
        <label class="field">
          <span>API Key (${escapeHtml(p.envKey)})</span>
          <input type="password" data-ai-key="${escapeHtml(p.id)}" placeholder="${p.configured ? 'Leave blank to keep existing key' : 'Paste API key...'}" />
        </label>
        <div class="actions-cell">
          <button class="btn btn-primary btn-sm" data-save-ai="${escapeHtml(p.id)}">Save</button>
          <button class="btn btn-secondary btn-sm" data-test-ai="${escapeHtml(p.id)}">Test</button>
          <a href="${escapeHtml(p.signupUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm">Get Key</a>
        </div>
      </article>
    `).join('');

    document.querySelectorAll('[data-save-ai]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.saveAi;
        const model = document.querySelector(`[data-ai-model="${id}"]`).value.trim();
        const url = document.querySelector(`[data-ai-url="${id}"]`).value.trim();
        const key = document.querySelector(`[data-ai-key="${id}"]`).value.trim();
        await api('/api/ai', {
          method: 'PUT',
          body: JSON.stringify({
            models: { [id]: model },
            baseUrls: { [id]: url },
            keys: key ? { [id]: key } : {}
          })
        });
        showToast(`Saved ${id} configuration`);
        loadAi();
      };
    });
    document.querySelectorAll('[data-test-ai]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.testAi;
        btn.disabled = true;
        try {
          const res = await api('/api/ai/test', { method: 'POST', body: JSON.stringify({ provider: id }) });
          showToast(res.ok ? `${id} OK (${res.latencyMs}ms)` : `${id}: ${res.error}`);
        } finally {
          btn.disabled = false;
        }
      };
    });
  }

  async function loadSettings() {
    const data = await api('/api/settings');
    $('cfg-prefix').value = data.bot.prefix || '!';
    $('cfg-lang').value = data.bot.language || 'es';
    $('cfg-owner-name').value = data.bot.ownerName || 'BRIZNA-DEV';
    $('cfg-owner-num').value = data.bot.ownerNumber || '';
    $('cfg-public').checked = Boolean(data.bot.publicMode);

    const groupsEl = $('groups-list');
    if (!data.groups.length) {
      groupsEl.innerHTML = `<p class="muted small">No groups registered yet. Groups appear automatically once KIRA_BOT receives messages in WhatsApp.</p>`;
    } else {
      const fields = ['antilink', 'antispam', 'antiflood', 'anti_invite', 'filter_enabled', 'welcome_enabled'];
      groupsEl.innerHTML = data.groups.map((g) => `
        <div class="group-card">
          <strong>${escapeHtml(g.name || g.jid)}</strong>
          <div class="muted small">${g.messages_count || 0} messages</div>
          <div class="toggle-pills">
            ${fields.map((f) => `<button class="pill-btn ${g[f] ? 'on' : ''}" data-grp="${escapeHtml(g.jid)}" data-field="${f}" data-val="${g[f] ? 0 : 1}">${f.replace('_enabled', '')}</button>`).join('')}
          </div>
        </div>
      `).join('');
      groupsEl.querySelectorAll('.pill-btn').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/groups/${encodeURIComponent(btn.dataset.grp)}`, {
            method: 'PATCH',
            body: JSON.stringify({ [btn.dataset.field]: btn.dataset.val === '1' })
          });
          showToast(`Updated ${btn.dataset.field}`);
          loadSettings();
        };
      });
    }

    state.commands = data.commands || [];
    renderCommands();
  }

  function renderCommands() {
    const q = $('cmd-search').value.toLowerCase();
    const list = state.commands.filter((c) => `${c.name} ${c.category} ${c.description}`.toLowerCase().includes(q));
    const prefix = $('cfg-prefix').value || '!';
    $('commands-grid').innerHTML = list.map((c) => `
      <div class="cmd-chip" title="${escapeHtml(c.description)}">
        <strong>${escapeHtml(prefix + c.name)}</strong>
        <span class="muted small">${escapeHtml(c.category)}</span>
      </div>
    `).join('');
  }

  async function loadPlugins() {
    const data = await api('/api/plugins');
    $('plugins-grid').innerHTML = (data.plugins || []).map((p) => `
      <article class="panel">
        <div class="panel-header">
          <div>
            <h3>${escapeHtml(p.name)}</h3>
            <span class="muted small">v${escapeHtml(p.version)} · ${escapeHtml(p.author || 'BRIZNA-DEV')}</span>
          </div>
          <label class="switch">
            <input type="checkbox" data-toggle-plugin="${escapeHtml(p.id)}" ${p.enabled ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>
        <p class="muted small">${escapeHtml(p.description)}</p>
        <div class="cmd-chips mt-sm">
          ${(p.commands || []).map((c) => `<span class="badge badge-accent">!${escapeHtml(c)}</span>`).join('')}
        </div>
      </article>
    `).join('') || `<p class="muted">No plugins loaded.</p>`;

    document.querySelectorAll('[data-toggle-plugin]').forEach((el) => {
      el.onchange = async () => {
        await api(`/api/plugins/${el.dataset.togglePlugin}`, { method: 'PATCH', body: JSON.stringify({ enabled: el.checked }) });
        showToast(`Plugin ${el.dataset.togglePlugin} ${el.checked ? 'enabled' : 'disabled'}`);
      };
    });
  }

  async function loadLogs() {
    const level = $('log-level-filter').value;
    const category = $('log-cat-filter').value.trim();
    const qs = new URLSearchParams({ limit: '150', ...(level ? { level } : {}), ...(category ? { category } : {}) });
    const data = await api(`/api/logs?${qs}`);
    state.logs = data.logs || [];
    renderLogs();
  }

  function renderLogs() {
    $('logs-terminal').innerHTML = state.logs.slice(0, 150).map((l) => `
      <div class="log-line">
        <span class="log-ts">${escapeHtml((l.timestamp || '').slice(11, 19))}</span>
        <span class="log-lvl-${escapeHtml(l.level)}">[${escapeHtml((l.level || '').toUpperCase())}]</span>
        <span class="muted">[${escapeHtml(l.category)}]</span>
        <span>${escapeHtml(l.message)}</span>
      </div>
    `).join('') || `<div class="muted">No logs yet.</div>`;
  }

  // Event bindings
  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('login-error').classList.add('hidden');
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('login-user').value.trim(), password: $('login-pass').value })
      });
      showApp();
    } catch (err) {
      $('login-error').textContent = err.message;
      $('login-error').classList.remove('hidden');
    }
  };

  $('btn-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    showLogin();
  };

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.onclick = () => switchView(btn.dataset.view);
  });

  $('menu-toggle').onclick = () => $('sidebar').classList.toggle('open');
  $('btn-refresh').onclick = () => loadView(state.view);
  $('api-search').oninput = renderApis;
  $('api-cat-filter').onchange = renderApis;
  $('cmd-search').oninput = renderCommands;
  $('log-level-filter').onchange = loadLogs;
  $('btn-reload-logs').onclick = loadLogs;

  $('btn-run-discovery').onclick = async () => {
    const btn = $('btn-run-discovery');
    btn.disabled = true;
    btn.textContent = 'Scanning APIs...';
    try {
      const report = await api('/api/discovery/run', { method: 'POST' });
      showToast(`Discovery done: ${report.onlineCount}/${report.totalCatalog} online`);
      await loadApis();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Run Discovery Scan';
    }
  };

  $('pair-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/whatsapp/pair', { method: 'POST', body: JSON.stringify({ phone: $('pair-phone').value }) });
      $('pair-result').textContent = r.code ? `Pairing Code: ${r.code}` : `Pairing requested for ${r.phone}`;
      showToast('Pairing code requested');
    } catch (err) {
      $('pair-result').textContent = err.message;
      showToast(err.message);
    }
  };

  $('ai-global-form').onsubmit = async (e) => {
    e.preventDefault();
    await api('/api/ai', {
      method: 'PUT',
      body: JSON.stringify({
        defaultProvider: $('ai-active-provider').value,
        systemPrompt: $('ai-system-prompt').value
      })
    });
    showToast('AI orchestrator settings saved');
  };

  $('bot-settings-form').onsubmit = async (e) => {
    e.preventDefault();
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        prefix: $('cfg-prefix').value,
        language: $('cfg-lang').value,
        ownerName: $('cfg-owner-name').value,
        ownerNumber: $('cfg-owner-num').value,
        publicMode: $('cfg-public').checked
      })
    });
    showToast('Bot settings saved');
  };

  $('key-modal-cancel').onclick = () => $('key-modal').classList.add('hidden');
  $('key-modal-save').onclick = async () => {
    const key = $('key-modal-input').value.trim();
    if (!state.keyModalApiId) return;
    await api(`/api/apis/${state.keyModalApiId}/key`, { method: 'POST', body: JSON.stringify({ key }) });
    $('key-modal').classList.add('hidden');
    showToast('API key stored securely');
    loadApis();
  };

  // Init session check
  (async () => {
    try {
      const s = await api('/api/auth/session');
      if (s.authenticated) showApp();
      else showLogin();
    } catch {
      showLogin();
    }
  })();
})();
