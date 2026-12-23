import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

export default function Following({ push, loggedIn, openLogin }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [pages, setPages] = useState(5);
  const [syncedAt, setSyncedAt] = useState(null);

  // Load the last synced list from the sidecar cache so switching pages or
  // restarting the app keeps the synced result on screen.
  useEffect(() => {
    let alive = true;
    api.followingGet().then((res) => {
      if (!alive) return;
      if (res && Array.isArray(res.items) && res.items.length) setItems(res.items);
      if (res && res.synced_at) setSyncedAt(res.synced_at);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const sync = async () => {
    if (!loggedIn) { openLogin && openLogin(); return; }
    setLoading(true);
    try {
      const res = await api.followingSync(pages);
      if (res.ok) {
        setItems(res.items || []);
        setSyncedAt(res.synced_at || new Date().toISOString());
        push(`已获取 ${res.count || 0} 位关注的博主`);
      } else {
        push(res.error || '同步失败', 'bad');
      }
    } catch (err) { push('同步失败：' + err.message, 'bad'); }
    finally { setLoading(false); }
  };

  const downloadUser = async (it) => {
    try {
      const url = `https://www.douyin.com/user/${it.sec_uid}`;
      await api.download(url);
      push(`已提交 ${it.nickname || it.sec_uid} 的主页下载`);
    } catch (err) { push('提交失败：' + err.message, 'bad'); }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-title">我的关注 <span className="hint">从抖音读取当前账号关注的博主</span></div>
        <div className="row wrap">
          <div className="field" style={{ width: 140 }}>
            <label>最多拉取页数（每页 20）</label>
            <input className="input" type="number" min={1} max={50} value={pages} onChange={(e) => setPages(Number(e.target.value) || 1)} />
          </div>
          <div className="spacer" />
          <button className="btn accent" onClick={sync} disabled={loading}>
            {loading ? '获取中…' : loggedIn ? '同步关注列表' : '扫码登录后同步'}
          </button>
        </div>
        {items.length > 0 && (
          <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
            共 {items.length} 位博主{syncedAt ? ` · 上次同步 ${String(syncedAt).replace('T', ' ').replace('Z', '')}` : ''}
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="card">
          {items.map((it, i) => (
            <div className="list-item" key={(it.sec_uid || '') + i}>
              <span className="avatar">{it.avatar ? <img src={it.avatar} alt="" /> : (it.nickname || '抖').slice(0, 1)}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{it.nickname || '未知作者'}</div>
                <div className="muted ellipsis" style={{ fontSize: 11 }}>{it.unique_id ? '@' + it.unique_id + ' · ' : ''}{it.signature || '（无简介）'}</div>
              </div>
              <button className="btn small" onClick={() => downloadUser(it)} disabled={!it.sec_uid}>下载主页</button>
            </div>
          ))}
        </div>
      )}

      {items.length === 0 && (
        <div className="card"><div className="empty"><div className="big">◎</div>同步后会在这里列出你关注的博主。</div></div>
      )}
    </div>
  );
}
