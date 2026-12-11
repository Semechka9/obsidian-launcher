# Диагностика Telegram callback в notify-telegram

Индикатор кнопки прекращается после успешного `answerCallbackQuery`. Ответ HTTP 200 на webhook и `answerCallbackQuery` — два независимых действия. Сам по себе HTTP 200 не убирает индикатор.

Текущий исходный код и настройки удалённой `notify-telegram` в репозитории отсутствуют. Ниже — порядок проверки; точную причину устанавливают по результатам текущего запроса и логам одного свежего нажатия.

## Проверка за две минуты

1. Запустите `node scripts/telegram-diagnose.mjs` с `TELEGRAM_BOT_TOKEN` в окружении текущего процесса. Скрипт выполняет только `getMe` и `getWebhookInfo`, не меняет webhook и не сохраняет токен. `getMe` должен показать ожидаемого бота. `getWebhookInfo.result.url` должен точно совпадать с `https://vpshtyeamejseeeqdllt.supabase.co/functions/v1/notify-telegram`.
2. В **Supabase → Edge Functions → notify-telegram → Settings** отключите требование JWT для этой функции (`verify_jwt = false`). Telegram не передаёт Supabase `Authorization`. Компенсируйте это проверкой `X-Telegram-Bot-Api-Secret-Token`, заданного через `setWebhook.secret_token`; секрет хранится на сервере. Проверка JWT и секрет Telegram — разные механизмы.
3. Откройте **Invocations** и **Logs**, нажмите свежую кнопку один раз. Запишите UTC-время, HTTP-статус, `update_id`, `callback_query.id`, этап и версию деплоя. Не логируйте токены, заголовок Authorization, полный payload, `review_data` или манифест.
4. Если нет входящего вызова — проверяйте webhook/бота/`allowed_updates`. Если есть 401, но нет лога входа в обработчик — запрос, скорее всего, отклоняет JWT-шлюз. 403 после вашего лога — проверьте собственную проверку секрета/администратора. 404 — URL/название функции/деплой; 500/503 — запуск/код/конфигурация; таймаут — зависшее ожидание или внешний запрос без deadline.
5. Вошли в callback: логируйте `String(callback.from.id)` и настроенный ID без секретов, затем разобранные action/packId. Сравнивайте строки: `String(callback.from.id) === ADMIN_USER_ID.trim()`. `Deno.env.get()` возвращает строку. ID группы/чата не заменяет ID пользователя; `from.id` и `message.chat.id` могут отличаться.
6. После `PATCH` обязательно логируйте HTTP-статус, `code/message` PostgREST и количество строк. Используйте `Prefer: return=representation` с `select=id,status`, проверяйте ровно одну строку. Успешный HTTP с `[]` или `204 return=minimal` не доказывает изменение нужной записи.
7. После вызовов Telegram проверяйте и HTTP, и JSON `ok`. Telegram может вернуть HTTP 200 с `ok:false`; одного `response.ok` недостаточно. Логируйте безопасные `error_code`, `description`, `retry_after`. Для сетевых ошибок не выводите полный URL/stack: URL Bot API содержит токен.

## Причины в порядке прохождения запроса

1. **Webhook отсутствует или относится к другому боту.** Пустой актуальный `url` означает, что webhook сейчас не установлен именно для проверяемого токена. Успех прежнего `setWebhook` подтверждает только тот момент. Другой деплой, скрипт, окружение или `deleteWebhook` мог изменить состояние. Проверьте `getMe`, одинаковый токен и точный URL.
2. **Не доставляются callback update.** В `allowed_updates` должен быть `callback_query` либо настройка должна разрешать его по умолчанию. Передача только `message` исключает нажатия. Проверяйте TLS/DNS, доступность функции и `last_error_message`. Обычный `getUpdates` одновременно с активным webhook вызывает конфликт; не удаляйте webhook ради проверки очереди.
3. **Supabase отклоняет запрос до пользовательского кода.** При включённой JWT-проверке Telegram не может авторизоваться. Секреты бота/сервисный ключ внутри функции не устраняют 401 на шлюзе. Неверная собственная проверка webhook secret даёт похожий симптом, но уже после входа в код.
4. **Не тот деплой или ветка обработчика.** Callback нужно обрабатывать до ветки database webhook с `payload.record`. JSON Telegram содержит корневой `callback_query`, а идентификатор для ответа находится в `callback_query.id`, не `update_id` и не `message_id`. Ошибка импорта, парсинга JSON, отсутствующая env-переменная или ранний `return` могут оборвать обработку раньше ответа. Добавьте постоянный маркер версии в лог.
5. **Проверка администратора.** Строгое сравнение `number === string` всегда ложно; также мешают пробелы и путаница между личным user ID и групповым chat ID. Даже отказ в доступе должен отвечать на callback, если сам webhook подлинный.
6. **Повреждённый callback_data.** Формат производителя кнопок и парсер должны совпадать. В этой схеме `id` — текст: UUID или старый 64-hex. Не используйте `parseInt`/`Number`. В Telegram `callback_data` ограничена 64 байтами: `approve:<UUID>` помещается; `approve:<64-hex>` — нет. Для старых ID нужна короткая серверная ссылка/таблица соответствия; усекать ID нельзя.
7. **Ошибка Supabase PATCH.** Неправильный проект/ключ, истёкший или подменённый пользовательским JWT Authorization, отсутствие прав, несовместимый тип ID в реальной базе, неверный статус или неверный URL фильтра. Настоящий `service_role` обходит RLS, поэтому сама RLS обычно не причина при верном сервисном ключе. Обычный публичный ключ обновлять `status` не может. При фильтре `status=eq.pending` повторное нажатие даст ноль строк — надо прочитать текущий статус и отличить повтор от неправильного ID.
8. **Триггер/ограничение базы.** Локальный `community/supabase.sql` содержит BEFORE UPDATE trigger: он проверяет `manifest` и `review_data` даже при изменении только `status`. Повреждённая старая запись может вызвать `Invalid community manifest ...` / `Invalid private community review data`. Зафиксируйте реальное тело ошибки. Наличие этих правил на сервере нужно проверить — локальный файл не подтверждает применение миграции.
9. **Задержка до answerCallbackQuery.** Долгий PATCH, сетевые ожидания без таймаута, холодный запуск или необработанное исключение оставляют индикатор. Telegram callback может устареть: `query is too old and response timeout expired or query ID is invalid`. Быстрый первый ACK до базы убирает зависание; итог показывается в изменённом сообщении.
10. **Ответ Telegram не принят.** Неверный токен, ответ не тому callback ID/другому боту, уже просроченный запрос, Telegram 429/network outage. Повторная попытка из `finally` полезна, но абсолютную доставку при сетевом отказе гарантировать нельзя.
11. **editMessageText завершился ошибкой.** HTML/Markdown entities, неэкранированные символы пользовательского названия, длина больше 4096 символов, одинаковый текст (`message is not modified`), неправильный chat/message ID, недоступное или удалённое сообщение, inline-сообщение с отдельным `inline_message_id`. Используйте plain text, ограничение длины, `reply_markup: {inline_keyboard: []}` и отдельное логирование. Если PATCH и ACK были раньше, ошибка редактирования сама по себе не объясняет отсутствие изменения в базе.
12. **Очередь и повторы.** `pending_update_count` — симптом недоставленных updates, а не доказательство причины. Telegram повторяет webhook после неуспеха; старый `last_error_message` может остаться после восстановления, поэтому сравнивайте время ошибки со свежим нажатием и смотрите, уменьшается ли очередь. Не включайте `drop_pending_updates=true` автоматически: это удалит ожидающие updates. Старые callback после восстановления могут уже не принимать ACK.

## Проверка PATCH

Используйте только серверную среду с `SUPABASE_SERVICE_ROLE_KEY`; не передавайте ключ в лаунчер или чат. Для диагностики потребуется реальная заявка: следующий PATCH меняет её статус.

```http
PATCH /rest/v1/community_packs?id=eq.<ТОЧНЫЙ_ID>&status=eq.pending&select=id,status
apikey: <SUPABASE_SERVICE_ROLE_KEY>
Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>
Content-Type: application/json
Prefer: return=representation

{"status":"approved"}
```

Ожидается HTTP 200 и `[ { "id": "...", "status": "approved" } ]`. Если `[]`, прочитайте `id,status` той же записи тем же сервисным ключом, без `status=eq.pending`. Не используйте `select=*`: приватные данные не нужны для диагностики.

## Подключение примера обработчика

`community/telegram-callback.ts` — отдельный пример для копирования в Edge Function, а не замена существующего отправителя database webhook. Настоящий исходный код `notify-telegram` сначала нужно получить с сервера и сохранить его остальные ветки.

Обработчик принимает только `approve:<UUID>` / `reject:<UUID>`; при необходимости согласуйте формат с генератором кнопок. Настройте серверные переменные `TELEGRAM_BOT_TOKEN`, `ADMIN_USER_ID`, `ADMIN_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, а также доступные Supabase `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY`. Сервисный ключ и токен не пишите в репозиторий.

Сначала сформируйте payload и конфигурацию, затем **до** ветки `payload.record`:

```ts
if (payload.callback_query) {
  const config = {
    botToken: Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '',
    supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
    serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    adminUserId: Deno.env.get('ADMIN_USER_ID') ?? '',
    adminChatId: Deno.env.get('ADMIN_CHAT_ID') ?? '',
    webhookSecret: Deno.env.get('TELEGRAM_WEBHOOK_SECRET') ?? ''
  }
  return await handleTelegramCallback(req, payload, config)
}
```

Для немедленного HTTP 200 можно после проверки webhook secret запускать обработку через `EdgeRuntime.waitUntil(job)` и возвращать 200 из маршрута. Проверку подлинности делайте **до** раннего ответа; также обработайте rejection фоновой задачи. Этот вариант подтверждает доставку до завершения БД, поэтому сбои задачи видны по логам и требуют повтора пользователем. Обычный пример выше уже быстро отвечает на сам callback, а сетевые операции ограничены таймаутами.

Первый ACK сообщает «Проверяем заявку…», чтобы индикатор не зависел. Итог «Заявка одобрена» / «Заявка отклонена» записывается в исходное сообщение. Ошибка редактирования не откатывает успешный PATCH и логируется отдельно. Устаревший callback и недоступный Telegram всё равно могут не принять ACK — обработчик гарантирует попытку и диагностику, а не внешнюю доставку.
