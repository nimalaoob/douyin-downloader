import React, { useState } from 'react';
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

  const sync = async (k = kind) => {
    if (!loggedIn) { openLogin && openLogin(); return; }
    setLoading(true);
    try {
      const res = await api.myContentSync(k, pages);
      if (res.ok) {
        setItems((s) => ({ ...s, [k]: res.items || [] }));
        push(`已获取 ${res.count || 0} 条`);
      } else {
        push(res.error || '同步失败', 'bad');
      }
    } catch (err) { push('同步失败：' + err.message, 'bad'); }
    finally { setLoading(false); }
  };

  const downloadItem = async (it) => {
    try {
      await api.download(`https://www.douyin.com/video/${it.aweme_id}`);
      push('已加入下载任务');
    } catch (err) { push('提交失败：' + err.message, 'bad'); }
  };

  const current = items[kind] || [];
  const tab = TABS.find((t) => t[0] === kind);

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
        <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>{tab[2]} · 最多 {pages} 页</div>
      </div>

      {current.length === 0 ? (
        <div className="card"><div className="empty"><div className="big">♡</div>点击「同步{tab[1]}」后在这里列出作品。</div></div>
      ) : (
        <div className="card">
          {current.map((it) => (
            <div className="list-item" key={it.aweme_id}>
              {it.cover ? <img className="thumb" src={it.cover} alt="" /> : <div className="thumb" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontWeight: 600 }}>{it.desc || '（无标题）'}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {(it.author && it.author.nickname) || '未知作者'} · ♥ {(it.statistics && it.statistics.digg_count) || 0}
                </div>
              </div>
              <button className="btn small" onClick={() => downloadItem(it)}>下载</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
