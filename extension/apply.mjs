import { flatten, folder, same, snapshot, barOf } from './engine.mjs';

export async function readBar(api, expected) {
  const bar = barOf((await api.getTree())[0]);
  if (expected && (bar.id !== expected.barId || Boolean(bar.syncing) !== expected.cloud)) {
    throw Error('当前书签栏或账号状态已变。请确认使用原浏览器账号');
  }
  return bar;
}
// Restore local Chromium IDs after a completed apply interrupted before publishing.
export function bindShape(nodes, tree, ids = {}) {
  if (nodes.length !== tree.length) return false;
  for (let i = 0; i < tree.length; i++) {
    const n = nodes[i],
      t = tree[i];
    if (n.title !== t.t || n.url !== t.u) return false;
    ids[n.id] = t.k;
    if (folder(t) && !bindShape(n.children || [], t.c, ids)) return false;
  }
  return ids;
}

export function checkPlan(from, to) {
  const old = flatten(from),
    dest = flatten(to);
  for (const [key, { n }] of dest.nodes) {
    const was = old.nodes.get(key)?.n;
    if (was && folder(was) !== folder(n)) throw Error('书签类型不匹配');
    if (!folder(n) && n.u !== was?.u) {
      let url;
      try {
        url = new URL(n.u);
      } catch {
        throw Error('存在无效的书签网址');
      }
      if (
        ![
          'https:',
          'http:',
          'ftp:',
          'chrome:',
          'file:',
          'about:',
          'mailto:',
          'edge:',
          'chrome-extension:',
        ].includes(url.protocol)
      )
        throw Error('遇到脚本或特殊协议的书签，未自动写入');
    }
  }
}

// Only touch managed nodes that were present in the preflight. Folders are
// removed last, with remove() only, so a concurrent child cannot be erased.
export async function applyTree(api, bar, current, desired) {
  const { tree, ids } = current;
  checkPlan(tree, desired);
  const state = flatten(tree),
    wanted = flatten(desired);
  const id = new Map(Object.entries(ids).map(([i, k]) => [k, i]));
  id.set('', bar.id);
  const after = { ...ids };
  let edits = 0;
  async function verify(k) {
    const prev = state.nodes.get(k);
    const [now] = await api.get(id.get(k));
    if (!now || now.parentId !== id.get(prev.p) || now.title !== prev.n.t || now.url !== prev.n.u)
      throw Error('同步时书签发生变化，已停止写入');
    return now;
  }
  async function place(items, p) {
    const order = state.order.get(p);
    for (let index = 0; index < items.length; index++) {
      const n = items[index],
        k = n.k;
      let cur = state.nodes.get(k);
      if (!cur) {
        const created = await api.create({
          parentId: id.get(p),
          index,
          title: n.t,
          ...(folder(n) ? {} : { url: n.u }),
        });
        if (!created?.id || created.parentId !== id.get(p)) throw Error('浏览器未创建书签');
        id.set(k, created.id);
        after[created.id] = k;
        cur = { n, p };
        state.nodes.set(k, cur);
        if (folder(n)) state.order.set(k, []);
        order.splice(index, 0, k);
        edits++;
      } else {
        const rename = cur.n.t !== n.t || cur.n.u !== n.u;
        const move = cur.p !== p || order[index] !== k;
        if (move || rename) await verify(k);
        if (move) {
          const prev = state.order.get(cur.p),
            oldIndex = prev.indexOf(k);
          if (oldIndex < 0 || (cur.p === p && oldIndex < index)) throw Error('书签顺序已改变');
          await api.move(id.get(k), { parentId: id.get(p), index });
          prev.splice(oldIndex, 1);
          order.splice(index, 0, k);
          cur.p = p;
          edits++;
        }
        if (rename) {
          await api.update(id.get(k), { title: n.t, ...(cur.n.u !== n.u ? { url: n.u } : {}) });
          cur.n = n;
          edits++;
        }
      }
      if (folder(n)) await place(n.c, k);
    }
  }
  const fresh = (await api.getSubTree(bar.id))[0];
  if (!same(snapshot(fresh, ids).tree, tree)) throw Error('开始写入前书签有变动，稍后重试');
  await place(desired, '');
  for (const [k] of [...state.nodes].reverse()) {
    if (wanted.nodes.has(k)) continue;
    await verify(k);
    await api.remove(id.get(k));
    delete after[id.get(k)];
    edits++;
  }
  const result = snapshot((await api.getSubTree(bar.id))[0], after);
  if (!same(result.tree, desired)) throw Error('写入后的书签与计划有差异，请检查备份');
  return { ids: result.ids, edits };
}
