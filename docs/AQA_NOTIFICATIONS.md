# Учебные уведомления для AQA

## Запуск на Windows

### Первая подготовка после клонирования

Для стенда нужны Docker Desktop с Compose v2 и Node.js 24. В новом клоне выполните команды из корня проекта в PowerShell. Каталог `.local/runtime` уже содержит локальные дополнения Compose и конфигурацию nginx. Базовые файлы стенда берутся из коммита ветки `codex/equipment-simulator`, на котором проверялся сервис.

```powershell
git fetch origin codex/equipment-simulator
git archive --format=tar --output=.local/runtime-base.tar 9dfd76eb630bd8885905a339e95521ce2ca1dc6e
tar -xf .local/runtime-base.tar -C .local/runtime
Push-Location .local/runtime
try {
    node infra/observability/generate-env.mjs test
    node -e "const fs=require('node:fs'), key=()=>require('node:crypto').randomBytes(32).toString('hex'); fs.writeFileSync('.env.app', ['APP_ENV=test','JWT_SECRET='+key(),'SIMULATOR_API_TOKEN='+key(),''].join('\n'), {flag:'wx',mode:0o600})"
} finally {
    Pop-Location
}
```

### Запуск сервиса уведомлений

Запустите сервис из корня локального OrangeBrew в PowerShell.

```powershell
.\.local\OrangeBrew.ps1 -Action start-aqa
```

Обычный `-Action start` тоже запускает consumer. `start-aqa` использует существующий Kafka и его локальный `kafka-bootstrap`. Исходники и Compose-описание сервиса находятся в `tools/aqa-notifications`, подключение к стенду находится в локальных файлах `.local/OrangeBrew.ps1` и `.local/runtime/docker-compose.local-observability.yml`.

| Параметр | Значение |
| --- | --- |
| Веб-интерфейс | [Учебные уведомления](http://localhost:4020/) |
| Kafka из проекта Java на Windows | `bootstrap.servers=localhost:19092`, протокол `PLAINTEXT` |
| Топик | `orangebrew.test.aqa.notifications.v1` |
| Готовность | `GET http://localhost:4020/health` → HTTP `200` и `{"ready":true}` |
| SQLite | `<корень OrangeBrew>/.local/aqa-data/notifications.db` |

Перед отправкой опрашивайте `/health` с ограничением по времени. Сервис возвращает `503` и `{"ready":false}`, пока consumer не получил партицию. При потере назначения или отсутствии heartbeat около 10 секунд ответ снова становится `503`.

Bootstrap явно создаёт топик с одной партицией и одной репликой. Политика `delete` удаляет старые сегменты по сроку хранения 24 часа или при превышении 5 МиБ на партицию. Kafka применяет пороги к сегментам, поэтому очистка происходит с задержкой. Максимальный размер пакета записей в топике составляет 64 КиБ. Consumer читает только этот топик под группой `orangebrew-local-aqa-notifications-v1`.

## Ручная проверка в браузере

1. После запуска откройте [Учебные уведомления](http://localhost:4020/) и дождитесь индикатора «Сервис готов».
2. В поле «Текст уведомления» введите отличимый текст, например `Проверка AQA 14:35`, и нажмите «Отправить тестовое уведомление».
3. После «Отправляем в Kafka» появится «Принято Kafka, ждём обработки». Скопируйте `eventId` из блока «Последняя отправка». На этом этапе брокер подтвердил публикацию.
4. Дождитесь «Сохранено в SQLite». Страница показывает этот статус, когда запрос по тому же `eventId` вернул строку из базы. Сверьте текст, идентификатор и время обработки в подсвеченной строке истории. Обновите страницу и найдите запись снова.

Если за 10 секунд строка не появилась, страница сохранит `eventId` и продолжит обновлять историю. Проверьте запись по этому идентификатору через API. При потере ответа на отправку сначала проверьте историю, поскольку повторное нажатие создаст новое событие.

## Запросы к HTTP API из PowerShell

**Опубликовать уведомление.** Команды отправляют одно новое событие. Сервер сам задаёт `eventId` вида `aqa-ui-<UUID>`, пользователя `user-42` и тип `TRAINING`.

```powershell
$api = 'http://localhost:4020/api/notifications'
$body = @{ message = 'Проверка API из PowerShell' } | ConvertTo-Json -Compress
$sent = Invoke-RestMethod -Method Post -Uri $api -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$sent | Select-Object eventId, message
```

HTTP `202` возвращает `eventId` и исходный текст после подтверждения Kafka. Для пробельного текста или текста длиннее 4096 единиц UTF-16 API вернёт `400` с ошибкой `invalid_message`. Если публикацию не удалось подтвердить, API вернёт `503` с ошибкой `kafka_unconfirmed` и идентификатором для проверки.

**Найти запись в SQLite.** Выполните в той же сессии PowerShell. Чтобы проверить отправку из браузера, присвойте `$eventId` значение, скопированное со страницы.

```powershell
$eventId = $sent.eventId
Invoke-RestMethod -Uri "$api/$eventId" | Select-Object eventId, userId, type, message, processed_at
```

Пока строки нет, запрос возвращает HTTP `404`. Повторите запрос чтения через секунду. Ответ `200` содержит сохранённый текст и время обработки `processed_at` в UTC. Поиск работает и для событий, которые уже вышли за пределы последних 25 записей.

**Посмотреть историю.** Запрос вернёт до 25 последних записей, новые сверху. Этот же список автоматически обновляется на странице.

```powershell
$recent = Invoke-RestMethod -Uri $api
$recent | Format-Table processed_at, type, userId, message, eventId -Wrap
```

## Контракт сообщения

В `value` передавайте UTF-8 JSON без BOM. Kafka `key` необязателен. Можно использовать `eventId` в качестве ключа.

```json
{
  "eventId": "aqa-4b9d1c5e-e9cf-48ed-9621-4aeb9f78e481",
  "userId": "user-42",
  "type": "TRAINING",
  "message": "Учебное уведомление"
}
```

- На верхнем уровне нужен объект с четырьмя указанными полями. Все они обязательны, имена чувствительны к регистру, дополнительные поля отклоняются. Если имя повторяется в исходном JSON, `JSON.parse` использует последнее значение.
- Все значения должны быть строками с хотя бы одним непробельным символом, корректным Unicode и без символа NUL (`U+0000`). Пределы длины измеряются в единицах UTF-16, как в Java `String.length()`. Для `eventId`, `userId` и `type` предел составляет 128, для `message` — 4096.
- Сервис сохраняет строки как получены, включая регистр и пробелы. `type` принимает любое значение, удовлетворяющее правилам для строк. Для каждого нового сценария используйте свежий `eventId`.

Для валидного события consumer сначала завершает SQLite-запись, затем фиксирует следующий Kafka offset. Если `eventId` уже есть, сохраняются исходные поля и время обработки, а offset повтора фиксируется. Ошибка записи оставляет offset незафиксированным, поэтому событие доступно для повторной обработки после восстановления.

Некорректный JSON, значение `null` Kafka и данные вне контракта пропускаются. Сервис пишет `notification_skipped` с причиной, партицией и offset, затем фиксирует следующий offset. Для негативной проверки отправьте сломанный JSON и следом валидное событие с другим `eventId`. Дождитесь записи второго события, проверьте отсутствие строки для первого и найдите `reason=invalid_json` в логе `docker logs orangebrew-local-aqa-notifications-1`. Для проверки схемы можно отправить валидный JSON с числовым `userId` и проверить `reason=invalid_userId`.

## Проверка и очистка SQLite

Пример JDBC URL для текущего расположения проекта.

```text
jdbc:sqlite:C:/Users/user/Documents/ChatGPT/OrangeBrew/.local/aqa-data/notifications.db
```

Каталог `.local/aqa-data` исключён из Git. База использует rollback journal (`DELETE`) и следующую схему.

```sql
CREATE TABLE notifications (
  event_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  processed_at TEXT NOT NULL
);
```

`processed_at` хранит время первой успешной записи в UTC в формате ISO 8601, например `2026-12-05T07:30:12.123Z`. После подтверждения отправки producer опрашивайте SQLite короткими запросами с общим таймаутом. Подтверждение producer означает, что сообщение принял брокер. Для чтения в Java используйте короткие транзакции и закрывайте `ResultSet` после каждой попытки.

```sql
SELECT event_id, user_id, type, message, processed_at
FROM notifications
WHERE event_id = ?;
```

1. Дождитесь обработки своих событий и вызовите `.\.local\OrangeBrew.ps1 -Action stop-aqa`. Этот вызов останавливает consumer, чтобы Java могла очистить SQLite без одновременной записи из контейнера.
2. Удалите строки своего прогона параметризованным `DELETE FROM notifications WHERE event_id = ?`, зафиксируйте транзакцию и закройте JDBC-соединение.
3. Выполните `-Action start-aqa` и дождитесь `/health`. Kafka хранит записи до истечения retention, а группа продолжает чтение с сохранённого offset. Для следующего прогона используйте новые ID.

## Проверки сервиса

Из `tools/aqa-notifications` на Windows с Node.js 24 выполните `npm ci`, затем `npm test`. Для проверки через настоящий Kafka и тот же файл SQLite запустите стенд и выполните `npm run test:integration`. Smoke-тест печатает префикс ID для очистки своих строк и проверяет сохранённые Kafka offsets наряду с SQL-результатами.
