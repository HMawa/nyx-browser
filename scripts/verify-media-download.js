'use strict';

/**
 * 媒体分片下载与合并（`src/core/media-download.js`）的回归。
 *
 * 用一个内存文件系统把"落盘—合并—清理"这条链路走完：
 * 并发回来的顺序是乱的，拼接必须按序号；失败与取消都不许把半截文件留在下载目录。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../src/core/media-download');

let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✘ ${label}`);
    console.log(`      ${(err && err.message) || err}`);
  }
}

/** 内存文件系统：只实现下载器用到的那几个方法。 */
function makeFs({ failWriteAt = -1, failWriteAlways = false } = {}) {
  const files = new Map();
  const dirs = new Set();
  let writeCount = 0;
  return {
    files,
    dirs,
    async mkdir(dir) {
      dirs.add(dir);
    },
    async writeFile(file, buf) {
      writeCount += 1;
      if (failWriteAlways || failWriteAt === writeCount) throw new Error('磁盘满了');
      files.set(file, Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    },
    async readFile(file) {
      if (!files.has(file)) throw new Error('ENOENT');
      return files.get(file);
    },
    async rename(from, to) {
      if (!files.has(from)) throw new Error('ENOENT');
      files.set(to, files.get(from));
      files.delete(from);
    },
    async rm(target, opts = {}) {
      if (opts && opts.recursive) {
        for (const key of [...files.keys()]) if (key.startsWith(target)) files.delete(key);
        dirs.delete(target);
        return;
      }
      if (files.has(target)) files.delete(target);
    },
  };
}

(async () => {
  console.log('媒体下载与合并');

  await check('文件名：非法字符、空名、末尾点、超长都处理得掉', () => {
    assert.strictEqual(core.safeFileName('a\\b/c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
    assert.strictEqual(core.safeFileName('   '), '媒体');
    assert.strictEqual(core.safeFileName('点结尾...'), '点结尾');
    const long = core.safeFileName('长'.repeat(200) + '.mp4');
    assert.ok(long.length <= 120, String(long.length));
    assert.ok(long.endsWith('.mp4'), long);
  });

  await check('目标路径把目录末尾的斜杠吃掉，不会拼出两个反斜杠', () => {
    assert.strictEqual(core.buildTarget('C:\\Users\\a\\Downloads\\', '视频.ts'), 'C:\\Users\\a\\Downloads\\视频.ts');
    assert.strictEqual(core.buildTarget('C:\\x', ''), 'C:\\x\\媒体');
  });

  await check('4 GB 以上要先确认，正好 4 GB 不确认', () => {
    assert.strictEqual(core.needsConfirm(4 * 1024 * 1024 * 1024 + 1), true);
    assert.strictEqual(core.needsConfirm(4 * 1024 * 1024 * 1024), false);
    assert.strictEqual(core.needsConfirm(0), false);
    assert.strictEqual(core.needsConfirm(undefined), false);
  });

  await check('确认框的描述里有位置、段数与大小，大小未知时如实说', () => {
    const text = core.describeTarget({ path: 'D:\\a\\b.ts', estimateBytes: 2048, totalSegments: 6 });
    assert.ok(text.includes('D:\\a\\b.ts'), text);
    assert.ok(text.includes('6 段'), text);
    assert.ok(text.includes('2 KB'), text);
    assert.ok(core.describeTarget({ path: 'x' }).includes('大小未知'));
  });

  await check('大小格式化：B / KB / MB / GB', () => {
    assert.strictEqual(core.formatSize(512), '512 B');
    assert.strictEqual(core.formatSize(1024), '1 KB');
    assert.strictEqual(core.formatSize(1536), '1.5 KB');
    assert.strictEqual(core.formatSize(3 * 1024 * 1024), '3 MB');
  });

  await check('正常流程：每段各自落临时文件，合并后只剩目标文件', async () => {
    const fsApi = makeFs();
    const res = await core.downloadToFile({
      segments: ['a', 'b', 'c'],
      target: 'D:\\out\\v.ts',
      fsApi,
      estimateBytes: 3,
      fetchSegment: async (seg) => ({ ok: true, bytes: Buffer.from(seg) }),
    });
    assert.strictEqual(res.ok, true, res.reason);
    assert.strictEqual(res.bytes, 3);
    assert.strictEqual(res.segments, 3);
    assert.ok(res.reason.includes('3 段'), res.reason);
    assert.strictEqual(fsApi.files.get('D:\\out\\v.ts').toString(), 'abc');
    assert.strictEqual([...fsApi.files.keys()].length, 1, `还留着临时文件：${[...fsApi.files.keys()].join(',')}`);
  });

  await check('并发回来的顺序是乱的，合并仍按序号（否则视频会花）', async () => {
    const fsApi = makeFs();
    const res = await core.downloadToFile({
      segments: ['第一', '第二', '第三', '第四'],
      target: 'D:\\out\\order.ts',
      fsApi,
      fetchSegment: async (seg, index) => {
        // 越靠后的分片先回来
        await new Promise((resolve) => setTimeout(resolve, (4 - index) * 5));
        return { ok: true, bytes: Buffer.from(seg) };
      },
    });
    assert.strictEqual(res.ok, true, res.reason);
    assert.strictEqual(fsApi.files.get('D:\\out\\order.ts').toString(), '第一第二第三第四');
  });

  await check('单段取不到：结论带原因，临时目录与半截文件都不留', async () => {
    const fsApi = makeFs();
    const res = await core.downloadToFile({
      segments: ['a', 'b', 'c'],
      target: 'D:\\out\\bad.ts',
      fsApi,
      fetchSegment: async (seg, index) => (index === 1 ? { ok: false, reason: 'HTTP 404', status: 404 } : { ok: true, bytes: Buffer.from(seg) }),
    });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('部分失败') || res.reason.includes('全部失败'), res.reason);
    assert.strictEqual(fsApi.files.has('D:\\out\\bad.ts'), false);
    assert.strictEqual([...fsApi.files.keys()].some((key) => key.includes('.parts')), false);
    assert.strictEqual([...fsApi.files.keys()].some((key) => key.endsWith('.part')), false);
  });

  await check('取消：不再继续，理由写明已取消，落盘残留清掉', async () => {
    const fsApi = makeFs();
    let count = 0;
    const res = await core.downloadToFile({
      segments: ['a', 'b', 'c', 'd'],
      target: 'D:\\out\\cancel.ts',
      fsApi,
      shouldCancel: () => count >= 1,
      fetchSegment: async (seg) => {
        count += 1;
        return { ok: true, bytes: Buffer.from(seg) };
      },
    });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('已取消'), res.reason);
    assert.strictEqual(fsApi.files.has('D:\\out\\cancel.ts'), false);
  });

  await check('没选位置 / 空清单 / 少了文件系统能力，都给人话', async () => {
    const a = await core.downloadToFile({ segments: ['a'], target: '', fsApi: makeFs(), fetchSegment: async () => ({ ok: true }) });
    assert.ok(a.reason.includes('保存位置'), a.reason);
    const b = await core.downloadToFile({ segments: [], target: 'D:\\x.ts', fsApi: makeFs(), fetchSegment: async () => ({ ok: true }) });
    assert.ok(b.reason.includes('没有分片'), b.reason);
    const c = await core.downloadToFile({ segments: ['a'], target: 'D:\\x.ts' });
    assert.ok(c.reason.includes('文件读写能力'), c.reason);
  });

  await check('超过 4 GB：没有确认函数就不下载；用户拒绝也不下载', async () => {
    const big = 5 * 1024 * 1024 * 1024;
    let fetched = 0;
    const noConfirm = await core.downloadToFile({
      segments: ['a'],
      target: 'D:\\out\\big.ts',
      fsApi: makeFs(),
      estimateBytes: big,
      fetchSegment: async () => {
        fetched += 1;
        return { ok: true, bytes: Buffer.from('a') };
      },
    });
    assert.strictEqual(noConfirm.ok, false);
    assert.ok(noConfirm.reason.includes('4 GB'), noConfirm.reason);
    assert.strictEqual(fetched, 0);

    const refused = await core.downloadToFile({
      segments: ['a'],
      target: 'D:\\out\\big2.ts',
      fsApi: makeFs(),
      estimateBytes: big,
      confirmLarge: async () => false,
      fetchSegment: async () => {
        fetched += 1;
        return { ok: true, bytes: Buffer.from('a') };
      },
    });
    assert.strictEqual(refused.ok, false);
    assert.ok(refused.reason.includes('已取消'), refused.reason);
    assert.strictEqual(fetched, 0);
  });

  await check('用户确认之后照常下载', async () => {
    const fsApi = makeFs();
    const res = await core.downloadToFile({
      segments: ['a', 'b'],
      target: 'D:\\out\\big3.ts',
      fsApi,
      estimateBytes: 5 * 1024 * 1024 * 1024,
      confirmLarge: async (info) => {
        assert.ok(info.path.endsWith('big3.ts'));
        assert.strictEqual(info.totalSegments, 2);
        return true;
      },
      fetchSegment: async (seg) => ({ ok: true, bytes: Buffer.from(seg) }),
    });
    assert.strictEqual(res.ok, true, res.reason);
    assert.strictEqual(fsApi.files.get('D:\\out\\big3.ts').toString(), 'ab');
  });

  await check('写临时文件一直失败：理由带「写不进临时文件」，不冒充成功', async () => {
    const fsApi = makeFs({ failWriteAlways: true });
    const res = await core.downloadToFile({
      segments: ['a', 'b'],
      target: 'D:\\out\\disk.ts',
      fsApi,
      fetchSegment: async (seg) => ({ ok: true, bytes: Buffer.from(seg) }),
    });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('写不进临时文件'), res.reason);
    assert.strictEqual(fsApi.files.has('D:\\out\\disk.ts'), false);
  });

  await check('合并时少了某一段：明确报「合并失败」，不产出坏文件', async () => {
    const fsApi = makeFs();
    const originalWrite = fsApi.writeFile.bind(fsApi);
    fsApi.writeFile = async (file, buf) => {
      // 故意把第 2 段的临时文件丢掉
      if (file.includes('00001.bin')) return;
      return originalWrite(file, buf);
    };
    const res = await core.downloadToFile({
      segments: ['a', 'b', 'c'],
      target: 'D:\\out\\broken.ts',
      fsApi,
      fetchSegment: async (seg) => ({ ok: true, bytes: Buffer.from(seg) }),
    });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('合并失败'), res.reason);
    assert.strictEqual(fsApi.files.has('D:\\out\\broken.ts'), false);
  });

  await check('空分片（0 字节）按失败处理，不写空文件', async () => {
    const fsApi = makeFs();
    const res = await core.downloadToFile({
      segments: ['a'],
      target: 'D:\\out\\empty-seg.ts',
      fsApi,
      fetchSegment: async () => ({ ok: true, bytes: Buffer.alloc(0) }),
    });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('这一段是空的') || res.reason.includes('全部失败'), res.reason);
    assert.strictEqual(fsApi.files.has('D:\\out\\empty-seg.ts'), false);
  });

  await check('这一层不碰 Electron、不发请求、不自己读磁盘', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'media-download.js'), 'utf8');
    assert.ok(!/require\(['"]electron['"]\)/.test(source));
    assert.ok(!/\bfetch\s*\(/.test(source), '取数必须由调用方注入');
    assert.ok(!/require\(['"]node:fs['"]\)|require\(['"]fs['"]\)/.test(source), '文件系统必须由调用方注入');
  });

  console.log(`\n共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exitCode = failed ? 1 : 0;
})();
