/**
 * Первый вызов выполняется сразу, всплеск следующих в течение `ms` сворачивается в один — в конце паузы.
 * Для `devicechange`: пропажу кабеля надо заметить без задержки, а пачку событий не опрашивать по каждому.
 */
export function coalesce(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let again = false;
  const fire = () => {
    fn();
    timer = setTimeout(() => {
      timer = null;
      if (again) {
        again = false;
        fire();
      }
    }, ms);
  };
  return Object.assign(
    () => {
      if (timer === null) fire();
      else again = true;
    },
    {
      cancel() {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        again = false;
      },
    },
  );
}
