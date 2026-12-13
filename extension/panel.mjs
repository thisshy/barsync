import { get, put } from './store.mjs';
const $ = (id) => document.getElementById(id);
const send = async (op, approval) => {
  const s = await chrome.runtime.sendMessage({ op, approval, visible: !document.hidden });
  if (!s || s.message) throw Error(s?.message || '没有收到扩展回复，请重新加载页面');
  return s;
};
const time = (t) => (t ? new Date(t).toLocaleTimeString('zh-CN', { hour12: false }) : '—');
let model = {},
  busy = false,
  localAlert = '';
function showAlert(message) {
  $('alert').hidden = !message;
  $('alert').textContent = message || '';
}
function render(s) {
  model = s;
  $('side').textContent =
    (s.new ? '当前浏览器' : s.role === 'ego' ? 'Ego' : 'Chrome') + ' · 书签栏';
  let state = ['已对齐', '两边的书签栏已同步', '下次更改书签时，扩展会自动同步。', ''];
  if (s.waiting)
    state = [
      '等待接收',
      '两边的书签栏还有差异',
      '保持两个浏览器打开，或在两端点“立即同步”。',
      'wait',
    ];
  if (s.paired === false)
    state = ['待配对', '本地书签已记录', '请在 Ego 里选择同一个同步文件夹。', 'wait'];
  if (s.new)
    state = [
      '待配对',
      '连接这台电脑上的两个浏览器',
      '选择本机专用文件夹，用来存放同步记录和备份。',
      'wait',
    ];
  if (s.paused) state = ['已暂停', '本端已暂停同步', '恢复后会核对两端暂停期间的修改。', 'wait'];
  if (s.error || s.approval)
    state = ['需处理', '本端暂时没有同步', '本地书签和备份已保留。', 'err'];
  $('pill').textContent = state[0];
  $('heading').textContent = state[1];
  $('desc').textContent = state[2];
  $('pill').className = state[3];
  $('links').textContent = s.links ?? '—';
  $('dirs').textContent = s.dirs ?? '—';
  $('check').textContent = time(s.lastCheck);
  $('changed').textContent = s.lastChange
    ? new Date(s.lastChange).toLocaleString('zh-CN', { hour12: false })
    : '—';
  $('folder').textContent = s.folder || '—';
  if (!s.new && $('interval').textContent === '—') {
    chrome.alarms.get('bar-sync').then((alarm) => {
      const minutes = alarm?.periodInMinutes;
      if (minutes)
        $('interval').textContent =
          minutes % 60 === 0 ? '每 ' + minutes / 60 + ' 小时一次' : '每 ' + minutes + ' 分钟一次';
    });
  }
  $('setup').hidden = $('pick').hidden = !s.new;
  if (s.new && !document.querySelector('input:checked'))
    document.querySelector('[value="' + (s.cloud ? 'chrome' : 'ego') + '"]').checked = true;
  $('info').hidden = $('pause').hidden = !!s.new;
  $('sync').hidden = !!(s.new || s.paused || s.lost);
  $('grant').hidden = !s.lost;
  $('pause').textContent = s.paused ? '继续同步' : '暂停同步';
  $('approve').hidden = !s.approval || s.paused;
  const warning = s.approval
    ? (s.approval.local ? '本端的删除将同步出去' : '本端将接收删除') +
      '，涉及 ' +
      s.approval.count +
      ' 个项目。请确认这些删除是你需要的。'
    : '';
  showAlert(localAlert || s.error || warning);
}
async function pick() {
  if (!window.showDirectoryPicker) throw Error('此版本浏览器没有提供文件夹选择权限');
  const role = document.querySelector('input:checked')?.value;
  if (!role) throw Error('请选择当前浏览器');
  const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'local-bookmark-bar' });
  await put('stage', { dir, role });
  return send('setup');
}
async function grant() {
  const cfg = await get('cfg');
  if ((await cfg.dir.requestPermission({ mode: 'readwrite' })) !== 'granted')
    throw Error('未获得文件夹权限');
  return send('sync');
}
async function perform(fn, manual = true) {
  if (busy) return;
  busy = true;
  if (manual) {
    localAlert = '';
    document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  }
  try {
    render(await fn());
  } catch (e) {
    if (e.name !== 'AbortError') {
      localAlert = e.message;
      showAlert(localAlert);
    }
  } finally {
    busy = false;
    if (manual) document.querySelectorAll('button').forEach((b) => (b.disabled = false));
  }
}
$('pick').onclick = () => perform(pick);
$('grant').onclick = () => perform(grant);
$('sync').onclick = () => perform(() => send('sync'));
$('pause').onclick = () => perform(() => send(model.paused ? 'resume' : 'pause'));
$('approve').onclick = () => {
  if (model.approval && confirm('确定同步这 ' + model.approval.count + ' 个项目的删除吗？'))
    perform(() => send('sync', model.approval.token));
};
const refresh = () => perform(() => send('status'), false);
refresh();
setInterval(() => {
  if (!document.hidden && !model.new) refresh();
}, 4000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
