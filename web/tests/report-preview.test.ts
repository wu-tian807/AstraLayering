import { recordStep, putFile } from './execution-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { startWorkbench } from './workbench-server.ts';
import { snapshot } from '../snapshot.ts';
import { reportReferences, reportSummary } from '../report-markdown.js';

test('报告图片定位路径本身：标签同名、行中反引号与全角括号不影响解析', () => {
  const text = '[a.png](a.png) 行中 ``` 不是代码块 b.png\n见（evidence/c.png）与《d.png》';
  const refs = reportReferences(text);
  assert.deepEqual(refs.map(ref => ref.target), ['a.png', 'b.png', 'evidence/c.png', 'd.png']);
  for (const ref of refs) assert.equal(text.slice(ref.targetStart, ref.targetEnd), ref.target);
  assert.equal(refs[0].targetStart, '[a.png]('.length);
});

test('报告图片兼容 Markdown、行内代码与纯路径，代码块不被当作证据', () => {
  const text = '![标注](<evidence/有 空格.png>)\n[对照](evidence/fold(1).png)\n`/run/case/zoom.png`\nevidence/plain.webp\n```python\nopen("not-evidence.png")\n```';
  const refs = reportReferences(text);
  assert.deepEqual(refs.map(ref => ref.target), ['evidence/有 空格.png', 'evidence/fold(1).png', '/run/case/zoom.png', 'evidence/plain.webp']);
  for (const ref of refs) assert.ok(text.slice(ref.start, ref.end).includes(ref.target));
});

test('中文顿号、冒号分隔的图片名各自成为一个引用', () => {
  const text = '链接均相对本报告：a.png、b_zoom.png、c.webp！见 d.png？';
  assert.deepEqual(reportReferences(text).map(ref => ref.target), ['a.png', 'b_zoom.png', 'c.webp', 'd.png']);
});

test('审阅意见只取工具提交的内容，证据图片通过 HTTP 展示，原始请求不开放', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'report-http-'))), root = join(base, 'case');
  t.after(() => rm(base, { recursive: true, force: true }));
  const {workspace, request, execution, save} = await recordStep(root, 'clothing-raster-layering/step01', 'running', {unit:'review-01', name:'review'});
  const member = execution.units[0];
  member.role = 'review';
  await save();
  const image = workspace + '/evidence/marked.png';
  await putFile(root, image, await sharp({create:{width:20,height:20,channels:4,background:'#ff0088'}}).png().toBuffer());
  assert.equal((await snapshot(root,'case',base)).sections[3].replies?.['review-01'], undefined);
  await putFile(root, request+'/review.json', {tool:'submit_review', requestId:member.requestId,
    scope:{executionId:execution.executionId,assignment:member.assignment,unit:member.id},
    result:{ verdict:'pass',summary:'检查通过', evidence:[image] }});
  member.state='completed';
  await save();
  const section=(await snapshot(root,'case',base)).sections[3];
  assert.deepEqual(section.replies?.['review-01'], [{title:'review-01',text:'检查通过',evidence:[image]}]);
  assert.notEqual(section.states.step01, 'done');
  const { url } = await startWorkbench(t, {defaultDir:base,settingsPath:join(base,'settings.json')});
  const get = (path:string) => fetch(url+'/artifact?'+new URLSearchParams({name:'case',dir:base,path}));
  const picture=await get(image);
  assert.equal(picture.status,200);
  assert.equal((await sharp(Buffer.from(await picture.arrayBuffer())).metadata()).width,20);
  assert.equal((await get(request+'/review.json')).ok, false);
});

test('report summaries recognize both languages and preserve the author’s text', () => {
  for (const line of ['结论：通过', '- 状态: 等待', 'Conclusion: ready', '- Status: OK']) {
    assert.equal(reportSummary('# Review\n' + line), line);
  }
});
