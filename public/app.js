/* All user-authored text is escaped before HTML insertion; no external resources. */
const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = cents => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD' }).format(cents / 100);
const date = value => new Date(value).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const statuses = { DRAFT: 'Черновик', PUBLISHED: 'Ждёт решения', ACCEPTED: 'Согласовано', CHANGES_REQUESTED: 'Нужны изменения', REVOKED: 'Ссылка отозвана', EXPIRED: 'Срок истёк', SUPERSEDED: 'Заменена новой' };
const actions = { DRAFT_CREATED: 'Создан черновик', DRAFT_SAVED: 'Черновик сохранён', REVISED: 'Создана новая версия', PUBLISHED: 'Версия опубликована', REVOKED: 'Ссылка отозвана', ACCEPTED: 'Клиент согласовал', CHANGES_REQUESTED: 'Клиент запросил изменения' };
let csrf = '', currentUser, quotes = [], selected, link = null;
const token = location.pathname === '/review' ? location.hash.slice(1) : '';
function notify(message, error = false) { $('#notice').textContent = message; $('#notice').className = message ? (error ? 'notice error' : 'notice') : ''; }
async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Не удалось выполнить запрос.');
  return result;
}
function button(label, handler, className = '') { return `<button type="button" data-action="${handler}" class="${className}">${label}</button>`; }
function badge(status) { return `<span class="badge ${status.toLowerCase()}">${statuses[status]}</span>`; }
function bindActions(handlers) {
  document.querySelectorAll('[data-action]').forEach(element => element.addEventListener('click', async () => {
    const handler = handlers[element.dataset.action];
    if (!handler) return;
    element.disabled = true;
    try { await handler(element); } catch (error) { notify(error.message, true); } finally { element.disabled = false; }
  }));
}
function login() {
  $('#account').innerHTML = '';
  $('#main').innerHTML = `<section class="login-grid"><div class="intro"><p class="eyebrow">СОГЛАСОВАНИЕ СМЕТ / 01</p><h1>Договоритесь<br>о конкретной<br><em>версии.</em></h1><p class="lead">От первого предложения до «да». Работы, стоимость и обратная связь — в одной понятной истории.</p><ol class="steps"><li>Собери смету</li><li>Открой ссылку клиента</li><li>Зафиксируй решение</li></ol></div><section class="paper login-card"><p class="eyebrow">ТВОЁ РАБОЧЕЕ ПРОСТРАНСТВО</p><h2>Начнём со входа</h2><p class="muted">Два изолированных пространства для проверки сценария. Все данные вымышлены.</p><form id="login"><label>Email<input name="email" type="email" required autocomplete="username" value="north@example.test"></label><label>Пароль<input name="password" type="password" required autocomplete="current-password" value="Synthetic-Only-2026!"></label><button class="primary" type="submit">Войти в пространство <span aria-hidden="true">↗</span></button></form><details class="demo"><summary>Демо-доступы · только synthetic</summary><p>Бюро Север: <code>north@example.test</code><br>Студия Маяк: <code>lighthouse@example.test</code></p><p>Общий демонстрационный пароль:<br><code>Synthetic-Only-2026!</code></p></details></section></section>`;
  $('#login').addEventListener('submit', async event => {
    event.preventDefault(); const submit = event.submitter; submit.disabled = true;
    try { const data = Object.fromEntries(new FormData(event.target)); ({ csrf } = await api('/api/login', 'POST', data)); notify(''); await startSupplier(); }
    catch (error) { notify(error.message, true); } finally { submit.disabled = false; }
  });
}
async function startSupplier() {
  currentUser = await api('/api/me'); csrf = currentUser.csrf;
  $('#account').innerHTML = `<span>${escape(currentUser.name)}</span><button id="logout" class="quiet">Выйти</button>`;
  $('#logout').onclick = async () => { try { await api('/api/logout', 'POST', {}); csrf = ''; selected = null; link = null; notify(''); login(); } catch (error) { notify(error.message, true); } };
  await dashboard();
}
async function dashboard() {
  const [list, metrics] = await Promise.all([api('/api/quotes'), api('/api/metrics')]); quotes = list;
  selected = quotes.find(q => q.id === selected?.id) ?? quotes[0];
  $('#main').innerHTML = `<section class="page-heading"><div><p class="eyebrow">БЮРО / РАБОЧИЙ СТОЛ</p><h1>Сметы и решения<span class="heading-dot">.</span></h1><p class="muted">Покажи клиенту одну версию. Сохрани каждое решение.</p></div>${button('+ Новая смета', 'new', 'primary')}</section><section class="metrics" aria-label="Демонстрационные метрики"><div><strong>${metrics.published}</strong><span>опубликовано версий</span></div><div><strong>${metrics.accepted}</strong><span>согласовано версий</span></div><div><strong>${metrics.decisionLatencyMs === null ? '—' : `${Math.round(metrics.decisionLatencyMs / 1000)} с`}</strong><span>среднее время до решения</span></div><p>Внутренние метрики<br><b>Синтетическое демо</b></p></section><div class="workspace"><aside class="quote-list"><div class="section-label">СМЕТЫ <span>${quotes.length}</span></div>${quotes.map(q => { const r = q.revisions.at(-1); return `<button class="quote-card ${selected?.id === q.id ? 'selected' : ''}" data-id="${q.id}"><span class="quote-number">СМЕТА ${String(q.id).padStart(3, '0')} · V${r.number}</span><strong>${escape(r.client)}</strong><span class="quote-card-bottom">${money(r.total)} ${badge(r.status)}</span></button>`; }).join('') || '<p class="muted">Пока нет смет. Создай первую.</p>'}</aside><section id="detail" aria-label="Выбранная смета"></section></div>`;
  bindActions({ new: () => editForm() });
  document.querySelectorAll('[data-id]').forEach(el => el.onclick = () => { selected = quotes.find(q => q.id === Number(el.dataset.id)); link = null; notify(''); renderDetail(); document.querySelectorAll('[data-id]').forEach(e => e.classList.toggle('selected', e === el)); });
  renderDetail();
}
function itemTable(r) {
  return `<div class="table-wrap"><table><thead><tr><th>Работы / услуги</th><th>Кол-во</th><th>Цена</th><th>Сумма</th></tr></thead><tbody>${r.items.map(item => `<tr><td>${escape(item.description)}</td><td>${item.quantity}</td><td>${money(item.price)}</td><td>${money(item.quantity * item.price)}</td></tr>`).join('')}</tbody></table></div><div class="total"><span>Итого <small>USD · налоги не рассчитываются</small></span><strong>${money(r.total)}</strong></div>`;
}
function renderDetail() {
  if (!selected) { $('#detail').innerHTML = '<section class="paper"><h2>Первая смета — начало истории</h2><p>Добавь клиента и работы через кнопку «Новая смета».</p></section>'; return; }
  const q = selected, r = q.revisions.at(-1);
  $('#detail').innerHTML = `<article class="paper quote-detail"><div class="document-top"><span class="eyebrow">СМЕТА ${String(q.id).padStart(3, '0')} / ВЕРСИЯ ${r.number}</span>${badge(r.status)}</div><h2>${escape(r.client)}</h2><p class="scope">${escape(r.scope)}</p>${itemTable(r)}${r.privateNote ? `<details class="private-note"><summary>Внутренняя заметка · видна только тебе</summary><p>${escape(r.privateNote)}</p></details>` : ''}${r.decision ? `<div class="decision-box"><strong>${statuses[r.decision.action]}</strong><span>${date(r.decision.created)} · версия ${r.number}</span><p>${escape(r.decision.comment || 'Клиент принял эту версию без комментария.')}</p></div>` : ''}<div class="document-actions">${r.status === 'DRAFT' ? `${button('Редактировать', 'edit')}<label class="expiry-label">Ссылка действует<select id="expiry"><option value="24">24 часа</option><option value="168" selected>7 дней</option><option value="720">30 дней</option></select></label>${button('Опубликовать версию', 'publish', 'primary')}` : `${button('Создать новую версию', 'revise', 'primary')}${!r.revoked ? button('Отозвать ссылку', 'revoke', 'quiet danger') : ''}`}</div>${r.publication ? `<p class="fine">Ссылка версии ${r.number}: срок до ${date(r.publication.expires)}. Публикация новой версии делает старую ссылку недействительной.</p>` : '<p class="fine">После публикации состав и цена этой версии станут неизменяемыми.</p>'}${link?.quoteId === q.id ? `<div class="link-box"><label>Ссылка клиента · сохрани её сейчас<input id="review-link" readonly value="${escape(link.url)}"></label><div class="row">${button('Копировать', 'copy')}<a class="button primary" href="${escape(link.url)}" target="_blank" rel="noopener noreferrer">Открыть как клиент ↗</a></div><p class="fine">Ссылка показана один раз; в базе хранится только её хеш. Сообщения никому не отправляются.</p></div>` : ''}</article><section class="paper history"><div class="document-top"><h3>История версий</h3><div class="exports"><a href="/api/quotes/${q.id}/export.json">JSON ↓</a><a href="/api/quotes/${q.id}/export.csv">CSV ↓</a></div></div>${q.revisions.map(v => `<details ${v.id === r.id ? 'open' : ''}><summary><span>Версия ${v.number} · ${money(v.total)}</span>${badge(v.status)}</summary><p class="scope">${escape(v.scope)}</p>${v.id !== r.id ? itemTable(v) : ''}${v.decision ? `<p><b>${statuses[v.decision.action]}</b> · ${date(v.decision.created)}<br>${escape(v.decision.comment)}</p>` : ''}<ol class="timeline">${q.events.filter(e => e.revision === v.number).map(e => `<li><span>${actions[e.action] || escape(e.action)}</span><time>${date(e.created)}</time></li>`).join('')}</ol></details>`).join('')}</section>`;
  const activePublished = q.revisions.find(v => v.id === q.publishedRevision && !v.revoked);
  if (r.status === 'DRAFT' && activePublished) {
    const control = document.createElement('button');
    control.type = 'button'; control.className = 'quiet danger';
    control.textContent = `Отозвать ссылку версии ${activePublished.number}`;
    control.onclick = async () => {
      if (!confirm('Отозвать действующую ссылку предыдущей версии?')) return;
      control.disabled = true;
      try { await api(`/api/quotes/${q.id}/revoke`, 'POST', { revisionId: activePublished.id }); notify('Ссылка предыдущей версии отозвана.'); await dashboard(); }
      catch (error) { notify(error.message, true); } finally { control.disabled = false; }
    };
    $('#detail .document-actions').append(control);
  }
  bindActions({
    edit: () => editForm(q),
    publish: async () => { const result = await api(`/api/quotes/${q.id}/publish`, 'POST', { revisionId: r.id, expiresHours: Number($('#expiry').value) }); link = { quoteId: q.id, url: result.url }; notify('Версия зафиксирована. Открой ссылку клиента, чтобы пройти согласование.'); await dashboard(); },
    revise: async () => { const result = await api(`/api/quotes/${q.id}/revise`, 'POST', { revisionId: r.id }); selected = result.quote; link = null; notify('Создан новый черновик. Предыдущая версия сохранена в истории.'); editForm(selected); },
    revoke: async () => { if (!confirm('Отозвать ссылку? Клиент больше не сможет открыть её или принять решение.')) return; await api(`/api/quotes/${q.id}/revoke`, 'POST', { revisionId: r.id }); link = null; notify('Ссылка отозвана. Для новой ссылки создай и опубликуй следующую версию.'); await dashboard(); },
    copy: async () => { try { await navigator.clipboard.writeText(link.url); notify('Ссылка скопирована.'); } catch { $('#review-link').select(); notify('Ссылка выделена — нажми Ctrl+C.'); } }
  });
}
function editForm(q) {
  const r = q?.revisions.at(-1) ?? { client: '', scope: '', privateNote: '', items: [{ description: '', quantity: 1, price: 0 }] };
  $('#main').innerHTML = `<section class="editor-heading"><p class="eyebrow">${q ? `СМЕТА ${q.id} / ВЕРСИЯ ${r.number}` : 'НОВАЯ СМЕТА'}</p><h1>${q ? 'Уточни предложение' : 'С чего начнём?'}</h1><p class="muted">Сохрани черновик, затем опубликуй отдельную версию для клиента.</p></section><form id="editor" class="paper editor"><label>Клиент<input name="client" maxlength="160" required value="${escape(r.client)}" placeholder="Например, Демо: Лесная мастерская"></label><label>Объём работ<textarea name="scope" maxlength="5000" rows="4" required placeholder="Что входит в предложение, сроки и результат">${escape(r.scope)}</textarea></label><div class="document-top"><h2>Работы и стоимость</h2><span class="muted">USD · цена за единицу</span></div><div id="items"></div>${button('+ Добавить позицию', 'add', 'quiet')}<div class="total"><span>Предварительный итог<small>Окончательную сумму проверит сервер</small></span><output id="preview-total"></output></div><label>Внутренняя заметка <span class="muted">· клиенту не видна</span><textarea name="privateNote" maxlength="2000" rows="2">${escape(r.privateNote)}</textarea></label><div class="document-actions"><button type="submit" class="primary">Сохранить черновик</button>${button('Назад к сметам', 'cancel')}</div></form>`;
  let serial = 0;
  function preview() {
    let total = 0;
    document.querySelectorAll('.item-row').forEach(row => { total += Number(row.querySelector('[name="quantity"]').value) * Math.round(Number(row.querySelector('[name="price"]').value) * 100); });
    $('#preview-total').textContent = Number.isFinite(total) ? money(total) : 'Проверь числа';
  }
  function addItem(item = { description: '', quantity: 1, price: 0 }) {
    const el = document.createElement('div'); el.className = 'item-row'; serial++;
    el.innerHTML = `<label>Позиция ${serial}<input name="description" maxlength="300" required value="${escape(item.description)}" placeholder="Название услуги"></label><label>Количество<input name="quantity" type="number" min="1" max="1000000" step="1" required value="${item.quantity}"></label><label>Цена, USD<input name="price" type="number" min="0" max="10000000000" step="0.01" required value="${(item.price / 100).toFixed(2)}"></label><button type="button" class="remove quiet" aria-label="Удалить позицию ${serial}">×</button>`;
    $('#items').append(el); el.addEventListener('input', preview); el.querySelector('.remove').onclick = () => { if ($('#items').children.length <= 1) { notify('В смете нужна хотя бы одна позиция.', true); return; } el.remove(); preview(); }; preview();
  }
  r.items.forEach(addItem);
  bindActions({ add: () => { if ($('#items').children.length >= 50) throw Error('Можно добавить максимум 50 позиций.'); addItem(); }, cancel: async () => { if (confirm('Вернуться к сметам? Несохранённый ввод будет потерян.')) await dashboard(); } });
  $('#editor').onsubmit = async event => {
    event.preventDefault(); const submit = event.submitter; submit.disabled = true;
    try {
      const form = event.target;
      const body = { client: form.elements.client.value, scope: form.elements.scope.value, privateNote: form.elements.privateNote.value, items: [...document.querySelectorAll('.item-row')].map(row => ({ description: row.querySelector('[name="description"]').value, quantity: Number(row.querySelector('[name="quantity"]').value), price: Math.round(Number(row.querySelector('[name="price"]').value) * 100) })) };
      const result = await api(q ? `/api/quotes/${q.id}/draft` : '/api/quotes', 'POST', { ...body, ...(q ? { revisionId: r.id } : {}) });
      selected = result.quote ?? result; link = null; notify('Черновик сохранён. Можно опубликовать версию для клиента.'); await dashboard();
    } catch (error) { notify(error.message, true); } finally { submit.disabled = false; }
  };
  $('#editor input').focus();
}
async function reviewPage() {
  $('#account').innerHTML = '<span>Просмотр для клиента</span>';
  try {
    const result = await api('/api/review'); csrf = result.csrf; const r = result.revision;
    $('#main').innerHTML = `<div class="review-layout"><section class="review-intro"><p class="eyebrow">ПРЕДЛОЖЕНИЕ НА СОГЛАСОВАНИЕ</p><h1>Всё готово<br>к твоему решению<span class="heading-dot">.</span></h1><p>Проверь объём и стоимость работ. Согласуй эту версию или расскажи, что нужно изменить.</p><div class="review-meta"><span>Версия</span><strong>0${r.number}</strong><span>Ссылка действует до</span><b>${date(r.publication.expires)}</b></div><p class="fine">Доступ по ссылке не подтверждает личность клиента. Решение фиксируется в рабочем процессе и не является сертифицированной электронной подписью или юридической гарантией.</p></section><div><article class="paper quote-detail"><div class="document-top"><span class="eyebrow">СМЕТА / ВЕРСИЯ ${r.number}</span>${badge(r.status)}</div><h2>${escape(r.client)}</h2><p class="scope">${escape(r.scope)}</p>${itemTable(r)}${r.decision ? `<section class="decision-box"><h3>${statuses[r.decision.action]}</h3><p>${escape(r.decision.comment)}</p><span>Решение зафиксировано ${date(r.decision.created)}. Изменить его нельзя.</span></section>` : `<form id="decision"><h3>Твоё решение</h3><label>Комментарий<textarea id="comment" maxlength="2000" rows="3" placeholder="Обязателен, если нужны изменения"></textarea></label><p class="fine">Нажимая «Согласовать», ты принимаешь именно версию ${r.number} на ${money(r.total)}.</p><div class="document-actions"><button type="submit" name="action" value="ACCEPTED" class="primary">Согласовать версию ${r.number}</button><button type="submit" name="action" value="CHANGES_REQUESTED">Запросить изменения</button></div></form>`}</article></div></div>`;
    if ($('#decision')) $('#decision').onsubmit = async event => {
      event.preventDefault(); const action = event.submitter.value, comment = $('#comment').value.trim();
      if (action === 'CHANGES_REQUESTED' && !comment) { notify('Напиши, что нужно изменить.', true); $('#comment').focus(); return; }
      const buttons = [...event.target.querySelectorAll('button')]; buttons.forEach(b => b.disabled = true);
      try { await api('/api/review', 'POST', { action, comment }); notify(action === 'ACCEPTED' ? 'Согласовано. Решение сохранено для этой версии.' : 'Запрос изменений сохранён. Поставщик увидит твой комментарий.'); await reviewPage(); }
      catch (error) { notify(error.message, true); } finally { buttons.forEach(b => b.disabled = false); }
    };
  } catch (error) { $('#main').innerHTML = `<section class="paper unavailable"><p class="eyebrow">ДОСТУП К ПРЕДЛОЖЕНИЮ</p><h1>Эта ссылка недоступна</h1><p>${escape(error.message)}</p><p class="muted">Свяжись с поставщиком и попроси актуальную ссылку.</p></section>`; }
}
async function init() {
  if (location.pathname === '/review') return reviewPage();
  try { await startSupplier(); } catch { login(); }
}
window.addEventListener('focus', () => { if (location.pathname === '/review') return; if (currentUser && $('#detail')) dashboard().catch(error => notify(error.message, true)); });
init();
