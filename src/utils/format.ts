/** Число так, как его пишут по-русски: запятая и настоящий минус — как в подсказках и на карточках голосов. */
export function ruNumber(value: number, digits: number): string {
  const text = value.toFixed(digits);
  // «−0,0» после округления — это ноль
  return (Number(text) === 0 ? text.replace("-", "") : text.replace("-", "−")).replace(".", ",");
}
