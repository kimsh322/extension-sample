// ── DOM 참조 ──

const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const progressEl = document.getElementById('progress');
const statsEl = document.getElementById('stats');
const statSuccess = document.getElementById('statSuccess');
const statFail = document.getElementById('statFail');
const statSent = document.getElementById('statSent');
const pageIndexInput = document.getElementById('pageIndexInput');

// ── 설정 상수 ──
// TODO: 수집한 데이터를 전송할 서버 엔드포인트
const SERVER_ENDPOINT = '';
const SERVER_API_KEY = '';

// TODO: 이 익스텐션이 동작할 대상 사이트 URL 프리픽스 (빈 문자열이면 모든 사이트에서 동작)
const TARGET_URL_PREFIX = '';

// TODO: 배치 처리 파라미터
const BATCH_SIZE = 10;
const DELAY_BETWEEN_ITEMS = 1500;
const DELAY_BETWEEN_BATCHES = 5000;

let isRunning = false;

// ── 공통 헬퍼 ──

const getActiveTab = async () => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
};

const ensureTargetTab = async () => {
  const tab = await getActiveTab();

  if (!tab?.id) {
    throw new Error('활성 탭을 찾을 수 없습니다');
  }

  if (TARGET_URL_PREFIX && !tab.url?.startsWith(TARGET_URL_PREFIX)) {
    throw new Error(`대상 페이지에서만 실행할 수 있습니다: ${TARGET_URL_PREFIX}`);
  }

  return tab;
};

const setStatus = (text, type) => {
  statusEl.textContent = text;
  statusEl.className = `status status--${type}`;
};

const addProgress = (id, text, type) => {
  const div = document.createElement('div');
  div.className = `progress-item progress-item--${type}`;
  div.textContent = `[${id}] ${text}`;
  progressEl.appendChild(div);
  progressEl.scrollTop = progressEl.scrollHeight;
};

const clearProgress = () => {
  progressEl.innerHTML = '';
};

const updateStats = (success, fail, sent) => {
  statSuccess.textContent = success;
  statFail.textContent = fail;
  statSent.textContent = sent;
  statsEl.hidden = false;
};

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ── MAIN World API 호출 ──
// 현재 페이지의 세션/쿠키를 사용하여 인증된 API를 호출한다.
// chrome.scripting.executeScript의 world: "MAIN"으로 페이지 컨텍스트에서 실행된다.

const fetchDataInMainWorld = async (tabId, apiUrl, apiPayload) => {
  const injections = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [apiUrl, apiPayload],
    func: async (url, payload) => {
      // ── CSRF 토큰 추출 ──
      const getCookieValue = (name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
        return match ? decodeURIComponent(match[1]) : '';
      };

      const getStorageValue = (keys) => {
        for (const key of keys) {
          const fromSession = sessionStorage.getItem(key);
          if (fromSession) return fromSession;
          const fromLocal = localStorage.getItem(key);
          if (fromLocal) return fromLocal;
        }
        return '';
      };

      const parseMaybeJsonToken = (value) => {
        if (!value) return '';
        const raw = String(value).trim();
        if (!raw) return '';
        if (raw.startsWith('{') || raw.startsWith('[')) {
          try {
            const obj = JSON.parse(raw);
            return obj?.accessToken || obj?.token || obj?.access_token || obj?.jwt || '';
          } catch {
            return raw;
          }
        }
        return raw;
      };

      const csrfToken =
        document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ||
        document.querySelector('meta[name="x-csrf-token"]')?.getAttribute('content') ||
        getCookieValue('XSRF-TOKEN') ||
        getCookieValue('csrfToken') ||
        sessionStorage.getItem('csrfToken') ||
        localStorage.getItem('csrfToken') ||
        '';

      const rawAuthToken =
        parseMaybeJsonToken(getStorageValue(['accessToken', 'ACCESS_TOKEN', 'authToken', 'AUTH_TOKEN', 'token'])) ||
        parseMaybeJsonToken(getCookieValue('accessToken')) ||
        parseMaybeJsonToken(getCookieValue('AUTH_TOKEN')) ||
        '';

      const authorization = rawAuthToken
        ? rawAuthToken.toLowerCase().startsWith('bearer ')
          ? rawAuthToken
          : `Bearer ${rawAuthToken}`
        : '';

      // ── 인증된 fetch 실행 ──
      try {
        const response = await fetch(url, {
          method: 'POST',
          redirect: 'follow',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            accept: 'application/json, text/plain, */*',
            'content-type': 'application/json',
            'x-requested-with': 'XMLHttpRequest',
            ...(csrfToken ? { 'x-csrf-token': csrfToken, 'x-xsrf-token': csrfToken } : {}),
            withcredentials: 'true',
            ...(authorization ? { authorization } : {}),
          },
          body: JSON.stringify(payload),
        });

        const rawText = await response.text();
        let body = null;

        try {
          body = rawText ? JSON.parse(rawText) : null;
        } catch {
          body = rawText;
        }

        return {
          ok: true,
          result: {
            status: response.status,
            statusText: response.statusText,
            body,
          },
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  });

  return injections[0]?.result;
};

// ── 서버 통신 ──

const sendToServer = async (data) => {
  if (!SERVER_ENDPOINT) {
    throw new Error('SERVER_ENDPOINT를 설정해 주세요');
  }

  const payload = {
    collectedAt: new Date().toISOString(),
    source: 'sample-extension',
    ...data,
  };

  const response = await chrome.runtime.sendMessage({
    type: 'POST_TO_SERVER',
    payload: {
      endpoint: SERVER_ENDPOINT,
      apiKey: SERVER_API_KEY,
      payload,
    },
  });

  if (!response?.ok) {
    throw new Error(response?.error || `서버 전송 실패 (${response?.status ?? 'unknown'})`);
  }

  return response;
};

const resolveServerResult = (response) => {
  const body = response?.body;

  if (!response?.ok) {
    return { success: false, message: `HTTP ${response?.status ?? 'unknown'}` };
  }

  if (!body || typeof body !== 'object' || typeof body.success !== 'boolean') {
    return { success: false, message: '서버 응답 형식 오류' };
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  return { success: body.success, message };
};

// ── 메인 실행 로직 ──

startBtn?.addEventListener('click', async () => {
  if (isRunning) return;
  isRunning = true;
  startBtn.disabled = true;
  stopBtn.disabled = false;
  clearProgress();

  let successCount = 0;
  let failCount = 0;
  let sentBatches = 0;

  try {
    const tab = await ensureTargetTab();

    // TODO: 수집할 항목 목록을 구성한다.
    const pageIndex = Number(pageIndexInput?.value) || 1;
    const items = [{ id: pageIndex, label: `페이지 ${pageIndex}` }];
    const total = items.length;

    setStatus(`${total}개 항목 수집 시작...`, 'pending');
    updateStats(0, 0, 0);

    for (let i = 0; i < total; i += BATCH_SIZE) {
      if (!isRunning) break;

      const batch = items.slice(i, i + BATCH_SIZE);
      const batchRows = [];
      const batchNum = Math.floor(i / BATCH_SIZE) + 1;

      for (const item of batch) {
        if (!isRunning) break;

        addProgress(item.id, '수집 중...', 'pending');

        // TODO: 실제 데이터 수집 로직을 구현한다.
        // 방법 1) MAIN world API 호출 (페이지 세션으로 인증된 내부 API 호출):
        //   const result = await fetchDataInMainWorld(tab.id, 'https://example.com/api/data', { page: item.id });
        // 방법 2) Content script로 DOM 스크래핑 (페이지 테이블 파싱):
        //   const result = await chrome.tabs.sendMessage(tab.id, { type: 'SCRAPE_DATA' });

        try {
          const result = await chrome.tabs.sendMessage(tab.id, { type: 'SCRAPE_DATA' });

          if (!result?.ok) {
            addProgress(item.id, `실패: ${result?.error ?? 'unknown'}`, 'fail');
            failCount++;
            updateStats(successCount, failCount, sentBatches);
            await delay(DELAY_BETWEEN_ITEMS);
            continue;
          }

          batchRows.push(result);
          successCount++;
          addProgress(item.id, `수집 완료 (${result.count ?? 0}건)`, 'ok');
          updateStats(successCount, failCount, sentBatches);

          setStatus(`수집 중... ${successCount + failCount}/${total} (배치 ${batchNum})`, 'pending');
          await delay(DELAY_BETWEEN_ITEMS);
        } catch (error) {
          addProgress(item.id, `오류: ${error.message}`, 'fail');
          failCount++;
          updateStats(successCount, failCount, sentBatches);
          await delay(DELAY_BETWEEN_ITEMS);
        }
      }

      // 배치 서버 전송
      if (batchRows.length > 0 && isRunning && SERVER_ENDPOINT) {
        setStatus(`배치 ${batchNum} 서버 전송 중...`, 'pending');
        try {
          const serverResponse = await sendToServer({ rows: batchRows });
          const serverResult = resolveServerResult(serverResponse);

          if (serverResult.success) {
            sentBatches++;
            addProgress(`배치${batchNum}`, `전송 완료 (${batchRows.length}건)`, 'ok');
          } else {
            addProgress(`배치${batchNum}`, `전송 실패: ${serverResult.message}`, 'fail');
          }
          updateStats(successCount, failCount, sentBatches);
        } catch (error) {
          addProgress(`배치${batchNum}`, error.message, 'fail');
        }

        // 배치 간 대기
        if (i + BATCH_SIZE < total && isRunning) {
          setStatus(`다음 배치 대기 중... (${Math.round(DELAY_BETWEEN_BATCHES / 1000)}초)`, 'pending');
          await delay(DELAY_BETWEEN_BATCHES);
        }
      }
    }

    if (isRunning) {
      setStatus(`완료: ${successCount}/${successCount + failCount} 성공, ${sentBatches}개 배치 전송`, 'success');
    } else {
      setStatus(`중지됨: ${successCount} 성공, ${failCount} 실패, ${sentBatches}개 배치 전송`, 'error');
    }
  } catch (error) {
    console.error(error);
    setStatus(error instanceof Error ? error.message : '오류 발생', 'error');
  } finally {
    isRunning = false;
    startBtn.disabled = false;
    stopBtn.disabled = true;
  }
});

stopBtn?.addEventListener('click', () => {
  isRunning = false;
  stopBtn.disabled = true;
  setStatus('중지 요청됨...', 'error');
});
