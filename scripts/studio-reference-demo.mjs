#!/usr/bin/env node
// Local synthetic UI fixture. All canonical writes use the packaged CLI.
import { spawn } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const supplied = process.argv[2];
if (!supplied || process.argv.length !== 3) throw new Error('Usage: node scripts/studio-reference-demo.mjs <empty temporary project root>');
const projectRoot = resolve(supplied);
await mkdir(projectRoot, { recursive: true });
if ((await readdir(projectRoot)).length) throw new Error('Demo requires an empty temporary project root; existing projects are never modified.');
const bin = fileURLToPath(new URL('../packages/cli/dist/bin.js', import.meta.url));
async function cli(words, input = { schemaVersion: 1 }) {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [bin, ...words, '--project', projectRoot, '--json', '--input', '-'], { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', chunk => { output += String(chunk); });
    // Never forward CLI output: an open command could contain a one-time URL.
    child.stderr.resume(); child.on('error', reject); child.stdin.on('error', reject);
    child.on('close', code => {
      try { const envelope = JSON.parse(output); if (code || !envelope.ok) reject(new Error(`Demo ${words.join(' ')} failed: ${envelope.error?.code ?? 'CLI_ERROR'}`)); else done(envelope.data); }
      catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
const definitions = [
  { name: 'A · Quiet editorial', semanticSlot: 'editorial', width: 800, height: 740 },
  { name: 'B · Reading collection', semanticSlot: 'collection', width: 720, height: 820 },
  { name: 'C · Daily studio', semanticSlot: 'studio', width: 640, height: 640 },
];
function html(index) {
  const accents = ['#d7dfb3', '#d5e0ed', '#e9d6b8'];
  const headings = ['A little room to think.', 'Ideas worth keeping.', 'Make space for today.'];
  return `<style>html,body{margin:0;background:#f8f7f2;color:#252b26;font-family:Arial,sans-serif}*{box-sizing:border-box}header{padding:26px 34px;display:flex;justify-content:space-between;border-bottom:1px solid #deded4;font-size:12px}.brand{font-weight:700;letter-spacing:2px}nav{color:#63695f;word-spacing:16px}main{padding:48px 34px}.eyebrow{font-size:10px;letter-spacing:2px;text-transform:uppercase;color:#65705a}h1{font-family:Georgia,serif;font-weight:400;font-size:50px;line-height:1.1;letter-spacing:-2px;margin:24px 0}p{font-size:14px;line-height:1.7;color:#6c7268;max-width:420px}.feature{display:flex;align-items:center;justify-content:space-between;padding:24px;background:${accents[index]};border-radius:6px;margin:34px 0}.shape{width:88px;height:88px;border-radius:${index === 1 ? '50%' : '40% 60% 55% 45%'};background:#697b56;box-shadow:14px 8px 0 #ffffff55}.feature h2{font:24px Georgia,serif;margin:8px 0}.small{font-size:10px;letter-spacing:1px}.grid{display:flex;gap:20px}.tile{flex:1;border-top:1px solid #d6d9ce;padding-top:18px}.tile h3{font:20px Georgia,serif;margin:10px 0}.tile p{font-size:12px}.pill{display:inline-block;padding:9px 14px;border:1px solid #9da88e;border-radius:24px;font-size:11px}footer{padding:22px 34px;border-top:1px solid #deded4;font-size:10px;color:#7e8578}</style><header><span class="brand">MORROW / STUDIO</span><nav>Journal Work About</nav></header><main><span class="eyebrow">A synthetic design study · 0${index + 1}</span><h1>${headings[index]}</h1><p>A local collection of small observations, useful rituals and everyday creative work. Take a breath. Follow what catches your eye.</p><section class="feature"><div><span class="small">THE WEEKLY EDIT</span><h2>${['Slow mornings, fresh pages', 'Notes from the reading room', 'One good thing at a time'][index]}</h2><span class="pill">Explore the journal ↗</span></div><div class="shape"></div></section><section class="grid"><div class="tile"><span class="small">01 / OBSERVE</span><h3>Notice the details</h3><p>Find a new perspective in familiar places.</p></div><div class="tile"><span class="small">02 / COLLECT</span><h3>Keep the good things</h3><p>A thoughtful place for ideas to grow.</p></div></section></main><footer>SYNTHETIC DEMO CONTENT · ALL ASSETS ARE LOCAL CSS</footer>`;
}
await cli(['init']);
const task = await cli(['task', 'create'], { schemaVersion: 1, name: 'Morrow / three local studies' });
const brief = { schemaVersion: 1, goal: 'Synthetic demo only: compare three locally styled editorial artboards', audience: 'UI acceptance reviewers', designType: 'web', target: { width: 800, height: 740 }, artboards: definitions, designSystem: ['Local CSS typography, warm paper, quiet editorial spacing'], assets: [], preserve: [], mayChange: ['Synthetic demonstration copy and layouts'], contentAssumptions: ['Synthetic demo only. All words and graphic shapes are local fixture content.', 'Compare the quiet header, reading rhythm and spacing across three studies.'], navigation: [], missingAssets: [], confirmed: true };
await cli(['transaction', 'apply'], { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'brief.set', brief }] });
const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 1, name: '01 · Editorial studies', artboards: [] });
await cli(['artboard', 'create'], { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 2, variantId: variant.id, artboards: definitions.map((definition, index) => ({ ...definition, html: html(index) })) });
process.stdout.write(`${JSON.stringify({ synthetic: true, projectRoot, taskId: task.taskId, taskPath: join(projectRoot, '.designcanvas', 'tasks', task.taskId) })}\n`);
