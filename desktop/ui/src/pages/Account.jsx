import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

export default function Account({ push, loggedIn, selfUser, openLogin, logout, refreshAccount, cookieStatus }) {
  const [busy, setBusy] = useState(false);
  const [appInfo, setAppInfo] = useState(null);

  useEffect(() => {
    if (window.douzy && window.douzy.app) window.douzy.app.info().then(setAppInfo).catch(() => {});
  }, []);

  const doLogin = async () => {
    setBusy(true);
    try {
      if (window.douzy && window.douzy.login) await window.douzy.login.open();
      else push('请在桌面客户端中打开登录窗口', 'bad');
    } catch (err) { push('打开登录窗口失败：' + err.message, 'bad'); }
    finally { setBusy(false); }
  };

  const doRefresh = async () => {
    await refreshAccount();
    push('已刷新账号状态');
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-title">抖音账号</div>
        <div className="row" style={{ gap: 14 }}>
          <span className="avatar" style={{ width: 56, height: 56, borderRadius: 16, fontSize: 20 }}>
            {selfUser && selfUser.avatar ? <img src={selfUser.avatar} alt="" /> : '抖'}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 800 }}>{selfUser ? selfUser.nickname : (loggedIn ? '已登录' : '未登录抖音')}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {selfUser ? `@${selfUser.unique_id || selfUser.sec_uid || ''}` : (loggedIn ? '点击「刷新状态」获取账号资料' : '通过扫码登录抖音网页版')}
            </div>
            {selfUser && (
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                粉丝 {selfUser.follower_count || 0} · 关注 {selfUser.following_count || 0} · 作品 {selfUser.aweme_count || 0}
              </div>
            )}
          </div>
          <div className="row">
            <button className="btn" onClick={doRefresh}>刷新状态</button>
            {loggedIn && <button className="btn danger" onClick={logout}>退出登录</button>}
            <button className="btn accent" onClick={doLogin} disabled={busy}>{busy ? '打开中…' : (loggedIn ? '重新登录' : '扫码登录')}</button>
          </div>
        </div>
        <div className="divider" />
        <div className="row wrap" style={{ gap: 8 }}>
          <span className={'tag ' + (loggedIn ? 'ok' : 'bad')}>{loggedIn ? '登录态有效' : '未登录 / 已过期'}</span>
          {cookieStatus && cookieStatus.required && cookieStatus.required.map((name) => (
            <span key={name} className={'tag ' + (cookieStatus.present && cookieStatus.present[name] ? 'ok' : 'bad')}>
              {name} {cookieStatus.present && cookieStatus.present[name] ? '✓' : '✗'}
            </span>
          ))}
          {cookieStatus && <span className="pill">共 {cookieStatus.count || 0} 个 Cookie</span>}
        </div>
        <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
          登录窗口会打开抖音网页版，扫码后在检测到新的登录 Cookie 时自动保存并关闭。Cookie 仅保存在本机用户数据目录。
        </div>
      </div>

      <div className="card">
        <div className="card-title">运行信息</div>
        <div className="settings-grid">
          <div className="field"><label>应用版本</label><div className="mono">{appInfo ? appInfo.version : '—'}</div></div>
          <div className="field"><label>平台</label><div className="mono">{appInfo ? `${appInfo.platform} / ${appInfo.arch}` : '—'}</div></div>
          <div className="field" style={{ gridColumn: '1 / -1' }}><label>数据目录</label><div className="mono ellipsis" title={appInfo ? appInfo.dataDir : ''}>{appInfo ? appInfo.dataDir : '—'}</div></div>
        </div>
        <div className="row wrap" style={{ marginTop: 10 }}>
          <button className="btn small ghost" onClick={async () => {
            try { const r = await api.health(); push('本地服务正常：' + JSON.stringify(r)); }
            catch (err) { push('本地服务异常：' + err.message, 'bad'); }
          }}>检测本地服务</button>
          <button className="btn small ghost" onClick={() => window.douzy && window.douzy.app.openPath(appInfo && appInfo.dataDir)}>打开数据目录</button>
          <button className="btn small ghost" onClick={async () => {
            if (!window.confirm('确定清除本机保存的抖音 Cookie？')) return;
            await api.clearCookies(); await refreshAccount(); push('已清除 Cookie');
          }}>清除 Cookie</button>
        </div>
      </div>
    </div>
  );
}
