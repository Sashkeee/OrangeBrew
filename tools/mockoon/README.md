# Учебный Mockoon для OrangeBrew

Готовый mock API для освоения Mockoon: маршруты, несколько ответов, правила по заголовкам и телу запроса, JSON Schema, задержки, переменные состояния и WebSocket streaming. Используется официальный Mockoon CLI **9.10.0**, версия закреплена в `package-lock.json` и Docker Compose.

Этот стенд подменяет часть **backend API для клиента**. Настоящий ESP32 подключается к OrangeBrew как WebSocket-клиент; такой путь проверяет отдельный [симулятор оборудования](../equipment-simulator/README.md). Учебный Mockoon не подключается к настоящему backend, Kafka и оборудованию.

## Запуск

Из корня репозитория, Node.js 22 или новее:

```powershell
npm --prefix tools/mockoon ci
npm --prefix tools/mockoon start
```

HTTP API: `http://127.0.0.1:4011`. Остановка: `Ctrl+C`.

Либо одной командой через Docker, без локальной установки Node.js:

```powershell
docker compose -f docker-compose.mockoon.yml up
```

Остановка контейнера: `Ctrl+C`, удаление остановленного контейнера: `docker compose -f docker-compose.mockoon.yml down`. Порт опубликован только на `127.0.0.1`. Mockoon Admin API отключён. В Docker процесс слушает `0.0.0.0` внутри контейнера, чтобы опубликованный порт был доступен.

В Mockoon Desktop 9.10.0 или новее открой `orangebrew-lab.json` кнопкой **Open environment** (открытие локального environment), затем запусти environment. Одновременно используй один способ запуска: Desktop, CLI либо Docker — они занимают одинаковый порт.

## Первый запрос и учебная авторизация

```powershell
Invoke-RestMethod http://127.0.0.1:4011/health

$labHeaders = @{ Authorization = 'Bearer mock-lab-token' }
Invoke-RestMethod http://127.0.0.1:4011/api/sensors -Headers $labHeaders

Invoke-RestMethod http://127.0.0.1:4011/auth/login -Method Post `
  -ContentType 'application/json' `
  -Body '{"username":"mock-user","password":"mock-password"}'
```

`mock-user`, `mock-password` и `mock-lab-token` — открытые синтетические значения для упражнения. Реальные пароли, JWT и ключи устройств здесь не нужны. Правила проверяют совпадение строк; это не настоящая система авторизации. `GET /auth/me` и все `/api/*` маршруты требуют учебный Bearer token.

## Маршруты

| Метод и путь | Пример поведения |
|---|---|
| `GET /health` | Проверка готовности без авторизации |
| `POST /auth/login` | Проверка username **AND** password |
| `GET /auth/me` | Учебный пользователь |
| `GET /api/devices` | Одно виртуальное устройство |
| `GET /api/sensors` | Температуры котла и колонны |
| `GET /api/sensors/discovered` | Адреса двух датчиков |
| `GET /api/sensors/config` | Имена и роли датчиков |
| `GET /api/control` | Текущие учебные heater/pump значения |
| `POST /api/control/heater` | `{"value":72}`; целое число 0–100 |
| `POST /api/control/pump` | `{"value":true}`; boolean |
| `POST /api/control/emergency-stop` | Сброс heater в 0 и pump в false |
| `GET /api/process/status` | Заранее заданное состояние IDLE |
| `WS /lab/telemetry` | Заранее заданные показания раз в секунду |

Нереализованные маршруты возвращают 404. Это небольшой учебный набор, а не полная замена backend для всех страниц OrangeBrew. Температуры фиксированы и не зависят от heater; тепловая модель находится в симуляторе оборудования. Global variables общие для этого environment, без многопользовательской изоляции, и сбрасываются при перезапуске.

В учебном `POST /api/control/heater` запросы проверяются строже, чем в текущем продукте: Mockoon возвращает 400 для значений вне диапазона, строк и дробей; настоящий backend ограничивает/преобразует входное значение. Это отдельное упражнение по JSON Schema, а не описание полного контракта продукта.

## Переключение сценариев

Для `GET /auth/me` и `/api/*` запросов используй заголовок `X-Mock-Scenario`:

| Значение | Ответ |
|---|---|
| Заголовок отсутствует / `normal` | Обычный ответ |
| `slow` | Ответ через 1500 мс |
| `error` | 503 — оборудование недоступно |
| `unauthorized` | 401 |
| `sensor-missing` | Пустые показания на `/api/sensors` и пустой список на `/api/sensors/discovered` |

```powershell
$labHeaders = @{ Authorization = 'Bearer mock-lab-token'; 'X-Mock-Scenario' = 'error' }
Invoke-RestMethod http://127.0.0.1:4011/api/sensors -Headers $labHeaders
```

PowerShell покажет HTTP 503 как ошибку команды — это ожидаемый результат сценария. Незнакомое значение сценария выбирает обычный ответ. Правила проверяются по порядку: авторизация → валидация тела (для команд) → специальные сценарии → ответ по умолчанию. Например, невалидная команда с `X-Mock-Scenario: error` вернёт 400, а запрос без токена вернёт 401.

## Упражнения

1. Открой `GET api/sensors` в Desktop. Посмотри **Responses**, **Rules**, latency и default response. Измени температуру обычного ответа и проверь результат запросом.
2. Отправь `normal`, `slow`, `error`, `sensor-missing` запросы. Найди выбранный ответ в **Logs** Desktop. Убедись, что задержка относится только к `slow`.
3. Открой `POST api/control/heater`. В **Data buckets** найди `heaterSchema`. Отправь `{}`, `{"value":"72"}`, `{"value":101}` и `{"value":72}`; сравни статусы.
4. После успешной команды вызови `GET api/control`: `setGlobalVar` сохранил heater. Выполни emergency-stop и проверь сброс. Перезапусти environment и проверь начальное состояние.
5. Проверь WebSocket в консоли браузера:

   ```javascript
   const labSocket = new WebSocket('ws://127.0.0.1:4011/lab/telemetry');
   labSocket.onmessage = event => console.log(JSON.parse(event.data));
   // После упражнения:
   labSocket.close();
   ```

   Mockoon играет роль сервера и отправляет снимки. Учебный поток не проверяет паринг, device API key и сетевой путь настоящего ESP32.
6. Добавь новый ответ `overheat` для `GET api/sensors` с температурой 110 °C и правилом по `X-Mock-Scenario`. Добавь такую же проверку в `smoke.mjs` и выполни smoke.

Desktop редактирует непосредственно JSON-файл; эти изменения можно хранить в Git. `npm run build` заново создаёт исходный пример из `build-lab.mjs` и **перезаписывает правки Desktop**. Для собственных упражнений используй копию JSON или меняй генератор.

## Проверка стенда

```powershell
npm --prefix tools/mockoon run validate
npm --prefix tools/mockoon run smoke
```

`validate` проверяет JSON официальной схемой CLI. `smoke` самостоятельно запускает закреплённый CLI на свободном локальном порту, проверяет ответы HTTP, JSON Schema, авторизацию, сохранение состояния, задержку и поток WebSocket, затем завершает запущенный процесс. Основной порт 4011 не занимает.

Официальные материалы: [запуск CLI/Docker](https://github.com/mockoon/mockoon/tree/v9.10.0/packages/cli), [правила ответов](https://mockoon.com/docs/latest/route-responses/dynamic-rules/), [переменные](https://mockoon.com/docs/latest/templating/mockoon-variables-helpers/), [WebSocket](https://mockoon.com/docs/latest/api-endpoints/websockets/).
