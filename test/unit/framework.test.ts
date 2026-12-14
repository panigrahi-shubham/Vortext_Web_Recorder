import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { generate } from '../../src/codegen';
import { discoverModules, EMPTY_SUITE, moduleDirectory } from '../../src/framework/modules';
import { EditedFilesError, listRecordings, openRecording, saveRecording, updateRecording } from '../../src/framework/saving';
import { runTests, selectionArgs } from '../../src/framework/runner';
import { validateGenerated } from '../../src/framework/validate';
import type { Step, GenerateOptions } from '../../src/types';

const project = path.resolve(__dirname, '../..');
function temporaryProject() {
  fs.mkdirSync(path.join(project, '.tmp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(project, '.tmp', 'framework-verification-'));
  for (const name of ['alpha', 'empty', 'beta[1]']) fs.mkdirSync(path.join(root, 'tests', name), { recursive: true });
  const base = path.relative(root, path.join(project, 'playwright.config')).replace(/\\/g, '/');
  fs.writeFileSync(path.join(root, 'playwright.config.ts'), `import base from '${base}';\nexport default { ...base, testDir:'./tests', outputDir:'./reports/artifacts', reporter:[['json',{outputFile:'./reports/results.json'}],['html',{outputFolder:'./reports/html',open:'never'}]] };`);
  return root;
}
function writeTest(root: string, module: string, name: string, body: string) {
  const file = path.join(root, 'tests', module, name + '.spec.ts');
  fs.writeFileSync(file, `import {test,expect} from '@playwright/test';\n${body}`);
  return file;
}
function steps(): Step[] {
  const page = { url: 'https://example.test/', title: '', heading: null, tab: 0 };
  const base = { page, target: null, preAssert: false, clickStyle: 'locator' as const, suggestions: [], warnings: [], createdAt: 0 };
  return [
    { ...base, id:'s1', kind:'goto', value:page.url },
    { ...base, id:'s2', kind:'assert', assertion:{ type:'urlMatches', target:null, expected:'example', regex:true } },
  ];
}
const options: GenerateOptions = { flowName:'Verify journey', viewport:{width:1280,height:720}, style:'pom', keepSecrets:false, testIdAttr:'data-test' };

describe('framework saving and discovery', () => {
  it('discovers empty, added, renamed and removed modules; rejects traversal', () => {
    const root = temporaryProject();
    assert.deepEqual(discoverModules(root), ['alpha','beta[1]','empty']);
    fs.renameSync(path.join(root,'tests','alpha'), path.join(root,'tests','renamed'));
    fs.mkdirSync(path.join(root,'tests','future'));
    fs.rmdirSync(path.join(root,'tests','empty'));
    assert.deepEqual(discoverModules(root), ['beta[1]','future','renamed']);
    assert.throws(() => moduleDirectory(root, '../outside'), /Unknown module/);
  });
  it('compiles at final paths, saves independently per module and refuses overwrites', async () => {
    const root = temporaryProject();
    const first = saveRecording(root, 'alpha', steps(), options);
    const second = saveRecording(root, 'beta[1]', steps(), options);
    assert.ok(fs.existsSync(first.file) && fs.existsSync(second.file));
    assert.match(fs.readFileSync(first.file,'utf8'), /testIdAttribute: 'data-test'/);
    assert.throws(() => saveRecording(root,'alpha',steps(),options), /already exists/);
    assert.throws(() => saveRecording(root,'alpha',steps().slice(0,1),options), /Record an action/);
    assert.equal((await runTests(root,{file:first.file,list:true})).code, 0);
  });
  describe('updating a reopened recording', () => {
    const saved = (name = 'Verify journey') => {
      const root = temporaryProject();
      const first = saveRecording(root, 'alpha', steps(), { ...options, flowName: name });
      const found = openRecording(root, 'alpha', listRecordings(root, 'alpha')[0].name);
      return { root, spec: first.file, found, opened: { module: 'alpha', name: found.name, savedAt: found.recording.savedAt } };
    };
    const changed = (): Step[] => [...steps(), { ...steps()[1], id: 's3', assertion: { type: 'titleMatches', target: null, expected: 'Example' } }];
    const later = () => new Promise((r) => setTimeout(r, 5)); // savedAt has millisecond precision

    it('lists and opens only readable recordings of that module', () => {
      const { root } = saved();
      fs.mkdirSync(path.join(root, 'tests', 'alpha', 'broken', 'recordings'), { recursive: true });
      fs.writeFileSync(path.join(root, 'tests', 'alpha', 'broken', 'recordings', 'broken.recording.json'), '{ nope');
      fs.mkdirSync(path.join(root, 'tests', 'alpha', 'handwritten'));
      assert.deepEqual(listRecordings(root, 'alpha').map((r) => [r.name, r.title, r.steps]), [['verify-journey', 'Verify journey', 2]]);
      assert.deepEqual(listRecordings(root, 'empty'), []);
      for (const name of ['broken', 'handwritten', '../alpha/verify-journey', '..']) assert.throws(() => openRecording(root, 'alpha', name), /No saved recording/);
    });
    it('replaces the same test and keeps a backup of the previous version', async () => {
      const { root, spec, opened } = saved();
      const before = fs.readFileSync(spec, 'utf8');
      await later();
      const result = updateRecording(root, opened, changed(), options);
      assert.equal(result.file, spec);
      assert.match(fs.readFileSync(spec, 'utf8'), /toHaveTitle/);
      assert.equal(fs.readFileSync(path.join(result.backup, 'specs', 'verify-journey.spec.ts'), 'utf8'), before);
      const again = openRecording(root, 'alpha', 'verify-journey');
      assert.equal(again.recording.steps.length, 3);
      assert.deepEqual(again.editedFiles, []);
      assert.deepEqual(fs.readdirSync(path.join(root, 'tests', 'alpha')), ['verify-journey']);
      // the same panel was not told about that save
      assert.throws(() => updateRecording(root, opened, changed(), options), /saved somewhere else/);
    });
    it('does not replace hand-edited files unless told to, and writes nothing when it refuses', () => {
      const { root, spec, opened } = saved();
      const edited = fs.readFileSync(spec, 'utf8') + '// my own change\n';
      fs.writeFileSync(spec, edited);
      const recording = path.join(root, 'tests', 'alpha', 'verify-journey', 'recordings', 'verify-journey.recording.json');
      const recorded = fs.readFileSync(recording, 'utf8');
      assert.deepEqual(openRecording(root, 'alpha', 'verify-journey').editedFiles, ['specs/verify-journey.spec.ts']);
      assert.throws(() => updateRecording(root, opened, changed(), options), (e: unknown) => e instanceof EditedFilesError && e.files.join() === 'specs/verify-journey.spec.ts');
      assert.equal(fs.readFileSync(spec, 'utf8'), edited);
      assert.equal(fs.readFileSync(recording, 'utf8'), recorded);
      assert.ok(!fs.existsSync(path.join(root, '.tmp')));
      const result = updateRecording(root, opened, changed(), options, { replaceEdited: true });
      assert.doesNotMatch(fs.readFileSync(spec, 'utf8'), /my own change/);
      assert.equal(fs.readFileSync(path.join(result.backup, 'specs', 'verify-journey.spec.ts'), 'utf8'), edited);
    });
    it('does not take changed line endings for an edit', () => {
      const { root, spec } = saved();
      fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace(/\r?\n/g, '\r\n'));
      assert.deepEqual(openRecording(root, 'alpha', 'verify-journey').editedFiles, []);
    });
    it('notices edits in recordings saved before file hashes existed', () => {
      const { root, spec } = saved();
      const recording = path.join(root, 'tests', 'alpha', 'verify-journey', 'recordings', 'verify-journey.recording.json');
      const { files, ...old } = JSON.parse(fs.readFileSync(recording, 'utf8'));
      assert.ok(files);
      fs.writeFileSync(recording, JSON.stringify(old));
      assert.deepEqual(openRecording(root, 'alpha', 'verify-journey').editedFiles, []);
      fs.appendFileSync(spec, '// edited\n');
      assert.deepEqual(openRecording(root, 'alpha', 'verify-journey').editedFiles, ['specs/verify-journey.spec.ts']);
    });
    it('removes Page Objects the test no longer uses, but not other files', () => {
      const { root, spec, opened } = saved();
      const directory = path.dirname(path.dirname(spec));
      const target = { kind: 'role' as const, chain: { frames: [], parts: [{ kind: 'role' as const, role: 'button', name: 'Pay' }] }, score: 90, code: "page.getByRole('button', { name: 'Pay' })", warnings: [], role: 'button', name: 'Pay', tag: 'button', text: 'Pay', inputType: null, label: null, placeholder: null, testId: null, nameAttr: null, anchor: null, describe: 'button' };
      const withClick: Step[] = [...steps(), { ...steps()[1], id: 's3', kind: 'click', assertion: undefined, target }];
      const second = updateRecording(root, opened, withClick, options);
      const pages = () => fs.existsSync(path.join(directory, 'pages')) ? fs.readdirSync(path.join(directory, 'pages')) : [];
      assert.ok(pages().length > 0);
      fs.writeFileSync(path.join(directory, 'pages', 'Mine.ts'), 'export const mine = 1;\n');
      updateRecording(root, { ...opened, savedAt: second.savedAt }, steps(), { ...options, style: 'flat' });
      assert.deepEqual(pages(), ['Mine.ts']);
    });
    it('never deletes or writes outside the test when the recording file names other paths', () => {
      const { root, opened } = saved();
      const recording = path.join(root, 'tests', 'alpha', 'verify-journey', 'recordings', 'verify-journey.recording.json');
      const outside = path.join(root, 'tests', 'alpha', 'other.ts');
      fs.writeFileSync(outside, 'keep me');
      const body = JSON.parse(fs.readFileSync(recording, 'utf8'));
      body.files['../other.ts'] = 'x'; body.files['specs/../../other.ts'] = 'x';
      fs.writeFileSync(recording, JSON.stringify(body));
      updateRecording(root, opened, changed(), options);
      assert.equal(fs.readFileSync(outside, 'utf8'), 'keep me');
    });
    it('does not turn an update into a save under another name', () => {
      const { root, opened } = saved();
      assert.throws(() => updateRecording(root, opened, changed(), { ...options, flowName: 'Another journey' }), /name changed/);
    });
  });
  it('rejects syntax errors and broken imports before saving', () => {
    const root = temporaryProject();
    assert.throws(() => validateGenerated([{path:'bad.spec.ts',content:'const x = ;'}],root), /validation failed/);
    assert.throws(() => validateGenerated([{path:'bad.spec.ts',content:"import {missing} from './missing'; missing();"}],root), /validation failed/);
  });
  it('emits an explicit error for unsupported coordinate-only scrolls', () => {
    const input = steps();
    input[1] = {...input[1],kind:'scrollIntoView',assertion:undefined,target:{ kind:'coords',chain:{frames:[],parts:[]},score:10,code:'',warnings:[],role:null,name:'',tag:'div',text:'',inputType:null,label:null,placeholder:null,testId:null,nameAttr:null,anchor:null,describe:'point' }};
    const text = generate(input, options).files.map(f=>f.content).join('\n');
    assert.match(text, /throw new Error\('Unsupported recorded scrollIntoView/);
  });
});

describe('framework native Playwright execution (verification fixtures, no business tests)', () => {
  it('rejects empty suites, empty modules and unmatched titles', async () => {
    const root = temporaryProject();
    for (const selection of [{},{module:'empty'}]) {
      const result = await runTests(root,selection);
      assert.notEqual(result.code,0); assert.equal(result.output,EMPTY_SUITE);
    }
    writeTest(root,'alpha','passing',"test('verification pass',async()=>expect(1).toBe(1));");
    assert.notEqual((await runTests(root,{title:'missing'})).code,0);
  });
  it('runs a literal selected file and module, preserves failure exit codes and writes native reports', async () => {
    const root = temporaryProject();
    const pass = writeTest(root,'beta[1]','passing',"test('verification pass',async()=>expect(1).toBe(1));");
    writeTest(root,'alpha','failing',"test('verification deliberate failure',async()=>expect(1).toBe(2));");
    assert.equal((await runTests(root,{file:pass})).code,0);
    assert.equal((await runTests(root,{module:'beta[1]'})).code,0);
    const result = await runTests(root,{});
    assert.equal(result.code,1);
    const report = JSON.parse(fs.readFileSync(path.join(root,'reports/results.json'),'utf8'));
    assert.equal(report.stats.expected,1); assert.equal(report.stats.unexpected,1);
    assert.ok(fs.existsSync(path.join(root,'reports/html/index.html')));
    assert.equal(fs.existsSync(path.join(root,'.framework-run.lock')),false);
    assert.throws(() => selectionArgs(root,{file:'../bad.spec.ts'}), /existing/);
  });
  it('runs tests when the Playwright config prints to the console', async () => {
    const root = temporaryProject();
    writeTest(root,'alpha','passing',"test('verification pass',async()=>expect(1).toBe(1));");
    fs.appendFileSync(path.join(root,'playwright.config.ts'), "\nconsole.log('env loaded {');\nconsole.error('a warning');\n");
    const listed = await runTests(root,{list:true});
    assert.equal(listed.code,0); assert.equal(JSON.parse(listed.output).suites.length,1);
    const result = await runTests(root,{});
    assert.equal(result.code,0,result.output); assert.ok(result.runId);
  });
  it('recovers from the lock of a crashed run but respects a live one', async () => {
    const root = temporaryProject();
    const lock = path.join(root,'.framework-run.lock');
    writeTest(root,'alpha','passing',"test('verification pass',async()=>expect(1).toBe(1));");
    const gone = spawnSync(process.execPath,['-e','']).pid;
    fs.writeFileSync(lock,String(gone));
    assert.equal((await runTests(root,{})).code,0);
    assert.equal(fs.existsSync(lock),false);
    fs.writeFileSync(lock,String(process.pid));
    await assert.rejects(runTests(root,{}), /Another framework run is active \(process \d+\)/);
    assert.equal(fs.readFileSync(lock,'utf8'),String(process.pid));
    const beforeBoot = new Date(Date.now() - os.uptime()*1000 - 60000);
    fs.utimesSync(lock,beforeBoot,beforeBoot); // the id now belongs to an unrelated process
    assert.equal((await runTests(root,{})).code,0);
  });
  it('blocks overlapping runs and preserves discovery syntax errors', async () => {
    const root=temporaryProject();
    fs.writeFileSync(path.join(root,'.framework-run.lock'),'verification');
    await assert.rejects(runTests(root,{}), /Another framework run/);
    fs.unlinkSync(path.join(root,'.framework-run.lock'));
    writeTest(root,'alpha','broken','const bad = ;');
    const result=await runTests(root,{});
    assert.notEqual(result.code,0); assert.notEqual(result.output,EMPTY_SUITE);
  });
});
