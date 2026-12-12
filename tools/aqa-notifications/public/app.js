const endpoint = '/api/notifications';
const field = document.querySelector('#message');
const button = document.querySelector('#send');
const fieldError = document.querySelector('#field-error');
const health = document.querySelector('#health');
const statusLine = document.querySelector('#status');
const historyNote = document.querySelector('#history-note');
const table = document.querySelector('table');
let lastId = '';
let historyRequest = 0;

function setStatus(text, state = '') {
  statusLine.textContent = text;
  statusLine.dataset.state = state;
}

function setId(id) {
  lastId = id;
  document.querySelector('#event-id').textContent = id;
  document.querySelector('#identifier').hidden = !id;
  for (const row of table.tBodies[0].rows) row.classList.toggle('current', row.dataset.id === id);
}

async function updateHealth() {
  let state = 'error';
  let text = 'Сервис недоступен';
  try {
    const response = await fetch('/health', { signal: AbortSignal.timeout(3000) });
    const { ready } = await response.json();
    if (response.ok && ready) {
      state = 'ready';
      text = 'Сервис готов';
    } else {
      text = 'Сервис не готов к чтению Kafka';
    }
  } catch { /* The next health check runs independently of publication. */ }
  health.dataset.state = state;
  health.textContent = text;
}

async function refreshHistory() {
  const request = ++historyRequest;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const records = await response.json();
    if (request !== historyRequest) return;
    const rows = records.map((item) => {
      const row = document.createElement('tr');
      row.dataset.id = item.eventId;
      row.classList.toggle('current', item.eventId === lastId);
      const time = new Date(item.processed_at).toLocaleString('ru-RU');
      for (const value of [time, item.type, item.userId, item.message, item.eventId]) {
        row.insertCell().textContent = value;
      }
      return row;
    });
    table.tBodies[0].replaceChildren(...rows);
    table.hidden = rows.length === 0;
    historyNote.hidden = !table.hidden;
    historyNote.textContent = rows.length ? '' : 'В SQLite пока нет уведомлений';
  } catch {
    if (request !== historyRequest) return;
    historyNote.textContent = 'Не удалось загрузить историю. Повторим через несколько секунд.';
    historyNote.hidden = false;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function monitor(refresh) {
  while (true) {
    await refresh();
    await delay(3000);
  }
}
void monitor(updateHealth);
void monitor(refreshHistory);

async function confirmSaved(id) {
  const deadline = performance.now() + 10000;
  const signal = AbortSignal.timeout(10000);
  while (performance.now() < deadline) {
    try {
      const response = await fetch(endpoint + '/' + encodeURIComponent(id), { signal });
      if (response.ok && (await response.json()).eventId === id && performance.now() < deadline) {
        setStatus('Сохранено в SQLite', 'saved');
        void refreshHistory();
        return;
      }
    } catch { /* Retry only the read until the deadline. */ }
    await delay(Math.min(400, Math.max(0, deadline - performance.now())));
  }
  setStatus('Kafka приняла событие, запись пока не найдена');
}

function invalid(text) {
  fieldError.textContent = text;
  field.setAttribute('aria-invalid', 'true');
  field.focus();
}
field.addEventListener('input', () => {
  fieldError.textContent = '';
  field.removeAttribute('aria-invalid');
});

document.querySelector('#send-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  const message = field.value;
  if (!message.trim()) return invalid('Введите хотя бы один непробельный символ.');
  if (message.length > 4096) return invalid('Сократите текст до 4096 единиц UTF-16.');
  button.disabled = true;
  setId('');
  setStatus('Отправляем в Kafka');
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }), signal: AbortSignal.timeout(30000),
    });
    const result = await response.json();
    if (response.status === 400 && result.error === 'invalid_message') {
      invalid('Проверьте текст. Нужна строка в корректном Unicode без нулевого символа длиной до 4096 единиц UTF-16.');
      setStatus('Ошибка в тексте уведомления', 'error');
      return;
    }
    if (response.status === 503 && result.error === 'kafka_unconfirmed') {
      setId(result.eventId);
      setStatus('Нет подтверждения от Kafka. Проверьте доступность брокера.', 'error');
      return;
    }
    if (response.status !== 202 || !result.eventId) throw new Error();
    setId(result.eventId);
    setStatus('Принято Kafka, ждём обработки');
    await confirmSaved(result.eventId);
  } catch {
    setStatus('Не удалось подтвердить отправку. Проверьте историю уведомлений.', 'error');
  } finally {
    button.disabled = false;
  }
});
