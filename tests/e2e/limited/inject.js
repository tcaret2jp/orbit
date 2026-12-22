globalThis.hits = (globalThis.hits ?? 0) + 1
chrome.runtime.onMessage.addListener((m, _s, reply) => reply('page heard ' + m))
globalThis.hits
