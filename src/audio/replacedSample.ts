import type { ClickKind, ClickProfile } from "./clickProfile";

export type ReplacedSamples = Partial<Record<ClickKind, ClickProfile>>;

/** Запоминает образец, уходящий из настроек; `null` — запоминать нечего, и прежняя отметка этого вида снимается. */
export function rememberReplaced(map: ReplacedSamples, kind: ClickKind, profile: ClickProfile | null): ReplacedSamples {
  const next = { ...map };
  if (profile) next[kind] = profile;
  else delete next[kind];
  return next;
}
