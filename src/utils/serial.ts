/**
 * Последовательная очередь асинхронных задач: каждая следующая начинается только после завершения предыдущей
 * (успешного или с ошибкой). Нужна, чтобы start()/stop() аудио-движка не выполнялись одновременно:
 * иначе быстрый перезапуск (смена микрофона, шумоподавления…) мог «потерять» запуск или оставить поток открытым.
 */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}
