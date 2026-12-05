import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root = new URL('..', import.meta.url).pathname;
const source = fs.readFileSync(`${root}/script.js`, 'utf8');
const marker = 'const EXERCISE_DB = {};';
assert(source.includes(marker), 'Native schematic exercise catalogue must be removed');
const flow = JSON.parse(fs.readFileSync(`${root}/flow-dataset/data/exercises.json`, 'utf8'));
assert.equal(flow.length, 300, 'Expected exactly 300 curated Flow exercises');
assert(flow.every(x => x.animation && x.animation.frames.length === 3), 'Every base exercise must have a real three-frame Flow animation');
assert.equal(new Set(flow.map(x => x.id)).size, 300, 'Flow IDs must be unique');
assert.equal(new Set(flow.map(x => x.nameRu.toLocaleLowerCase('ru'))).size, 300, 'Russian display names must be unique');
const start=source.indexOf('const FLOW_LEGACY_EXERCISE_MAP = ')+ 'const FLOW_LEGACY_EXERCISE_MAP = '.length;
let depth=0, quote=null, escaped=false, end=-1;
for(let i=start;i<source.length;i++){
  const c=source[i];
  if(quote){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote=null;continue;}
  if(c==='"'||c==="'"){quote=c;continue;}
  if(c==='{')depth++;else if(c==='}'&&--depth===0){end=i+1;break;}
}
assert(end>start,'Legacy exercise migration map not found');
const aliases=vm.runInNewContext(`(${source.slice(start,end)})`);
assert.equal(Object.keys(aliases).length,75,'All 75 former native exercises must have migration aliases');
const flowNames=new Set(flow.map(x=>x.name));
const missing=Object.entries(aliases).filter(([,target])=>!flowNames.has(target));
assert.equal(missing.length,0,`Unresolved legacy exercise aliases: ${missing.map(x=>x.join(' -> ')).join(', ')}`);

const standardStart=source.indexOf('const standardProgram = [');
const standardEnd=source.indexOf('function restoreUserNotes()',standardStart);
assert(standardStart>=0&&standardEnd>standardStart,'Standard workout program not found');
const standardContext={SVG_ICON_WEIGHT:'weight',SVG_ICON_PULL:'pull'};
vm.runInNewContext(source.slice(standardStart,standardEnd)+'\nglobalThis.__standard=standardProgram;',standardContext);
const standardNames=standardContext.__standard.flatMap(day=>day.exercises.map(x=>x.name));
assert(standardNames.every(name=>flowNames.has(name)),`Standard workout references missing exercises: ${standardNames.filter(name=>!flowNames.has(name)).join(', ')}`);
const notesStart=source.indexOf('function restoreUserNotes()');
const notesEnd=source.indexOf('function renderWorkouts()',notesStart);
const notesNames=[...source.slice(notesStart,notesEnd).matchAll(/name:\"([^\"]+)\"/g)].map(x=>x[1]);
assert(notesNames.every(name=>flowNames.has(name)),`Restore-from-notes program references missing exercises: ${notesNames.filter(name=>!flowNames.has(name)).join(', ')}`);
console.log('PASS: 300 Flow-only animated exercises; no native schematic base entries.');
console.log('PASS: 75 legacy exercise names map to valid animated Flow replacements.');
console.log('PASS: standard and restored workout programs reference valid Flow records.');
