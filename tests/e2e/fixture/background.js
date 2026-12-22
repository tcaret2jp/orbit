// Records what happens, for the test to read; opens a welcome tab when installed, as many extensions do.
globalThis.log = []
globalThis.note = (name) => (...args) => log.push([name, ...args])
chrome.runtime.onInstalled.addListener((d) => {
  log.push(['onInstalled', d.reason])
  if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') })
})
chrome.tabs.onCreated.addListener(note('tabs.onCreated'))
chrome.tabs.onRemoved.addListener(note('tabs.onRemoved'))
chrome.tabs.onActivated.addListener(note('tabs.onActivated'))
chrome.windows.onRemoved.addListener(note('windows.onRemoved'))
chrome.action.onClicked.addListener(note('action.onClicked'))
chrome.commands?.onCommand.addListener(note('commands.onCommand'))
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  log.push(['message', m, sender.tab?.id])
  reply('pong')
})
