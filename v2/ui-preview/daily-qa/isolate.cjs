// Keep integration tests away from the running desktop daemon. Temporary ports still work.
const original = globalThis.fetch;
function production(url) {
  const u = new URL(url?.url ?? url);
  return ['localhost','127.0.0.1','[::1]'].includes(u.hostname) && ['19305','19310'].includes(u.port);
}
globalThis.fetch = function(url, ...args) {
  if (production(url)) return Promise.reject(new Error('Live desktop endpoint is outside the test environment'));
  return original.call(this,url,...args);
};
if (globalThis.WebSocket) globalThis.WebSocket = class extends WebSocket {
  constructor(url,...args) {
    if (production(url)) throw new Error('Live websocket is outside the test environment');
    super(url,...args);
  }
};
