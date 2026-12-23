// Thin API client for the loopback sidecar. The Electron preload hands over
// the port + bearer token for this launch; in a plain browser (vite dev
// without Electron) we fall back to a query-string override or localhost:8000.
let cache = null;

// Run an Electron shell action that returns {ok, error}. In a plain browser
// (vite preview) fall back to opening the path/URL another way and always
// report a concrete result so the UI can toast it.
async function shellCall(fn, p) {
  if (window.douzy && window.douzy.app && typeof window.douzy.app[fn] === 'function') {
    try {
      const res = await window.douzy.app[fn](p);
      if (res && typeof res === 'object' && 'ok' in res) return res;
      return res === true || res === '' ? { ok: true } : { ok: false, error: typeof res === 'string' ? res : '' };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }
  return { ok: false, error: '仅桌面客户端支持此操作' };
}

export const shellApi = {
  openPath: (p) => shellCall('openPath', p),
  showItemInFolder: (p) => shellCall('showItemInFolder', p),
  openMedia: (p) => shellCall('openMedia', p),
};

export async function getSidecar() {
  if (cache) return cache;
  if (typeof window !== 'undefined' && window.douzy && window.douzy.app) {
    const info = await window.douzy.app.sidecar();
    cache = { baseUrl: info.baseUrl, token: info.token };
    return cache;
  }
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get('sidecar');
  cache = { baseUrl: fromUrl || 'http://127.0.0.1:8000', token: params.get('token') || '' };
  return cache;
}

async function request(method, path, body) {
  const { baseUrl, token } = await getSidecar();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const e = new Error('无法连接本地服务，请重启应用');
    e.cause = err;
    throw e;
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
  if (!res.ok) {
    const detail = data && typeof data.detail === 'string' ? data.detail : `HTTP ${res.status}`;
    const e = new Error(detail);
    e.status = res.status;
    e.data = data;
    throw e;
  }
  return data;
}

export const api = {
  health: () => request('GET', '/api/v1/health'),
  capabilities: () => request('GET', '/api/v1/capabilities'),
  cookieStatus: () => request('GET', '/api/v1/cookies/status'),
  clearCookies: () => request('DELETE', '/api/v1/cookies'),
  self: () => request('GET', '/api/v1/self'),
  settings: () => request('GET', '/api/v1/settings'),
  patchSettings: (patch) => request('PATCH', '/api/v1/settings', patch),
  resetSettings: () => request('POST', '/api/v1/settings/reset'),
  resolve: (url) => request('POST', '/api/v1/resolve', { url }),
  preview: (url) => request('POST', '/api/v1/preview', { url }),
  download: (url, urls) => request('POST', '/api/v1/download', { url, urls }),
  jobs: () => request('GET', '/api/v1/jobs'),
  job: (id) => request('GET', `/api/v1/jobs/${id}`),
  jobSummary: () => request('GET', '/api/v1/jobs/summary'),
  cancelJob: (id) => request('POST', `/api/v1/jobs/${id}/cancel`),
  retryJob: (id) => request('POST', `/api/v1/jobs/${id}/retry`),
  deleteJobs: (ids) => request('POST', '/api/v1/jobs/delete-batch', { job_ids: ids }),
  resetJobs: () => request('POST', '/api/v1/jobs/reset'),
  activity: (limit = 100) => request('GET', `/api/v1/jobs/activity?limit=${limit}`),
  failureCounts: () => request('GET', '/api/v1/jobs/failure-counts'),
  history: (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') q.set(k, v);
    }
    return request('GET', `/api/v1/history?${q.toString()}`);
  },
  historyDelete: (ids) => request('POST', '/api/v1/history/delete', { aweme_ids: ids }),
  historyReset: () => request('POST', '/api/v1/history/reset'),
  topAuthors: (days = 30, limit = 20) =>
    request('GET', `/api/v1/history/top-authors?days=${days}&limit=${limit}`),
  followingSync: (pages = 5) => request('POST', '/api/v1/following/sync', { pages }),
  followingGet: () => request('GET', '/api/v1/following'),
  followingClear: () => request('POST', '/api/v1/following/clear-cache'),
  followingStatus: () => request('GET', '/api/v1/following/sync/status'),
  myContentSync: (kind, pages = 3) => request('POST', `/api/v1/my-content/${kind}/sync`, { pages }),
  myContentGet: (kind) => request('GET', `/api/v1/my-content/${kind}`),
  myContentClear: (kind) => request('POST', `/api/v1/my-content/${kind}/clear-cache`),
  myContentStatus: (kind) => request('GET', `/api/v1/my-content/${kind}/sync/status`),
};
