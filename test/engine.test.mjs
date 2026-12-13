import test from 'node:test';
import assert from 'node:assert/strict';
import { barOf, flatten, largeRemoval, merge, pair, reconcile } from '../extension/engine.mjs';
import { checkPlan } from '../extension/apply.mjs';

const link = (k, t = k, u = 'https://example.org/' + k) => ({ k, t, u });
const dir = (k, c) => ({ k, t: '文档', c });

test('优先选择正在同步的书签栏，没有唯一结果时停止', () => {
  const a = { id: '1', folderType: 'bookmarks-bar' };
  const b = { ...a, id: '2', syncing: true };
  assert.equal(barOf({ children: [a, b] }), b);
  assert.throws(() => barOf({ children: [a, { ...b, syncing: false }] }), /唯一/);
});

test('首次配对保留同一网址的重复收藏和双方独有的书签', () => {
  const a = link('a');
  const b = link('b', '副本', a.u);
  const chrome = [dir('x', [a, b]), link('c')];
  const ego = [dir('y', [link('d', '另一个标题', a.u), link('e')])];
  const result = pair(chrome, ego, { 1: 'y', 2: 'd', 3: 'e' });
  assert.deepEqual(result.tree, [dir('x', [a, b, link('e')]), link('c')]);
  assert.deepEqual(result.ids, { 1: 'x', 2: 'a', 3: 'e' });
});

test('分别修改标题和网址时保留两处变化，同字段冲突采用 Chrome 的值', () => {
  const original = [link('a')];
  const chrome = [link('a', '新标题')];
  const ego = [link('a', 'a', 'https://example.org/new')];
  assert.deepEqual(merge(original, chrome, ego), [{ ...ego[0], t: '新标题' }]);
  assert.deepEqual(merge(original, chrome, [link('a', '其他标题')]), chrome);
});

test('删除和编辑冲突时保留编辑，单独的删除照常生效', () => {
  const base = [link('a'), link('b')];
  const edit = [link('a', '修改'), link('b')];
  assert.deepEqual(merge(base, [], edit), [edit[0]]);
  assert.deepEqual(merge(base, edit, []), [edit[0]]);
});

test('清空或达到批量删除阈值时要求确认', () => {
  const items = Array.from({ length: 100 }, (_, i) => link(String(i)));
  assert.equal(largeRemoval(items, items.slice(14)), false);
  assert.equal(largeRemoval(items, items.slice(15)), true);
  assert.equal(largeRemoval(items.slice(0, 1), []), true);
  assert.equal(largeRemoval([], []), false);
});

test('拒绝重复标识和不支持的链接协议', () => {
  assert.throws(() => flatten([link('a'), link('a')]), /结构异常/);
  assert.throws(() => checkPlan([], [link('bad', '特殊链接', 'data:text/plain,test')]), /特殊协议/);
});

test('Chrome 接收 Ego 的修改后，Ego 清理已确认的版本', () => {
  const tree = [link('a')];
  const chrome = { owner: 'c', peerId: 'e', rev: 1, ack: 0, tree };
  const ego = { owner: 'e', primary: 'c', seq: 0, baseRev: 1, pending: [], tree };
  const posted = reconcile('ego', ego, chrome, [...tree, link('b')]);
  const accepted = reconcile('chrome', chrome, posted, [link('a', '新标题')]);
  const synced = reconcile('ego', posted, accepted, posted.tree);
  assert.deepEqual(synced.tree, [link('a', '新标题'), link('b')]);
  assert.deepEqual(synced.pending, []);
  assert.equal(synced.baseRev, accepted.rev);
  assert.throws(() => reconcile('ego', synced, chrome, synced.tree), /回退/);
});
