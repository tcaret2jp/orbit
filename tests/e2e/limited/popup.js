// As password managers do: only a page that knows it is the popup gives itself a width.
if (chrome.extension.getViews({ type: 'popup' }).includes(window)) document.body.style.width = '410px'
document.body.append('popup')
