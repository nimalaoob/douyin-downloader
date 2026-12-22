import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

function Toggle({ on, onChange }) {
  return <button className={'toggle' + (on ? ' on' : '')} onClick={() => onChange(!on)} type="button" />;
}

export default function Settings({ push, theme, setTheme }) {
  const [s, setS] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [configPath, setConfigPath] = useState('');
  const [apiKey, setApiKey] = useState('');

  const load = async () => {
    try {
      const res = await api.settings();
      setS(res.settings);
      setConfigPath(res.config_path || '');
      setDirty(false);
    } catch (err) { push('读取设置失败：' + err.message, 'bad'); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line

  if (!s) return <div className="card"><div className="empty">加载设置中…</div></div>;

  const set = (patch) => { setS((prev) => ({ ...prev, ...patch })); setDirty(true); };

  const chooseFolder = async () => {
    if (window.douzy && window.douzy.app) {
      const dir = await window.douzy.app.chooseFolder(s.path);
      if (dir) set({ path: dir });
    } else {
      push('仅桌面客户端可选择目录，请手动输入路径', 'bad');
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const payload = {
        path: s.path, thread: Number(s.thread) || 5, rate_limit: Number(s.rate_limit) || 2,
        retry_times: Number(s.retry_times) || 3, proxy: s.proxy || '',
        video: !!s.video, cover: !!s.cover, music: !!s.music, avatar: !!s.avatar, json: !!s.json,
        video_quality: s.video_quality, folderstyle: !!s.folderstyle,
        filename_template: s.filename_template, folder_template: s.folder_template,
        download_pinned: !!s.download_pinned, author_url: !!s.author_url, homepage_screenshot: !!s.homepage_screenshot,
        comments: s.comments, live: s.live, transcript: s.transcript, notifications: s.notifications,
      };
      if (apiKey.trim()) payload.transcript = { ...(s.transcript || {}), api_key: apiKey.trim() };
      const res = await api.patchSettings(payload);
      setS(res.settings);
      setApiKey('');
      setDirty(false);
      push('设置已保存');
    } catch (err) { push('保存失败：' + err.message, 'bad'); }
    finally { setSaving(false); }
  };

  const reset = async () => {
    if (!window.confirm('确定恢复默认设置？下载路径等都会重置。')) return;
    try { const res = await api.resetSettings(); setS(res.settings); push('已恢复默认设置'); }
    catch (err) { push('重置失败：' + err.message, 'bad'); }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-title">下载位置与并发</div>
        <div className="settings-grid">
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>保存目录</label>
            <div className="row">
              <input className="input" value={s.path || ''} onChange={(e) => set({ path: e.target.value })} />
              <button className="btn" onClick={chooseFolder} type="button">选择…</button>
            </div>
            <div className="help">作品会按作者/模式分目录保存在这里。</div>
          </div>
          <div className="field">
            <label>并发线程数</label>
            <input className="input" type="number" min={1} max={16} value={s.thread} onChange={(e) => set({ thread: e.target.value })} />
          </div>
          <div className="field">
            <label>限速（请求/秒）</label>
            <input className="input" type="number" min={1} max={20} step={1} value={s.rate_limit} onChange={(e) => set({ rate_limit: e.target.value })} />
          </div>
          <div className="field">
            <label>失败重试次数</label>
            <input className="input" type="number" min={0} max={10} value={s.retry_times} onChange={(e) => set({ retry_times: e.target.value })} />
          </div>
          <div className="field">
            <label>代理（留空不使用）</label>
            <input className="input" placeholder="http://127.0.0.1:7890" value={s.proxy || ''} onChange={(e) => set({ proxy: e.target.value })} />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">下载内容</div>
        <div className="settings-grid">
          <div className="field">
            <label>视频画质</label>
            <select className="select" value={s.video_quality} onChange={(e) => set({ video_quality: e.target.value })}>
              <option value="original">original（源版本优先）</option>
              <option value="highest">highest（最高播放画质）</option>
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
              <option value="540p">540p</option>
              <option value="480p">480p</option>
              <option value="lowest">lowest（最低档省流量）</option>
            </select>
          </div>
          <div className="field">
            <label>文件名模板</label>
            <input className="input" value={s.filename_template} onChange={(e) => set({ filename_template: e.target.value })} />
          </div>
          <div className="field">
            <label>目录模板</label>
            <input className="input" value={s.folder_template} onChange={(e) => set({ folder_template: e.target.value })} />
          </div>
          <div className="field">
            <label>作者目录分层</label>
            <div className="row" style={{ height: 38 }}>
              <Toggle on={s.folderstyle} onChange={(v) => set({ folderstyle: v })} />
              <span className="muted" style={{ fontSize: 12 }}>{s.folderstyle ? '按模式/作者分目录' : '合并到同一层'}</span>
            </div>
          </div>
        </div>
        <div className="divider" />
        <div className="switch"><div><div className="label">保存视频</div><div className="desc">主文件（.mp4）</div></div><Toggle on={!!s.video} onChange={(v) => set({ video: v })} /></div>
        <div className="switch"><div><div className="label">保存封面</div><div className="desc">作品封面图</div></div><Toggle on={!!s.cover} onChange={(v) => set({ cover: v })} /></div>
        <div className="switch"><div><div className="label">保存音乐</div><div className="desc">背景音乐音频</div></div><Toggle on={!!s.music} onChange={(v) => set({ music: v })} /></div>
        <div className="switch"><div><div className="label">保存作者头像</div><div className="desc">作者头像图</div></div><Toggle on={!!s.avatar} onChange={(v) => set({ avatar: v })} /></div>
        <div className="switch"><div><div className="label">保存作品 JSON</div><div className="desc">原始元数据</div></div><Toggle on={!!s.json} onChange={(v) => set({ json: v })} /></div>
        <div className="switch"><div><div className="label">下载置顶作品</div><div className="desc">主页任务是否包含置顶项</div></div><Toggle on={!!s.download_pinned} onChange={(v) => set({ download_pinned: v })} /></div>
        <div className="switch"><div><div className="label">保存主页地址</div><div className="desc">在作者目录写入主页链接</div></div><Toggle on={!!s.author_url} onChange={(v) => set({ author_url: v })} /></div>
        <div className="switch"><div><div className="label">保存主页首屏截图</div><div className="desc">每天最多一张</div></div><Toggle on={!!s.homepage_screenshot} onChange={(v) => set({ homepage_screenshot: v })} /></div>
      </div>

      <div className="card">
        <div className="card-title">字幕 / 转写 <span className="hint">可选，需要 OpenAI 兼容接口</span></div>
        <div className="settings-grid">
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>API Key {s.has_transcript_key && <span className="tag ok">已保存</span>}</label>
            <input className="input" type="password" placeholder={s.has_transcript_key ? '留空则保持现有 Key 不变' : 'sk-...'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          </div>
          <div className="field">
            <label>API 地址</label>
            <input className="input" value={(s.transcript && s.transcript.api_url) || ''} onChange={(e) => set({ transcript: { ...(s.transcript || {}), api_url: e.target.value } })} />
          </div>
          <div className="field">
            <label>模型</label>
            <input className="input" value={(s.transcript && s.transcript.model) || ''} onChange={(e) => set({ transcript: { ...(s.transcript || {}), model: e.target.value } })} />
          </div>
        </div>
        <div className="divider" />
        <div className="switch"><div><div className="label">启用字幕转写</div><div className="desc">为下载的作品生成文字稿</div></div><Toggle on={!!(s.transcript && s.transcript.enabled)} onChange={(v) => set({ transcript: { ...(s.transcript || {}), enabled: v } })} /></div>
      </div>

      <div className="card">
        <div className="card-title">外观与配置</div>
        <div className="row wrap">
          <button className="btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? '🌙 切换深色' : '☀️ 切换浅色'}</button>
          <span className="pill mono ellipsis" style={{ maxWidth: 420 }} title={configPath}>{configPath}</span>
        </div>
      </div>

      <div className="row">
        <button className="btn ghost" onClick={reset}>恢复默认</button>
        <div className="spacer" />
        <button className="btn primary" onClick={save} disabled={!dirty || saving}>{saving ? '保存中…' : dirty ? '保存设置' : '已保存'}</button>
      </div>
    </div>
  );
}
