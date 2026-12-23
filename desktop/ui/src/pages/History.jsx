import React, { useCallback, useEffect, useState } from 'react';
import { api, shellApi } from '../api.js';

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export default function History({ push, loggedIn }) {
  const [data, setData] = useState({ items: [], total: 0, page: 1, size: 30 });
  const [page, setPage] = useState(1);
  const [author, setAuthor] = useState('');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState({});
  const [authors, setAuthors] = useState([]);

  const load = useCallback(async (p = page) => {
    setLoading(true);
    try {
      const res = await api.history({ page: p, size: 30, author: author.trim(), title: title.trim() });
      setData(res);
    } catch (err) {
      push('加载失败：' + err.message, 'bad');
    } finally { setLoading(false); }
  }, [page, author, title, push]);

  useEffect(() => { load(page); }, [page]); // eslint-disable-line
  useEffect(() => {
    api.topAuthors(30, 12).then((r) => setAuthors(r.authors || [])).catch(() => {});
  }, []);

  const selIds = Object.keys(selected).filter((k) => selected[k]);
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / 30));

  const reveal = async (it) => {
    if (!it.file_path) return push('该记录没有保存路径', 'bad');
    const res = await shellApi.showItemInFolder(it.file_path);
    if (!res.ok) push(res.error || '在文件夹中显示失败', 'bad');
  };
  const openItem = async (it) => {
    if (!it.file_path) return push('该记录没有保存路径', 'bad');
    const res = await shellApi.openPath(it.file_path);
    if (!res.ok) push(res.error || '打开失败', 'bad');
  };
  const playItem = async (it) => {
    if (!it.file_path) return push('该记录没有保存路径', 'bad');
    const res = await shellApi.openMedia(it.file_path);
    if (!res.ok) push(res.error || '调用默认播放器失败', 'bad');
  };

  const removeSelected = async () => {
    if (!selIds.length) return;
    try {
      const r = await api.historyDelete(selIds);
      push(`已从档案移除 ${r.deleted} 条记录（文件保留）`);
      setSelected({});
      load(page);
    } catch (err) { push('删除失败：' + err.message, 'bad'); }
  };

  const resetAll = async () => {
    if (!window.confirm('确定清空全部作品档案记录？（不会删除磁盘上的文件）')) return;
    try { await api.historyReset(); push('已清空作品档案'); setSelected({}); load(1); setPage(1); }
    catch (err) { push('清空失败：' + err.message, 'bad'); }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row wrap">
          <div className="field" style={{ flex: 1, minWidth: 160 }}>
            <input className="input" placeholder="按作者筛选" value={author} onChange={(e) => setAuthor(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (setPage(1), load(1))} />
          </div>
          <div className="field" style={{ flex: 1, minWidth: 160 }}>
            <input className="input" placeholder="按标题筛选" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (setPage(1), load(1))} />
          </div>
          <button className="btn" onClick={() => { setPage(1); load(1); }} disabled={loading}>{loading ? '加载中…' : '查询'}</button>
          {selIds.length > 0 && <button className="btn danger" onClick={removeSelected}>删除所选 ({selIds.length})</button>}
          <button className="btn ghost" onClick={resetAll}>清空档案</button>
        </div>
        <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>共 {data.total} 条记录</div>
      </div>

      {authors.length > 0 && (
        <div className="card">
          <div className="card-title">近 30 天下载最多的作者</div>
          <div className="row wrap" style={{ gap: 8 }}>
            {authors.map((a) => (
              <span key={a.sec_uid} className="tag info" style={{ cursor: 'pointer' }} onClick={() => { setAuthor(a.author_name); setPage(1); load(1); }}>
                {a.author_name} · {a.download_count}
              </span>
            ))}
          </div>
        </div>
      )}

      {data.items.length === 0 ? (
        <div className="card"><div className="empty"><div className="big">▦</div>还没有保存过的作品。下载完成后会自动出现在这里。</div></div>
      ) : (
        <div className="card">
          {data.items.map((it) => (
            <div className="list-item" key={it.aweme_id}>
              <input type="checkbox" checked={!!selected[it.aweme_id]} onChange={(e) => setSelected((s) => ({ ...s, [it.aweme_id]: e.target.checked }))} />
              {it.cover_urls && it.cover_urls[0] ? <img className="thumb" src={it.cover_urls[0]} alt="" /> : <div className="thumb" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontWeight: 600 }}>{it.title || '（无标题）'}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {it.author_name || '未知作者'} · {fmtDate(it.create_time)} · {it.aweme_type}
                </div>
                <div className="muted ellipsis mono" style={{ fontSize: 11 }} title={it.file_path}>{it.file_path}</div>
              </div>
              <div className="row" style={{ flex: 'none' }}>
                <button className="btn small ghost" onClick={() => reveal(it)}>在文件夹中显示</button>
                <button className="btn small ghost" onClick={() => openItem(it)}>打开</button>
                <button className="btn small ghost" onClick={() => playItem(it)}>播放</button>
              </div>
            </div>
          ))}
          {totalPages > 1 && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
              <span className="muted" style={{ fontSize: 12 }}>{page} / {totalPages}</span>
              <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
