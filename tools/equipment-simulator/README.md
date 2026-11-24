# Виртуальное оборудование OrangeBrew

Этот сервис позволяет тестировать продукт без ESP32. Он работает отдельным процессом, сам подключается к настоящему backend по WebSocket, проходит паринг, отправляет показания датчиков и принимает команды управления.

```text
Frontend → настоящий OrangeBrew backend ⇄ виртуальная ESP32
                        ↓                       ↑
               события / Kafka outbox    HTTP API сценариев
```

Для освоения готового mock-сервера рядом находится [учебный стенд Mockoon](../mockoon/README.md). Он подменяет API backend для отдельных упражнений. Виртуальная ESP32 проверяет путь оборудования через настоящий backend.

## Запуск локально

Нужен Node.js 22.9 или новее. Команды ниже — для PowerShell из корня репозитория.

В первом терминале запустить backend с отдельной тестовой базой:

```powershell
cd backend
npm ci
$env:JWT_SECRET = [guid]::NewGuid().ToString('N')
$env:CONNECTION_TYPE = 'wifi'
$env:DB_PATH = './data/simulator.db'
$env:KAFKA_PUBLISH_ENABLED = 'false'
$env:EVENTS_CAPTURE_ENABLED = 'true'
npm run dev
```

Во втором терминале:

```powershell
cd tools/equipment-simulator
npm ci
Copy-Item .env.example .env
npm start
```

По умолчанию backend доступен на `http://127.0.0.1:3001`, управляющий API симулятора — на `http://127.0.0.1:4010`. Создаётся устройство `sim-esp32-1` с четырьмя датчиками. До паринга оно отключено.

Чтобы использовать интерфейс продукта, запустить frontend обычной командой `npm run dev` из каталога `frontend`. Адреса API/WS менять не требуется. Для симулятора backend должен работать в режиме `wifi`.

## Первое подключение

Можно создать код на странице добавления устройства в OrangeBrew и отправить его симулятору. Полный вариант через API:

```powershell
$backendUri = 'http://127.0.0.1:3001'
$simulatorUri = 'http://127.0.0.1:4010'
# Эти credentials применяются только к новой тестовой БД.
$login = Invoke-RestMethod "$backendUri/auth/login" -Method Post -ContentType 'application/json' -Body (@{
    username = 'admin'; password = 'admin123'
} | ConvertTo-Json)
$orangeHeaders = @{ Authorization = "Bearer $($login.token)" }
$pairing = Invoke-RestMethod "$backendUri/api/devices/pair/init" -Method Post -Headers $orangeHeaders
Invoke-RestMethod "$simulatorUri/api/devices/sim-esp32-1/pair" -Method Post -ContentType 'application/json' -Body (@{
    pairingCode = $pairing.pairing_code
} | ConvertTo-Json)
Start-Sleep -Seconds 2
$device = Invoke-RestMethod "$simulatorUri/api/devices/sim-esp32-1"
$device | ConvertTo-Json -Depth 6
```

Симулятор получает ключ устройства и сохраняет его в `.local/credentials.json`. После паринга он переподключается с этим ключом. При следующем запуске определённые в конфигурации устройства с сохранённым ключом подключаются автоматически. Ключи не возвращаются управляющим API. При удалении устройства в OrangeBrew потребуется новый паринг.

`status=connected` означает открытое соединение и отправленный `auth`: текущий протокол backend не отправляет отдельное подтверждение авторизации. Проверять результат можно в списке устройств OrangeBrew. Отказ авторизации останавливает повторные попытки и показывает `lastError=authentication_rejected`.

## Настройка датчиков и нагрев

Адреса датчиков уникальны для каждого ID симулятора и остаются постоянными после перезапуска. В OrangeBrew открыть настройки датчиков, включить обнаруженные датчики и назначить им роли `boiler`, `column`, `dephleg`, `output`. Это также можно сделать через API:

```powershell
$device = Invoke-RestMethod "$simulatorUri/api/devices/sim-esp32-1"
$sensorConfig = @($device.sensors | ForEach-Object {
    @{ address = $_.address; name = $_.role; role = $_.role; enabled = $true }
})
Invoke-RestMethod "$backendUri/api/sensors/config" -Method Put -Headers $orangeHeaders -ContentType 'application/json' -Body (@{
    sensors = $sensorConfig
} | ConvertTo-Json -Depth 5)
# Инициализировать ProcessManager и отправитель команд для текущего пользователя.
Invoke-RestMethod "$backendUri/api/process/status" -Headers $orangeHeaders
Invoke-RestMethod "$backendUri/api/control/heater" -Method Post -Headers $orangeHeaders -ContentType 'application/json' -Body '{"value":100}'
```

Температура куба начнёт расти. Затем установить мощность 0 или запустить рецепт из интерфейса: PID управляет виртуальным нагревателем тем же сетевым путём, что и настоящим.

Для проверки PID выбирать конкретные устройство и датчик куба. Ненастроенный датчик обнаруживается, но не получает роль автоматически. Backend сейчас отправляет ручные команды всем подключённым устройствам владельца; симулятор сохраняет это поведение проекта.

## Сценарии отказов

```powershell
$deviceUri = "$simulatorUri/api/devices/sim-esp32-1"
# Зависшие показания; физическая модель продолжает меняться.
Invoke-RestMethod "$deviceUri/scenario" -Method Post -ContentType 'application/json' -Body '{"name":"frozen"}'
# Исчезновение первого датчика (или передать конкретный address).
Invoke-RestMethod "$deviceUri/scenario" -Method Post -ContentType 'application/json' -Body '{"name":"sensor-missing"}'
# Фиксированное завышенное показание первого датчика.
Invoke-RestMethod "$deviceUri/scenario" -Method Post -ContentType 'application/json' -Body '{"name":"overheat","temperature":110}'
# Вернуть обычные показания, сохранив температуру и выходы оборудования.
Invoke-RestMethod "$deviceUri/scenario" -Method Post -ContentType 'application/json' -Body '{"name":"normal"}'
# Отключить сеть на 5 секунд с автоматическим восстановлением.
Invoke-RestMethod "$deviceUri/disconnect" -Method Post -ContentType 'application/json' -Body '{"durationMs":5000}'
# Установить физическую температуру датчика по роли или адресу.
Invoke-RestMethod "$deviceUri/temperatures" -Method Post -ContentType 'application/json' -Body '{"temperatures":{"boiler":65}}'
# Сбросить модель, отключить виртуальные выходы и убрать отказы.
Invoke-RestMethod "$deviceUri/reset" -Method Post -ContentType 'application/json' -Body '{}'
```

`frozen` без адреса замораживает все показания. `sensor-missing` и `overheat` без адреса выбирают первый датчик. Снимок устройства содержит физическую `temp` и передаваемую `reportedTemp`; при пропавшем датчике `reportedTemp=null`, а сам датчик отсутствует в телеметрии. Backend может некоторое время показывать последнее значение: обнаруженные датчики имеют TTL 60 секунд.

Отключение сети сохраняет температуру и состояние выходов; модель продолжает работать. Для постоянного отключения отправить `{}` в `/disconnect`, для возвращения — `{}` в `/connect`. `/reset` меняет локальную модель, но работающий PID может снова отправить команду: перед полным сбросом остановить процесс в OrangeBrew.

## Несколько устройств

В `.env` раскомментировать `SIMULATOR_DEVICES_FILE=devices.example.json` и перезапустить сервис. Для каждого устройства создать отдельный pairing code, при необходимости под разными пользователями. Поля описания: `id`, `name`, `speed` (0.1–100), `sensors` (необязательно, уникальные `address` и `role`, начальная `temp`).

Создать устройство во время работы:

```powershell
Invoke-RestMethod "$simulatorUri/api/devices" -Method Post -ContentType 'application/json' -Body '{"id":"sim-esp32-3","name":"Third ESP32","speed":10}'
```

Добавленные через API описания живут до перезапуска. Для постоянного набора внести их в devices JSON; сохранённые ключи переиспользуются по ID. Удаление через `DELETE /api/devices/:id` удаляет локальный ключ, но не запись устройства в OrangeBrew.

Модель детерминирована, без случайного шума. `speed` ускоряет тепловую модель, но не таймер рецепта, интервалы WebSocket или время backend. Для обычной проверки PID начинать со `speed=1`; высокая скорость удобна для коротких сценариев.

## Управляющий HTTP API

| Метод | Путь | Назначение / JSON |
|---|---|---|
| GET | /health | Готовность сервиса |
| GET | /api/scenarios | Список отказов |
| GET / POST | /api/devices | Список / создание (`id`, `name?`, `speed?`, `sensors?`, `apiKey?`) |
| GET / DELETE | /api/devices/:id | Снимок / удаление |
| POST | /api/devices/:id/pair | `{"pairingCode":"ABC234"}` |
| POST | /api/devices/:id/connect | `{}` |
| POST | /api/devices/:id/disconnect | `{"durationMs":5000}`, максимум 10 минут |
| POST | /api/devices/:id/scenario | `{"name":"frozen","address":"28-…"}` |
| POST | /api/devices/:id/temperatures | `{"temperatures":{"boiler":30}}` |
| POST | /api/devices/:id/reset | `{}` |

API по умолчанию слушает loopback, не разрешает браузерные запросы с Origin и ограничивает тело 16 KiB. Для bearer-защиты задать `SIMULATOR_API_TOKEN` и добавлять `Authorization: Bearer <token>` во все `/api` запросы. При привязке не к loopback обязателен token длиной от 16 символов. На Windows права к файлу ключей определяются ACL каталога; на Unix файл создаётся с режимом 0600.

## Docker и Kafka

Из корня репозитория:

```powershell
$env:JWT_SECRET = [guid]::NewGuid().ToString('N')
$env:SIMULATOR_API_TOKEN = [guid]::NewGuid().ToString('N')
docker compose -f docker-compose.test.yml -f docker-compose.simulator.yml up -d --build
```

Overlay включает `wifi` у backend и подключает симулятор к `ws://backend-test:3001/ws`. API публикуется только на `127.0.0.1:4010`. Для запросов к нему:

```powershell
$simHeaders = @{ Authorization = "Bearer $env:SIMULATOR_API_TOKEN" }
Invoke-RestMethod 'http://127.0.0.1:4010/api/devices' -Headers $simHeaders
```

В примерах выше добавлять `-Headers $simHeaders` к запросам симулятора. Backend использует собственный JWT. Ключи сохраняются в volume `simulator-state`.

Overlay собирает backend из текущей ветки; frontend использует образ из существующего test Compose. Если инфраструктура Kafka уже запущена по [runbook](../../docs/OBSERVABILITY_RUNBOOK.md), дополнительно объединить `docker-compose.kafka.yml`:

```powershell
$env:APP_ENV = 'test'
docker compose -f docker-compose.test.yml -f docker-compose.kafka.yml -f docker-compose.simulator.yml up -d --build
```

Симулятор не обращается к Kafka напрямую. События процесса сохраняет и публикует настоящий backend. Его журнал и JSON логи симулятора может собирать существующий Filebeat pipeline.

## Проверка

```powershell
npm --prefix tools/equipment-simulator test
# Нужны также установленные зависимости backend.
npm --prefix tools/equipment-simulator run smoke
```

Автотесты проверяют паринг, сохранение ключа, команды, ping/pong, повторное соединение, изоляцию устройств, отказы и управляющий API. Product smoke сам запускает настоящий backend на свободном порту с новой временной SQLite БД, проходит паринг, настраивает датчики, проверяет нагрев и PID, паузу, отказы, отключение/возвращение и сохранённые события outbox. Настоящий broker Kafka для этого теста не нужен; доставка в broker/Elastic проверяется существующим observability стендом.

Тестовая БД, ключи и backend log остаются в игнорируемом каталоге `tools/equipment-simulator/.local/product-smoke-*` для диагностики. Реальные БД и сохранённые подключения симулятора не используются. На выходе smoke останавливает свои процессы.

Физическая модель предназначена для функциональных проверок. Она не подтверждает точность PID на реальном котле, работу прошивки, GPIO, SSR или Wi-Fi оборудования.
