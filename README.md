# Vela Browser

Настольный браузер на Rust. Вкладки можно разместить сверху, вынести на боковую панель или свернуть в ленту значков. Нажмите **F2**, чтобы настроить фон, цвет окна и стартовую страницу.

[Скачать для Windows x64](https://github.com/Hackep1551/vela-browser/releases/latest/download/Vela-windows-x64.exe) · [Скачать для Linux x86‑64](https://github.com/Hackep1551/vela-browser/releases/latest/download/Vela-linux-x86_64.tar.gz) · [Все выпуски](https://github.com/Hackep1551/vela-browser/releases)

![Стартовая страница Vela в стиле «Север»](assets/vela.jpg)

## Запуск

- **Windows** — запустите EXE. Нужен Microsoft Edge WebView2 Runtime. Сборка без цифровой подписи.
- **Linux** — распакуйте архив и запустите `./vela`. Нужны GTK 3, WebKitGTK 4.1, OpenSSL 3 и X11 или XWayland.
- **macOS** — доступна сборка из исходников. Запуск на Mac пока не проверен.

В **Меню → О браузере** можно проверить версию или выключить уведомления. Раз в сутки Vela запрашивает последний стабильный выпуск на GitHub. Если есть обновление, браузер предложит открыть страницу релиза. Файлы скачивает и устанавливает сам пользователь.

**Ctrl+Shift+A** открывает боковую панель Vela AI. Провайдера, модель и ключ выбираете вы. Если разрешить чтение страницы, её содержимое получит выбранный провайдер. В приватных вкладках помощник отключён. Приватный режим не скрывает IP-адрес.

## Сборка

Установите Rust stable и Node.js 22 или новее. Для Windows нужны MSVC и Windows SDK, для macOS — Xcode Command Line Tools. Для Debian 12 установите `build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev libssl-dev`.

```sh
npm ci
npm run browser
```

Готовое приложение появится в корне проекта. `npm test` проверяет интерфейсную логику, `npm run browser:test` собирает и запускает браузер с временным профилем.
