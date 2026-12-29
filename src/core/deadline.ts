/** Bound waiting time and clear timers on early completion. Does not cancel the underlying I/O. */
export async function within<T>(work: () => Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) throw new Error(label + "：时间预算已用完");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(label + "：等待超时")), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
