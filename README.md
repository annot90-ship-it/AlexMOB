# Алекс — версия 0.16.0

Приложение русскоязычного помощника-секретаря «Алекс» (React + TypeScript + Vite + Tailwind CSS + Capacitor + встроенный офлайн-движок речи `sherpa-onnx` и локальная модель Qwen для Android APK), оформленное по образцам из папки `образец_внешнего_вида/`.

## Основные разделы

- **Главная:** заголовок «Ваш Помощник» с роботом из образца (`public/assets/robot_avatar.png`), переключатель режимов прослушивания, крупная кнопка микрофона, поле ввода команды с диктовкой через Android `SpeechRecognizer`, **обучение с подтверждением владельца** (*Общая* / *Личная* база), живые ответы и кнопка **`i`** (офлайн-подсказки и инструкции).
- **Чат:** интерфейс в стиле Telegram без фейковых контактов — кнопка **«Найти устройства в Wi-Fi»**, версионированный протокол (`src/utils/wifiProtocol.ts`), напоминания/будильники с эскалацией другому устройству по Wi-Fi, голосовые сообщения по удержанию и полноэкранный видеозвонок.
- **Настройки:** имя вызова с записью образцов голоса, **4 профиля голоса** (`Dmitri`, `Ruslan`, `Irina`), ночной режим, **выбор установленного VPN-приложения**, раздел **«Библиотека знаний и передача»** (IndexedDB, SHA-256, *Объединить / Только новое*, резервная копия с откатом, «Поделиться»), а также **управление локальной моделью Qwen**, **фоновым откликом на имя** и **Accessibility**.

## Новое в нативной части (0.11–0.16)

- **Локальная LLM Qwen2.5-0.5B (`AlexNativeLlmBridge.java`, `src/utils/nativeLlm.ts`):** не раздувает APK — скачивается или импортируется отдельно с проверкой SHA-256, лимитом размера (1 ГБ) и проверкой свободного места; выгружается из ОЗУ при простое и нехватке памяти.
- **Accessibility и плавающий микрофон (`AlexAccessibilityService.java`, `AlexNativeAccessibilityBridge.java`, `src/utils/accessibility.ts`):** перелистывание экрана, нажатие по тексту, системные кнопки (назад/домой/недавние) и закрытие приложений голосом (`TYPE_ACCESSIBILITY_OVERLAY`, без лишнего `SYSTEM_ALERT_WINDOW`).
- **Фоновый отклик на имя (`AlexWakeWordService.java`, `AlexNativeWakeBridge.java`, `src/utils/wake.ts`):** чувствительность, режим «только на зарядке», звуковой сигнал, ждущий режим и защита от самопрослушивания.
- **Исследование и аудит баз знаний:** скрипты в `tools/`, отчёты в `reports/` и дополнительные проверки в `.github/workflows/` (`audit-knowledge-dataset.yml`, `benchmark-semantic-search.yml`, `build-golden-dialogue-library.yml`).

## Автоматическая сборка APK (обновление поверх старой версии)

В `.github/workflows/build.yml` при каждом push/PR в `main`/`master` выполняются:
1. Проверка типов (`npm run lint`) и сборка веб-версии (`dist/`, артефакт `alexmob-web-dist`).
2. Сборка подписанного **release APK** (имя `AlexMOB-v<version>-b<run_number>.apk`) через Capacitor 7 с:
   - `versionName` из `package.json` (`0.16.0`) и автоматическим ростом `versionCode` (`100 + run_number`);
   - обязательной постоянной подписью из секретов GitHub: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`;
   - иконками робота из `android-icons/mipmap-*`;
   - разрешениями микрофона, камеры, Wi-Fi, `FOREGROUND_SERVICE_MICROPHONE`, `WAKE_LOCK`, `POST_NOTIFICATIONS`, `QUERY_ALL_PACKAGES`, `FileProvider` и `alex_accessibility_service.xml`;
   - вшитыми офлайн-голосами `sherpa-onnx` + Piper VITS (`Dmitri`, `Ruslan`, `Irina`), `llama-android` и всеми 7 нативными мостами (10 Java-файлов из `android-native/`).

> **Примечание по KWS:** официальный `sherpa-onnx 1.12.29` содержит API `KeywordSpotter`, но готовой русской KWS-модели в официальном каталоге пока нет — фоновый отклик сейчас работает через `SpeechRecognizer`.

## Папка с образцами

- `образец_внешнего_вида/01_главная.png`
- `образец_внешнего_вида/02_чат.png`

Подробная история изменений и текущая дорожная карта зафиксированы в `AI_PROMPT.md` и `HISTORY.md`.


## Запуск

```bash
npm install
npm run dev
```

Сборка и проверка типов:

```bash
npm run build
npm run lint
```
