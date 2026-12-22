globalThis.log = []
chrome.tabs.onUpdated.addListener((id, change, tab) => log.push(['updated', change, tab]))
chrome.tabs.onCreated.addListener((tab) => log.push(['created', tab]))
chrome.action.onClicked.addListener((tab) => log.push(['clicked', tab]))
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  log.push(['message', m, sender.id, sender.tab?.id])
  setTimeout(() => reply({ got: m }), 20)
  return true
})
