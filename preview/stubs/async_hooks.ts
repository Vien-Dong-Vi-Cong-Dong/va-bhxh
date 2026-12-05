// Bản xem trước chạy trong trình duyệt: một người dùng, nên chỉ cần giữ "ngữ cảnh" gần nhất.
export class AsyncLocalStorage<T> {
  private store: T | undefined;
  run<R>(store: T, fn: () => R): R {
    this.store = store;
    return fn();
  }
  getStore(): T | undefined {
    return this.store;
  }
}
export default { AsyncLocalStorage };
