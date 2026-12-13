// Wire trees contain logical IDs, never Chromium's process-local parent IDs.
export const uid = () => crypto.randomUUID();
export const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
export const folder = (n) => Array.isArray(n.c);
// Local IDs, logical keys and protocol revisions are not visible bookmark data.
export function sameBar(a, b) {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      return (
        x.t === y.t && x.u === y.u && folder(x) === folder(y) && (!folder(x) || sameBar(x.c, y.c))
      );
    })
  );
}
export function flatten(tree) {
  const nodes = new Map(),
    order = new Map();
  function walk(children, parent, depth) {
    if (!Array.isArray(children) || depth > 128) throw Error('书签层级异常，已停止写入');
    order.set(
      parent,
      children.map((n) => n.k),
    );
    for (const n of children) {
      if (
        !n ||
        typeof n.k !== 'string' ||
        !/^[\w-]{1,80}$/.test(n.k) ||
        nodes.has(n.k) ||
        typeof n.t !== 'string' ||
        (folder(n) ? n.u !== undefined : typeof n.u !== 'string' || !n.u)
      ) {
        throw Error('书签结构异常，已停止写入');
      }
      nodes.set(n.k, { n, p: parent });
      if (folder(n)) walk(n.c, n.k, depth + 1);
    }
  }
  walk(tree, '', 0);
  return { nodes, order };
}
export function totals(t) {
  let links = 0,
    dirs = 0;
  for (const { n } of flatten(t).nodes.values()) folder(n) ? ++dirs : ++links;
  return { links, dirs };
}
export function barOf(root) {
  const bars = root.children.filter((b) => b.folderType === 'bookmarks-bar' && !b.unmodifiable);
  const active = bars.filter((b) => b.syncing === true);
  if (active.length === 1) return active[0];
  if (bars.length === 1) return bars[0];
  throw Error('找不到唯一的书签栏，请检查登录状态和当前浏览器版本');
}
export function snapshot(bar, known = {}) {
  const ids = {};
  function walk(a) {
    return a.map((x) => {
      if (x.unmodifiable) throw Error('书签栏中有受管理的项目，已停止写入');
      const k = (ids[x.id] = known[x.id] || uid());
      return x.url === undefined
        ? { k, t: x.title, c: walk(x.children || []) }
        : { k, t: x.title, u: x.url };
    });
  }
  const tree = walk(bar.children || []);
  flatten(tree);
  return { tree, ids };
}
const signature = (n) => (folder(n) ? 'F' + n.t : 'U' + n.u);

// First pairing: reserve same-path matches before matching unique moved items.
// This keeps intentional duplicates and preserves the primary browser's order.
export function pair(chrome, ego, egoIds) {
  const a = flatten(chrome),
    b = flatten(ego),
    matches = new Map(),
    used = new Set();
  const bind = (x, y) => {
    matches.set(y.k, x.k);
    used.add(x.k);
  };
  function matchChildren(xs, ys) {
    for (const y of ys) {
      if (matches.has(y.k)) continue;
      const x = xs.find((x) => !used.has(x.k) && signature(x) === signature(y));
      if (!x) continue;
      bind(x, y);
      if (folder(y)) matchChildren(x.c, y.c);
    }
  }
  matchChildren(chrome, ego);
  for (const isDir of [true, false]) {
    const group = (map) => {
      const buckets = new Map();
      for (const { n } of map.values()) {
        if (folder(n) !== isDir) continue;
        const key = signature(n);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(n);
      }
      return buckets;
    };
    const left = group(a.nodes),
      right = group(b.nodes);
    for (const [key, ys] of right) {
      const xs = left.get(key);
      if (xs?.length !== 1 || ys.length !== 1 || used.has(xs[0].k) || matches.has(ys[0].k))
        continue;
      bind(xs[0], ys[0]);
      if (isDir) matchChildren(xs[0].c, ys[0].c);
    }
  }
  const tree = structuredClone(chrome),
    dest = flatten(tree);
  function append(list, to) {
    for (const n of list) {
      const mapped = matches.get(n.k);
      if (mapped) {
        if (folder(n)) append(n.c, dest.nodes.get(mapped).n.c);
      } else if (folder(n)) {
        const c = [];
        to.push({ k: n.k, t: n.t, c });
        append(n.c, c);
      } else to.push({ ...n });
    }
  }
  append(ego, tree);
  const ids = Object.fromEntries(
    Object.entries(egoIds).map(([id, k]) => [id, matches.get(k) || k]),
  );
  if (flatten(tree).nodes.size !== a.nodes.size + b.nodes.size - matches.size)
    throw Error('首次合并校验失败');
  return { tree, ids };
}

function weave(preferred, other) {
  const order = preferred.slice(),
    seen = new Set(order);
  let previous = null;
  for (const k of other) {
    if (!seen.has(k)) {
      const position = previous === null ? 0 : order.indexOf(previous) + 1;
      order.splice(position, 0, k);
      seen.add(k);
    }
    previous = k;
  }
  return order;
}
// Three-way merge by logical ID. Changes to different fields commute.
// An edited item wins over a concurrent delete. Chrome wins a same-field tie.
export function merge(base, primary, secondary) {
  if (same(base, primary)) return secondary;
  if (same(base, secondary) || same(primary, secondary)) return primary;
  const [a, b, c] = [base, primary, secondary].map(flatten);
  const out = new Map(),
    groups = new Map();
  for (const k of new Set([...b.nodes.keys(), ...c.nodes.keys()])) {
    const old = a.nodes.get(k),
      left = b.nodes.get(k),
      right = c.nodes.get(k);
    if (!left || !right) {
      const x = left || right;
      if (old && old.p === x.p && same(old.n, x.n)) continue;
      out.set(k, x);
      continue;
    }
    const choose = (o, x, y) => (x === o ? y : x);
    if (folder(left.n) !== folder(right.n)) throw Error('书签类型冲突');
    const p = choose(old?.p, left.p, right.p),
      t = choose(old?.n.t, left.n.t, right.n.t);
    const n = folder(left.n) ? { k, t, c: [] } : { k, t, u: choose(old?.n.u, left.n.u, right.n.u) };
    out.set(k, { n, p });
  }
  // Keep ancestors required by a new/moved child even if deleted on the other side.
  for (const { p } of out.values())
    if (p && !out.has(p)) {
      const ancestor = b.nodes.get(p) || c.nodes.get(p);
      if (!ancestor || !folder(ancestor.n)) throw Error('无法定位书签文件夹');
      out.set(p, ancestor);
    }
  for (const [k, { p }] of out) {
    if (!groups.has(p)) groups.set(p, new Set());
    groups.get(p).add(k);
  }
  let visited = 0;
  function build(p) {
    const set = groups.get(p);
    if (!set) return [];
    const [o, x, y] = [a, b, c].map((d) => (d.order.get(p) || []).filter((k) => set.has(k)));
    const ox = new Set(x),
      oy = new Set(y),
      oo = new Set(o);
    const changed = (list, s) =>
      !same(
        o.filter((k) => s.has(k)),
        list.filter((k) => oo.has(k)),
      );
    const seq = !changed(x, ox) && changed(y, oy) ? weave(y, x) : weave(x, y);
    if (seq.length !== set.size) throw Error('文件夹调整冲突，请核对两端书签');
    return seq.map((k) => {
      visited++;
      const n = out.get(k).n;
      return folder(n) ? { k, t: n.t, c: build(k) } : { ...n };
    });
  }
  const tree = build('');
  if (visited !== out.size) throw Error('文件夹移动产生循环，已暂停合并');
  return tree;
}
export function deletionCount(before, after) {
  const dest = flatten(after).nodes;
  return [...flatten(before).nodes.keys()].filter((k) => !dest.has(k)).length;
}
export function largeRemoval(from, to) {
  const count = flatten(from).nodes.size,
    missing = deletionCount(from, to);
  return missing > 0 && (missing === count || missing >= Math.max(10, Math.ceil(count * 0.15)));
}

// One file per writer. Each unacknowledged Ego snapshot references the version
// on which its edits were made; Chrome can acknowledge any prefix of the queue.
export function reconcile(role, self, peer, local) {
  if (role === 'chrome') {
    let tree = local,
      ack = self.ack,
      peerId = self.peerId;
    if (peer) {
      if (peer.primary !== self.owner || (peerId && peer.owner !== peerId))
        throw Error('配对已改变，请检查所选目录');
      if (peer.seq < ack || peer.baseRev > self.rev) throw Error('同步记录已回退，已保护现有书签');
      peerId = peer.owner;
      if (peer.seq > ack) {
        const base = peer.pending.find((h) => h.seq === ack);
        if (!base) throw Error('缺少共同版本，请核对两端备份');
        tree = merge(base.tree, local, peer.tree);
        ack = peer.seq;
      }
    }
    const changed = ack !== self.ack || !same(tree, self.tree) || peerId !== self.peerId;
    return { ...self, tree, ack, peerId, rev: self.rev + Number(changed) };
  }
  if (!peer || peer.owner !== self.primary || (peer.peerId && peer.peerId !== self.owner))
    throw Error('Chrome 配对不匹配');
  if (peer.rev < self.baseRev || peer.ack > self.seq) throw Error('同步记录已回退，已保护现有书签');
  const pending = self.pending.filter((h) => h.seq >= peer.ack);
  let tree = local,
    seq = self.seq,
    baseRev = self.baseRev;
  if (peer.ack === seq) {
    tree = merge(self.tree, peer.tree, local);
    baseRev = peer.rev;
    if (!same(tree, peer.tree)) pending.push({ seq: seq++, tree: peer.tree });
  } else if (!same(self.tree, local)) {
    pending.push({ seq: seq++, tree: self.tree });
  }
  return { ...self, tree, seq, baseRev, pending };
}
