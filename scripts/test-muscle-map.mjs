import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
const root=path.resolve(new URL('..',import.meta.url).pathname);
const source=fs.readFileSync(path.join(root,'script.js'),'utf8');
const start=source.indexOf('function exerciseProjectionSVG(');
const end=source.indexOf('\nfunction showMuscleHint',start);
assert(start>=0&&end>start,'Muscle Map renderer must exist');
const context={exerciseMuscleLabel:key=>({chest:'Грудные',triceps:'Трицепс',frontDelts:'Передняя дельта',lats:'Широчайшие'}[key]||key)};
vm.runInNewContext(source.slice(start,end)+';globalThis.render=exerciseProjectionSVG;',context);
for(const view of ['front','side','back']){
  const svg=context.render(view,['chest'],['triceps']);
  assert.match(svg,new RegExp(`anatomy-${view}`));
  assert.match(svg,new RegExp(`assets/anatomy/${view}\\.png`),`${view} anatomical reference image must be embedded`);
  assert.match(svg,/data-muscle="triceps" class="muscle-region secondary"/);
  assert.match(svg,/class="muscle-overlay">/,`${view} highlights must use native image coordinates`);
  assert.doesNotMatch(svg,/translate\(-45|translate\(-15|scale\(1\.15/,`${view} must not use legacy mannequin transforms`);
  assert.match(svg,/role="button"/);
  assert.match(svg,/onkeydown=/);
}
const front=context.render('front',['chest'],['triceps']);
assert.match(front,/data-muscle="chest" class="muscle-region primary"/);
const side=context.render('side',[],[]);
assert.match(side,/viewBox="0 0 280 1024"/,'Side projection must use the source image native dimensions');
assert.match(front,/viewBox="0 0 420 1024"/,'Front projection must use the source image native dimensions');
assert.match(context.render('back',[],[]),/viewBox="0 0 430 1024"/,'Back projection must use the source image native dimensions');
assert.doesNotMatch(source,/class="muscle-summary"/,'Duplicate muscle summary cards must not be rendered');
for(const view of ['front','side','back']){
  const asset=path.join(root,'assets','anatomy',`${view}.png`);
  assert.ok(fs.existsSync(asset),`${view} anatomy image exists`);
  assert.ok(fs.statSync(asset).size>10000,`${view} anatomy image is not empty`);
}
const css=fs.readFileSync(path.join(root,'style.css'),'utf8');
assert.match(css,/\.anatomy-photo/);
assert.match(css,/\.muscle-region\.primary/);
assert.match(css,/\.muscle-region\.secondary/);
assert.match(css,/muscle-overlay \.muscle-region\.primary\{fill:rgba\(255,116,23/,'primary overlay must be orange and translucent');
assert.match(css,/muscle-overlay \.muscle-region\.secondary\{fill:rgba\(244,195,35/,'secondary overlay must be yellow and translucent');
assert.match(css,/grid-template-columns:1fr 1fr 1fr/);
console.log('PASS: detailed front/side/back anatomy assets; interactive primary/secondary overlays; keyboard access; responsive 3-view layout; no duplicate muscle summary.');
