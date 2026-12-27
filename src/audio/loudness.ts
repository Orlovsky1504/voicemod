// Выравнивание громкости эффектов. Без него переключение пресета меняло громкость в эфире: искажение поднимало тихий
// сигнал на 15–31 дБ («Монстр» был на 13 дБ громче «Оригинала» вместе с фоном), а кольцевая модуляция, наоборот,
// делала «Робота» на 6 дБ тише. Те же формулы — в прямом тракте (src-tauri/src/dsp.rs).

/** Типичный пик голоса на входе эффектов: на этом уровне искажение не меняет громкость. */
export const LOUDNESS_REF = 0.15;

/** Множитель после искажения (≤ 1): выход при входе LOUDNESS_REF равен LOUDNESS_REF. */
export function distortionMakeup(amount: number): number {
  if (!(amount >= 0.001)) return 1;
  const k = 1 + amount * 40;
  const shaped = (1 - amount) * LOUDNESS_REF + amount * (Math.tanh(k * LOUDNESS_REF) / Math.tanh(k));
  return LOUDNESS_REF / shaped;
}

/** Множитель после кольцевой модуляции (≥ 1): средняя мощность смеси (1−r)·x + r·x·sin равна мощности x. */
export function ringMakeup(robot: number): number {
  const r = Math.min(1, Math.max(0, robot || 0));
  return 1 / Math.sqrt((1 - r) ** 2 + (r * r) / 2);
}
