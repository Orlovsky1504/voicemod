import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PARAMS } from "@/audio/presets";
import { SAVED_UNCHECKED_LABEL } from "@/audio/startErrors";
import { ExternalPanel } from "./ExternalPanel";
import { SignalChain } from "./SignalChain";
import { VoicePanel } from "./VoicePanel";

const noop = vi.fn();

const chain = (extra: object) =>
  renderToStaticMarkup(
    createElement(SignalChain, { running: false, bypass: false, micLabel: "", appMicLabel: "", pre: [], post: [], onOpenExternal: noop, ...extra }),
  );

const external = (extra: object) =>
  renderToStaticMarkup(
    createElement(ExternalPanel, {
      manual: [], setManual: noop, merged: [], noise: { effective: false, suppressedByExternal: false, by: [] }, warnings: [],
      running: false, inputs: [], postOn: true, setPostOn: noop, postId: "saved-post", setPostId: noop, monitorPost: false, setMonitorPost: noop,
      getLevels: () => ({ input: 0, output: 0, post: 0 }), isPostActive: () => false, getPostError: () => "", openHelp: noop, ...extra,
    }),
  );

const voice = (running: boolean) =>
  renderToStaticMarkup(
    createElement(VoicePanel, { params: { ...DEFAULT_PARAMS, radioNoise: 0.5 }, setParams: noop, presetId: null, onPreset: noop, onReset: noop, running }),
  );

describe("до запуска интерфейс не выдаёт предположения за факты", () => {
  it("без микрофонов схема не называет микрофон источником", () => {
    const html = chain({ noMicrophone: true });
    expect(html).toContain("не найден");
    expect(html).not.toContain(">источник<");
    expect(chain({})).toContain(">источник<");
  });

  it("пока устройства не названы, кабель в схеме помечен как непроверенный", () => {
    expect(chain({ unchecked: true })).toContain("кабель ещё не проверен");
    expect(chain({})).not.toContain("кабель ещё не проверен");
  });

  it("доступ есть, а входов нет — устройство «после» отключено, а не «не проверено»", () => {
    const html = external({ devicesKnown: true });
    expect(html).toContain("Выбранное устройство не подключено");
    expect(html).not.toContain(SAVED_UNCHECKED_LABEL);
    expect(external({})).toContain(SAVED_UNCHECKED_LABEL);
  });

  it("остановленное приложение не пишет, что уже читает кабель и что шум эфира идёт", () => {
    expect(external({})).toContain("Сравнение начнётся после запуска");
    expect(voice(false)).toContain("Шум эфира после запуска пойдёт постоянно");
    expect(voice(true)).toContain("Шум эфира идёт постоянно");
  });
});
