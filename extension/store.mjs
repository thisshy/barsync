const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('bar-sync', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('meta');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function access(key, value, write) {
  const conn = await db;
  return new Promise((resolve, reject) => {
    const tx = conn.transaction('meta', write ? 'readwrite' : 'readonly');
    const os = tx.objectStore('meta');
    const req = write ? os.put(value, key) : os.get(key);
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}
export const get = (key) => access(key, undefined, false);
export const put = (key, value) => access(key, value, true);
export async function hash(value) {
  const data = new TextEncoder().encode(JSON.stringify(value));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}
export async function readFile(dir, name) {
  let handle;
  try {
    handle = await dir.getFileHandle(name);
  } catch (e) {
    if (e.name === 'NotFoundError') return null;
    throw e;
  }
  const file = await handle.getFile();
  if (!file.size) {
    throw Error('同步文件尚未写完，请稍后再试');
  }
  const obj = JSON.parse(await file.text());
  if (!obj.data || obj.format !== 'BarSync-1' || obj.digest !== (await hash(obj.data)))
    throw Error('同步文件校验失败，未改动书签');
  return obj.data;
}
export async function writeFile(dir, name, data) {
  const payload = JSON.stringify({ format: 'BarSync-1', digest: await hash(data), data });
  const handle = await dir.getFileHandle(name, { create: true });
  const file = await handle.createWritable();
  try {
    await file.write(payload);
    await file.close();
  } catch (e) {
    await file.abort().catch(() => {});
    throw e;
  }
}
export const names = { chrome: 'BarSync-Chrome.json', ego: 'BarSync-Ego.json' };
export async function backup(dir, role, current, first) {
  const folder = await dir.getDirectoryHandle('Backups', { create: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const data = { date: new Date().toISOString(), role, tree: current };
  const filename = first
    ? role + '-initial-' + stamp + '.json'
    : role + '-before-' + stamp + '.json';
  await writeFile(folder, filename, data);
  const old = [];
  for await (const key of folder.keys()) {
    if (new RegExp('^' + role + '-before-[0-9T.Z-]+\\.json$').test(key)) old.push(key);
  }
  for (const key of old.sort().slice(0, -15)) await folder.removeEntry(key);
}
