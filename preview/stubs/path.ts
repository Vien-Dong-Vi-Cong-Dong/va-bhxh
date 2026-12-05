const join = (...parts: string[]) => parts.filter(Boolean).join('/').replace(/\/+/g, '/');
const resolve = (...parts: string[]) => '/' + join(...parts).replace(/^\/+/, '');
const path = { join, resolve, basename: (p: string) => p.split('/').pop() || '', dirname: (p: string) => p.split('/').slice(0, -1).join('/') || '/' };
export { join, resolve };
export default path;
