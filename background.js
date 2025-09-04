// background.js — download bridge
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.action === 'downloadImage') {
    const { imageUrl, targetKey, variationIndex, version } = req;
    const filename = `${targetKey}-${variationIndex}-v${version}.png`;
    chrome.downloads.download(
      { url: imageUrl, filename: `gemini-generations-banana/${filename}`, saveAs: false },
      (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          sendResponse({ status: 'Download failed', error: chrome.runtime.lastError?.message });
        } else {
          sendResponse({ status: 'Download initiated', id: downloadId });
        }
      }
    );
    return true; // async
  }
});
