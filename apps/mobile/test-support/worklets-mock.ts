export function scheduleOnRN<T extends unknown[]>(callback: (...args: T) => void, ...args: T) {
  return callback(...args);
}

export function scheduleOnUI<T>(callback: T) {
  if (typeof callback === "function") {
    (callback as () => void)();
  }
  return callback;
}
