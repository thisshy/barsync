import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { flatten, folder } from '../extension/engine.mjs';
const [input, output] = process.argv.slice(2);
if (!input || !output?.toLowerCase().endsWith('.html'))
  throw Error('用法：node tools/restore.mjs 备份.json 书签.html');
const obj = JSON.parse(await readFile(input, 'utf8'));
function convert(n) {
  return n.url
    ? { k: 'b' + n.id, t: n.name, u: n.url }
    : { k: 'b' + n.id, t: n.name, c: n.children.map(convert) };
}
const tree = obj.roots?.bookmark_bar
  ? obj.roots.bookmark_bar.children.map(convert)
  : obj.data?.tree;
if (obj.data && createHash('sha256').update(JSON.stringify(obj.data)).digest('hex') !== obj.digest)
  throw Error('文件校验未通过');
flatten(tree);
const escape = (s) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
function list(items) {
  return (
    '<DL><p>\n' +
    items
      .map((n) =>
        folder(n)
          ? '<DT><H3>' + escape(n.t) + '</H3>\n' + list(n.c)
          : '<DT><A HREF="' + escape(n.u) + '">' + escape(n.t) + '</A>\n',
      )
      .join('') +
    '</DL><p>\n'
  );
}
const html =
  '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>书签栏备份</TITLE>\n<H1>书签栏备份</H1>\n' +
  list(tree);
await writeFile(output, html, { flag: 'wx' });
console.log('已生成 HTML，原文件和浏览器书签均未更改。');
