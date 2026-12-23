import React, { useEffect, useState } from 'react';
import { api, shellApi } from '../api.js';

const STATUS_LABEL = {
  pending: '排队中', running: '下载中', success: '已完成', failed: '失败', cancelled: '已取消',
};
const STATUS_TAG = { pending: 'info', running: 'info', success: 'ok', failed: 'bad', cancelled: 'warn' };

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function fmtBytes(n) {
  if (!n) return '';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export default function TasksCenter({ jobs, push, navigate, refreshJobs, summary, loggedIn, openLogin }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState({});

  const filtered = jobs.filter((j) => {
    if (filter === 'all') return true;
    if (filter === 'active') return j.status === 'pending' || j.status === 'running';
    return j.status === filter;
  });

  const counts = {
    all: jobs.length,
    active: jobs.filter((j) => j.status === 'pending' || j.status === 'running').length,
    success: jobs.filter((j) => j.status === 'success').length,
    failed: jobs.filter((j) => j.status === 'failed').length,
  };

  const cancel = async (id) => {
    try { await api.cancelJob(id); push('已请求取消'); refreshJobs(); }
    catch (err) { push('取消失败：' + err.message, 'bad'); }
  };
  const retry = async (id) => {
    try { await api.retryJob(id); push('已重新加入队列'); refreshJobs(); }
    catch (err) { push('重试失败：' + err.message, 'bad'); }
  };
  const remove = async (ids) => {
    try { await api.deleteJobs(ids); push('已删除任务记录'); refreshJobs(); }
    catch (err) { push('删除失败：' + err.message, 'bad'); }
  };

  const openFolder = async (j) => {
    const dir = (j.output_dirs && j.output_dirs[0]) || j.last_output_dir;
    if (!dir) return push('该任务暂无输出文件夹', 'bad');
    const res = await shellApi.openPath(dir);
    if (!res.ok) push(res.error || '打开文件夹失败', 'bad');
  };
  const playJob = async (j) => {
    const dir = (j.output_dirs && j.output_dirs[0]) || j.last_output_dir;
    if (!dir) return push('该任务暂无输出文件夹', 'bad');
    const res = await shellApi.openMedia(dir);
    if (!res.ok) push(res.error || '调用默认播放器失败', 'bad');
  };

  const selIds = Object.keys(selected).filter((k) => selected[k]);

  return (
    <div className="stack">
      {!loggedIn && (
        <div className="banner">
          <div style={{ flex: 1 }}>
            <div className="t">尚未登录抖音</div>
            <div className="d">登录后才能解析和下载作品。当前 .cookies.json 中没有有效会话。</div>
          </div>
          <button className="btn accent" onClick={openLogin}>扫码登录</button>
        </div>
      )}

      <div className="grid-4">
        <div className="stat pink"><div className="num">{summary ? summary.total : jobs.length}</div><div className="lbl">全部任务</div></div>
        <div className="stat aqua"><div className="num">{counts.active}</div><div className="lbl">进行中 / 排队</div></div>
        <div className="stat sky"><div className="num">{counts.success}</div><div className="lbl">已完成</div></div>
        <div className="stat bad"><div className="num">{counts.failed}</div><div className="lbl">失败</div></div>
      </div>

      <div className="row wrap">
        <div className="tabs">
          {[['all', '全部'], ['active', '进行中'], ['success', '已完成'], ['failed', '失败']].map(([k, l]) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
              {l} {counts[k] !== undefined ? `(${counts[k]})` : ''}
            </button>
          ))}
        </div>
        <div className="spacer" />
        {selIds.length > 0 && (
          <button className="btn small danger" onClick={() => { remove(selIds); setSelected({}); }}>
            删除所选 ({selIds.length})
          </button>
        )}
        <button className="btn small" onClick={() => { refreshJobs(); push('已刷新'); }}>刷新</button>
      </div>

      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><div className="big">▤</div>暂无任务。提交链接后，任务会出现在这里。<div style={{ marginTop: 12 }}><button className="btn accent" onClick={() => navigate('/batch')}>去粘贴链接</button></div></div></div>
      ) : filtered.map((j) => {
        const total = j.item_total || j.total || 0;
        const done = j.item_done || (j.success || 0) + (j.failed || 0) + (j.skipped || 0);
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
        const active = j.status === 'pending' || j.status === 'running';
        return (
          <div className="job" key={j.job_id}>
            <div className="job-head">
              <input
                type="checkbox" style={{ marginTop: 3 }}
                checked={!!selected[j.job_id]}
                onChange={(e) => setSelected((s) => ({ ...s, [j.job_id]: e.target.checked }))}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className={'tag ' + (STATUS_TAG[j.status] || '')}>{STATUS_LABEL[j.status] || j.status}</span>
                  <span className="job-url ellipsis" title={j.url}>{j.url}</span>
                </div>
                <div className="job-meta" style={{ marginTop: 6 }}>
                  {j.author_nickname && <span>作者：{j.author_nickname}</span>}
                  <span>成功 {j.success || 0}</span>
                  <span>失败 {j.failed || 0}</span>
                  <span>跳过 {j.skipped || 0}</span>
                  {total > 0 && <span>共 {total} 项</span>}
                  <span>开始 {fmtTime(j.started_at || j.created_at)}</span>
                  {j.finished_at && <span>结束 {fmtTime(j.finished_at)}</span>}
                </div>
              </div>
              <div className="row" style={{ flex: 'none' }}>
                {active && <button className="btn small danger" onClick={() => cancel(j.job_id)}>取消</button>}
                {j.status === 'failed' && <button className="btn small" onClick={() => retry(j.job_id)}>重试</button>}
                {!active && <button className="btn small" onClick={() => remove([j.job_id])}>删除</button>}
                {((j.output_dirs && j.output_dirs.length > 0) || j.last_output_dir) && (
                  <>
                    <button className="btn small ghost" onClick={() => openFolder(j)}>打开文件夹</button>
                    {j.status === 'success' && <button className="btn small ghost" onClick={() => playJob(j)}>播放</button>}
                  </>
                )}
              </div>
            </div>
            {active && (
              <>
                <div className={'progress' + (total === 0 ? ' indeterminate' : '')}>
                  <i style={{ width: total > 0 ? `${pct}%` : '35%' }} />
                </div>
                <div className="job-meta">
                  <span>{j.step || '处理中'}{j.step_detail ? ' · ' + j.step_detail : ''}</span>
                  {total > 0 && <span>{done}/{total}（{pct}%）</span>}
                  {j.bytes && j.bytes.total > 0 && <span>{fmtBytes(j.bytes.read)} / {fmtBytes(j.bytes.total)}</span>}
                  {j.current_item && j.current_item.title && <span className="ellipsis" style={{ maxWidth: 260 }}>{j.current_item.title}</span>}
                </div>
              </>
            )}
            {j.error && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--bad)' }}>{j.error}</div>}
            {j.items && j.items.filter((it) => it.status !== 'success').slice(-5).length > 0 && (
              <div style={{ marginTop: 8 }}>
                {j.items.filter((it) => it.status !== 'success').slice(-5).map((it, i) => (
                  <div key={i} className="job-meta" style={{ fontSize: 11 }}>
                    <span className={'tag ' + (it.status === 'failed' ? 'bad' : 'warn')}>{it.status === 'failed' ? '失败' : '跳过'}</span>
                    <span className="mono">{it.id}</span>
                    <span>{it.reason}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
