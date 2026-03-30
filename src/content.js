const normalizeText = (value) => value.replace(/\s+/g, ' ').trim();

const collectRows = () => {
  const rows = Array.from(document.querySelectorAll('table tbody tr'));

  return rows
    .map((row) => {
      const columns = Array.from(row.querySelectorAll('td')).map((cell) => normalizeText(cell.textContent ?? ''));

      if (!columns.length || columns.every((column) => !column)) {
        return null;
      }

      return {
        collectedAt: new Date().toISOString(),
        pageUrl: window.location.href,
        columns,
      };
    })
    .filter(Boolean);
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SCRAPE_DATA') {
    const rows = collectRows();
    sendResponse({ ok: true, count: rows.length, rows });
  }
});

console.log('[Sample Extension] Content script ready:', window.location.href);
