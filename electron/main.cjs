"use strict";
/**
 * Voicemod Studio — Electron-оболочка (Windows .exe).
 *
 * Безопасность:
 *  - renderer изолирован: contextIsolation, sandbox, без nodeIntegration, без preload;
 *  - UI отдаётся по собственной схеме app:// (а не file://) с защитой от выхода из каталога dist;
 *  - строгий CSP-заголовок + запрет навигации, window.open и <webview>;
 *  - разрешён только доступ к микрофону (audio) и запись в буфер обмена, остальное запрещено;
 *  - один экземпляр приложения; DevTools отключены в собранной версии.
 */
const { app, BrowserWindow, Menu, protocol, session, shell } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

const SCHEME = "app";
const HOST = "voicemod";
const ORIGIN = `${SCHEME}://${HOST}`;
const DIST = path.resolve(__dirname, "..", "dist");

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Аудио-контекст и воспроизведение монитора не должны блокироваться политикой автоплея.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;

function isOwnUrl(url) {
  try {
    return new URL(url).origin === ORIGIN;
  } catch {
    return false;
  }
}

function registerAppProtocol() {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response("Forbidden", { status: 403 });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405 });

    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (rel === "/" || rel === "") rel = "/index.html";
    if (rel.includes("\0")) return new Response("Bad Request", { status: 400 });

    const file = path.resolve(DIST, "." + rel);
    // защита от path traversal (../, абсолютные пути, обратные слэши)
    if (file !== DIST && !file.startsWith(DIST + path.sep)) return new Response("Forbidden", { status: 403 });

    try {
      const data = await fs.readFile(file);
      return new Response(data, {
        status: 200,
        headers: {
          "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Content-Security-Policy": CSP,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return new Response("Not Found", { status: 404 });
    }
  });
}

function hardenSession(ses) {
  // Разрешаем только микрофон (без камеры/экрана) и копирование в буфер обмена — и только для нашего origin.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const from = details && (details.requestingUrl || wc.getURL());
    if (!isOwnUrl(from)) return callback(false);
    if (permission === "media") {
      const types = (details && details.mediaTypes) || [];
      return callback(!types.includes("video"));
    }
    callback(permission === "clipboard-sanitized-write");
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (!isOwnUrl(requestingOrigin)) return false;
    return permission === "media" || permission === "clipboard-sanitized-write";
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#0a0813",
    title: "Voicemod Studio",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow && mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Никаких новых окон; внешние http(s)-ссылки — в браузере по умолчанию.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isOwnUrl(url)) event.preventDefault();
  });
  mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());

  void mainWindow.loadURL(`${ORIGIN}/index.html`);
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerAppProtocol();
  hardenSession(session.defaultSession);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
