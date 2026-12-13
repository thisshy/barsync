import {
  uid,
  same,
  sameBar,
  totals,
  flatten,
  snapshot,
  pair,
  reconcile,
  largeRemoval,
  deletionCount,
} from './engine.mjs';
import { applyTree, bindShape, checkPlan, readBar } from './apply.mjs';
import { get, put, hash, readFile, writeFile, backup, names } from './store.mjs';

const api = chrome.bookmarks,
  peerOf = { chrome: 'ego', ego: 'chrome' };
let serial = Promise.resolve(),
  timer,
  importing = false,
  observing;
const enqueue = (fn) => (serial = serial.then(fn, fn));
function queue(ms = 950) {
  clearTimeout(timer);
  timer = setTimeout(() => enqueue(() => run()), ms);
}
function watch(dir) {
  if (observing || !globalThis.FileSystemObserver) return;
  try {
    const o = new FileSystemObserver((records) => {
      if (records.some((r) => Object.values(names).includes(r.relativePathComponents?.[0])))
        queue(350);
    });
    observing = o;
    o.observe(dir).catch(() => {
      observing = null;
    });
  } catch {
    observing = null;
  }
}
async function badge(txt, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text: txt });
}
async function report(extra) {
  const state = { ...(await get('status')), error: null, approval: null, lost: false, ...extra };
  await put('status', state);
  if (state.error || state.approval) await badge('!', '#c4482c');
  else if (state.paused) await badge('Ⅱ', '#736e69');
  else if (state.waiting || state.paired === false) await badge('…', '#976915');
  else await badge('', '#017968');
  return state;
}
// The panel can reopen before the next scheduled check. Only when it is waiting,
// re-read a changed peer snapshot without applying changes or advancing acks.
let lastPeerView;
async function refreshWaiting(cfg, s) {
  if (!s?.waiting || !s.paired || s.error || s.approval || s.paused || cfg.paused || importing)
    return s;
  const { role, dir, owner } = cfg,
    other = peerOf[role];
  try {
    const handle = await dir.getFileHandle(names[other]);
    const file = await handle.getFile();
    const stamp = [owner, s.lastCheck, file.lastModified, file.size].join('/');
    if (stamp === lastPeerView) return s;
    const [own, peer, published, intent] = await Promise.all([
      readFile(dir, names[role]),
      readFile(dir, names[other]),
      get('published'),
      get('intent'),
    ]);
    if (
      !own ||
      !peer ||
      intent ||
      own.owner !== owner ||
      !published ||
      (await hash(own)) !== published
    )
      return s;
    validate(own, role);
    validate(peer, other);
    const [chromeSide, egoSide] = role === 'chrome' ? [own, peer] : [peer, own];
    if (
      egoSide.primary !== chromeSide.owner ||
      (chromeSide.peerId && chromeSide.peerId !== egoSide.owner)
    )
      return s;
    if (egoSide.baseRev > chromeSide.rev || chromeSide.ack > egoSide.seq) return s;
    if (!sameBar(own.tree, peer.tree)) {
      lastPeerView = stamp;
      return s;
    }
    const bar = await readBar(api, cfg);
    if (!bindShape(bar.children, own.tree)) return s;
    return report({ waiting: false });
  } catch {
    // A transient file/permission error must never look like confirmation.
    // Retry on the next foreground refresh. The sync path handles diagnostics.
    return s;
  }
}
async function status(visible = false) {
  const cfg = await get('cfg');
  if (!cfg) {
    const b = await readBar(api);
    return { new: true, cloud: !!b.syncing, ...totals(snapshot(b).tree) };
  }
  const saved = await get('status');
  const current = visible ? await refreshWaiting(cfg, saved) : saved;
  return { ...current, role: cfg.role, cloud: cfg.cloud, folder: cfg.dir.name, paused: cfg.paused };
}
async function permitted(dir) {
  if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted')
    throw new DOMException('需要重新允许访问同步目录', 'NotAllowedError');
}
async function setup() {
  const stage = await get('stage');
  if (!stage || !names[stage.role]) throw Error('请先选定同步文件夹');
  const { role, dir } = stage;
  await permitted(dir);
  const old = await get('cfg');
  if (old) {
    if (old.role !== role || !(await old.dir.isSameEntry(dir)))
      throw Error('请选择首次配对时的同一文件夹');
    old.dir = dir;
    await put('cfg', old);
  } else {
    const existing = await readFile(dir, names[role]);
    if (existing) throw Error('目录里已存在本端的同步记录。请用原浏览器配置，或在空目录中重新配对');
    const peer = await readFile(dir, names[peerOf[role]]);
    if (role === 'ego' && (!peer || peer.role !== 'chrome' || peer.peerId))
      throw Error('请先在 Chrome 中启用，并选择同一台电脑上的相同目录');
    if (role === 'chrome' && peer) throw Error('此目录已被使用，请在空目录中先设置 Chrome');
    const bar = await readBar(api);
    await put('cfg', {
      dir,
      role,
      owner: uid(),
      barId: bar.id,
      cloud: !!bar.syncing,
      paused: false,
    });
  }
  await put('stage', null);
  return run();
}
function validate(doc, role) {
  if (!doc) return;
  if (doc.role !== role || !doc.owner || !Number.isSafeInteger(doc[role === 'ego' ? 'seq' : 'rev']))
    throw Error('目录内容与本端不匹配');
  flatten(doc.tree);
  if (!doc.ids || new Set(Object.values(doc.ids)).size !== flatten(doc.tree).nodes.size)
    throw Error('本地标识不完整，已暂停写入');
}
async function publish(cfg, state) {
  const { dir, role } = cfg;
  await writeFile(dir, names[role], state);
  await put('published', await hash(state));
  await put('intent', null);
}
async function sync(cfg, approval) {
  const { dir, role, owner } = cfg;
  await permitted(dir);
  watch(dir);
  let [own, peer, bar, intent, last] = await Promise.all([
    readFile(dir, names[role]),
    readFile(dir, names[peerOf[role]]),
    readBar(api, cfg),
    get('intent'),
    get('published'),
  ]);
  if (own && own.owner !== owner) throw Error('目录中有其他浏览器的同步记录');
  if (!own && last && !intent) throw Error('找不到原来的同步文件，已保留书签');
  if (!peer && (role === 'ego' || own?.peerId)) throw Error('另一端的文件暂不可用，已保留书签');
  validate(own, role);
  validate(peer, peerOf[role]);
  if (intent) {
    // A crash can happen between a browser operation and closing the file stream.
    // Never interpret a partial write as an intentional delete.
    const bound = bindShape(bar.children, intent.target.tree);
    if (bound) {
      own = { ...intent.target, ids: bound };
      await publish(cfg, own);
      last = await hash(own);
    } else if (bindShape(bar.children, intent.before)) {
      await put('intent', null);
    } else throw Error('上次同步中断且书签又有变动。已保留双方数据，请先核对备份');
  }
  if (last && (await hash(own)) !== last) throw Error('本端文件被替换，已保护现有书签');
  let live = snapshot(bar, own?.ids),
    target;
  if (!own) {
    await backup(dir, role, live.tree, true);
    if (role === 'chrome') target = { role, owner, rev: 1, ack: 0, peerId: null, tree: live.tree };
    else {
      if (peer.peerId && peer.peerId !== owner) throw Error('此 Chrome 已与其他配置配对');
      const joined = pair(peer.tree, live.tree, live.ids);
      live = snapshot(bar, joined.ids);
      const add = !same(peer.tree, joined.tree);
      target = {
        role,
        owner,
        primary: peer.owner,
        seq: add ? 1 : 0,
        baseRev: peer.rev,
        pending: add ? [{ seq: 0, tree: peer.tree }] : [],
        tree: joined.tree,
      };
      if (deletionCount(live.tree, target.tree)) throw Error('首次配对不允许删除书签');
    }
  } else {
    target = reconcile(role, own, peer, live.tree);
    const massLocal = largeRemoval(own.tree, live.tree),
      massRemote = largeRemoval(live.tree, target.tree);
    if (massLocal || massRemote) {
      const token = await hash([own.tree, live.tree, target.tree]);
      if (token !== approval) {
        const count = massRemote
          ? deletionCount(live.tree, target.tree)
          : deletionCount(own.tree, live.tree);
        return report({
          approval: { token, count, local: !massRemote },
          ...totals(live.tree),
          paused: false,
        });
      }
    }
  }
  let edits = 0;
  if (!same(live.tree, target.tree)) {
    checkPlan(live.tree, target.tree);
    if (own) await backup(dir, role, live.tree, false);
    await put('intent', { before: live.tree, target });
    const done = await applyTree(api, bar, live, target.tree);
    target.ids = done.ids;
    edits = done.edits;
  } else target.ids = live.ids;
  if (!same(own, target)) {
    if (own && same(live.tree, target.tree) && !same(own.tree, target.tree))
      await backup(dir, role, own.tree, false);
    await publish(cfg, target);
  }
  lastPeerView = undefined;
  const waiting = !!peer && !sameBar(target.tree, peer.tree);
  const updated = !own || !same(own.tree, target.tree);
  return report({
    lastCheck: Date.now(),
    ...(updated || edits ? { lastChange: Date.now() } : {}),
    ...totals(target.tree),
    waiting,
    paired: !!peer,
    paused: false,
    revision: role === 'chrome' ? target.rev : target.baseRev,
  });
}
async function run(approval) {
  const cfg = await get('cfg');
  if (!cfg || cfg.paused || importing) return;
  try {
    return await sync(cfg, approval);
  } catch (e) {
    const lost = ['NotAllowedError', 'SecurityError'].includes(e.name);
    const message = lost
      ? '请重新授权同一个同步文件夹'
      : e.name === 'SyntaxError'
        ? '无法解析同步文件，未覆盖原记录'
        : e.message;
    return report({ error: message, lost, paused: false });
  }
}
async function command(m) {
  if (m.op === 'status') return status(m.visible === true);
  if (m.op === 'setup') await setup();
  if (m.op === 'pause' || m.op === 'resume') {
    const cfg = await get('cfg');
    cfg.paused = m.op === 'pause';
    await put('cfg', cfg);
    if (cfg.paused) await report({ paused: true });
    else await run();
  }
  if (m.op === 'sync') await run(m.approval);
  return status();
}
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  enqueue(() => command(m)).then(respond, (e) => respond({ message: e.message || String(e) }));
  return true;
});
for (const event of [
  api.onChanged,
  api.onCreated,
  api.onRemoved,
  api.onMoved,
  api.onChildrenReordered,
]) {
  event.addListener(() => queue());
}
api.onImportBegan?.addListener(() => {
  importing = true;
});
api.onImportEnded?.addListener(() => {
  importing = false;
  queue(2000);
});
const CHECK_MINUTES = 6 * 60;
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'bar-sync') enqueue(() => run());
});
// Migrate a previous interval once. Never postpone a correct alarm on wake.
async function ensureAlarm() {
  const alarm = await chrome.alarms.get('bar-sync');
  if (alarm?.periodInMinutes !== CHECK_MINUTES) {
    await chrome.alarms.create('bar-sync', {
      delayInMinutes: CHECK_MINUTES,
      periodInMinutes: CHECK_MINUTES,
    });
  }
}
enqueue(ensureAlarm);
chrome.runtime.onStartup.addListener(() => queue(1200));
chrome.runtime.onInstalled.addListener(() => queue(1200));
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
