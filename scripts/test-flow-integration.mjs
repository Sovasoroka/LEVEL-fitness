import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=fs.readFileSync(path.join(root,'script.js'),'utf8');
const sourceData=JSON.parse(fs.readFileSync(path.join(root,'flow-dataset/data/exercises.json'),'utf8'));
const bundleContext={window:{}};
vm.runInNewContext(fs.readFileSync(path.join(root,'flow-exercises.js'),'utf8'),bundleContext,{timeout:10000});
const data=bundleContext.window.LEVEL_FLOW_EXERCISES;
if(JSON.stringify(data)!==JSON.stringify(sourceData))throw new Error('Browser bundle differs from the original dataset JSON');
const integrationStart=source.indexOf('// Flow Exercise Dataset: self-hosted static records + lazy-loaded SVG frames.');
const integrationEnd=source.indexOf("let libraryGroup='Все';",integrationStart)+"let libraryGroup='Все';".length;
const playerStart=source.indexOf('function renderFlowAnimation(ex){');
const playerEnd=source.indexOf('function openTechnique(name){',playerStart);
if(integrationStart<0||integrationEnd<0||playerStart<0||playerEnd<0)throw new Error('Flow integration/player block not found in script.js');
const elements={
  flowExerciseFrame:{src:'',onerror:null},
  motionPauseButton:{textContent:'',disabled:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;}},
  motionSlowButton:{textContent:'',disabled:false,attributes:{},setAttribute(k,v){this.attributes[k]=v;}},
  controls:{hidden:false}
};
let reducedMotion=false;
const listeners={};
const document={hidden:false,getElementById(id){return elements[id]||null;},querySelector(sel){if(sel==='.flow-animation-player')return {innerHTML:''};if(sel==='#techBody .motion-controls')return elements.controls;return null;},addEventListener(type,fn){listeners[type]=fn;}};
const context={
  window:{LEVEL_FLOW_EXERCISES:data,matchMedia:()=>({matches:reducedMotion})},document,listeners,EXERCISE_DB:{'barbell bench press':{custom:true},'Моё упражнение':{custom:true}},db:{programs:[{days:[{exercises:[{name:'Жим лёжа',sets:3,reps:10},{name:'Пуловер с гантелью',sets:3,reps:12},{name:'Моё упражнение',sets:2,reps:8}]}]}],exerciseFavorites:['Жим лёжа','Моё упражнение'],exerciseCollections:[{exercises:['Пуловер с гантелью']}]},saveDB:()=>{},
  makeExerciseMotion:()=>'<svg></svg>',escapeHTML:s=>String(s),Image:class{set src(v){this._src=v;}},
  setTimeout:(fn,delay)=>({fn,delay}),clearTimeout:()=>{}
};
const qaExpose=`\nglobalThis.__qa={EXERCISE_DB,FLOW_EXERCISE_COUNT,db,renderFlowAnimation,startFlowAnimation,toggleFlowExerciseMotion,toggleFlowExerciseSlow,replayFlowExerciseMotion,stopFlowAnimation,get state(){return flowAnimationState;},listeners};`;
vm.runInNewContext(source.slice(integrationStart,integrationEnd)+'\n'+source.slice(playerStart,playerEnd)+qaExpose,context,{timeout:20000});
const qa=context.__qa;
const migrated=qa.db.programs[0].days[0].exercises;
if(migrated.length!==3||!migrated.every(x=>qa.EXERCISE_DB[x.name]))throw new Error('Legacy program exercise migration failed');
if(!qa.EXERCISE_DB[migrated[0].name]?.flowDataset||!qa.EXERCISE_DB[migrated[1].name]?.flowDataset)throw new Error('Legacy exercise aliases did not resolve to Flow records');
if(!migrated.some(x=>x.name==='Моё упражнение'))throw new Error('Custom exercise reference was not preserved');
if(!qa.db.exerciseFavorites.includes('Моё упражнение')||!qa.db.exerciseFavorites.some(x=>qa.EXERCISE_DB[x]?.flowDataset))throw new Error('Favorites migration/preservation failed');
if(!qa.db.exerciseCollections[0].exercises.some(x=>qa.EXERCISE_DB[x]?.flowDataset))throw new Error('Collection migration failed');
const flow=Object.values(qa.EXERCISE_DB).filter(x=>x.flowDataset);
const animated=flow.filter(x=>x.flowAnimation);
const staticOnly=flow.filter(x=>!x.flowAnimation);
const duplicateKeys=Object.keys(qa.EXERCISE_DB).filter(name=>qa.EXERCISE_DB[name].flowDataset);
const framePaths=animated.flatMap(x=>x.flowAnimation.frames);
const missing=framePaths.filter(src=>!fs.existsSync(path.join(root,src.replace(/^\.\//,''))));
if(flow.length!==300)throw new Error(`Expected 300 curated records, got ${flow.length}`);
if(animated.length!==300||staticOnly.length!==0)throw new Error(`Unexpected media counts: ${animated.length}/${staticOnly.length}`);
if(duplicateKeys.length!==300)throw new Error('Duplicate Flow records were overwritten');
if(missing.length)throw new Error(`Missing frame files: ${missing.slice(0,3).join(', ')}`);
if(!animated.every(x=>x.flowAnimation.sequence.join(',')==='0,1,2,1'))throw new Error('Unexpected animation playback sequence');
if(!animated.every(x=>x.flowAnimation.frames.every(src=>src.startsWith('./flow-dataset/assets/'))))throw new Error('Incorrect asset URL prefix');
if(!sourceData.every(x=>x.nameRu&&!/[A-Za-z]/.test(x.nameRu)&&x.instructionsRu?.length===4&&!/[A-Za-z]/.test(x.descriptionRu)&&x.instructionsRu.every(s=>!/[A-Za-z]/.test(s))))throw new Error('Russian localization is incomplete');
if(new Set(sourceData.map(x=>x.nameRu.toLocaleLowerCase('ru'))).size!==sourceData.length)throw new Error('Duplicate Russian exercise names');

const exerciseKey=Object.keys(qa.EXERCISE_DB).find(k=>qa.EXERCISE_DB[k].flowOriginalName==='barbell bench press');
if(!exerciseKey)throw new Error('Smoke-test exercise not found');
const playerMarkup=qa.renderFlowAnimation(qa.EXERCISE_DB[exerciseKey]);
elements.flowExerciseFrame.src=playerMarkup.match(/src="([^"]+)/)?.[1]||'';
qa.startFlowAnimation(exerciseKey);
if(!elements.flowExerciseFrame.src.endsWith('/frame-00.svg')||!qa.state?.timer)throw new Error('Animation did not start on first frame');
qa.toggleFlowExerciseMotion();if(!qa.state.paused||qa.state.timer!==null)throw new Error('Pause control failed');
qa.toggleFlowExerciseMotion();if(qa.state.paused||!qa.state.timer)throw new Error('Resume control failed');
qa.toggleFlowExerciseSlow();if(!qa.state.slow)throw new Error('Slow control failed');
qa.replayFlowExerciseMotion();if(qa.state.index!==0||!elements.flowExerciseFrame.src.endsWith('/frame-00.svg'))throw new Error('Replay control failed');
context.document.hidden=true;qa.listeners.visibilitychange();if(qa.state.timer!==null)throw new Error('Animation did not pause when page became hidden');
context.document.hidden=false;qa.listeners.visibilitychange();if(!qa.state.timer)throw new Error('Animation did not resume when page became visible');
qa.stopFlowAnimation();if(qa.state!==null)throw new Error('Animation did not stop');
if(staticOnly.length!==0)throw new Error('Instruction-only exercises must be excluded');
reducedMotion=true;qa.startFlowAnimation(exerciseKey);if(!qa.state.paused||!qa.state.reducedMotion||qa.state.timer!==null||!elements.controls.hidden)throw new Error('Reduced-motion preference was not respected');
qa.stopFlowAnimation();
console.log(`PASS: ${flow.length} records imported; ${animated.length} animated; ${staticOnly.length} instruction-only; ${framePaths.length} frame paths exist.`);
console.log('PASS: player start/pause/resume/slow/replay/visibility/close and reduced-motion behavior.');
