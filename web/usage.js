// AI usage meters and their details panel in the title bar. The host decides when to check a service.
const CaptainUsage = (() => {
  const minute = 60_000;
  const icons = {
    warn: '<path d="M8 1.5 15 14H1z M8 6v4 M8 11.4v1.2"/>',
    full: '<path fill="currentColor" d="M5 1h6l4 4v6l-4 4H5l-4-4V5z"/><path stroke="var(--usage-panel)" stroke-width="2" d="M4 8h8"/>',
    stale: '<circle cx="8" cy="8" r="6.3"/><path d="M8 4.2V8l2.6 1.6"/>',
  };
  const node = (selector) => document.querySelector(selector);
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const icon = (key) => icons[key] ? '<svg viewBox="0 0 16 16" aria-hidden="true">' + icons[key] + '</svg>' : '';
  let data, offset = 0, asked = 0, asking = false, request;

  // The page keeps its own clock, so figures age even while the host cannot be reached.
  function prepare(service, now) {
    const stale = service.checkedAt !== null && now - service.checkedAt > 25 * minute;
    let passed = false;
    const groups = (stale && service.state === 'failed' ? [] : service.groups).map((group) => ({
      name: group.name,
      limits: group.limits.map((limit) => {
        const over = limit.resetsAt !== null && limit.resetsAt <= now;
        passed ||= over;
        const used = over ? null : limit.used;
        return { ...limit, over, used,
          level: used === null ? 'none' : stale ? 'stale' : used >= 100 ? 'full' : used >= 80 ? 'warn' : '' };
      }),
    }));
    const highest = (limits) => limits.reduce((a, b) => (b.used ?? -1) > (a?.used ?? -2) ? b : a, undefined);
    // The bars show the group closest to its limit. Limits on one model stay in the details.
    const shown = groups.map((group) => {
      const whole = group.limits.filter((limit) => !limit.scope);
      const bars = ['session', 'weekly'].map((kind) => highest(whole.filter((limit) => limit.kind === kind))).filter(Boolean);
      return bars.length ? bars : [highest(whole)].filter(Boolean);
    }).reduce((a, b) => (highest(b)?.used ?? -1) > (highest(a)?.used ?? -1) || !a.length ? b : a, []);
    const top = highest(shown);
    const extra = groups.flatMap((group) => group.limits)
      .some((limit) => !shown.includes(limit) && ['warn', 'full'].includes(limit.level));
    const known = top && top.used !== null;
    const level = !known ? '' : stale ? 'stale' : service.blocked && !passed ? 'full' : top.level;
    return { ...service, stale, groups, shown, top, known, level, extra: !stale && extra };
  }

  function age(ms, short) {
    const minutes = Math.max(0, Math.floor(ms / minute));
    const [count, letter, word] = minutes < 60 ? [minutes, 'm', 'min'] : minutes < 1440
      ? [Math.floor(minutes / 60), 'h', 'hr'] : [Math.floor(minutes / 1440), 'd', minutes < 2880 ? 'day' : 'days'];
    return short ? count + letter : count ? count + ' ' + word + ' ago' : 'just now';
  }
  const bar = (limit) => '<span class="usage-bar ' + limit.level + '" aria-hidden="true"><i style="width:' + (limit.used ?? 0) + '%"></i></span>';

  function meter(service, now) {
    const names = '<strong>' + escape(service.name) + '</strong><abbr>' + escape(service.short) + '</abbr>';
    const checking = service.state === 'checking';
    if (!service.known && !checking)
      return '<span class="usage-item">' + names + '<span class="muted">—</span>' +
        (service.extra ? '<span class="usage-state warn">' + icon('warn') + '</span>' : '') + '</span>';
    const lines = (checking ? [{ level: 'none' }, { level: 'none' }] : service.shown)
      .map((limit) => '<span class="usage-line">' + (checking ? '' : '<span>' + escape(limit.short) + '</span>') + bar(limit) + '</span>').join('');
    const text = { stale: age(now - service.checkedAt, true), full: 'Full', warn: service.top?.used + '%' }[service.level];
    const state = service.level
      ? '<span class="usage-state ' + (service.level === 'stale' ? 'muted' : service.level) + '">' + icon(service.level) + '<span>' + text + '</span></span>'
      : service.extra ? '<span class="usage-state warn">' + icon('warn') + '</span>' : '';
    return '<span class="usage-item">' + names + '<span class="usage-bars">' + lines + '</span>' + state + '</span>';
  }

  function spoken(service) {
    if (service.state === 'checking') return service.name + ' is being checked';
    if (!service.known && !service.extra) return service.name + ' unavailable';
    const limits = [...service.shown, ...service.groups.flatMap((group) => group.limits)
      .filter((limit) => service.extra && !service.shown.includes(limit) && ['warn', 'full'].includes(limit.level))];
    return service.name + (service.stale ? ' out of date,' : '') + (service.level === 'full' ? ' limit reached,' : '') + ' ' +
      limits.map((limit) => (limit.scope ? limit.label : limit.kind === 'other' ? limit.label : limit.kind) + ' ' +
        (limit.used === null ? 'unavailable' : limit.used + ' percent used')).join(', ');
  }

  function resets(limit, now) {
    if (limit.over) return 'The reset time has passed. Waiting for a new figure.';
    if (limit.idle) return 'Starts when next used';
    if (limit.resetsAt === null) return 'Reset time not reported';
    const date = new Date(limit.resetsAt - offset);
    const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return 'Resets ' + (date.toDateString() === new Date(now - offset).toDateString() ? 'today ' + time
      : date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' + time);
  }
  function details(service, now) {
    const limits = service.groups.flatMap((group) => group.limits).filter((limit) => !limit.scope);
    const notes = [service.message];
    if (service.state === 'checking') notes.push('Checking…');
    if (service.level === 'full' && service.top.used < 100) notes.push(service.name + ' reports that a limit has been reached.');
    if (limits.length && limits.every((limit) => limit.kind === 'weekly'))
      notes.push(service.name + ' reports only a weekly limit for this account.');
    return '<section><div class="usage-service"><strong>' + escape(service.name) + '</strong><small>' +
      (service.groups.length ? (service.stale ? icon('stale') + 'Out of date · ' : '') + 'Updated ' + age(now - service.checkedAt)
        : service.state === 'checking' ? '' : '— Unavailable') + '</small></div>' +
      service.groups.map((group) => (group.name ? '<h3>' + escape(group.name) + '</h3>' : '') + group.limits.map((limit) => {
        const level = limit.level === 'none' ? 'muted' : limit.level;
        return '<div><div class="usage-row"><span>' + escape(limit.label) + '</span><strong class="' + level + '">' +
          (level === 'stale' ? '' : icon(level)) + (limit.used === null ? '— Not available'
            : limit.used >= 100 ? 'Limit reached' : limit.used + '% used') + '</strong></div>' + bar(limit) +
          '<small>' + resets(limit, now) + '</small></div>';
      }).join('')).join('') +
      notes.filter(Boolean).map((note) => '<small>' + escape(note) + '</small>').join('') + '</section>';
  }

  // Replace only what changed, so an open panel keeps its place.
  const painted = {};
  function put(selector, html) {
    if (painted[selector] !== html) node(selector).innerHTML = painted[selector] = html;
  }
  function paint() {
    if (!data) return;
    const menu = node('#usage'), now = Date.now() + offset;
    const services = data.services.map((service) => prepare(service, now));
    if (menu.contains(document.activeElement) && !services.length) menu.open = false;
    menu.hidden = !services.length;
    put('#usage > summary', services.map((service) => meter(service, now)).join(''));
    const label = 'AI usage. ' + services.map(spoken).join('; ') + '. Show details';
    if (painted.label !== label) node('#usage > summary').setAttribute('aria-label', painted.label = label);
    put('.usage-body', services.map((service) => details(service, now)).join('') +
      '<footer>Whole account, shared by all agents on that service.</footer>');
    const button = node('#usage-refresh');
    button.textContent = data.checking ? 'Checking…' : 'Refresh';
    button.setAttribute('aria-disabled', String(data.checking));
  }

  async function poll(refresh = false) {
    if (asking) return;
    asking = true;
    asked = Date.now();
    const before = data;
    const status = node('#usage-status');
    try {
      data = await request(refresh ? {} : undefined, '/api/usage');
      offset = data.now - Date.now();
      if (refresh) status.textContent = data.checking ? '' : 'Checked less than a minute ago. Try again shortly.';
      // Say that a check has finished only to someone looking at the details.
      else if (before?.checking && !data.checking && node('#usage').open) status.textContent = 'Check finished.';
    } catch {
      // Keep the last figures. They go out of date by themselves.
      if (data) data.checking = false;
      if (refresh) status.textContent = 'The office host did not answer.';
    } finally {
      asking = false;
    }
    paint();
  }
  function tick() {
    if (document.hidden) return;
    // A computer clock can move back, and waiting for it to catch up would stop the checks.
    const since = Date.now() - asked;
    if (data?.checking || since < 0 || since >= minute) void poll();
    else paint();
  }

  // On a phone the title bar can sit low on the page, so open towards the side with more room.
  function place() {
    const panel = node('.usage-panel');
    panel.classList.remove('above');
    panel.style.maxHeight = '';
    if (!window.matchMedia('(max-width: 720px)').matches) return;
    const box = node('main > header').getBoundingClientRect();
    const below = innerHeight - box.bottom - 12, above = box.top - 12;
    const up = below < 260 && above > below;
    panel.classList.toggle('above', up);
    panel.style.maxHeight = Math.max(120, up ? above : below) + 'px';
  }

  function start(api) {
    request = api;
    const menu = node('#usage'), appearance = node('#appearance-menu');
    menu.addEventListener('toggle', () => {
      if (!menu.open) { node('#usage-status').textContent = ''; return; }
      appearance.open = false;
      place();
    });
    appearance.addEventListener('toggle', () => { if (appearance.open) menu.open = false; });
    window.addEventListener('resize', () => { if (menu.open) place(); });
    document.addEventListener('pointerdown', (event) => { if (!menu.contains(event.target)) menu.open = false; });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      node('#usage > summary').focus();
    });
    node('#usage-refresh').addEventListener('click', () => { if (!data?.checking) void poll(true); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void poll(); });
    setInterval(tick, 3000);
    if (!document.hidden) void poll();
  }
  return { start, poll };
})();
