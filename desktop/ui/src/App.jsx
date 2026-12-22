import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { useToast, Toasts } from './toast.jsx';
import TasksCenter from './pages/TasksCenter.jsx';
import BatchDownload from './pages/BatchDownload.jsx';
import History from './pages/History.jsx';
import Following from './pages/Following.jsx';
import MyContent from './pages/MyContent.jsx';
import Settings from './pages/Settings.jsx';
import Account from './pages/Account.jsx';

const NAV = [
  { group: '平台', items: [
    { to: '/follow', label: '关注', icon: '◎', page: 'follow' },
    { to: '/saved', label: '收藏与喜欢', icon: '♡', page: 'mycontent' },
    { to: '/batch', label: '链接任务', icon: '＋', page: 'batch' },
    { to: '/queue', label: '多链接队列', icon: '≣', page: 'queue' },
    { to: '/tasks', label: '任务中心', icon: '▤', page: 'tasks' },
    { to: '/history', label: '作品档案', icon: '▦', page: 'history' },
  ]},
  { group: '系统', items: [
    { to: '/settings', label: '设置', icon: '⚙', page: 'settings' },
  ]},
];

function routeToPage(hash) {
  const path = (hash || '').replace(/^#/, '') || '/tasks';
  if (path.startsWith('/follow')) return { page: 'follow', path };
  if (path.startsWith('/saved')) return { page: 'mycontent', path };
  if (path.startsWith('/batch')) return { page: 'batch', path };
  if (path.startsWith('/queue')) return { page: 'queue', path };
  if (path.startsWith('/history')) return { page: 'history', path };
  if (path.startsWith('/settings')) return { page: 'settings', path };
  if (path.startsWith('/account')) return { page: 'account', path };
  return { page: 'tasks', path: '/tasks' };
}

export default function App() {
  const [hash, setHash] = useState(() => window.location.hash || '#/tasks');
  const [theme, setTheme] = useState(() => localStorage.getItem('douzy.theme') || 'light');
  const [cookieStatus, setCookieStatus] = useState(null);
  const [selfUser, setSelfUser] = useState(null);
  const [summary, setSummary] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [busy, setBusy] = useState(false);
  const { toasts, push } = useToast();
  const selfProbed = useRef(false);

  useEffect(() => {
    const onHash = () => setHash(window.location.hash || '#/tasks');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('douzy.theme', theme);
  }, [theme]);

  const refreshAccount = useCallback(async () => {
    try {
      const st = await api.cookieStatus();
      setCookieStatus(st);
      if (st && st.logged_in && !selfProbed.current) {
        selfProbed.current = true;
        try {
          const self = await api.self();
          if (self.ok) setSelfUser(self.user);
        } catch (_) { /* ignore */ }
      }
      if (st && !st.logged_in) { selfProbed.current = false; setSelfUser(null); }
    } catch (err) {
      setCookieStatus({ logged_in: false, error: String(err.message || err) });
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      const data = await api.jobs();
      setJobs(data.jobs || []);
      const s = await api.jobSummary();
      setSummary(s);
    } catch (_) { /* ignore */ }
  }, []);

  useEffect(() => {
    refreshAccount();
    refreshJobs();
    const t1 = setInterval(refreshAccount, 15000);
    const t2 = setInterval(refreshJobs, 1500);
    const off = window.douzy && window.douzy.app && window.douzy.app.onLoginResult
      ? window.douzy.app.onLoginResult((res) => {
          if (res && res.completed) {
            push('登录成功，已同步账号状态');
            selfProbed.current = false;
            refreshAccount();
          } else if (res && res.error) {
            push('登录失败：' + res.error, 'bad');
          }
        })
      : null;
    return () => { clearInterval(t1); clearInterval(t2); if (off) off(); };
  }, [refreshAccount, refreshJobs, push]);

  const route = routeToPage(hash);
  const navigate = (to) => { window.location.hash = to; };
  const runningCount = summary ? summary.running : jobs.filter(j => j.status === 'pending' || j.status === 'running').length;

  const openLogin = useCallback(async () => {
    if (window.douzy && window.douzy.login) {
      setBusy(true);
      try {
        await window.douzy.login.open();
      } catch (err) {
        push('无法打开登录窗口：' + (err.message || err), 'bad');
      } finally { setBusy(false); }
    } else {
      navigate('/account');
    }
  }, [push]);

  const logout = useCallback(async () => {
    if (window.douzy && window.douzy.login) await window.douzy.login.logout();
    else await api.clearCookies();
    selfProbed.current = false;
    setSelfUser(null);
    await refreshAccount();
    push('已退出抖音账号');
  }, [push, refreshAccount]);

  const titleMap = {
    tasks: ['任务中心', '所有下载任务与实时进度'],
    queue: ['多链接队列', '一次粘贴多条链接，逐条排队下载'],
    batch: ['链接任务', '粘贴链接，解析预览后下载'],
    history: ['作品档案', '已保存到本地的作品'],
    follow: ['关注', '我关注的博主'],
    mycontent: ['收藏与喜欢', '我的收藏 / 喜欢 / 收藏合集'],
    settings: ['设置', '下载位置、画质与行为偏好'],
    account: ['抖音账号', '扫码登录与登录状态'],
  };

  const pageEl = (() => {
    switch (route.page) {
      case 'batch': return <BatchDownload navigate={navigate} push={push} loggedIn={cookieStatus && cookieStatus.logged_in} />;
      case 'queue': return <BatchDownload navigate={navigate} push={push} queueMode loggedIn={cookieStatus && cookieStatus.logged_in} />;
      case 'history': return <History push={push} loggedIn={cookieStatus && cookieStatus.logged_in} />;
      case 'follow': return <Following push={push} loggedIn={cookieStatus && cookieStatus.logged_in} openLogin={openLogin} />;
      case 'mycontent': return <MyContent push={push} loggedIn={cookieStatus && cookieStatus.logged_in} openLogin={openLogin} />;
      case 'settings': return <Settings push={push} theme={theme} setTheme={setTheme} />;
      case 'account': return <Account push={push} loggedIn={cookieStatus && cookieStatus.logged_in} selfUser={selfUser} openLogin={openLogin} logout={logout} refreshAccount={refreshAccount} cookieStatus={cookieStatus} />;
      default: return <TasksCenter jobs={jobs} push={push} navigate={navigate} refreshJobs={refreshJobs} summary={summary} loggedIn={cookieStatus && cookieStatus.logged_in} openLogin={openLogin} />;
    }
  })();

  const [title, subtitle] = titleMap[route.page] || titleMap.tasks;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="titlebar">
          <div className="brand"><span className="brand-dot" /> Douzy Personal</div>
          <div className="win-btns">
            <button className="win-btn" title="最小化" onClick={() => window.douzy && window.douzy.window.minimize()}>—</button>
            <button className="win-btn" title="最大化" onClick={() => window.douzy && window.douzy.window.maximize()}>▢</button>
            <button className="win-btn close" title="关闭" onClick={() => window.douzy && window.douzy.window.close()}>✕</button>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((g) => (
            <div className="nav-group" key={g.group}>
              <div className="nav-group-title">{g.group}</div>
              {g.items.map((it) => (
                <button
                  key={it.to}
                  className={'nav-item' + (route.page === it.page ? ' active' : '')}
                  onClick={() => navigate(it.to)}
                >
                  <span className="ico">{it.icon}</span>
                  <span>{it.label}</span>
                  {it.page === 'tasks' && runningCount > 0 && <span className="badge blue">{runningCount}</span>}
                  {it.page === 'queue' && jobs.filter(j => j.status === 'pending').length > 0 && <span className="badge">{jobs.filter(j => j.status === 'pending').length}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <button className="account-chip" onClick={() => navigate('/account')} title="抖音账号">
            <span className="avatar">
              {selfUser && selfUser.avatar ? <img src={selfUser.avatar} alt="" /> : '抖'}
            </span>
            <span className="who">
              <div className="name">{selfUser ? (selfUser.nickname || '已登录') : (cookieStatus && cookieStatus.logged_in ? '已登录（点击刷新）' : '未登录抖音')}</div>
              <div className="status">
                <span className={'dot ' + (cookieStatus && cookieStatus.logged_in ? 'ok' : 'bad')} />
                {cookieStatus && cookieStatus.logged_in ? '账号已连接' : '点击或扫码登录'}
              </div>
            </span>
          </button>
          <div className="side-foot-row">
            <button className="icon-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title="切换明暗外观">
              {theme === 'light' ? '🌙 深色' : '☀️ 浅色'}
            </button>
            <span>v0.1.0</span>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="header">
          <div>
            <h1>{title}</h1>
            <div className="sub">{subtitle}</div>
          </div>
          <div className="row">
            {route.page !== 'batch' && route.page !== 'queue' && (
              <button className="btn primary" onClick={() => navigate('/batch')}>＋ 新建下载</button>
            )}
          </div>
        </header>
        <section className="content">{pageEl}</section>
      </main>
      <Toasts toasts={toasts} />
    </div>
  );
}
