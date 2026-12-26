import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Браузер применяет все политики CSP одновременно, и побеждает самая строгая. Tauri добавляет к странице политику из
// tauri.conf.json, а в index.html лежит своя. Если в index.html нет `ipc:` / `http://ipc.localhost`, команды Windows-оболочки
// (захват микрофона, трей, автозапуск, установка VB-CABLE) блокируются этой политикой, и Tauri переходит на запасной канал.

const root = resolve(__dirname, "..");

function directives(csp: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name, sources.sort());
  }
  return out;
}

function htmlCsp(): string {
  const html = readFileSync(resolve(root, "index.html"), "utf8");
  const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  if (!m) throw new Error("в index.html нет meta Content-Security-Policy");
  return m[1];
}

function tauriCsp(): string {
  const conf = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));
  return conf.app.security.csp as string;
}

describe("CSP страницы и Windows-оболочки согласованы", () => {
  it("index.html пускает канал команд Tauri (ipc: и http://ipc.localhost)", () => {
    const connect = directives(htmlCsp()).get("connect-src") ?? [];
    expect(connect).toContain("ipc:");
    expect(connect).toContain("http://ipc.localhost");
  });

  it("наборы директив и источников в index.html и tauri.conf.json одинаковы", () => {
    const a = directives(htmlCsp());
    const b = directives(tauriCsp());
    expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
    // единственное отличие: data: в script-src нужен HTML-файлу, открытому с диска (см. audio/addWorklet.ts)
    for (const [name, sources] of b) expect(a.get(name), name).toEqual(name === "script-src" ? [...sources, "data:"].sort() : sources);
  });
});
