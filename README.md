# Vela Browser

Браузер на Rust для Windows, Linux, macOS и Android. На компьютере вкладки можно разместить сверху или сбоку, на телефоне список вкладок открывается кнопкой с числом внизу. Нажмите **F2** или откройте **Меню → Оформление**, чтобы настроить стартовую страницу.

[Скачать для Windows x64](https://github.com/Hackep1551/vela-browser/releases/latest/download/Vela-windows-x64.exe) · [Скачать для Linux x86‑64](https://github.com/Hackep1551/vela-browser/releases/latest/download/Vela-linux-x86_64.tar.gz) · [Android APK](https://github.com/Hackep1551/vela-browser/releases/latest/download/Vela-android.apk) · [Все выпуски](https://github.com/Hackep1551/vela-browser/releases)

![Стартовая страница Vela в стиле «Север»](assets/vela.jpg)

## Запуск

- **Windows** — запустите EXE. Нужен Microsoft Edge WebView2 Runtime. Сборка без цифровой подписи.
- **Linux** — распакуйте архив и запустите `./vela`. Нужны GTK 3, WebKitGTK 4.1, OpenSSL 3 и X11 или XWayland.
- **macOS** — доступна сборка из исходников. Запуск на Mac пока не проверен.
- **Android 9 и новее** — установите подписанный APK. Нужен актуальный Android System WebView. Приватные вкладки доступны, если движок поддерживает изолированные профили.

В **Меню → О браузере** можно проверить версию или выключить уведомления. Раз в сутки Vela запрашивает последний стабильный выпуск на GitHub. Если есть обновление, браузер предложит открыть страницу релиза. Файлы скачивает и устанавливает сам пользователь.

## Данные и приватность

- **Настройки → Перенос данных**. На компьютере выберите профиль Chrome, Edge, Яндекс Браузера, Firefox, Brave, Vivaldi, Opera или Chromium для переноса закладок и истории. На всех платформах можно открыть файл закладок HTML или JSON, историю Chrome в JSON и пароли в CSV. Проверьте количество записей и подтвердите перенос. CSV содержит открытые пароли. После проверки удалите его.
- **Настройки → Пароли и карты**. На поддерживаемых HTTPS-формах Vela спрашивает разрешение перед сохранением и подстановкой. Хранилище зашифровано на устройстве. Задайте мастер-пароль длиной от 10 символов и сохраните его в надёжном месте. Для просмотра пароля нажмите на глаз и повторите мастер-пароль. Для карт сохраняются только номер и срок действия.
- **Vela AI** открывается кнопкой со звёздами или сочетанием **Ctrl+Shift+A**. Укажите провайдера, модель и ключ. Поиск и управление включены по умолчанию. Перед действием или отправкой фрагмента страницы провайдеру Vela запрашивает подтверждение. Для управления требуется модель с поддержкой вызова функций.
- В приватных вкладках история Vela, помощник и автозаполнение отключены. Приватный режим не скрывает IP-адрес.

## Сборка

Установите Rust stable и Node.js 22 или новее. Для Windows нужны MSVC и Windows SDK, для macOS — Xcode Command Line Tools. Для Debian 12 установите `build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev libssl-dev`.

```sh
npm ci
npm run browser
```

Готовое приложение появится в корне проекта. `npm test` проверяет логику интерфейса, `npm run test:ui` запускает проверки в Chrome, `npm run browser:test` собирает и запускает браузер с временным профилем.

### Android

Установите JDK 17, Android SDK Platform 36 и NDK 28.2.13676358. Укажите путь к SDK в `ANDROID_HOME`. Из корня проекта выполните команды ниже. В Windows используйте `gradlew.bat` вместо `./gradlew`.

```sh
npm ci
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
cd android
./gradlew assembleDebug
```

APK появится в `android/build/outputs/apk/debug/`. Для сборки под одну архитектуру задайте `VELA_ABIS=arm64-v8a` или `VELA_ABIS=x86_64`.

Для `assembleRelease` нужен Python 3.11+ для списка лицензий. Чтобы подписать APK, задайте переменные окружения `VELA_KEYSTORE` и `VELA_STORE_PASSWORD` для своего хранилища с псевдонимом `vela`. Храните ключ за пределами репозитория.
