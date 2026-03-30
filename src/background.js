chrome.runtime.onInstalled.addListener(() => {
  console.log('[Sample Extension] Extension installed.');
});

const parseResponseBody = async (response) => {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  try {
    return await response.text();
  } catch {
    return null;
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'POST_TO_SERVER') {
    const { endpoint, payload, apiKey } = message.payload ?? {};

    if (!endpoint) {
      sendResponse({ ok: false, error: 'Missing endpoint' });
      return;
    }

    fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
      },
      body: JSON.stringify(payload),
    })
      .then(async (response) => {
        const body = await parseResponseBody(response);
        sendResponse({
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          body,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return true;
  }

  if (message?.type === 'PING') {
    sendResponse({ ok: true, source: 'background' });
  }
});
