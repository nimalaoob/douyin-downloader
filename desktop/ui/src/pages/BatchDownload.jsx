import React, { useState } from 'react';
import { api } from '../api.js';

function parseLines(text) {
  const out = [];
  for (const raw of text.split(/[\s,;，；]+/)) {
    const u = raw.trim();
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

export default function BatchDownload({ navigate, push, queueMode, loggedIn }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const urls = parseLines(text);

  const doPreview = async () => {
    const first = urls[0];
    if (!first) return push('请先粘贴至少一条链接', 'bad');
    setLoading(true);
    setPreview(null);
    try {
      const res = await api.preview(first);
      setPreview(res);
      if (!res.ok) push('预览失败：' + (res.error || '未知错误'), 'bad');
    } catch (err) {
      push('预览失败：' + err.message, 'bad');
    } finally { setLoading(false); }
  };

  const submit = async () => {
    if (urls.length === 0) return push('请先粘贴至少一条链接', 'bad');
    setSubmitting(true);
    try {
      const res = await api.download(urls[0], urls);
      const n = (res.jobs || []).length;
      push(`已提交 ${n} 条链接，任务开始排队`);
      setText('');
      setPreview(null);
      navigate('/tasks');
    } catch (err) {
      push('提交失败：' + err.message, 'bad');
    } finally { setSubmitting(false); }
  };

  return (
    <div className="stack">
      {!loggedIn && (
        <div className="banner">
          <div style={{ flex: 1 }}>
            <div className="t">尚未登录抖音</div>
            <div className="d">未登录时任务会直接失败。请先在左下角账号处扫码登录。</div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-title">粘贴链接 <span className="hint">每行一条，支持分享文案、短链、主页/合集/收藏链接</span></div>
        <textarea
          className="textarea"
          placeholder={'例如：\nhttps://v.douyin.com/xxxxxxx/\nhttps://www.douyin.com/video/7123456789012345678\nhttps://www.douyin.com/user/MS4wLjABAAAA...'}
          value={text}
          onChange={(e) => { setText(e.target.value); setPreview(null); }}
        />
        <div className="row wrap" style={{ marginTop: 12 }}>
          <span className="pill">已识别 {urls.length} 条</span>
          <div className="spacer" />
          <button className="btn ghost" onClick={() => { setText(''); setPreview(null); }} disabled={!text}>清空</button>
          <button className="btn" onClick={doPreview} disabled={loading || urls.length === 0}>
            {loading ? '解析中…' : '解析首条预览'}
          </button>
          <button className="btn primary" onClick={submit} disabled={submitting || urls.length === 0}>
            {submitting ? '提交中…' : (queueMode ? `加入队列（${urls.length}）` : `开始下载（${urls.length}）`)}
          </button>
        </div>
      </div>

      {preview && (
        <div className="card">
          <div className="card-title">
            {preview.ok ? '预览' : '解析结果'}
            {preview.type && <span className="tag info">{preview.type}</span>}
            <span className="hint ellipsis" style={{ flex: 1 }}>{preview.resolved_url}</span>
          </div>
          {!preview.ok && <div style={{ color: 'var(--bad)', fontSize: 12 }}>{preview.error}</div>}
          {preview.user && (
            <div className="row" style={{ marginBottom: 10 }}>
              <span className="avatar">{preview.user.avatar ? <img src={preview.user.avatar} alt="" /> : '作'}</span>
              <div>
                <div style={{ fontWeight: 700 }}>{preview.user.nickname}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  粉丝 {preview.user.follower_count} · 作品 {preview.user.aweme_count}
                </div>
              </div>
            </div>
          )}
          {preview.mix && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontWeight: 700 }}>{preview.mix.mix_name}</div>
              <div className="muted" style={{ fontSize: 11 }}>{preview.mix.desc}</div>
            </div>
          )}
          <div className="stack">
            {(preview.items || []).map((it) => (
              <div className="preview-card" key={it.aweme_id}>
                {it.cover ? <img src={it.cover} alt="" /> : <div className="thumb" />}
                <div className="info">
                  <div className="title">{it.desc || '（无标题）'}</div>
                  <div className="meta">
                    {it.author && it.author.nickname} · ♥ {it.statistics && it.statistics.digg_count} · 💬 {it.statistics && it.statistics.comment_count}
                    {it.is_gallery ? ' · 图集' : ''}
                  </div>
                </div>
              </div>
            ))}
            {preview.ok && (preview.items || []).length === 0 && <div className="muted" style={{ fontSize: 12 }}>未取到作品列表（可能是链接类型暂不支持预览，直接下载仍可尝试）</div>}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-title">支持的链接类型</div>
        <div className="row wrap" style={{ gap: 8 }}>
          {['单作品 /video/', '作者主页 /user/', '合集 /collection/', '音乐 /music/', '图文 /note/', '直播 /live/', '短链 v.douyin.com'].map((x) => (
            <span className="tag" key={x}>{x}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
