import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

const TABS = [
  ['likes', '喜欢', '点赞过的作品'],
  ['collects', '收藏', '默认收藏夹'],
  ['collectmixes', '收藏合集', '收藏的合集'],
];

export default function MyContent({ push, loggedIn, openLogin }) {
  const [kind, setKind] = useState('likes');
  const [items, setItems] = useState({});
  const [loading, setLoading] = useState(false);
  const [pages, setPages] = useState(3);
  const [syncedAt, setSyncedAt] = useState({});

  // Restore cached lists for every tab so navigating away and back keeps them.
  useEffect(() => {
    let alive = true;
    Promise.all(TABS.map(async ([k]) => {
      try {
        const res = await api.myContentGet(k);
        if (alive && res && Array.isArray(res.items) && res.items.length) {
          setItems((s) => (s[k] && s[k].length ? s : { ...s, [k]: res.items }));
          if (res.synced_at) setSyncedAt((s) => ({ ...s, [k]: res.synced_at }));
        }
      } catch (_) { /* tab cache missing is fine */ }
    }));
    return () => { alive = false; };
  }, []);

  const sync = async (k = kind) => {
    if (!loggedIn) { openLogin && openLogin(); return; }
    setLoading(true);
    try {
      const res = await api.myContentSync(k, pages);
      if (res.ok) {
        setItems((s) => ({ ...s, [k]: res.items || [] }));
        setSyncedAt((s) => ({ ...s, [k]: res.synced_at || new Date().toISOString() }));
        push(`已获取 ${res.count || 0} 条`);
      } else {
        push(res.error || '同步失败', 'bad');
      }
    } catch (err) { push('同步失败：' + err.message, 'bad'); }
    finally { setLoading(false); }
  };

  const downloadItem = async (it) => {
    try {
      const url = it.mix_id && kind === 'collectmixes'
        ? `https://www.douyin.com/collection/${it.mix_id}`
        : `https://www.douyin.com/video/${it.aweme_id}`;
      await api.download(url);
      push('已加入下载任务');
    } catch (err) { push('提交失败：' + err.message, 'bad'); }
  };

  const current = items[kind] || [];
  const tab = TABS.find((t) => t[0] === kind);
  const isMixes = kind === 'collectmixes';

  return (
    <div className="stack">
      <div className="card">
        <div className="row wrap">
          <div className="tabs">
            {TABS.map(([k, l]) => (
              <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>
            ))}
          </div>
          <div className="spacer" />
          <div className="field" style={{ width: 120 }}>
            <input className="input" type="number" min={1} max={20} value={pages} onChange={(e) => setPages(Number(e.target.value) || 1)} title="拉取页数" />
          </div>
          <button className="btn accent" onClick={() => sync()} disabled={loading}>
            {loading ? '获取中…' : loggedIn ? `同步${tab[1]}` : '扫码登录后同步'}
          </button>
        </div>
        <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
          {tab[2]} · 最多 {pages} 页
          {syncedAt[kind] ? ` · 上次同步 ${String(syncedAt[kind]).replace('T', ' ').replace('Z', '')}` : ''}
        </div>
      </div>

      {current.length === 0 ? (
        <div className="card"><div className="empty"><div className="big">♡</div>点击「同步{tab[1]}」后在这里列出作品。</div></div>
      ) : (
        <div className="card">
          {current.map((it) => (
            <div className="list-item" key={isMixes ? (it.mix_id || it.mix_name + Math.random()) : (it.aweme_id || Math.random())}>
              {it.cover ? <img className="thumb" src={it.cover} alt="" /> : <div className="thumb" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontWeight: 600 }}>{it.desc || it.mix_name || '（无标题）'}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {isMixes
                    ? `${(it.author && it.author.nickname) || '未知作者'} · 共 ${it.item_count || 0} 集`
                    : `${(it.author && it.author.nickname) || '未知作者'} · ♥ ${(it.statistics && it.statistics.digg_count) || 0}`}
                </div>
              </div>
              {isMixes
                ? <button className="btn small" onClick={() => downloadItem(it)} disabled={!it.mix_id}>下载合集</button>
                : <button className="btn small" onClick={() => downloadItem(it)} disabled={!it.aweme_id}>下载</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
