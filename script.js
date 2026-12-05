"use strict";

// ==========================================
// === КОНФИГ (заполнится после деплоя) ====
// ==========================================
const CONFIG = {
  appVersion: "6.10.2",
  // Пока null — работает локально, в Acode.
  // После деплоя сюда вписать URL сервера, например:
  // serverUrl: "https://level-api.vercel.app/api"
  serverUrl: null,
  // Не является секретом, если встроен в клиент. Используй только как дополнительный барьер.
  serverToken: null,
  
  // Для push-уведомлений (получишь в Firebase Console)
  vapidKey: null,
  
  // Автоматически включается если serverUrl задан
  get cloudMode() { return !!this.serverUrl; },
  get pushReady() { return !!(this.serverUrl && this.vapidKey); }
};

// Единая точка AI-интеграции. В облачном режиме ключ никогда не отправляется из браузера напрямую.
function aiIsConfigured(){ return !!(CONFIG.serverUrl || (db && db.apiKey)); }
async function callAI(messages, options = {}) {
  let response;
  if(CONFIG.serverUrl) {
    // Не делаем небезопасный fallback на прямой OpenAI-запрос при ошибке сервера.
    response = await fetch(`${CONFIG.serverUrl.replace(/\/$/, "")}/ai`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(CONFIG.serverToken ? { "X-Level-Token": CONFIG.serverToken } : {})
      },
      body: JSON.stringify({ messages, options })
    });
  } else {
    if(!db.apiKey) throw new Error("AI не настроен: подключи сервер или добавь локальный API-ключ в настройках.");
    response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${db.apiKey}` },
      body: JSON.stringify({
        ...options,
        model: options.model || "gpt-4o-mini",
        messages,
        max_tokens: options.max_tokens || 600
      })
    });
  }
  let data;
  try { data = await response.json(); } catch(e) { throw new Error("Сервер вернул некорректный ответ."); }
  if(!response.ok || data.error) throw new Error(data.error?.message || `Ошибка AI-сервиса: HTTP ${response.status}`);
  return data;
}

// ==========================================
// === ЗАПУСК SERVICE WORKER ================
// ==========================================
function registerServiceWorker(){
  if(!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').then(reg=>{
    console.log('LEVEL: Service Worker готов', reg.scope);
    if(reg.waiting) reg.waiting.postMessage({type:'SKIP_WAITING'});
  }).catch(error=>console.warn('LEVEL: Service Worker недоступен', error));
}
window.addEventListener('load', registerServiceWorker, { once:true });

const DB_KEY="LEVEL_DB";
let db;
try { db = JSON.parse(localStorage.getItem(DB_KEY) || '{}'); }
catch(error) { console.error('LEVEL: повреждённые данные в localStorage', error); db = {}; }

let currentSession=null; 
let currentExercise=null;
let currentDayIndex=0;
let currentProgramId=null;
let pedometer={running:false, steps:0, smoothed:0, lastStep:0};
let timerInterval=null;

const $=id=>document.getElementById(id);
const num=id=>Number($(id).value)||0;
const today=()=>{ const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const escapeHTML=value=>String(value ?? '').replace(/[&<>"']/g, ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

function toast(msg){
  const t=document.createElement("div"); t.className="toast"; t.textContent=msg;
  document.body.appendChild(t);
  requestAnimationFrame(()=>t.classList.add("show"));
  setTimeout(()=>{t.classList.remove("show"); setTimeout(()=>t.remove(),300)}, 2500);
}

let modalCallback = null;
function showCustomModal(title, defaultValue, isInput, callback) {
  $('modalTitle').textContent = title;
  const input = $('modalInput');
  if (isInput) {
    input.style.display = 'block';
    input.value = defaultValue || '';
    input.focus();
  } else {
    input.style.display = 'none';
  }
  $('customModal').classList.add('open');
  modalCallback = callback;
}
function closeModal() {
  $('customModal').classList.remove('open');
  modalCallback = null;
}
$('modalConfirmBtn').onclick = () => {
  if(modalCallback) {
    const val = $('modalInput').style.display === 'block' ? $('modalInput').value : true;
    modalCallback(val);
  }
  closeModal();
};

if(!db.profile) db.profile = {name:"Атлет", smoke:{}, daily:{}};
db.profile.smoke = db.profile.smoke || {};
db.profile.daily = db.profile.daily || {};
for(const key of ['logs','measures','foods','cardio','programs','workoutSessions']) if(!Array.isArray(db[key])) db[key] = [];
if(typeof db.apiKey !== 'string') db.apiKey = '';
if(!db.aiSettings) db.aiSettings = { digest:true, notifications:true, postWorkout:true, nutrition:true };
if(typeof db.aiSettings.voiceReplies !== 'boolean') db.aiSettings.voiceReplies = false;
if(!Array.isArray(db.chatHistory)) db.chatHistory = [];
if(!db.dailyDigest) db.dailyDigest = null;
if(!Array.isArray(db.goals)) db.goals = [];
if(!db.nutritionTargets || typeof db.nutritionTargets !== 'object') db.nutritionTargets = { calories:0, protein:0, fat:0, carbs:0 };
if(!db.recovery || typeof db.recovery !== 'object') db.recovery = {};

const navMap = {
  home:'home', assistant:'assistant', workouts:'workouts', day:'workouts', exercise:'workouts', 
  cardio:'workouts', library:'workouts', progress:'progress', history:'home', 
  nutrition:'home', health:'health', profile:'profile'
};

function showPage(id){
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  const pageEl = $(id);
  if(pageEl) pageEl.classList.add('active');
  
  const activeNav = navMap[id] || 'home';
  // Единое состояние нижней навигации: активная вкладка, включая LEVEL AI,
  // получает класс active и aria-current для одинаковой подсветки и доступности.
  document.querySelectorAll('.nav button[data-page]').forEach(button => {
    const isActive = button.dataset.page === activeNav;
    button.classList.toggle('active', isActive);
    if(isActive) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });

  window.scrollTo(0,0);
  if(id==='home') renderHome();
  if(id==='assistant') {
    if($('voiceRepliesToggle')) $('voiceRepliesToggle').checked = !!db.aiSettings.voiceReplies;
    if(window.LevelCore) LevelCore.analyze(false);
    const chat=$('aiMessages');
    if(chat && chat.childElementCount===0) renderChatHistory();
    setTimeout(() => generateAIDigest(), 150);
  }
if(id==='profile') { 
  $('profileName').value=db.profile.name; 
  $('openaiKey').value=db.apiKey||''; 
  loadAISettings();
}
  if(id==='workouts') renderWorkouts();
  if(id==='nutrition') { loadNutritionTargets(); renderFoods(); }
  if(id==='progress') { drawWeightGraph(); renderPRs(); renderTrainingSummary(); renderGoals(); }
  if(id==='history') renderHistory();
  if(id==='health') { renderHealth(); renderRecovery(); }
  if(id==='library') renderLibrary();
}

function renderHome(){
  const now = new Date();
  const hour = now.getHours();
  let greet = hour < 12 ? "Доброе утро" : hour < 18 ? "Добрый день" : "Добрый вечер";
  $('aiGreeting').textContent = greet + ", " + db.profile.name + "!";
  let suggestion = "Пора потренироваться!";
  if(db.logs.length > 0) {
    const lastLog = db.logs[db.logs.length-1];
    if(lastLog.date === today()) suggestion = "Тренировка уже выполнена. Отдыхай!";
    else suggestion = "Давно не тренировался. Вперед!";
  }
  $('aiSuggestion').textContent = suggestion;

  const daily = db.profile.daily || {};
  const todayData = daily[today()] || {};
  $('todaySteps').textContent = todayData.steps || 0;
  $('stepsBar').style.width = Math.min(100, ((todayData.steps||0)/8000)*100) + "%";
  $('todaySleep').textContent = (todayData.sleep || 0) + " ч";
  if($('sleepHours')) $('sleepHours').value = todayData.sleep || ''; 
  $('sleepBar').style.width = Math.min(100, ((todayData.sleep||0)/8)*100) + "%";
  $('homeSteps').textContent = pedometer.running ? pedometer.steps : (todayData.steps || 0);
  const cardioMins = db.cardio.reduce((s,x)=>s+(Number(x.minutes)||0),0);
  $('homeCardio').textContent = cardioMins + " мин";
  if(window.LevelCore) window.LevelCore.renderPanel();
}

function smartStartWorkout(){
  if(!db.logs.length) { openStandardDay(0); return; }
  const lastLog = db.logs[db.logs.length-1];
  const lastIdx = standardProgram.findIndex(d => d.title === lastLog.program);
  const nextIdx = lastIdx < 0 ? 0 : (lastIdx + 1) % standardProgram.length;
  openStandardDay(nextIdx);
}

async function togglePedometer(){
  if(pedometer.running){
    pedometer.running = false;
    window.removeEventListener('devicemotion', onMotion);
    if(pedometer.steps > 0){
      const d = today();
      if(!db.profile.daily[d]) db.profile.daily[d] = {};
      db.profile.daily[d].steps = (db.profile.daily[d].steps||0) + pedometer.steps;
      saveDB();
      toast(`Сохранено ${pedometer.steps} шагов`);
    }
    pedometer.steps = 0;
    $('stepsTile').style.borderColor = 'var(--line)';
  } else {
    if(!window.DeviceMotionEvent) return toast("Датчик недоступен");
    if(typeof DeviceMotionEvent.requestPermission === 'function'){
      try { if(await DeviceMotionEvent.requestPermission() !== 'granted') return toast("Нет доступа"); } catch(e) { return }
    }
    pedometer.running = true; pedometer.steps = 0;
    window.addEventListener('devicemotion', onMotion);
    $('stepsTile').style.borderColor = 'var(--orange)';
    toast("Шагомер запущен");
  }
  renderHome();
}
function onMotion(e){
  if(!pedometer.running) return;
  const a = e.accelerationIncludingGravity || e.acceleration;
  if(!a) return;
  const mag = Math.sqrt(a.x*a.x + a.y*a.y + a.z*a.z);
  pedometer.smoothed = pedometer.smoothed*0.85 + mag*0.15;
  const delta = mag - pedometer.smoothed;
  const now = Date.now();
  if(delta > 2.5 && now - pedometer.lastStep > 300){
    pedometer.steps++; pedometer.lastStep = now;
    $('homeSteps').textContent = pedometer.steps;
  }
}

const SVG_ICON_WEIGHT = `<svg viewBox="0 0 24 24"><path d="M20.57 14.86L22 13.43 20.57 12 17 15.57 8.43 7 12 3.43 10.57 2 9.14 3.43 7.71 2 5.57 4.14 4.14 2.71 2.71 4.14l1.43 1.43L2 7.71l1.43 1.43L2 10.57 3.43 12 7 8.43 15.57 17 12 20.57 13.43 22l1.43-1.43L16.29 22l2.14-2.14 1.43 1.43 1.43-1.43-1.43-1.43L22 16.29l-1.43-1.43z"/></svg>`;
const SVG_ICON_PULL = `<svg viewBox="0 0 24 24"><path d="M4 4h16v2H4V4zm2 4h12v2H6V8zm2 4h8v2H8v-2zm2 4h4v2h-4v-2z"/></svg>`;
const SVG_ICON_BOOK = `<svg viewBox="0 0 24 24"><path d="M12 3L1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9zM17 15.99l-5 2.73-5-2.73v-3.72L12 15l5-2.73v3.72z"/></svg>`;
const SVG_ICON_ARROW = `<svg viewBox="0 0 24 24"><path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z"/></svg>`;

// Базовая библиотека состоит только из выбранных Flow-упражнений с исходной SVG-анимацией.
const EXERCISE_DB = {};

const EXERCISE_MOTION_PRESETS = {
  'Жим лёжа':'benchPress','Жим 45°':'inclinePress','Жим горизонт':'machinePress','Жим гантелей лёжа':'benchPress',
  'Жим гантелей на наклонной скамье':'inclinePress','Жим гантелей на наклонной':'inclinePress','Жим штанги стоя':'overheadPress','Жим гантелей сидя':'overheadPress',
  'Отжимания':'pushUp','Отжимания на брусьях':'dip','Кроссовер':'cableFly','Сведение (бабочка)':'chestFly','Пуловер с гантелью':'pullover',
  'Средняя дельта':'lateralRaise','Махи гантелями в стороны':'lateralRaise','Передняя дельта':'frontRaise','Задняя дельта (бабочка)':'rearFly','Разведения гантелей в наклоне':'rearFly',
  'Трицепс':'tricepsPushdown','Разгибание рук на блоке':'tricepsPushdown','Французский жим':'skullCrusher','Разгибание гантели над головой':'overheadTriceps',
  'Подтягивания':'pullUp','Тяга верхнего блока':'latPulldown','Крабик широкий':'latPulldown','Крабик узкий':'latPulldown','Т-гриф широким':'chestSupportedRow','Т-гриф узким':'chestSupportedRow',
  'Гребная тяга':'seatedRow','Тяга горизонтального блока':'seatedRow','Тяга штанги в наклоне':'bentOverRow','Тяга гантели одной рукой':'singleArmRow','Тяга прямыми руками':'straightArmPulldown','Face pull':'facePull','Шраги с гантелями':'shrug',
  'Бицепс':'bicepsCurl','Подъем штанги на бицепс':'barbellCurl','Молотки':'hammerCurl','Сгибания на скамье Скотта':'preacherCurl','Сгибание рук на наклонной скамье':'inclineCurl','Обратные сгибания со штангой':'reverseCurl','Сгибание кистей':'wristCurl',
  'Приседания':'squat','Присед в гаке':'hackSquat','Жим ногами':'legPress','Гоблет-присед':'gobletSquat','Фронтальный присед':'frontSquat','Болгарские выпады':'bulgarianSplitSquat','Выпады назад':'reverseLunge',
  'Разгибания':'legExtension','Сгибания':'legCurl','Сгибание ног сидя':'seatedLegCurl','Становая тяга':'deadlift','Румынская тяга':'romanianDeadlift','Гиперэкстензия':'hyperextension',
  'Ягодичный мост':'gluteBridge','Ягодичный мост со штангой':'hipThrust','Отведение ноги в кроссовере':'cableKickback','Разведение ног в тренажёре':'hipAbduction','Икры в гаке':'calfRaise','Подъём на носки стоя':'calfRaise',
  'Пресс':'crunch','Скручивания':'crunch','Обратные скручивания':'reverseCrunch','Русские скручивания':'russianTwist','Планка':'plank','Боковая планка':'sidePlank','Dead bug':'deadBug','Альпинист':'mountainClimber',
  'Ступеньки':'stepper','Велосипед':'stationaryBike','Гребной тренажёр':'rowingMachine','Эллиптический тренажёр':'elliptical','Ходьба на дорожке':'walking','Скакалка':'jumpRope'
};
const MOTION_PRESET_LABELS = {
  benchPress:'Жим лёжа',inclinePress:'Жим на наклонной скамье',machinePress:'Жим в тренажёре',overheadPress:'Жим над головой',pushUp:'Отжимание',dip:'Отжимание на брусьях',
  cableFly:'Сведение рук в блоках',chestFly:'Сведение рук',pullover:'Пуловер',lateralRaise:'Мах в сторону',frontRaise:'Подъём рук перед собой',rearFly:'Разведение рук назад',
  tricepsPushdown:'Разгибание рук',skullCrusher:'Французский жим',overheadTriceps:'Разгибание над головой',pullUp:'Подтягивание',latPulldown:'Тяга верхнего блока',
  chestSupportedRow:'Тяга с опорой грудью',seatedRow:'Горизонтальная тяга',bentOverRow:'Тяга в наклоне',singleArmRow:'Тяга одной рукой',straightArmPulldown:'Тяга прямыми руками',facePull:'Тяга к лицу',shrug:'Шраг',
  bicepsCurl:'Сгибание рук',barbellCurl:'Сгибание со штангой',hammerCurl:'Молоток',preacherCurl:'Сгибание на скамье Скотта',inclineCurl:'Сгибание на наклонной скамье',reverseCurl:'Обратное сгибание',wristCurl:'Сгибание кистей',
  squat:'Приседание',hackSquat:'Присед в гаке',legPress:'Жим ногами',gobletSquat:'Гоблет-присед',frontSquat:'Фронтальный присед',bulgarianSplitSquat:'Болгарский выпад',reverseLunge:'Выпад назад',
  legExtension:'Разгибание ног',legCurl:'Сгибание ног',seatedLegCurl:'Сгибание ног сидя',deadlift:'Становая тяга',romanianDeadlift:'Румынская тяга',hyperextension:'Гиперэкстензия',
  gluteBridge:'Ягодичный мост',hipThrust:'Ягодичный мост со штангой',cableKickback:'Отведение ноги назад',hipAbduction:'Отведение бёдер',calfRaise:'Подъём на носки',
  crunch:'Скручивание',reverseCrunch:'Обратное скручивание',russianTwist:'Повороты корпуса',plank:'Планка',sidePlank:'Боковая планка',deadBug:'Dead bug',mountainClimber:'Альпинист',
  stepper:'Степпер',stationaryBike:'Велотренажёр',rowingMachine:'Гребной тренажёр',elliptical:'Эллиптический тренажёр',walking:'Ходьба',jumpRope:'Прыжки со скакалкой'
};
function getExerciseMotionPreset(exerciseName, group='') {
  if(EXERCISE_MOTION_PRESETS[exerciseName]) return EXERCISE_MOTION_PRESETS[exerciseName];
  const n=String(exerciseName||'').toLowerCase();
  if(/присед|выпад/.test(n)) return 'squat';
  if(/станов|румын|наклон|гиперэкст/.test(n)) return 'deadlift';
  if(/сгибан.*ног|сгибания/.test(n)) return 'legCurl';
  if(/жим|отжиман/.test(n)) return 'benchPress';
  if(/тяга|подтяг/.test(n)) return 'seatedRow';
  if(/бицепс|молот/.test(n)) return 'bicepsCurl';
  if(/дельт|мах|разведен/.test(n)) return 'lateralRaise';
  if(/пресс|скручив|планка/.test(n)) return 'crunch';
  if(group==='Кардио') return 'walking';
  return 'plank';
}
function exerciseTrajectoryPath(family,preset){
  const paths={
    bench:'M130 112 C130 96 130 78 130 57', overhead:'M130 91 C130 70 130 48 130 24', pushup:'M78 112 Q112 100 146 112', dip:'M130 72 C130 88 130 108 130 124', triceps:'M168 104 Q184 84 176 60',
    fly:'M130 72 C105 58 83 69 72 91 M130 72 C155 58 177 69 188 91', pull:'M130 28 C130 48 130 68 130 88', row:'M82 104 C102 104 145 104 176 104',
    curl:'M84 111 Q62 76 92 60 M168 111 Q190 76 160 60', raise:'M130 105 Q108 69 78 55 M130 105 Q152 69 182 55',
    squat:'M130 34 C130 62 130 96 130 120', lunge:'M130 44 Q120 78 106 110', legpress:'M148 112 L194 72', hinge:'M126 68 Q154 80 178 112',
    legextension:'M142 118 Q170 120 190 143', legcurl:'M180 130 Q207 112 202 91', bridge:'M116 142 Q116 120 116 105',
    core:'M78 112 Q66 90 84 76', twist:'M126 88 Q104 78 88 91 M126 88 Q148 78 164 91', deadbug:'M126 118 Q152 98 174 116',
    climber:'M126 118 Q150 130 174 145', calf:'M126 151 Q126 138 126 126', cardio:'M126 116 Q148 91 126 67', bike:'M95 143 A30 30 0 1 1 155 143 A30 30 0 1 1 95 143',
    rower:'M78 112 Q126 84 178 112', shrug:'M126 58 L126 42', abduction:'M126 132 Q102 118 82 112', kickback:'M140 126 Q166 112 188 94',
    pullover:'M126 102 Q100 70 86 42', plank:'M70 110 L190 110', walk:'M126 120 Q142 100 156 120', jump:'M126 136 Q126 104 126 76'
  };
  return paths[family]||paths.plank;
}
function getTechniquePhases(ex){
  const preset=ex.motionPreset||getExerciseMotionPreset(ex.name||'',ex.group||'');
  const map={
    benchPress:[['Опускание','Опускай снаряд подконтрольно к нижней точке выбранной амплитуды.'],['Жим','Выжми снаряд без рывка, сохраняя устойчивое положение лопаток.'],['Фиксация','Заверши повторение без резкого блокирования суставов.']],
    inclinePress:[['Опускание','Опускай снаряд к верхней части груди, сохраняя опору спины.'],['Жим','Выжимай вверх и немного по естественной дуге.'],['Возврат','Плавно вернись в исходное положение.']],
    overheadPress:[['Старт','Напряги корпус и удерживай рёбра над тазом.'],['Жим вверх','Веди снаряд вверх близко к линии тела, не переразгибая поясницу.'],['Опускание','Подконтрольно верни снаряд к плечам.']],
    squat:[['Опускание','Отводи таз и сгибай колени, сохраняя опору всей стопой.'],['Нижняя точка','Остановись на глубине, где сохраняется устойчивое положение корпуса.'],['Подъём','Встань, сохраняя колени направленными по линии носков.']],
    deadlift:[['Наклон','Отводи таз назад, сохраняя снаряд близко к ногам.'],['Подъём','Разгибай таз и колени согласованно, не дёргай спиной.'],['Возврат','Отведи таз назад и опусти снаряд подконтрольно.']],
    romanianDeadlift:[['Опускание','Отводи таз назад с небольшим сгибанием коленей.'],['Растяжение','Остановись, когда чувствуешь натяжение задней поверхности бедра без потери нейтральной спины.'],['Подъём','Верни таз вперёд, не переразгибая поясницу.']],
    pullUp:[['Старт','Начни из устойчивого виса, не раскачиваясь.'],['Подтягивание','Веди локти вниз и поднимай корпус без рывка.'],['Опускание','Плавно вернись в исходное положение.']],
    latPulldown:[['Тяга','Веди локти вниз, направляя рукоять к верхней части груди.'],['Сокращение','На мгновение сохрани контроль в нижней точке.'],['Возврат','Плавно выпрями руки, не позволяя весу тянуть корпус.']],
    bicepsCurl:[['Сгибание','Согни локти, удерживая плечи и корпус стабильными.'],['Верхняя точка','Не выводи локти далеко вперёд и не раскачивайся.'],['Опускание','Медленно разогни руки под контролем.']],
    lateralRaise:[['Подъём','Поднимай руки в стороны в комфортной плоскости, без рывка.'],['Верхняя точка','Остановись примерно на уровне плеч или раньше, если так комфортнее.'],['Опускание','Плавно опусти руки, сохраняя контроль.']],
    legPress:[['Опускание','Сгибай колени в комфортной глубине, не отрывая таз от спинки.'],['Жим','Вытолкни платформу через устойчивую опору стоп.'],['Возврат','Не бросай платформу и не блокируй колени резко.']],
    gluteBridge:[['Опускание','Начни с таза внизу, сохраняя рёбра опущенными.'],['Подъём таза','Подними таз за счёт ягодиц до нейтрального положения корпуса.'],['Пауза и возврат','Коротко удержи верхнюю точку и плавно опустись.']],
    plank:[['Установка','Выстрой голову, корпус и таз в одну линию.'],['Удержание','Напряги живот и ягодицы, продолжай спокойно дышать.'],['Завершение','Закончи подход до потери положения корпуса.']],
    stationaryBike:[['Настройка','Отрегулируй сиденье так, чтобы в нижней точке педали колено оставалось слегка согнутым.'],['Работа','Крути педали плавно в выбранном темпе.'],['Завершение','Постепенно снизь темп перед остановкой.']],
    rowingMachine:[['Подготовка','Сохраняй длинную спину и начинай движение с ног.'],['Тяга','Сначала оттолкнись ногами, затем подключи корпус и руки.'],['Возврат','Верни руки, наклони корпус и согни ноги в обратной последовательности.']]
  };
  if(map[preset]) return map[preset];
  const family=( {pushUp:'push',dip:'push',chestFly:'fly',cableFly:'fly',rearFly:'fly',chestSupportedRow:'row',seatedRow:'row',bentOverRow:'row',singleArmRow:'row',facePull:'row',straightArmPulldown:'row',shrug:'shrug',hammerCurl:'curl',barbellCurl:'curl',preacherCurl:'curl',inclineCurl:'curl',reverseCurl:'curl',wristCurl:'curl',hackSquat:'squat',gobletSquat:'squat',frontSquat:'squat',bulgarianSplitSquat:'squat',reverseLunge:'squat',romanianDeadlift:'hinge',hyperextension:'hinge',legExtension:'leg',legCurl:'leg',seatedLegCurl:'leg',hipThrust:'bridge',cableKickback:'leg',hipAbduction:'leg',calfRaise:'leg',crunch:'core',reverseCrunch:'core',russianTwist:'core',deadBug:'core',mountainClimber:'core',stepper:'cardio',elliptical:'cardio',walking:'cardio',jumpRope:'cardio'} )[preset]||'general';
  const fallback={
    push:[['Подготовка','Займи устойчивое положение и зафиксируй корпус.'],['Рабочая фаза','Выполни движение плавно, не используя инерцию.'],['Возврат','Подконтрольно вернись в исходное положение.']],
    fly:[['Разведение','Раскрой руки в комфортной амплитуде, сохраняя мягкое положение локтей.'],['Сведение','Сведи руки за счёт целевой группы мышц без рывка.'],['Возврат','Медленно вернись, не теряя контроля над плечами.']],
    row:[['Старт','Сохрани устойчивый корпус и нейтральное положение спины.'],['Тяга','Веди локти по выбранной траектории, не дёргай корпусом.'],['Возврат','Плавно выпрями руки, контролируя вес.']],
    curl:[['Сгибание','Согни суставы в рабочей амплитуде без раскачки.'],['Пиковое сокращение','Коротко удержи положение, не теряя контроля.'],['Опускание','Медленно вернись в исходное положение.']],
    squat:[['Опускание','Сгибай колени и таз, сохраняя устойчивую опору.'],['Нижняя точка','Не теряй контроль корпуса и положения стоп.'],['Подъём','Вернись вверх плавно, без рывка.']],
    hinge:[['Наклон','Отведи таз назад, сохраняя спину в устойчивом положении.'],['Подъём','Вернись за счёт разгибания таза.'],['Возврат','Опускайся подконтрольно.']],
    bridge:[['Подготовка','Зафиксируй стопы и положение корпуса.'],['Подъём','Подними таз за счёт ягодиц, не переразгибая поясницу.'],['Опускание','Плавно опусти таз.']],
    core:[['Подготовка','Зафиксируй корпус и спокойно выдохни.'],['Рабочая фаза','Выполни движение без рывка и натяжения шеи.'],['Возврат','Вернись под контролем, сохраняя дыхание.']],
    cardio:[['Начало','Выбери умеренный темп и устойчивое положение.'],['Работа','Сохраняй ровный ритм и естественное дыхание.'],['Завершение','Постепенно снизь интенсивность.']],
    leg:[['Подготовка','Займи устойчивое положение в тренажёре или у опоры.'],['Рабочая фаза','Двигайся плавно в комфортной амплитуде.'],['Возврат','Контролируй обратную фазу, не бросай вес.']],
    shrug:[['Подъём','Подними плечи вертикально, не вращая ими.'],['Пауза','Коротко удержи сокращение.'],['Опускание','Плавно опусти плечи.']],
    general:[['Подготовка','Займи устойчивое исходное положение.'],['Рабочая фаза','Выполни движение плавно и подконтрольно.'],['Возврат','Вернись в исходное положение без рывка.']]
  };
  return fallback[family];
}

function makeExerciseMotion(group, exerciseName='') {
  const preset=getExerciseMotionPreset(exerciseName,group);
  const family = ({benchPress:'bench',inclinePress:'bench',machinePress:'bench',overheadPress:'overhead',pushUp:'pushup',dip:'dip',cableFly:'fly',chestFly:'fly',pullover:'pullover',lateralRaise:'raise',frontRaise:'raise',rearFly:'fly',tricepsPushdown:'triceps',skullCrusher:'triceps',overheadTriceps:'triceps',pullUp:'pull',latPulldown:'pull',chestSupportedRow:'row',seatedRow:'row',bentOverRow:'row',singleArmRow:'row',straightArmPulldown:'row',facePull:'row',shrug:'shrug',bicepsCurl:'curl',barbellCurl:'curl',hammerCurl:'curl',preacherCurl:'curl',inclineCurl:'curl',reverseCurl:'curl',wristCurl:'curl',squat:'squat',hackSquat:'squat',legPress:'legpress',gobletSquat:'squat',frontSquat:'squat',bulgarianSplitSquat:'lunge',reverseLunge:'lunge',legExtension:'legextension',legCurl:'legcurl',seatedLegCurl:'legcurl',deadlift:'hinge',romanianDeadlift:'hinge',hyperextension:'hinge',gluteBridge:'bridge',hipThrust:'bridge',cableKickback:'kickback',hipAbduction:'abduction',calfRaise:'calf',crunch:'core',reverseCrunch:'core',russianTwist:'twist',plank:'plank',sidePlank:'plank',deadBug:'deadbug',mountainClimber:'climber',stepper:'cardio',stationaryBike:'bike',rowingMachine:'rower',elliptical:'cardio',walking:'walk',jumpRope:'jump'})[preset] || 'plank';
  const isLying=['bench','pushup','bridge','core','deadbug'].includes(family);
  const isSeated=['legextension','legcurl','bike','rower'].includes(family);
  const label=MOTION_PRESET_LABELS[preset]||'Движение упражнения';
  const base=`<g class="motion-floor"><path d="M18 166H242"/></g>`;
  const standing=`
    <g class="motion-body motion-torso"><circle cx="126" cy="24" r="11" class="motion-skin"/><path d="M115 39 Q126 35 137 40 L143 88 Q127 98 109 89Z" class="motion-body-fill"/><path d="M116 47Q126 53 137 47" class="motion-detail"/></g>
    <g class="motion-arm-left"><path d="M114 48L94 75" class="motion-limb-line"/><g class="motion-forearm-left"><path d="M94 75L84 105" class="motion-limb-line"/><circle cx="84" cy="105" r="4" class="motion-joint"/></g></g>
    <g class="motion-arm-right"><path d="M138 48L158 75" class="motion-limb-line"/><g class="motion-forearm-right"><path d="M158 75L168 105" class="motion-limb-line"/><circle cx="168" cy="105" r="4" class="motion-joint"/></g></g>
    <g class="motion-leg-left"><path d="M116 91L111 128L103 163" class="motion-limb-line"/><circle cx="111" cy="128" r="4" class="motion-joint"/></g>
    <g class="motion-leg-right"><path d="M136 91L142 128L151 163" class="motion-limb-line"/><circle cx="142" cy="128" r="4" class="motion-joint"/></g>`;
  const bar=`<g class="motion-bar"><path d="M72 58H184"/><path d="M82 48V68M94 48V68M162 48V68M174 48V68"/></g>`;
  let figure=standing, equipment='';
  if(family==='bench') {
    figure=`<path d="M40 139H222M56 139V158M205 139V158" class="motion-equipment-base"/><g class="motion-bench-body"><circle cx="68" cy="111" r="10" class="motion-skin"/><path d="M78 105Q111 94 150 108L153 124H77Z" class="motion-body-fill"/><path d="M90 118L86 136M143 119L150 136" class="motion-limb-line"/></g><g class="motion-bench-arm-left"><path d="M100 105L108 79L112 61" class="motion-limb-line"/></g><g class="motion-bench-arm-right"><path d="M132 105L140 79L144 61" class="motion-limb-line"/></g>${bar}`;
  } else if(family==='pushup') {
    figure=`<g class="motion-push-body"><circle cx="48" cy="91" r="9" class="motion-skin"/><path d="M58 91L124 103L177 119" class="motion-body-fill motion-limb-line"/><path d="M77 96L72 139M124 103L119 140M177 119L194 145" class="motion-limb-line"/><path d="M70 139L92 139M118 140L140 140" class="motion-limb-line"/></g>`;
  } else if(family==='pull') {
    figure=`<path d="M55 34H198" class="motion-equipment-base"/><g class="motion-pull-body"><circle cx="126" cy="62" r="10" class="motion-skin"/><path d="M114 76Q126 70 138 76L144 116Q126 125 108 116Z" class="motion-body-fill"/><g class="motion-arm-left"><path d="M114 82L91 58L84 35" class="motion-limb-line"/></g><g class="motion-arm-right"><path d="M138 82L161 58L168 35" class="motion-limb-line"/></g><path d="M113 117L112 145L103 164M139 117L141 145L151 164" class="motion-limb-line"/></g>`;
  } else if(family==='dip') {
    figure=`<path d="M68 61V151M190 61V151" class="motion-equipment-base"/><g class="motion-dip-body"><circle cx="129" cy="48" r="10" class="motion-skin"/><path d="M117 61Q129 57 141 62L146 105Q129 114 112 105Z" class="motion-body-fill"/><path d="M117 70L88 82L68 82M141 70L169 82L190 82" class="motion-limb-line"/><path d="M116 106L111 137L103 162M140 106L147 137L157 162" class="motion-limb-line"/></g>`;
  } else if(family==='row') {
    figure=`<g class="motion-row-body"><circle cx="120" cy="29" r="10" class="motion-skin"/><path d="M108 43Q120 39 132 44L138 89L104 91Z" class="motion-body-fill"/><path d="M108 89L103 130L88 160M134 89L141 130L156 160" class="motion-limb-line"/><g class="motion-row-arms"><path d="M109 53L88 81L78 105M132 53L153 81L163 105" class="motion-limb-line"/></g><path d="M72 108H168" class="motion-equipment"/></g>`;
  } else if(family==='overhead') {
    figure=standing+`<g class="motion-overhead-bar"><path d="M91 36H161M99 28V44M153 28V44" class="motion-equipment"/></g>`;
  } else if(family==='fly') {
    figure=standing+`<path d="M82 106H172" class="motion-equipment"/>`;
  } else if(family==='triceps') {
    figure=standing+`<path d="M174 45V120" class="motion-equipment-base"/>`;
  } else if(family==='curl') {
    figure=standing+`<g class="motion-dumbbells"><path d="M76 104H92M160 104H176" class="motion-equipment"/><circle cx="76" cy="104" r="5" class="motion-equipment-dot"/><circle cx="176" cy="104" r="5" class="motion-equipment-dot"/></g>`;
  } else if(family==='squat'||family==='lunge'||family==='legpress') {
    figure=standing+`<g class="motion-squat-weight"><path d="M72 47H180" class="motion-equipment"/></g>`;
    if(family==='legpress') figure=`<path d="M50 148H208" class="motion-equipment-base"/><g class="motion-legpress-body"><circle cx="87" cy="94" r="10" class="motion-skin"/><path d="M98 91L145 105L150 123H94Z" class="motion-body-fill"/><path d="M145 110L181 75L191 65M145 120L181 90L191 80" class="motion-limb-line"/><path d="M180 54L205 82" class="motion-equipment"/></g>`;
  } else if(family==='hinge') {
    figure=standing+`<g class="motion-deadlift-bar"><path d="M69 143H183M78 134V152M174 134V152" class="motion-equipment"/></g>`;
  } else if(family==='legextension') {
    figure=`<path d="M62 120H184M75 120V158" class="motion-equipment-base"/><g class="motion-seated-body"><circle cx="105" cy="43" r="10" class="motion-skin"/><path d="M95 56L130 75L133 113H94Z" class="motion-body-fill"/><path d="M100 111L143 117" class="motion-limb-line"/><g class="motion-lower-leg"><path d="M143 117L180 143" class="motion-limb-line"/></g></g>`;
  } else if(family==='legcurl') {
    figure=`<path d="M34 139H224M47 139V157M207 139V157" class="motion-equipment-base"/><g class="motion-prone-body"><circle cx="59" cy="111" r="9" class="motion-skin"/><path d="M69 104Q112 91 159 105L164 121H68Z" class="motion-body-fill"/><path d="M151 112L181 128" class="motion-limb-line"/><g class="motion-lower-leg"><path d="M181 128L201 101" class="motion-limb-line"/></g><path d="M85 118L79 137M145 118L150 137" class="motion-limb-line"/></g>`;
  } else if(family==='pullover') {
    figure=`<path d="M36 139H222M48 139V157M208 139V157" class="motion-equipment-base"/><circle cx="63" cy="111" r="9" class="motion-skin"/><path d="M73 104Q111 92 153 107L158 122H72Z" class="motion-body-fill"/><g class="motion-pullover-arms"><path d="M116 104L104 76L91 48" class="motion-limb-line"/><path d="M132 104L144 76L157 48" class="motion-limb-line"/><circle cx="124" cy="42" r="7" class="motion-joint"/></g><path d="M150 120L175 139M85 120L80 139" class="motion-limb-line"/>`;
  } else if(family==='bridge') {
    figure=`<path d="M35 145H220" class="motion-equipment-base"/><g class="motion-bridge-body"><circle cx="58" cy="127" r="9" class="motion-skin"/><path d="M68 126L112 132L157 137L173 146H65Z" class="motion-body-fill"/><path d="M115 133L123 157L107 164M157 137L173 157L188 164" class="motion-limb-line"/><path d="M110 132L118 111L153 111" class="motion-equipment"/></g>`;
  } else if(family==='core'||family==='twist'||family==='plank'||family==='deadbug'||family==='climber') {
    figure=`<path d="M28 147H220" class="motion-equipment-base"/><g class="motion-core-body"><circle cx="54" cy="105" r="9" class="motion-skin"/><path d="M64 104L125 119L173 139" class="motion-body-fill motion-limb-line"/><path d="M82 109L70 145M124 119L117 145M173 139L195 146" class="motion-limb-line"/><g class="motion-core-legs"><path d="M126 119L153 145L188 145M126 119L145 130L176 125" class="motion-limb-line"/></g></g>`;
  } else if(family==='calf') {
    figure=standing+`<path d="M75 166H180" class="motion-equipment-base"/>`;
  } else if(family==='bike'||family==='rower'||family==='cardio'||family==='walk'||family==='jump') {
    figure=standing;
    if(family==='bike') figure=`<path d="M65 143L95 143L125 110L155 143L190 143" class="motion-equipment-base"/><circle cx="95" cy="143" r="18" class="motion-equipment-wheel"/><circle cx="175" cy="143" r="18" class="motion-equipment-wheel"/><g class="motion-bike-body"><circle cx="118" cy="38" r="10" class="motion-skin"/><path d="M112 51L137 86L151 111" class="motion-body-fill motion-limb-line"/><path d="M119 58L94 80L95 102M137 86L158 79L170 87" class="motion-limb-line"/><g class="motion-pedals"><path d="M95 143L121 143L151 111" class="motion-equipment"/></g><path d="M137 86L154 143L178 143" class="motion-limb-line"/></g>`;
    if(family==='rower') figure=`<path d="M48 147H214" class="motion-equipment-base"/><g class="motion-rower-seat"><circle cx="113" cy="51" r="10" class="motion-skin"/><path d="M105 63L133 94L151 120" class="motion-body-fill motion-limb-line"/><path d="M112 70L87 92L70 113M133 94L158 91L178 112" class="motion-limb-line"/><path d="M68 113H180" class="motion-equipment"/><path d="M151 120L139 150L111 150" class="motion-limb-line"/></g>`;
    if(family==='cardio'||family==='walk'||family==='jump') figure=standing;
  }
  const equipmentExtras = family==='bench'?'':family==='overhead'?'<text x="126" y="17" class="motion-label">↑</text>':'';
  return `<svg viewBox="0 0 260 180" class="exercise-motion-svg motion-family-${family} motion-preset-${preset}" data-motion-preset="${preset}" data-motion-family="${family}" role="img" aria-label="Анимация: ${label}">${base}<g class="motion-animated">${figure}</g>${equipmentExtras}<g class="motion-trajectory" aria-hidden="true"><path d="${exerciseTrajectoryPath(family,preset)}"/><circle cx="130" cy="90" r="4"/></g></svg>`;
}

if(!Array.isArray(db.exerciseFavorites)) db.exerciseFavorites=[];
if(!Array.isArray(db.exerciseCollections)) db.exerciseCollections=[];
db.exerciseCollections=db.exerciseCollections.filter(c=>c&&typeof c.name==='string'&&Array.isArray(c.exercises)).map((c,i)=>({...c,id:c.id||`ec_migrated_${i}`,exercises:c.exercises.filter(x=>typeof x==='string')}));
if(!db.customExercises || typeof db.customExercises!=='object' || Array.isArray(db.customExercises)) db.customExercises={};

Object.entries(db.customExercises).forEach(([name,exercise])=>{ if(!EXERCISE_DB[name] && exercise && typeof exercise==='object') EXERCISE_DB[name]={...exercise,svg:makeExerciseMotion(exercise.group||'Другое',name),custom:true}; });

// Flow Exercise Dataset: self-hosted static records + lazy-loaded SVG frames.
const FLOW_BODY_GROUP={chest:'Грудь',back:'Спина',shoulders:'Плечи',waist:'Пресс','upper legs':'Ноги','lower legs':'Икры','upper arms':'Руки','lower arms':'Предплечья',cardio:'Кардио',neck:'Шея'};
const FLOW_EQUIPMENT={
  'body weight':'Собственный вес',dumbbell:'Гантели',cable:'Блок',barbell:'Штанга','ez barbell':'Штанга','olympic barbell':'Штанга','trap bar':'Штанга',
  'leverage machine':'Тренажёр','smith machine':'Тренажёр','sled machine':'Тренажёр','upper body ergometer':'Кардио','skierg machine':'Кардио','stationary bike':'Кардио','elliptical machine':'Кардио','stepmill machine':'Кардио',
  band:'Эспандер','resistance band':'Эспандер',kettlebell:'Гиря','stability ball':'Мяч','medicine ball':'Мяч','bosu ball':'Мяч',
  assisted:'Другое',weighted:'Другое',rope:'Другое',roller:'Другое','wheel roller':'Другое',hammer:'Другое',tire:'Другое'
};
const FLOW_MUSCLE_KEYS={
  abs:['abs'],pectorals:['chest'],biceps:['biceps'],glutes:['glutes'],delts:['frontDelts','sideDelts','rearDelts'],triceps:['triceps'],
  'upper back':['traps','lats'],lats:['lats'],calves:['calves'],quads:['quads'],forearms:['forearms'],'cardiovascular system':['cardio'],hamstrings:['hamstrings'],spine:['erectors'],traps:['traps'],adductors:['adductors'],'serratus anterior':['serratusAnterior'],abductors:['abductors'],'levator scapulae':['traps'],
  obliques:['obliques'],'lower back':['erectors'],quadriceps:['quads'],shoulders:['frontDelts','sideDelts','rearDelts'],rhomboids:['rhomboids'],'hip flexors':['hipFlexors'],'ankle stabilizers':['ankleStabilizers']
};
const FLOW_MUSCLE_LABELS={pectorals:'Грудные мышцы',delts:'Дельтовидные мышцы','upper back':'Верх спины','cardiovascular system':'Сердечно-сосудистая система',spine:'Разгибатели позвоночника','serratus anterior':'Передняя зубчатая мышца','levator scapulae':'Мышца, поднимающая лопатку','lower back':'Поясница','hip flexors':'Сгибатели бедра',rhomboids:'Ромбовидные мышцы',quadriceps:'Квадрицепсы',shoulders:'Мышцы плечевого пояса','ankle stabilizers':'Стабилизаторы голеностопа'};
// Фильтры библиотеки. Этот список обязателен: без него renderLibrary() прерывался до вывода счётчика и карточек.
const EXERCISE_GROUPS=['Все','Анимированные','Грудь','Спина','Плечи','Бицепс','Трицепс','Предплечья','Руки','Ноги','Икры','Ягодицы','Пресс','Кардио','Шея','Другое','Избранное','Мои упражнения'];
const FLOW_NAME_RU={
  '3/4 sit-up':'Скручивание на 3/4','45° side bend':'Наклоны в сторону 45°','air bike':'Велосипед для пресса','alternate heel touchers':'Попеременные касания пяток',
  'alternate lateral pulldown':'Попеременная тяга верхнего блока','archer pull up':'Подтягивание лучника','archer push up':'Отжимание лучника',
  'assisted chest dip (kneeling)':'Отжимания на брусьях с поддержкой','barbell bench press':'Жим штанги лёжа','barbell squat':'Приседание со штангой',
  'push-up':'Отжимание','push up':'Отжимание','pull-up':'Подтягивание','pull up':'Подтягивание','plank':'Планка','biceps curl':'Сгибание рук на бицепс',
  'lateral raise':'Махи гантелями в стороны','deadlift':'Становая тяга','romanian deadlift':'Румынская тяга','triceps extension':'Разгибание рук на трицепс',
  'calf raise':'Подъём на носки','leg press':'Жим ногами','chest fly':'Разведение рук на грудь','seated row':'Горизонтальная тяга','lat pulldown':'Тяга верхнего блока',
  'hip thrust':'Ягодичный мост','mountain climber':'Альпинист','jump rope':'Прыжки на скакалке','dumbbell shoulder press':'Жим гантелей сидя'
};
function flowMusclesToKeys(values){return [...new Set((values||[]).flatMap(value=>FLOW_MUSCLE_KEYS[String(value).toLowerCase()]||[String(value)]))];}
function flowGroup(record){
  const target=String(record.target||'').toLowerCase();
  if(target==='biceps')return 'Бицепс'; if(target==='triceps')return 'Трицепс'; if(target==='forearms')return 'Предплечья';
  if(target==='glutes')return 'Ягодицы'; if(target==='calves')return 'Икры'; if(target==='abs')return 'Пресс';
  if(target==='pectorals')return 'Грудь'; if(['delts'].includes(target))return 'Плечи';
  if(['lats','upper back','traps','spine'].includes(target))return 'Спина';
  if(target==='cardiovascular system')return 'Кардио';
  return FLOW_BODY_GROUP[String(record.bodyPart||'').toLowerCase()]||'Другое';
}
function flowDisplayName(record){return String(record.nameRu||FLOW_NAME_RU[String(record.name||'').toLowerCase()]||record.name);}
function addFlowDataset(){
  const rows=Array.isArray(window.LEVEL_FLOW_EXERCISES)?window.LEVEL_FLOW_EXERCISES:[];
  const seen=new Map();
  rows.forEach(record=>{
    const original=String(record.originalName||record.name||'Упражнение').trim();
    const count=(seen.get(original.toLowerCase())||0)+1;seen.set(original.toLowerCase(),count);
    let name=count===1?original:`${original} · ${record.id}`;
    if(EXERCISE_DB[name])name=`${original} · Flow ${record.id}`;
    if(EXERCISE_DB[name])name=`${original} · Flow ${record.id} · ${count}`;
    const primary=flowMusclesToKeys([record.target]);
    const secondary=flowMusclesToKeys(record.secondaryMuscles||[]).filter(x=>!primary.includes(x));
    const animation=record.animation?{
      frames:record.animation.frames.map(path=>'./flow-dataset/'+path),
      sequence:Array.isArray(record.animation.sequence)?record.animation.sequence:[0,1,2,1],
      frameDurationMs:Math.max(80,Math.min(800,Number(record.animation.frameDurationMs)||180))
    }:null;
    EXERCISE_DB[name]={
      group:flowGroup(record),svg:'',primaryMuscles:primary,secondaryMuscles:secondary,muscles:[...primary,...secondary],
      equipment:FLOW_EQUIPMENT[String(record.equipment||'').toLowerCase()]||'Другое',level:'Flow · исходная база',
      description:String(record.descriptionRu||'Упражнение из библиотеки LEVEL.'),
      steps:Array.isArray(record.instructionsRu)?record.instructionsRu.slice():(Array.isArray(record.instructions)?record.instructions.slice():[]),tips:[],mistakes:[],breathing:'',alternatives:[],
      flowDataset:true,flowId:String(record.id),flowOriginalName:original,flowDisplayName:flowDisplayName(record),flowTarget:String(record.target||''),
      flowSecondaryMuscles:Array.isArray(record.secondaryMuscles)?record.secondaryMuscles.slice():[],flowMovementPattern:String(record.movementPattern||''),
      flowAnimation:animation,flowMediaStatus:String(record.mediaStatus||'instructions-only'),flowDataLicense:String(record.dataLicense||'MIT')
    };
  });
  return rows.length;
}
const FLOW_EXERCISE_COUNT=addFlowDataset();

const FLOW_LEGACY_EXERCISE_MAP = {
  "Жим лёжа": "barbell bench press",
  "Жим 45°": "barbell incline bench press",
  "Жим горизонт": "lever chest press",
  "Средняя дельта": "dumbbell lateral raise",
  "Задняя дельта (бабочка)": "dumbbell rear delt raise",
  "Сведение (бабочка)": "lever seated fly",
  "Передняя дельта": "dumbbell front raise",
  "Трицепс": "cable triceps pushdown (v-bar)",
  "Икры в гаке": "lever calf press",
  "Подтягивания": "assisted pull-up",
  "Т-гриф широким": "lever t bar row",
  "Т-гриф узким": "cable low seated row",
  "Крабик широкий": "cable pulldown",
  "Крабик узкий": "cable underhand pulldown",
  "Гребная тяга": "cable seated row",
  "Тяга штанги в наклоне": "barbell bent over row",
  "Становая тяга": "barbell deadlift",
  "Пресс": "crunch floor",
  "Бицепс": "barbell curl",
  "Подъем штанги на бицепс": "barbell curl",
  "Приседания": "smith squat",
  "Присед в гаке": "smith hack squat",
  "Жим ногами": "lever alternate leg press",
  "Разгибания": "lever leg extension",
  "Румынская тяга": "barbell romanian deadlift",
  "Сгибания": "lever lying leg curl",
  "Ступеньки": "dumbbell step-up",
  "Велосипед": "stationary bike walk",
  "Отжимания": "push-up",
  "Жим штанги стоя": "barbell seated overhead press",
  "Махи гантелями в стороны": "dumbbell lateral raise",
  "Разгибание рук на блоке": "cable triceps pushdown (v-bar)",
  "Планка": "kneeling plank tap shoulder (male)",
  "Жим гантелей лёжа": "dumbbell bench press",
  "Жим гантелей на наклонной скамье": "dumbbell incline bench press",
  "Жим гантелей на наклонной": "dumbbell incline bench press",
  "Кроссовер": "cable standing fly",
  "Отжимания на брусьях": "chest dip",
  "Пуловер с гантелью": "dumbbell pullover",
  "Тяга верхнего блока": "cable pulldown",
  "Тяга горизонтального блока": "cable seated row",
  "Тяга гантели одной рукой": "dumbbell one arm bent-over row",
  "Тяга прямыми руками": "cable straight arm pulldown",
  "Гиперэкстензия": "hyperextension",
  "Шраги с гантелями": "barbell shrug",
  "Face pull": "dumbbell rear delt raise",
  "Жим гантелей сидя": "dumbbell seated shoulder press",
  "Разведения гантелей в наклоне": "dumbbell rear delt raise",
  "Молотки": "dumbbell hammer curl",
  "Сгибания на скамье Скотта": "cable preacher curl",
  "Сгибание рук на наклонной скамье": "dumbbell incline curl",
  "Обратные сгибания со штангой": "barbell reverse curl",
  "Сгибание кистей": "barbell wrist curl",
  "Французский жим": "barbell lying triceps extension",
  "Разгибание гантели над головой": "barbell seated overhead triceps extension",
  "Болгарские выпады": "dumbbell step-up split squat",
  "Выпады назад": "dumbbell rear lunge",
  "Гоблет-присед": "dumbbell goblet squat",
  "Фронтальный присед": "barbell front squat",
  "Сгибание ног сидя": "lever seated leg curl",
  "Подъём на носки стоя": "lever standing calf raise",
  "Ягодичный мост": "barbell glute bridge",
  "Ягодичный мост со штангой": "barbell glute bridge",
  "Отведение ноги в кроссовере": "cable standing hip extension",
  "Разведение ног в тренажёре": "lever seated hip abduction",
  "Скручивания": "crunch floor",
  "Обратные скручивания": "reverse crunch",
  "Русские скручивания": "russian twist",
  "Dead bug": "dead bug",
  "Боковая планка": "bodyweight incline side plank",
  "Альпинист": "mountain climber",
  "Гребной тренажёр": "cycle cross trainer",
  "Эллиптический тренажёр": "cycle cross trainer",
  "Ходьба на дорожке": "run",
  "Скакалка": "jump rope"
};
function flowKeyForOriginalName(originalName){
  return Object.keys(EXERCISE_DB).find(key=>EXERCISE_DB[key]?.flowDataset&&EXERCISE_DB[key].flowOriginalName===originalName)||'';
}
function migrateLegacyExerciseReferences(){
  if(db.flowLibraryMigrationVersion==='6.10.2')return;
  const resolve=name=>{
    const original=FLOW_LEGACY_EXERCISE_MAP[name];
    return original?flowKeyForOriginalName(original):(EXERCISE_DB[name]?name:'');
  };
  (db.programs||[]).forEach(program=>(program.days||[]).forEach(day=>{
    const seen=new Set();
    day.exercises=(day.exercises||[]).map(item=>{
      const next=resolve(item.name);
      return next?{...item,name:next}:null;
    }).filter(item=>{
      if(!item)return false;
      if(seen.has(item.name))return false;
      seen.add(item.name);return true;
    });
  }));
  db.exerciseFavorites=[...new Set((db.exerciseFavorites||[]).map(resolve).filter(Boolean))];
  (db.exerciseCollections||[]).forEach(collection=>{
    collection.exercises=[...new Set((collection.exercises||[]).map(resolve).filter(Boolean))];
  });
  // Historical workout logs and completed sessions intentionally retain their original names.
  db.flowLibraryMigrationVersion='6.10.2';
  if(typeof saveDB==='function')saveDB();
}
migrateLegacyExerciseReferences();

let flowAnimationState=null;
let libraryGroup='Все';
let libraryVisibleCount=40;
let libraryLastFilterKey='';
let pickerVisibleCount=40;
let pickerLastSearch='';
let activeExerciseName='';
let activeExerciseProjection='front';
let activeExerciseWorkoutContext=false;
let collectionTargetExercise='';

function exerciseSlugArg(value){ return encodeURIComponent(String(value)).replace(/'/g,'%27').replace(/\(/g,'%28').replace(/\)/g,'%29'); }
function exerciseDisplayName(name){ const ex=EXERCISE_DB[name]; return escapeHTML(ex?.flowDisplayName||name); }
function exerciseMuscleNames(ex,kind){ return (kind==='primary'?(ex.primaryMuscles||ex.muscles||[]):(ex.secondaryMuscles||[])).map(exerciseMuscleLabel); }
function exerciseMuscleChips(ex,kind){const keys=kind==='primary'?(ex.primaryMuscles||ex.muscles||[]):(ex.secondaryMuscles||[]);return keys.length?keys.map(key=>`<button type="button" class="muscle-name-chip ${kind==='primary'?'primary-chip':'secondary-chip'}" data-muscle-key="${escapeHTML(String(key))}" onclick="exploreMuscle(decodeURIComponent('${exerciseSlugArg(String(key))}'))" title="Показать упражнения для этой мышцы"><i></i>${exerciseDisplayName(exerciseMuscleLabel(key))}</button>`).join(''):'<span class="small muted">Не указаны</span>'; }
function exploreMuscle(key){const label=exerciseMuscleLabel(key);const matches=Object.entries(EXERCISE_DB).filter(([name,ex])=>[...(ex.primaryMuscles||ex.muscles||[]),...(ex.secondaryMuscles||[])].some(m=>String(m).toLowerCase()===String(key).toLowerCase()||exerciseMuscleLabel(m).toLowerCase()===label.toLowerCase())).map(([name])=>name).slice(0,8);const box=document.getElementById('muscleExploreResult');if(!box)return;box.innerHTML=`<div class="muscle-explore-head"><b>${exerciseDisplayName(label)}</b><span class="small muted">Упражнения в библиотеке</span></div><div class="muscle-explore-list">${matches.length?matches.map(name=>`<button class="library-chip" onclick="openTechnique(decodeURIComponent('${exerciseSlugArg(name)}'))">${exerciseDisplayName(name)}</button>`).join(''):'<span class="small muted">Подходящие упражнения пока не найдены.</span>'}</div>`;box.hidden=false;box.scrollIntoView({behavior:'smooth',block:'nearest'});}
function exerciseMuscleLabel(key){ const labels={chest:'Грудные',upperChest:'Верх груди',frontDelts:'Передняя дельта',sideDelts:'Средняя дельта',rearDelts:'Задняя дельта',triceps:'Трицепс',biceps:'Бицепс',brachialis:'Плечевая мышца',forearms:'Предплечья',lats:'Широчайшие',traps:'Трапеции',erectors:'Разгибатели спины',quads:'Квадрицепсы',hamstrings:'Бицепс бедра',glutes:'Ягодичные',adductors:'Приводящие',abductors:'Отводящие',calves:'Икроножные',soleus:'Камбаловидная',abs:'Пресс',obliques:'Косые мышцы живота',rotatorCuff:'Ротаторная манжета',cardio:'Сердечно-сосудистая система',hipFlexors:'Сгибатели бедра',serratus:'Передняя зубчатая мышца',levatorScapulae:'Мышца, поднимающая лопатку',ankleStabilizers:'Стабилизаторы голеностопа',...FLOW_MUSCLE_LABELS};return labels[key]||key; }
function normalizeExerciseMuscle(value){const v=String(value||'').trim().toLowerCase();const map={'грудь':'chest','грудные':'chest','грудные мышцы':'chest','верх груди':'upperChest','передняя дельта':'frontDelts','средняя дельта':'sideDelts','задняя дельта':'rearDelts','дельты':'frontDelts','трицепс':'triceps','бицепс':'biceps','плечевая мышца':'brachialis','предплечья':'forearms','широчайшие':'lats','трапеции':'traps','трапециевидные':'traps','разгибатели спины':'erectors','квадрицепсы':'quads','квадрицепс':'quads','бицепс бедра':'hamstrings','ягодичные':'glutes','ягодицы':'glutes','большая ягодичная':'glutes','приводящие':'adductors','икры':'calves','икроножные':'calves','икроножная':'calves','камбаловидная':'soleus','пресс':'abs','косые мышцы живота':'obliques','кардио':'cardio'};return map[v]||value;}
function exerciseProjectionSVG(view,primary,secondary){
  // The reference PNGs have their own native coordinate systems. All hotspots
  // below are drawn directly in those coordinates; no legacy mannequin paths
  // or transform offsets are layered over the photographs.
  const maps={
    front:{w:420,h:1024,file:'front.png',regions:[
      ['chest','M105 207 Q145 185 205 218 L204 279 Q155 294 111 263Z M215 218 Q275 185 315 207 L309 263 Q265 294 216 279Z'],
      ['upperChest','M106 207 Q150 187 205 218 L207 244 Q155 231 111 246Z M215 218 Q270 187 314 207 L309 246 Q265 231 213 244Z'],
      ['frontDelts','M62 181 Q88 153 122 184 L111 253 Q82 268 57 231Z M298 184 Q332 153 358 181 L363 231 Q338 268 309 253Z'],
      ['sideDelts','M48 204 Q64 175 89 177 L83 257 Q57 268 43 238Z M331 177 Q356 175 372 204 L377 238 Q363 268 337 257Z'],
      ['biceps','M48 266 Q72 262 91 292 L75 385 Q54 393 39 359Z M329 292 Q348 262 372 266 L381 359 Q366 393 345 385Z'],
      ['triceps','M35 275 Q52 256 69 276 L57 388 L34 371Z M351 276 Q368 256 385 275 L386 371 L363 388Z'],
      ['forearms','M30 390 Q51 378 67 394 L46 515 Q28 524 17 498Z M353 394 Q369 378 390 390 L403 498 Q392 524 374 515Z'],
      ['serratus','M112 275 Q130 269 150 293 L143 360 L113 344Z M270 293 Q290 269 308 275 L307 344 L277 360Z'],
      ['abs','M158 286 Q210 272 262 286 L258 463 Q210 482 162 463Z'],
      ['obliques','M120 286 L158 300 L158 452 L126 430Z M262 300 L300 286 L294 430 L262 452Z'],
      ['hipFlexors','M145 448 Q174 440 205 466 L195 526 L150 523Z M215 466 Q246 440 275 448 L270 523 L225 526Z'],
      ['quads','M94 502 Q135 480 194 520 L181 705 Q139 733 99 697Z M226 520 Q285 480 326 502 L321 697 Q281 733 239 705Z'],
      ['adductors','M183 520 Q207 506 218 526 L220 680 L194 704Z'],
      ['abductors','M88 491 Q115 466 147 491 L135 566 L93 556Z M273 491 Q305 466 332 491 L327 556 L285 566Z'],
      ['calves','M96 724 Q132 697 171 728 L162 894 L113 914Z M249 728 Q288 697 324 724 L307 914 L258 894Z'],
      ['soleus','M111 831 L163 824 L156 933 L119 942Z M257 824 L309 831 L301 942 L264 933Z']
    ]},
    back:{w:430,h:1024,file:'back.png',regions:[
      ['rearDelts','M50 184 Q87 148 145 197 L132 282 Q83 303 45 250Z M285 197 Q343 148 380 184 L385 250 Q347 303 298 282Z'],
      ['rotatorCuff','M83 224 Q113 203 147 235 L130 286 L91 276Z M283 235 Q317 203 347 224 L339 276 L300 286Z'],
      ['traps','M165 112 Q214 145 265 112 L304 245 L216 360 L126 245Z'],
      ['lats','M118 272 Q165 300 208 340 L209 487 Q153 505 104 421Z M222 340 Q265 300 312 272 L326 421 Q277 505 221 487Z'],
      ['erectors','M199 270 L230 270 L237 490 L193 490Z'],
      ['triceps','M44 260 Q70 249 93 284 L69 400 L37 379Z M337 284 Q360 249 386 260 L393 379 L361 400Z'],
      ['forearms','M26 390 Q49 379 67 401 L44 520 L17 500Z M363 401 Q381 379 404 390 L413 500 L386 520Z'],
      ['glutes','M112 455 Q160 420 214 463 Q269 420 318 455 L306 574 Q265 617 215 587 Q165 617 124 574Z'],
      ['abductors','M98 477 Q119 458 151 478 L139 591 L105 575Z M279 478 Q311 458 332 477 L325 575 L291 591Z'],
      ['hamstrings','M104 592 Q153 576 204 606 L189 782 L113 790Z M226 606 Q277 576 326 592 L317 790 L241 782Z'],
      ['calves','M99 786 Q143 760 184 797 L171 922 L110 932Z M246 797 Q287 760 331 786 L320 932 L259 922Z'],
      ['soleus','M111 880 L176 867 L166 949 L118 955Z M254 867 L319 880 L312 955 L264 949Z']
    ]},
    side:{w:280,h:1024,file:'side.png',regions:[
      ['traps','M76 145 Q119 120 157 166 L143 236 L82 222Z'],
      ['rearDelts','M53 192 Q80 156 125 181 L117 277 L62 273Z'],
      ['frontDelts','M126 184 Q174 173 190 229 L169 293 L126 267Z'],
      ['sideDelts','M106 174 Q145 160 171 205 L151 271 L112 257Z'],
      ['chest','M160 257 Q218 250 243 312 L220 384 L167 352Z'],
      ['upperChest','M158 257 Q210 246 235 296 L205 324 L165 307Z'],
      ['lats','M83 267 Q127 277 157 334 L146 471 L90 441Z'],
      ['erectors','M78 274 L101 280 L113 467 L89 450Z'],
      ['triceps','M57 276 Q89 269 112 310 L99 425 L67 420Z'],
      ['biceps','M126 306 Q158 302 173 350 L159 441 L127 421Z'],
      ['brachialis','M112 360 L145 363 L141 439 L113 428Z'],
      ['forearms','M86 425 Q115 411 140 444 L147 535 L111 560Z'],
      ['abs','M166 365 Q207 362 225 405 L216 520 L169 508Z'],
      ['obliques','M143 371 L171 378 L172 505 L145 487Z'],
      ['glutes','M57 490 Q96 464 139 497 L132 610 Q91 640 53 593Z'],
      ['quads','M128 560 Q170 548 193 602 L177 790 L122 805Z'],
      ['hamstrings','M74 590 Q111 566 144 605 L135 793 L82 811Z'],
      ['adductors','M119 601 L151 600 L155 760 L128 777Z'],
      ['abductors','M55 575 Q83 558 112 590 L99 680 L58 672Z'],
      ['calves','M49 792 Q87 758 126 801 L113 931 L55 946Z'],
      ['soleus','M59 881 L117 873 L107 962 L56 966Z']
    ]}
  };
  const map=maps[view]||maps.front;
  const canonicalAliases={
    pectorals:'chest','pectoralis major':'chest','upper chest':'upperChest',delts:'sideDelts',deltoids:'sideDelts',shoulders:'sideDelts',
    'front deltoids':'frontDelts','anterior deltoids':'frontDelts','side deltoids':'sideDelts','rear deltoids':'rearDelts','posterior deltoids':'rearDelts',
    'latissimus dorsi':'lats',latissimus:'lats',back:'lats','upper back':'traps',trapezius:'traps',rhomboids:'traps','erector spinae':'erectors','lower back':'erectors',
    quadriceps:'quads','quadriceps femoris':'quads',hamstring:'hamstrings',gluteals:'glutes',gluteus:'glutes',abdominals:'abs',core:'abs',
    'serratus anterior':'serratus','hip flexors':'hipFlexors','rotator cuff':'rotatorCuff',gastrocnemius:'calves',calf:'calves'
  };
  const canonical=v=>canonicalAliases[String(v||'').trim().toLowerCase()]||String(v||'').trim();
  const pSet=new Set((primary||[]).map(canonical)),sSet=new Set((secondary||[]).map(canonical));
  const shapes=map.regions.map(([id,path])=>{
    const isPrimary=pSet.has(id),isSecondary=!isPrimary&&sSet.has(id);
    const cls=isPrimary?'primary':isSecondary?'secondary':'';
    const role=isPrimary?'Основная мышца':isSecondary?'Вспомогательная мышца':'Мышца';
    return `<path d="${path}" data-muscle="${id}" class="muscle-region ${cls}" tabindex="0" role="button" onclick="showMuscleHint('${id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();showMuscleHint('${id}')}" aria-label="${role}: ${exerciseMuscleLabel(id)}"><title>${role}: ${exerciseMuscleLabel(id)}</title></path>`;
  }).join('');
  return `<svg viewBox="0 0 ${map.w} ${map.h}" preserveAspectRatio="xMidYMid meet" class="anatomy-svg anatomy-${view}" role="group" aria-label="Мышечные группы, вид ${view==='front'?'спереди':view==='back'?'сзади':'сбоку'}"><image class="anatomy-photo" href="assets/anatomy/${map.file}" x="0" y="0" width="${map.w}" height="${map.h}" preserveAspectRatio="none"/><g class="muscle-overlay">${shapes}</g></svg>`;
}
function showMuscleHint(key){toast(exerciseMuscleLabel(key));}
function exerciseProgress(name){const rows=(db.logs||[]).filter(x=>x.exercise===name&&Array.isArray(x.sets));let best=0,last=null,totalSets=0;rows.forEach(row=>{const top=row.sets.reduce((a,b)=>(Number(b.weight)||0)>(Number(a.weight)||0)?b:a,row.sets[0]||{weight:0,reps:0});const max=Math.max(0,...row.sets.map(s=>Number(s.weight)||0));best=Math.max(best,max);totalSets+=row.sets.length;if(!last||String(row.date)>=String(last.date))last={date:row.date,weight:Number(top.weight)||0,reps:Number(top.reps)||0};});return {sessions:rows.length,best,last,totalSets};}
function isExerciseFavorite(name){return db.exerciseFavorites.includes(name);}
function toggleExerciseFavorite(name){const i=db.exerciseFavorites.indexOf(name);if(i>=0)db.exerciseFavorites.splice(i,1);else db.exerciseFavorites.push(name);saveDB();renderLibrary();if($('techBody')&&$('techModal').classList.contains('open'))openTechnique(name);toast(i>=0?'Убрано из избранного':'Добавлено в избранное');}
function resetLibraryFilters(){libraryGroup='Все';$('librarySearch').value='';$('libraryEquipment').value='';libraryLastFilterKey='';libraryVisibleCount=40;renderLibrary();}
function renderLibrary(){
  const search=String($('librarySearch')?.value||'').trim().toLowerCase(),equipment=$('libraryEquipment')?.value||'';
  const filterKey=`${libraryGroup}|${search}|${equipment}`;
  if(filterKey!==libraryLastFilterKey){libraryLastFilterKey=filterKey;libraryVisibleCount=40;}
  const names=Object.keys(EXERCISE_DB).filter(name=>{const ex=EXERCISE_DB[name],primary=(ex.primaryMuscles||ex.muscles||[]).map(exerciseMuscleLabel).join(' ').toLowerCase();const groupOk=libraryGroup==='Все'||(libraryGroup==='Анимированные'?(!!ex.flowDataset&&!!ex.flowAnimation):libraryGroup==='Избранное'?isExerciseFavorite(name):libraryGroup==='Мои упражнения'?!!ex.custom:ex.group===libraryGroup);const haystack=`${name} ${ex.flowDisplayName||''} ${ex.flowTarget||''} ${(ex.flowSecondaryMuscles||[]).join(' ')} ${ex.flowOriginalName||''} ${ex.group} ${ex.equipment} ${primary}`.toLowerCase();return groupOk&&(!equipment||ex.equipment===equipment)&&(!search||haystack.includes(search));}).sort((a,b)=>a.localeCompare(b,'ru'));
  $('libraryGroups').innerHTML=EXERCISE_GROUPS.map(group=>`<button class="library-chip ${libraryGroup===group?'active':''}" onclick="setLibraryGroup('${group}')">${group}</button>`).join('');
  $('libraryCount').textContent=`${names.length.toLocaleString('ru-RU')} упражнений${libraryGroup==='Анимированные'?' · библиотека Flow':' '}`;
  const visible=names.slice(0,libraryVisibleCount);
  $('libraryList').innerHTML=visible.length?visible.map(name=>{const ex=EXERCISE_DB[name],progress=exerciseProgress(name),primary=ex.flowDataset?(ex.flowTarget?exerciseMuscleLabel(ex.flowTarget):'Мышцы не указаны'):exerciseMuscleNames(ex,'primary').join(', ');return `<button class="exercise-list-card" onclick="openTechnique(decodeURIComponent('${exerciseSlugArg(name)}'))"><span class="exercise-card-icon">${ex.flowDataset?'↻':ex.custom?'✚':'↗'}</span><span class="exercise-card-copy"><b>${exerciseDisplayName(name)}${ex.flowDataset?'<i class="flow-source-badge">FLOW</i>':''}</b><small>${exerciseDisplayName(ex.group)} · ${exerciseDisplayName(primary||'Группа не указана')}</small><small class="${ex.flowDataset?'flow-card-meta':'exercise-card-progress'}">${ex.flowDataset?'Анимация · '+`ID ${ex.flowId}`:(progress.last?`Последний раз: ${progress.last.weight} кг × ${progress.last.reps}`:'Пока нет записей')+(progress.best?` · рекорд ${progress.best} кг`:'')}</small></span><span class="exercise-card-arrow">›</span></button>`;}).join(''):`<div class="empty">Ничего не найдено. Попробуй изменить фильтр.</div>`;
  if(names.length>visible.length)$('libraryList').insertAdjacentHTML('beforeend',`<button class="btn secondary library-more" onclick="showMoreLibraryExercises()">Показать ещё · ${Math.min(40,names.length-visible.length)} из ${names.length-visible.length} оставшихся</button>`);
}
function showMoreLibraryExercises(){libraryVisibleCount+=40;libraryLastFilterKey=`${libraryGroup}|${String($('librarySearch')?.value||'').trim().toLowerCase()}|${$('libraryEquipment')?.value||''}`;renderLibrary();}
function setLibraryGroup(group){libraryGroup=group;libraryLastFilterKey='';libraryVisibleCount=40;renderLibrary();}
function openExerciseCreator(){['customExName','customExPrimary','customExSecondary','customExDescription','customExSteps','customExTips'].forEach(id=>$(id).value='');$('customExGroup').value='Грудь';$('customExEquipment').value='Без оборудования';$('exerciseCreatorTitle').textContent='Новое упражнение';$('exerciseCreatorModal').classList.add('open');}
function closeExerciseCreator(){$('exerciseCreatorModal').classList.remove('open');}
function saveCustomExercise(){const name=$('customExName').value.trim(),group=$('customExGroup').value;if(name.length<2)return toast('Укажи название упражнения');if(EXERCISE_DB[name]&&!EXERCISE_DB[name].custom)return toast('Такое упражнение уже есть в библиотеке');const primary=$('customExPrimary').value.split(/[,;]/).map(x=>normalizeExerciseMuscle(x.trim())).filter(Boolean),secondary=$('customExSecondary').value.split(/[,;]/).map(x=>normalizeExerciseMuscle(x.trim())).filter(Boolean),steps=$('customExSteps').value.split('\n').map(x=>x.trim()).filter(Boolean);if(!primary.length)return toast('Укажи основную группу мышц');const ex={group,svg:makeExerciseMotion(group,name),primaryMuscles:primary,secondaryMuscles:secondary,muscles:[...primary,...secondary],equipment:$('customExEquipment').value,level:'Пользовательское',description:$('customExDescription').value.trim()||'Пользовательское упражнение.',tips:[$('customExTips').value.trim()].filter(Boolean),steps:steps.length?steps:['Выполняй движение плавно и подконтрольно.'],mistakes:['Не используй инерцию.','Не продолжай движение через боль.'],breathing:'Выдыхай на усилии, вдыхай при возвращении.',alternatives:[],custom:true};db.customExercises[name]=ex;EXERCISE_DB[name]=ex;saveDB();closeExerciseCreator();libraryGroup='Мои упражнения';renderLibrary();toast('Упражнение сохранено');}
function openCollections(forExercise=''){collectionTargetExercise=forExercise||'';renderExerciseCollections();$('exerciseCollectionsModal').classList.add('open');}
function closeCollections(){$('exerciseCollectionsModal').classList.remove('open');collectionTargetExercise='';}
function renderExerciseCollections(){$('exerciseCollectionsList').innerHTML=db.exerciseCollections.length?db.exerciseCollections.map(c=>`<div class="collection-row"><div><b>${exerciseDisplayName(c.name)}</b><small>${c.exercises.length} упражнений</small></div>${collectionTargetExercise?`<button class="btn smallbtn" onclick="addExerciseToCollectionById('${exerciseSlugArg(c.id)}')">Добавить</button>`:`<button class="btn smallbtn secondary" onclick="showCollectionExercises('${exerciseSlugArg(c.id)}')">Открыть</button>`}</div>`).join(''):'<div class="empty">Пока нет подборок</div>';}
function createExerciseCollection(){const name=$('newCollectionName').value.trim();if(name.length<2)return toast('Введи название подборки');if(db.exerciseCollections.some(c=>c.name.toLowerCase()===name.toLowerCase()))return toast('Такая подборка уже существует');const item={id:'ec_'+Date.now(),name,exercises:[]};if(collectionTargetExercise)item.exercises.push(collectionTargetExercise);db.exerciseCollections.push(item);$('newCollectionName').value='';saveDB();renderExerciseCollections();toast(collectionTargetExercise?'Подборка создана, упражнение добавлено':'Подборка создана');}
function showCollectionExercises(id){const collection=db.exerciseCollections.find(c=>c.id===decodeURIComponent(id));if(!collection)return;closeCollections();libraryGroup='Все';$('librarySearch').value='';$('libraryEquipment').value='';const names=collection.exercises.filter(n=>EXERCISE_DB[n]);$('libraryGroups').innerHTML=`<div class="between"><b>${exerciseDisplayName(collection.name)}</b><button class="text-button" onclick="renderLibrary()">Все упражнения</button></div>`;$('libraryCount').textContent=`${names.length} упражнений в подборке`;$('libraryList').innerHTML=names.length?names.map(name=>`<button class="exercise-list-card" onclick="openTechnique(decodeURIComponent('${exerciseSlugArg(name)}'))"><span class="exercise-card-icon">↗</span><span class="exercise-card-copy"><b>${exerciseDisplayName(name)}</b><small>${exerciseDisplayName(EXERCISE_DB[name].group)}</small></span><span class="exercise-card-arrow">›</span></button>`).join(''):'<div class="empty">В подборке пока нет упражнений</div>';}
function addExerciseToCollection(name){openCollections(name);}
function addExerciseToCollectionById(id){const collection=db.exerciseCollections.find(c=>c.id===decodeURIComponent(id));if(!collection||!collectionTargetExercise)return;if(!collection.exercises.includes(collectionTargetExercise))collection.exercises.push(collectionTargetExercise);const added=collectionTargetExercise;saveDB();closeCollections();toast(`«${added}» добавлено в подборку`);}
function showExerciseReplacements(name){
  const source=EXERCISE_DB[name]; if(!source)return;
  const primary=source.primaryMuscles||source.muscles||[];
  const alternatives=(source.alternatives||[]).filter(x=>x!==name&&EXERCISE_DB[x]);
  const ranked=Object.keys(EXERCISE_DB).filter(other=>other!==name&&!alternatives.includes(other)).map(other=>{
    const candidate=EXERCISE_DB[other];
    const candidatePrimary=candidate.primaryMuscles||candidate.muscles||[];
    const overlap=candidatePrimary.filter(m=>primary.includes(m)).length;
    const sameGroup=candidate.group===source.group?1:0;
    const sameEquipment=candidate.equipment&&source.equipment&&candidate.equipment===source.equipment?1:0;
    return {name:other,score:overlap*4+sameGroup*2+sameEquipment};
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).map(x=>x.name);
  const list=[...new Set([...alternatives,...ranked])].slice(0,8);
  $('replacementSubtitle').textContent=`Варианты для «${name}» с похожей нагрузкой.`;
  $('exerciseReplacementList').innerHTML=list.length?list.map(n=>`<div class="replacement-row"><div><b>${exerciseDisplayName(n)}</b><small>${exerciseDisplayName(EXERCISE_DB[n].equipment||'Оборудование не указано')} · ${exerciseMuscleNames(EXERCISE_DB[n],'primary').join(', ')}</small></div><button class="btn smallbtn" onclick="useExerciseReplacement(decodeURIComponent('${exerciseSlugArg(name)}'),decodeURIComponent('${exerciseSlugArg(n)}'))">Выбрать</button></div>`).join(''):'<div class="empty">Пока нет подходящих замен.</div>';
  // This is a sibling modal, not a child of the technique modal. Give it a higher layer.
  $('exerciseReplaceModal').classList.add('open'); document.body.classList.add('replacement-open');
}
function closeExerciseReplacements(){$('exerciseReplaceModal').classList.remove('open');document.body.classList.remove('replacement-open');}
function useExerciseReplacement(oldName,newName){let changed=false;if(activeExerciseWorkoutContext&&currentExercise&&currentExercise.name===oldName){currentExercise.name=newName;changed=true;}if(activeExerciseWorkoutContext&&currentSession&&Array.isArray(currentSession.exercises)){const idx=currentSession.exercises.findIndex(x=>x.name===oldName);if(idx>=0){currentSession.exercises[idx].name=newName;changed=true;}}if(currentProgramId&&changed)saveDB();closeExerciseReplacements();openTechnique(newName);toast(changed?'Упражнение заменено':'Открыта карточка подходящей замены');}
function addCurrentExerciseToProgram(name){if(!currentProgramId){toast('Чтобы добавить упражнение, открой свою программу и выбери день.');return;}const p=db.programs.find(x=>x.id===currentProgramId),day=p?.days?.[currentDayIndex];if(!day)return toast('Сначала открой день программы');day.exercises.push({name,sets:3,reps:10,rest:120});saveDB();toast('Добавлено в текущую программу');}
// LEVEL 6.7 — интерактивная карта мышц и подбор упражнений (без внешних библиотек)
let level3DState={raf:0,paused:false,slow:false,trajectory:false,angle:-0.28,tilt:0.04,phase:0,last:0,name:'',drag:false,x:0,y:0,body:'male',vx:0,vy:0,lastDraw:0};
function setLevel3DBody(body){level3DState.body=body==='female'?'female':'male';document.querySelectorAll('[data-body-model]').forEach(b=>{const active=b.dataset.bodyModel===level3DState.body;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});drawLevel3D();}
function setLevel3DView(view){const angles={front:0,side:Math.PI/2,back:Math.PI};level3DState.angle=angles[view]??0;level3DState.tilt=0.04;document.querySelectorAll('[data-body-view]').forEach(b=>{const active=b.dataset.bodyView===view;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});drawLevel3D();}
function level3DRotate(p,a,t){const ca=Math.cos(a),sa=Math.sin(a),ct=Math.cos(t),st=Math.sin(t);const x=p[0]*ca-p[2]*sa,z=p[0]*sa+p[2]*ca;return [x,p[1]*ct-z*st,x*st+z*ct];}
function level3DProject(p,w,h){
 // Orthographic, viewport-fitted projection. All body coordinates stay in one
 // consistent unit system; this prevents the old mixed-scale geometry blow-up.
 const q=level3DRotate(p,level3DState.angle,level3DState.tilt);
 const fit=Math.min(w/92,h/218)*0.86;
 const depth=1+Math.max(-0.22,Math.min(0.22,q[2]*0.0015));
 const k=fit*depth;
 return [w*.5+q[0]*k,h*.51-q[1]*k,k,q[2]];
}
function level3DSegment(ctx,a,b,w,color,scale=1){const pa=level3DProject(a,ctx.canvas.width,ctx.canvas.height),pb=level3DProject(b,ctx.canvas.width,ctx.canvas.height),lw=Math.max(1,w*scale*(pa[2]+pb[2])*.5);ctx.lineCap='round';ctx.strokeStyle='rgba(8,12,18,.55)';ctx.lineWidth=lw+1.5;ctx.beginPath();ctx.moveTo(pa[0]+.6,pa[1]+1);ctx.lineTo(pb[0]+.6,pb[1]+1);ctx.stroke();ctx.strokeStyle=color;ctx.lineWidth=lw;ctx.beginPath();ctx.moveTo(pa[0],pa[1]);ctx.lineTo(pb[0],pb[1]);ctx.stroke();}
function level3DJoint(ctx,p,r,color){const q=level3DProject(p,ctx.canvas.width,ctx.canvas.height);ctx.beginPath();ctx.arc(q[0],q[1],Math.max(1.5,r*q[2]),0,Math.PI*2);ctx.fillStyle=color;ctx.fill();ctx.strokeStyle='#d5dde6';ctx.lineWidth=.8;ctx.stroke();}
function level3DEllipse(ctx,p,rx,ry,fill,stroke='rgba(220,230,240,.22)'){
 const q=level3DProject(p,ctx.canvas.width,ctx.canvas.height),sx=Math.max(.5,rx*q[2]),sy=Math.max(.5,ry*q[2]);
 ctx.save();ctx.beginPath();ctx.ellipse(q[0],q[1],sx,sy,0,0,Math.PI*2);
 const base=typeof fill==='string'?fill:'#8798aa';
 let grad;try{grad=ctx.createRadialGradient(q[0]-sx*.32,q[1]-sy*.38,Math.max(1,sx*.08),q[0],q[1],Math.max(sx,sy)*1.18);grad.addColorStop(0,base==='#8798aa'?'#bdc8d3':base);grad.addColorStop(.58,base);grad.addColorStop(1,'rgba(18,27,39,.88)');}catch(_){grad=base;}
 ctx.fillStyle=grad;ctx.fill();ctx.strokeStyle=stroke;ctx.lineWidth=.8;ctx.stroke();ctx.restore();
}
function drawLevel3D(){
 const canvas=document.getElementById('exercise3DCanvas');if(!canvas)return;
 const rect=canvas.getBoundingClientRect(),w=Math.max(1,Math.round(rect.width||canvas.clientWidth||320)),h=Math.max(1,Math.round(rect.height||canvas.clientHeight||190));
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 const c=canvas.getContext('2d');if(!c)return;c.clearRect(0,0,w,h);
 const W=rect.width,H=rect.height,family=getExerciseMotionPreset(level3DState.name,EXERCISE_DB[level3DState.name]?.group||''),ex=EXERCISE_DB[level3DState.name]||{};
 const muscles=[...(ex.primaryMuscles||ex.muscles||[]),...(ex.secondaryMuscles||[])].map(x=>String(x).toLowerCase());
 const has=(...keys)=>muscles.some(m=>keys.some(k=>m.includes(k)));
 const t=level3DState.phase;let bend=0,arm=0,leg=0;
 if(/squat|lunge|legpress/i.test(family)){bend=(Math.sin(t)*.5+.5)*.42;leg=bend*.5;}
 else if(/hinge|deadlift/i.test(family)){bend=(Math.sin(t)*.5+.5)*.30;}
 else if(/curl|raise|press|fly|triceps|pull|row|dip/i.test(family)){arm=(Math.sin(t)*.5+.5)*.48;}
 else{leg=Math.sin(t)*.09;arm=Math.sin(t)*.10;}
 const P=(x,y,z=0)=>[x,y,z];
 c.save();
 // Subtle ground guide, consistent with LEVEL's restrained visual language.
 c.strokeStyle='rgba(112,128,150,.22)';c.lineWidth=1;c.beginPath();c.ellipse(W/2,H*.88,W*.27,H*.05,0,0,Math.PI*2);c.stroke();
 const female=level3DState.body==='female';const skin='#8798aa',skinLight='#aebbc9',joint='#d8a64d',orange='#ff8a32',red='#ff684f',yellow='#e9bd58';
 const torsoWidth=female?20:23,hipWidth=female?15:13,shoulderWidth=female?15:17;
 const hip=P(0,-5,0),shoulder=P(0,63,0),neck=P(0,81,0),head=P(0,101,0);
 // torso volume: pelvis, rib cage and shoulder girdle
 level3DSegment(c,hip,shoulder,torsoWidth,skin);level3DEllipse(c,P(0,48,0),female?15:17,23,'#91a1b2');level3DEllipse(c,P(0,7,0),hipWidth,13,'#788b9e');
 level3DSegment(c,shoulder,neck,11,skinLight);level3DJoint(c,head,12,skinLight);
 // Muscle groups are mapped to compact anatomical regions; red = prime mover, amber = assisting.
 const primary=ex.primaryMuscles||ex.muscles||[],secondary=ex.secondaryMuscles||[];
 const role=(keys)=>primary.some(m=>keys.some(k=>String(m).toLowerCase().includes(k)))?'rgba(255,104,79,.94)':secondary.some(m=>keys.some(k=>String(m).toLowerCase().includes(k)))?'rgba(233,189,88,.92)':'rgba(49,65,82,.48)';
 const muscle=(x,y,z,rx,ry,keys)=>level3DEllipse(c,P(x,y,z),rx,ry,role(keys),'rgba(12,18,27,.35)');
 // Chest, deltoids, arms and core
 muscle(-8,48,7,7,10,['chest','pector']);muscle(8,48,7,7,10,['chest','pector']);
 muscle(-18,59,2,6,7,['delt','shoulder']);muscle(18,59,2,6,7,['delt','shoulder']);
 muscle(-19,35,3,4,9,['biceps','triceps','arm']);muscle(19,35,3,4,9,['biceps','triceps','arm']);
 muscle(-4,24,9,3,12,['abs','core']);muscle(4,24,9,3,12,['abs','core']);
 // Back-side muscle accents become visible as the user rotates the model.
 muscle(-10,43,-7,7,15,['lats','back']);muscle(10,43,-7,7,15,['lats','back']);
 muscle(-8,-5,5,7,9,['glute']);muscle(8,-5,5,7,9,['glute']);
 // Arms articulate at shoulder and elbow.
 for(const side of [-1,1]){
  const sh=P(side*shoulderWidth,59,0),el=P(side*(27+arm*7),31+arm*14,side*2),hand=P(side*(30+arm*13),5+arm*34,side*3);
  level3DSegment(c,sh,el,12,skin);level3DSegment(c,el,hand,9,skinLight);
  level3DEllipse(c,P(side*23,44,4),4,8,role(['biceps','triceps','arm']),'rgba(12,18,27,.3)');
  level3DJoint(c,sh,4,joint);level3DJoint(c,el,3.5,joint);level3DJoint(c,hand,2.8,skinLight);
 }
 // Legs with separate thigh and calf muscle volumes.
 for(const side of [-1,1]){
  const h=P(side*10,-8,0),k=P(side*(12+leg*7),-48+bend*12,side),ank=P(side*(13+leg*9),-91+bend*5,side*2);
  level3DSegment(c,h,k,15,skin);level3DSegment(c,k,ank,10,skinLight);
  muscle(side*12,-28,5,5,13,['quad','quadriceps','thigh']);
  muscle(side*12,-30,-5,4,12,['hamstring']);
  muscle(side*13,-67,4,3.8,10,['calf','gastrocnemius']);
  level3DJoint(c,k,3.5,joint);level3DJoint(c,ank,2.8,skinLight);
 }
 // Minimal equipment cue; avoid decorative clutter.
 if(/bench|press|squat|deadlift|curl|raise/i.test(family)){
  const y=/bench/i.test(family)?H*.27:H*.34;c.strokeStyle=orange;c.lineWidth=3;c.lineCap='round';c.beginPath();c.moveTo(W*.30,y);c.lineTo(W*.70,y);c.stroke();
 }
 if(level3DState.trajectory){c.setLineDash([4,5]);c.strokeStyle='rgba(240,195,91,.82)';c.lineWidth=1.5;c.beginPath();c.moveTo(W*.5,H*.32);c.quadraticCurveTo(W*.65,H*.2,W*.6,H*.49);c.stroke();c.setLineDash([]);}
 c.restore();
}
function startLevel3D(name){const canvas=document.getElementById('exercise3DCanvas');if(!canvas)return;cancelAnimationFrame(level3DState.raf);level3DState.name=name;level3DState.angle=0;level3DState.tilt=0;level3DState.phase=0;level3DState.paused=false;level3DState.last=0;level3DState.vx=0;level3DState.vy=0;const tick=now=>{if(!document.getElementById('exercise3DCanvas')||!document.getElementById('techModal')?.classList.contains('open'))return;if(!level3DState.last)level3DState.last=now;const dt=Math.min(40,now-level3DState.last);level3DState.last=now;let dirty=false;if(!level3DState.paused){level3DState.phase+=dt*(level3DState.slow?.0018:.0036);dirty=true;}if(!level3DState.drag&&(Math.abs(level3DState.vx)+Math.abs(level3DState.vy)>.0005)){level3DState.angle+=level3DState.vx*dt;level3DState.tilt=Math.max(-.65,Math.min(.65,level3DState.tilt+level3DState.vy*dt));const damp=Math.pow(.92,dt/16.67);level3DState.vx*=damp;level3DState.vy*=damp;dirty=true;}if(dirty&&now-level3DState.lastDraw>28){drawLevel3D();level3DState.lastDraw=now;}level3DState.raf=requestAnimationFrame(tick);};level3DState.raf=requestAnimationFrame(tick);canvas.onpointerdown=e=>{level3DState.drag=true;level3DState.vx=0;level3DState.vy=0;level3DState.x=e.clientX;level3DState.y=e.clientY;canvas.setPointerCapture?.(e.pointerId);};canvas.onpointermove=e=>{if(!level3DState.drag)return;const dx=e.clientX-level3DState.x,dy=e.clientY-level3DState.y;level3DState.angle+=dx*.009;level3DState.tilt=Math.max(-.65,Math.min(.65,level3DState.tilt+dy*.006));level3DState.vx=dx*.00042;level3DState.vy=dy*.00028;level3DState.x=e.clientX;level3DState.y=e.clientY;drawLevel3D();level3DState.lastDraw=performance.now();};canvas.onpointerup=canvas.onpointercancel=()=>{level3DState.drag=false;};}
function toggleLevel3DPause(){level3DState.paused=!level3DState.paused;const b=document.getElementById('motionPauseButton');if(b){b.textContent=level3DState.paused?'▶ Продолжить':'Ⅱ Пауза';b.setAttribute('aria-pressed',String(level3DState.paused));}}
function toggleLevel3DSlow(){level3DState.slow=!level3DState.slow;const b=document.getElementById('motionSlowButton');if(b){b.textContent=level3DState.slow?'◷ Обычная скорость':'◷ Замедлить';b.setAttribute('aria-pressed',String(level3DState.slow));}}
function toggleLevel3DTrajectory(){level3DState.trajectory=!level3DState.trajectory;const b=document.getElementById('motionPathButton');if(b){b.textContent=level3DState.trajectory?'↗ Скрыть траекторию':'↗ Траектория';b.setAttribute('aria-pressed',String(level3DState.trajectory));}drawLevel3D();}
function replayLevel3D(){level3DState.phase=0;level3DState.paused=false;const b=document.getElementById('motionPauseButton');if(b){b.textContent='Ⅱ Пауза';b.setAttribute('aria-pressed','false');}}

function renderFlowAnimation(ex){
  if(!ex.flowAnimation)return `<div class="flow-animation-empty"><b>Для этого упражнения нет анимации</b><span>В исходном наборе сохранены только пошаговые инструкции. LEVEL не подставляет вместо неё несвязанную иллюстрацию.</span></div>`;
  const first=ex.flowAnimation.frames[ex.flowAnimation.sequence[0]??0];
  return `<div class="flow-animation-player"><img id="flowExerciseFrame" src="${escapeHTML(first)}" alt="Иллюстрация упражнения ${escapeHTML(ex.flowDisplayName||ex.flowOriginalName)}" decoding="async" draggable="false"></div>`;
}
function getFlowTechniquePhases(ex){return (ex.steps||[]).slice(0,3).map((step,i)=>[`Шаг ${i+1}`,step]);}
function stopFlowAnimation(){if(flowAnimationState?.timer)clearTimeout(flowAnimationState.timer);flowAnimationState=null;}
function scheduleFlowAnimation(){
  const state=flowAnimationState;if(!state||state.paused||document.hidden||state.reducedMotion)return;
  if(state.timer)clearTimeout(state.timer);
  state.timer=setTimeout(()=>{
    const current=flowAnimationState;if(!current||current!==state)return;
    current.index=(current.index+1)%current.sequence.length;
    const frame=current.sequence[current.index];
    const image=document.getElementById('flowExerciseFrame');
    if(image)image.src=current.frames[frame];
    scheduleFlowAnimation();
  },state.duration*(state.slow?2:1));
}
function startFlowAnimation(name){
  stopFlowAnimation();const ex=EXERCISE_DB[name];if(!ex?.flowAnimation)return;
  const image=document.getElementById('flowExerciseFrame');if(!image)return;
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches||false;
  const a=ex.flowAnimation;flowAnimationState={name,frames:a.frames.slice(),sequence:a.sequence.slice(),duration:a.frameDurationMs,index:0,paused:reduced,slow:false,reducedMotion:reduced,timer:null};
  a.frames.forEach(src=>{const preload=new Image();preload.src=src;});
  image.onerror=()=>{const stage=document.querySelector('.flow-animation-player');if(stage)stage.innerHTML='<div class="flow-animation-empty"><b>Не удалось загрузить кадры</b><span>Проверь, что папка flow-dataset/assets находится рядом с index.html.</span></div>';stopFlowAnimation();};
  const pause=document.getElementById('motionPauseButton');if(pause){pause.textContent=reduced?'Анимация отключена':'Ⅱ Пауза';pause.disabled=reduced;pause.setAttribute('aria-pressed',String(reduced));}
  if(reduced){const controls=document.querySelector('#techBody .motion-controls');if(controls)controls.hidden=true;}
  scheduleFlowAnimation();
}
function toggleFlowExerciseMotion(){const state=flowAnimationState;if(!state||state.reducedMotion)return;state.paused=!state.paused;const b=document.getElementById('motionPauseButton');if(b){b.textContent=state.paused?'▶ Продолжить':'Ⅱ Пауза';b.setAttribute('aria-pressed',String(state.paused));}if(state.paused){clearTimeout(state.timer);state.timer=null;}else scheduleFlowAnimation();}
function toggleFlowExerciseSlow(){const state=flowAnimationState;if(!state)return;state.slow=!state.slow;const b=document.getElementById('motionSlowButton');if(b){b.textContent=state.slow?'◷ Обычная скорость':'◷ Замедлить';b.setAttribute('aria-pressed',String(state.slow));}if(!state.paused){clearTimeout(state.timer);state.timer=null;scheduleFlowAnimation();}}
function replayFlowExerciseMotion(){const state=flowAnimationState;if(!state)return;state.index=0;state.paused=false;const image=document.getElementById('flowExerciseFrame');if(image)image.src=state.frames[state.sequence[0]??0];const b=document.getElementById('motionPauseButton');if(b){b.textContent='Ⅱ Пауза';b.disabled=false;b.setAttribute('aria-pressed','false');}scheduleFlowAnimation();}
document.addEventListener('visibilitychange',()=>{const state=flowAnimationState;if(!state)return;if(document.hidden){if(state.timer)clearTimeout(state.timer);state.timer=null;}else scheduleFlowAnimation();});

function openTechnique(name){
  stopFlowAnimation();
  const ex=EXERCISE_DB[name];if(!ex)return toast('Упражнение не найдено');activeExerciseName=name;const progress=exerciseProgress(name),primary=ex.primaryMuscles||ex.muscles||[],secondary=ex.secondaryMuscles||[];activeExerciseProjection=primary.some(m=>['lats','traps','rearDelts','erectors','glutes','hamstrings'].includes(m))?'back':'front';activeExerciseWorkoutContext=$('exercise')?.classList.contains('active')||false;
  $('techTitle').textContent=ex.flowDisplayName||name;
  const movement=ex.flowDataset?renderFlowAnimation(ex):makeExerciseMotion(ex.group,name);
  const phases=ex.flowDataset?getFlowTechniquePhases(ex):getTechniquePhases({...ex,name});
  const motionControls=ex.flowDataset?(ex.flowAnimation?`<div class="motion-controls"><button class="library-chip" id="motionPauseButton" onclick="toggleFlowExerciseMotion()" aria-pressed="false">Ⅱ Пауза</button><button class="library-chip" onclick="replayFlowExerciseMotion()">↻ Повторить</button><button class="library-chip" id="motionSlowButton" onclick="toggleFlowExerciseSlow()" aria-pressed="false">◷ Замедлить</button></div>`:''):`<div class="motion-controls"><button class="library-chip" id="motionPauseButton" onclick="toggleExerciseMotion()" aria-pressed="false">Ⅱ Пауза</button><button class="library-chip" onclick="replayExerciseMotion()">↻ Повторить</button><button class="library-chip" id="motionSlowButton" onclick="toggleExerciseSlow()" aria-pressed="false">◷ Замедлить</button><button class="library-chip" id="motionPathButton" onclick="toggleExerciseTrajectory()" aria-pressed="false">↗ Траектория</button></div>`;
  $('techBody').innerHTML=`
    <div class="exercise-visual-card"><div class="between"><span class="small muted">ДВИЖЕНИЕ</span><span class="pill">${exerciseDisplayName(ex.level||'Начальный')}</span></div><div class="${ex.flowDataset?'flow-animation-stage':'exercise-motion exercise-motion-accurate'}" id="exerciseMotionStage">${movement}</div>${motionControls}<div class="motion-note">${ex.flowDataset?(ex.flowAnimation?'Кадры исходной SVG-анимации Flow. Темп иллюстративный и не является рекомендацией по скорости повторений.':'В этой записи исходная база содержит инструкции, но не содержит кадров анимации.'):'Показано схематичное положение тела и движение для выбранного упражнения.'}</div></div>
    <section class="anatomy-card level-muscle-map"><div class="muscle-map-head"><div><span class="muscle-map-kicker">LEVEL · MUSCLE MAP</span><b>Работающие мышцы</b></div><span class="muscle-map-mark">● LIVE</span></div><div class="muscle-map-views"><div class="muscle-view"><span>СПЕРЕДИ</span>${exerciseProjectionSVG('front',primary,secondary)}</div><div class="muscle-view"><span>СБОКУ</span>${exerciseProjectionSVG('side',primary,secondary)}</div><div class="muscle-view"><span>СЗАДИ</span>${exerciseProjectionSVG('back',primary,secondary)}</div></div><div class="muscle-map-legend"><span><i class="legend-dot primary-dot"></i>Основные</span><span><i class="legend-dot secondary-dot"></i>Вспомогательные</span><span><i class="legend-dot inactive-dot"></i>Не задействованы</span></div><div class="anatomy-caption">Нажми на подсвеченную область, чтобы увидеть название мышцы.${ex.flowDataset?' Схема условная; данные о мышцах могут быть неточными.':''}</div></section>
    ${ex.flowDataset?'':`<div class="technique-phases-card"><div class="between"><b>Фазы движения</b><span class="small muted">3 этапа</span></div><div class="technique-phases">${phases.map((phase,i)=>`<div class="technique-phase"><span class="phase-number">0${i+1}</span><div><b>${exerciseDisplayName(phase[0])}</b><p>${exerciseDisplayName(phase[1])}</p></div></div>`).join('')}</div></div>`}
    <div class="exercise-description"><p>${exerciseDisplayName(ex.description||'Выполняй упражнение плавно, сохраняя контроль движения.')}</p><div class="exercise-instruction"><b class="${ex.flowDataset?'flow-instruction-label':''}">Как выполнять</b><ol>${(ex.steps||[]).slice(0,ex.flowDataset?8:3).map(x=>`<li>${exerciseDisplayName(x)}</li>`).join('')}</ol></div>${ex.flowDataset?`<div class="flow-source-caution">Источник: Flow Exercise Dataset · ID ${escapeHTML(ex.flowId)}. Русскоязычные подсказки адаптированы из исходных материалов; иллюстрация носит вспомогательный характер, а распределение мышц может быть неточным.</div>`:''}${ex.breathing?`<div class="exercise-tip"><b>Дыхание</b><span>${exerciseDisplayName(ex.breathing)}</span></div>`:''}${(ex.tips||[]).length?`<div class="exercise-tip"><b>Рекомендация</b><span>${exerciseDisplayName(ex.tips[0])}</span></div>`:''}${(ex.mistakes||[]).length?`<div class="exercise-tip exercise-mistake"><b>Избегай</b><span>${exerciseDisplayName(ex.mistakes[0])}</span></div>`:''}</div>
    <div class="exercise-progress-card"><div class="between"><b>Твой прогресс</b><span class="small muted">${progress.sessions} тренировок</span></div><div class="grid"><div><small>Последний результат</small><b>${progress.last?(progress.last.weight>0?`${progress.last.weight} кг × ${progress.last.reps}`:`${progress.last.reps} повторений`):'—'}</b></div><div><small>Лучший вес</small><b>${progress.best?`${progress.best} кг`:'—'}</b></div></div><div class="exercise-history-mini">${(db.logs||[]).filter(x=>x.exercise===name&&Array.isArray(x.sets)).slice(-4).reverse().map(row=>{const top=row.sets.reduce((a,b)=>(Number(b.weight)||0)>(Number(a.weight)||0)?b:a,row.sets[0]||{weight:0,reps:0});const max=Number(top.weight)||0;const reps=Number(top.reps)||0;return `<div><span>${exerciseDisplayName(row.date)}</span><b>${max>0?`${max} кг × ${reps}`:`${reps} повторений`}</b></div>`;}).join('')||'<small class="muted">Записывай подходы — здесь появится история.</small>'}</div></div>
    <div class="exercise-actions"><button class="btn" onclick="addCurrentExerciseToProgram(decodeURIComponent('${exerciseSlugArg(name)}'))">＋ В программу</button><button class="btn secondary" onclick="toggleExerciseFavorite(decodeURIComponent('${exerciseSlugArg(name)}'))">${isExerciseFavorite(name)?'★ В избранном':'☆ В избранное'}</button><button class="btn secondary" onclick="addExerciseToCollection(decodeURIComponent('${exerciseSlugArg(name)}'))">＋ В подборку</button><button class="btn secondary" onclick="showExerciseReplacements(decodeURIComponent('${exerciseSlugArg(name)}'))">↔ Подобрать замену</button></div>
    ${ex.custom?`<button class="btn danger smallbtn" onclick="deleteCustomExercise(decodeURIComponent('${exerciseSlugArg(name)}'))">Удалить моё упражнение</button>`:''}`;
  $('techModal').classList.add('open');
  if(ex.flowDataset){if(ex.flowAnimation)startFlowAnimation(name);else stopFlowAnimation();}else startExerciseSVG(name);
}
function exerciseMotionSvg(){return document.querySelector('#exerciseMotionStage .exercise-motion-svg');}
function startExerciseSVG(name){const svg=exerciseMotionSvg();if(!svg)return;svg.classList.remove('motion-paused','motion-slow','trajectory-hidden');svg.classList.add('trajectory-hidden');const pause=document.getElementById('motionPauseButton'),slow=document.getElementById('motionSlowButton'),path=document.getElementById('motionPathButton');if(pause){pause.textContent='Ⅱ Пауза';pause.setAttribute('aria-pressed','false');}if(slow){slow.textContent='◷ Замедлить';slow.setAttribute('aria-pressed','false');}if(path){path.textContent='↗ Траектория';path.setAttribute('aria-pressed','false');}}
function toggleExerciseMotion(){const svg=exerciseMotionSvg();if(!svg)return;const paused=svg.classList.toggle('motion-paused');const b=document.getElementById('motionPauseButton');if(b){b.textContent=paused?'▶ Продолжить':'Ⅱ Пауза';b.setAttribute('aria-pressed',String(paused));}}
function toggleExerciseSlow(){const svg=exerciseMotionSvg();if(!svg)return;const slow=svg.classList.toggle('motion-slow');const b=document.getElementById('motionSlowButton');if(b){b.textContent=slow?'◷ Обычная скорость':'◷ Замедлить';b.setAttribute('aria-pressed',String(slow));}}
function toggleExerciseTrajectory(){const svg=exerciseMotionSvg();if(!svg)return;const hidden=svg.classList.toggle('trajectory-hidden');const b=document.getElementById('motionPathButton');if(b){b.textContent=hidden?'↗ Траектория':'↗ Скрыть траекторию';b.setAttribute('aria-pressed',String(!hidden));}}
function replayExerciseMotion(){const svg=exerciseMotionSvg();if(!svg)return;svg.querySelectorAll('*').forEach(el=>{el.style.animation='none';void el.getBoundingClientRect();el.style.animation='';});svg.classList.remove('motion-paused');const b=document.getElementById('motionPauseButton');if(b){b.textContent='Ⅱ Пауза';b.setAttribute('aria-pressed','false');}}
function setExerciseProjection(view){if(!['front','side','back'].includes(view))return;activeExerciseProjection=view;const ex=EXERCISE_DB[activeExerciseName];if(!ex)return;$('exerciseAnatomyView').innerHTML=exerciseProjectionSVG(view,ex.primaryMuscles||ex.muscles||[],ex.secondaryMuscles||[]);document.querySelectorAll('.projection-switch [data-projection]').forEach(b=>{const active=b.dataset.projection===view;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});}
function deleteCustomExercise(name){if(!db.customExercises[name])return; if(!confirm(`Удалить упражнение «${name}»? Записи тренировок сохранятся.`))return;delete db.customExercises[name];delete EXERCISE_DB[name];db.exerciseFavorites=db.exerciseFavorites.filter(x=>x!==name);db.exerciseCollections.forEach(c=>c.exercises=c.exercises.filter(x=>x!==name));saveDB();closeTech();renderLibrary();toast('Упражнение удалено; история сохранена');}

const standardProgram = [
  { 
    title:"День 1 — Грудь, Плечи, Трицепс", 
    icon: SVG_ICON_WEIGHT, 
    exercises:[
      {name:"barbell bench press", sets:4, reps:10, rest:180}, 
      {name:"dumbbell incline bench press", sets:4, reps:10, rest:120}, 
      {name:"push-up", sets:3, reps:15, rest:90},
      {name:"barbell seated overhead press", sets:4, reps:10, rest:120},
      {name:"dumbbell lateral raise", sets:4, reps:15, rest:90},
      {name:"cable triceps pushdown (v-bar)", sets:3, reps:12, rest:90}
    ] 
  },
  { 
    title:"День 2 — Спина, Бицепс", 
    icon: SVG_ICON_PULL, 
    exercises:[
      {name:"assisted pull-up", sets:4, reps:10, rest:180}, 
      {name:"barbell bent over row", sets:4, reps:10, rest:180}, 
      {name:"barbell deadlift", sets:3, reps:8, rest:240},
      {name:"barbell curl", sets:4, reps:12, rest:120},
      {name:"kneeling plank tap shoulder (male)", sets:3, reps:60, rest:90}
    ] 
  },
  { 
    title:"День 3 — Ноги", 
    icon: SVG_ICON_WEIGHT, 
    exercises:[
      {name:"smith squat", sets:4, reps:10, rest:240}, 
      {name:"lever alternate leg press", sets:4, reps:12, rest:180}, 
      {name:"barbell romanian deadlift", sets:4, reps:10, rest:180},
      {name:"kneeling plank tap shoulder (male)", sets:3, reps:60, rest:90}
    ] 
  }
];

function restoreUserNotes() {
  showCustomModal("Восстановить программу из заметок?", "", false, () => {
    if(db.programs.find(p => p.id === 'user_notes')) return toast("Она уже есть!");
    db.programs.push({
      id: "user_notes",
      name: "Моя программа (из заметок)",
      days: [
        {
          name: "1 день (грудь плечи)",
          exercises: [
            {name:"barbell incline bench press", sets:4, reps:10, rest:120},
            {name:"lever chest press", sets:4, reps:10, rest:120},
            {name:"dumbbell lateral raise", sets:4, reps:12, rest:90},
            {name:"dumbbell rear delt raise", sets:4, reps:12, rest:90},
            {name:"lever seated fly", sets:4, reps:12, rest:90},
            {name:"dumbbell front raise", sets:4, reps:12, rest:90},
            {name:"cable triceps pushdown (v-bar)", sets:4, reps:12, rest:90},
            {name:"lever calf press", sets:4, reps:15, rest:90}
          ]
        },
        {
          name: "2 день (спина)",
          exercises: [
            {name:"assisted pull-up", sets:4, reps:10, rest:180},
            {name:"lever t bar row", sets:4, reps:10, rest:120},
            {name:"cable low seated row", sets:4, reps:10, rest:120},
            {name:"cable pulldown", sets:4, reps:12, rest:90},
            {name:"cable underhand pulldown", sets:4, reps:12, rest:90},
            {name:"cable seated row", sets:4, reps:12, rest:90},
            {name:"crunch floor", sets:3, reps:15, rest:60},
            {name:"barbell curl", sets:4, reps:12, rest:90}
          ]
        },
        {
          name: "3 день (ноги)",
          exercises: [
            {name:"smith hack squat", sets:4, reps:10, rest:180},
            {name:"lever alternate leg press", sets:4, reps:12, rest:120},
            {name:"lever leg extension", sets:4, reps:12, rest:90},
            {name:"barbell romanian deadlift", sets:4, reps:10, rest:120},
            {name:"lever lying leg curl", sets:4, reps:12, rest:90},
            {name:"dumbbell step-up", sets:1, reps:300, rest:0}, 
            {name:"stationary bike walk", sets:1, reps:300, rest:0}
          ]
        }
      ]
    });
    saveDB();
    renderWorkouts();
    toast("Программа восстановлена!");
  });
}

function renderWorkouts(){
  if(currentSession) {
    const done=currentSession.log.length, total=currentSession.exercises.length;
    $('sessionBannerContainer').innerHTML = `<div class="session-banner"><div><b>Идёт тренировка: ${escapeHTML(currentSession.title)}</b><div class="session-banner-sub">${done} из ${total} упражнений · ${formatSessionElapsed(currentSession.startedAt)}</div></div><button onclick="finishSession()">Завершить</button></div>`;
  } else {
    $('sessionBannerContainer').innerHTML = "";
  }
  renderWorkoutDashboard();

  $('userPrograms').innerHTML = db.programs.map((p) => {
    const daysHtml = p.days.map((d, di) => `
      <div class="day-card" onclick="openCustomDay('${p.id}', ${di})">
        <div>
          <b>${d.name}</b><br>
          <span class="small" style="opacity:0.7">${d.exercises.length} упражнений</span>
        </div>
        <div class="icon">${SVG_ICON_ARROW}</div>
      </div>
    `).join("");
    
    return `
      <div class="card" style="background:rgba(255,255,255,0.02)">
        <div class="between" style="margin-bottom:10px">
          <b style="color:var(--orange)">${p.name}</b>
          <button class="btn danger smallbtn" onclick="event.stopPropagation(); deleteProgramPrompt('${p.id}')">Удалить</button>
        </div>
        ${daysHtml}
        <button class="btn secondary smallbtn" onclick="event.stopPropagation(); addDayPrompt('${p.id}')" style="width:100%;margin-top:10px">+ Добавить день</button>
      </div>
    `;
  }).join("") || `<div class="empty">Нет программ</div>`;

  $('standardPrograms').innerHTML = standardProgram.map((d,i)=>`
    <div class="day-card" onclick="openStandardDay(${i})" style="background:rgba(255,255,255,0.05);border-color:var(--line)">
      <div>
        <b>${d.title}</b><br>
        <span class="small" style="opacity:0.7">${d.exercises.length} упражнений</span>
      </div>
      <div class="icon">${d.icon}</div>
    </div>
  `).join("");
}


function formatSessionElapsed(startedAt, endedAt=null){
  const ms=Math.max(0,(endedAt?new Date(endedAt).getTime():Date.now())-new Date(startedAt||Date.now()).getTime());
  const mins=Math.floor(ms/60000), h=Math.floor(mins/60), m=mins%60;
  return h?`${h} ч ${m} мин`:`${m} мин`;
}
function renderWorkoutDashboard(){
  const sessions=(db.workoutSessions||[]).slice().sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt)));
  const last=sessions[0];
  const total=(db.workoutSessions||[]).length;
  const weekStart=new Date(); weekStart.setDate(weekStart.getDate()-6); weekStart.setHours(0,0,0,0);
  const week=sessions.filter(x=>new Date(x.startedAt)>=weekStart).length;
  const el=$('workoutDashboard'); if(!el)return;
  el.innerHTML=`<div class="workout-dashboard card"><div class="between"><b>Тренировочная статистика</b><span class="pill">${total} завершено</span></div><div class="grid workout-dashboard-grid"><div><small>За 7 дней</small><b>${week}</b></div><div><small>Последняя тренировка</small><b>${last?new Date(last.startedAt).toLocaleDateString('ru-RU'):'—'}</b></div></div>${last?`<div class="workout-last-line">${escapeHTML(last.title)} · ${last.exerciseCount||0} упражнений · ${formatSessionElapsed(last.startedAt,last.endedAt)}</div>`:'<div class="small muted">После первой завершённой тренировки здесь появится сводка.</div>'}</div>`;
}
function recordWorkoutSession(status='completed'){
  if(!currentSession || currentSession.savedRecord)return;
  const now=new Date().toISOString();
  const entries=currentSession.log||[];
  const volume=entries.reduce((sum,l)=>sum+(l.sets||[]).reduce((v,set)=>v+(Number(set.weight)||0)*(Number(set.reps)||0),0),0);
  const record={id:'ws_'+Date.now(),title:currentSession.title,startedAt:currentSession.startedAt||now,endedAt:now,status,exerciseCount:entries.length,setCount:entries.reduce((n,l)=>n+(l.sets||[]).length,0),volume:Math.round(volume),exercises:entries.map(l=>({name:l.exercise,sets:l.sets}))};
  db.workoutSessions.unshift(record); currentSession.savedRecord=true; saveDB();
}
function moveCustomExercise(index,delta){
  const p=db.programs.find(x=>x.id===currentProgramId), day=p?.days?.[currentDayIndex];
  if(!day)return; const target=index+delta; if(target<0||target>=day.exercises.length)return;
  [day.exercises[index],day.exercises[target]]=[day.exercises[target],day.exercises[index]];
  saveDB(); openCustomDay(currentProgramId,currentDayIndex);
}
function lastExerciseSets(name){
  const rows=(db.logs||[]).filter(x=>x.exercise===name&&Array.isArray(x.sets));
  return rows.length?rows[rows.length-1].sets:[];
}
function renderSessionProgress(){
  const el=$('sessionProgress'); if(!el)return;
  if(!currentSession){el.innerHTML='';return;}
  const done=currentSession.log.length,total=currentSession.exercises.length;
  const pct=total?Math.round(done/total*100):0;
  el.innerHTML=`<div class="session-progress-card"><div class="between"><b>Ход тренировки</b><span>${done}/${total}</span></div><div class="bar"><i style="width:${pct}%"></i></div><small>${formatSessionElapsed(currentSession.startedAt)} · ${Math.round((currentSession.log||[]).reduce((v,l)=>v+(l.sets||[]).length,0))} подходов записано</small></div>`;
}

function createProgramPrompt() {
  showCustomModal("Название программы", "", true, (name) => {
    if(!name) return;
    db.programs.push({ id: "prog_" + Date.now(), name: name, days: [] });
    saveDB(); renderWorkouts(); toast("Программа создана");
  });
}

function addDayPrompt(progId) {
  showCustomModal("Название тренировочного дня", "", true, (name) => {
    if(!name) return;
    const p = db.programs.find(x => x.id === progId);
    p.days.push({ name: name, exercises: [] });
    saveDB(); renderWorkouts(); toast("День добавлен");
  });
}

function deleteProgramPrompt(progId) {
  showCustomModal("Удалить всю программу?", "", false, () => {
    db.programs = db.programs.filter(x => x.id !== progId);
    saveDB(); renderWorkouts(); toast("Программа удалена");
  });
}

function deleteDayPrompt() {
  if(!currentProgramId) return;
  showCustomModal("Удалить этот день?", "", false, () => {
    const p = db.programs.find(x => x.id === currentProgramId);
    p.days.splice(currentDayIndex, 1);
    saveDB(); showPage('workouts'); toast("День удален");
  });
}

function openCustomDay(progId, dayIdx) {
  const p = db.programs.find(x => x.id === progId);
  const d = p.days[dayIdx];
  
  currentProgramId = progId;
  currentDayIndex = dayIdx;
  
  $('dayTitle').textContent = d.name;
  $('daySubtitle').textContent = `${d.exercises.length} упражнений`;
  $('deleteDayBtn').style.display = 'block';
  $('editControls').style.display = 'block';
  
  $('dayExercises').innerHTML = d.exercises.map((e,j)=>`
    <div class="day-card" style="background:var(--card2);border-color:var(--line);cursor:default">
      <div onclick="openCustomExercise(${j})" style="flex:1">
        <b style="color:#fff">${exerciseDisplayName(e.name)}</b><br>
        <span class="small muted">${e.sets} × ${e.reps}</span>
      </div>
      <div class="row" style="gap:5px;flex-wrap:nowrap">
        <button class="btn smallbtn order-btn" aria-label="Переместить выше" onclick="moveCustomExercise(${j},-1)">↑</button>
        <button class="btn smallbtn order-btn" aria-label="Переместить ниже" onclick="moveCustomExercise(${j},1)">↓</button>
        <button class="btn smallbtn" onclick="editExerciseSettings(${j})">Изменить</button>
        <button class="btn danger smallbtn" onclick="deleteExercise(${j})">Удалить</button>
      </div>
    </div>
  `).join("");
  showPage('day');
}

function openStandardDay(index){
  currentDayIndex = index;
  currentProgramId = null;
  const day = standardProgram[index];
  $('dayTitle').textContent = day.title;
  $('daySubtitle').textContent = `${day.exercises.length} упражнений`;
  $('deleteDayBtn').style.display = 'none';
  $('editControls').style.display = 'none';
  
  $('dayExercises').innerHTML = day.exercises.map((e,j)=>`
    <div class="day-card" style="background:var(--card2);border-color:var(--line)" onclick="openExercise(${index}, ${j})">
      <div>
        <b style="color:#fff">${exerciseDisplayName(e.name)}</b><br>
        <span class="small muted">${e.sets} × ${e.reps}</span>
      </div>
      <div class="icon">${SVG_ICON_ARROW}</div>
    </div>
  `).join("");
  showPage('day');
}

function openExerciseLibrary() {
  if(!currentProgramId) return;
  $('pickerSearch').value = "";
  pickerVisibleCount=40;pickerLastSearch='';
  renderPickerList();
  $('exercisePickerModal').classList.add('open');
}
function closeExercisePicker() { $('exercisePickerModal').classList.remove('open'); }
function renderPickerList() {
  const search = $('pickerSearch').value.toLowerCase();
  if(search!==pickerLastSearch){pickerLastSearch=search;pickerVisibleCount=40;}
  const filtered = Object.keys(EXERCISE_DB).filter(n => { const ex=EXERCISE_DB[n]; return `${n} ${ex.flowDisplayName||''} ${ex.group||''} ${ex.equipment||''} ${(ex.primaryMuscles||ex.muscles||[]).map(exerciseMuscleLabel).join(' ')}`.toLowerCase().includes(search); });
  const visible=filtered.slice(0,pickerVisibleCount);
  $('pickerList').innerHTML = visible.map(name => `
    <div class="picker-item" onclick="pickExercise(decodeURIComponent('${exerciseSlugArg(name)}'))">
      <b>${exerciseDisplayName(name)}</b><div class="small muted">${exerciseDisplayName(EXERCISE_DB[name].group)} · ${exerciseMuscleNames(EXERCISE_DB[name],'primary').map(exerciseDisplayName).join(', ')}</div>
    </div>
  `).join("") || '<div class="empty">Упражнения не найдены</div>';
  if(filtered.length>visible.length)$('pickerList').insertAdjacentHTML('beforeend',`<button class="btn secondary" style="width:100%;margin:8px 0" onclick="showMorePickerExercises()">Показать ещё (${filtered.length-visible.length})</button>`);
}
function showMorePickerExercises(){pickerVisibleCount+=40;pickerLastSearch=$('pickerSearch').value.toLowerCase();renderPickerList();}
function pickExercise(name) {
  const p = db.programs.find(x => x.id === currentProgramId);
  p.days[currentDayIndex].exercises.push({name: name, sets: 3, reps: 10, rest: 120});
  saveDB();
  closeExercisePicker();
  openCustomDay(currentProgramId, currentDayIndex);
  toast("Упражнение добавлено");
}

function editExerciseSettings(exIdx){
  if(!currentProgramId) return;
  const p=db.programs.find(x=>x.id===currentProgramId); const ex=p?.days?.[currentDayIndex]?.exercises?.[exIdx];
  if(!ex) return toast('Упражнение не найдено');
  showCustomModal('Подходы, повторения, отдых (сек)', `${ex.sets||3}, ${ex.reps||10}, ${ex.rest||120}`, true, value=>{
    const parts=String(value).split(/[;,]/).map(v=>Number(v.trim()));
    if(parts.length<3 || !Number.isInteger(parts[0]) || parts[0]<1 || parts[0]>20 || !Number.isInteger(parts[1]) || parts[1]<1 || parts[1]>100 || !Number.isFinite(parts[2]) || parts[2]<0 || parts[2]>3600){ toast('Формат: 3, 10, 120. Подходы 1–20, повторы 1–100, отдых 0–3600 сек.'); return; }
    ex.sets=parts[0]; ex.reps=parts[1]; ex.rest=Math.round(parts[2]); saveDB(); openCustomDay(currentProgramId,currentDayIndex); toast('Параметры упражнения обновлены');
  });
}

function deleteExercise(exIdx) {
  if(!currentProgramId) return;
  showCustomModal("Удалить упражнение?", "", false, () => {
    const p = db.programs.find(x => x.id === currentProgramId);
    p.days[currentDayIndex].exercises.splice(exIdx, 1);
    saveDB(); openCustomDay(currentProgramId, currentDayIndex); toast("Удалено");
  });
}

function startDaySession(){
  currentSession = null;
  if(currentProgramId) {
    const p = db.programs.find(x => x.id === currentProgramId);
    const d = p.days[currentDayIndex];
    if(!currentSession) currentSession = { title: d.name, exercises: d.exercises.map(x=>({...x})), currentIdx: 0, log: [], isCustom: true, startedAt:new Date().toISOString() };
    openCustomExercise(0);
  } else {
    const day = standardProgram[currentDayIndex];
    if(!currentSession) currentSession = { title: day.title, exercises: day.exercises.map(x=>({...x})), currentIdx: 0, log: [], isCustom: false, startedAt:new Date().toISOString() };
    openExercise(currentDayIndex, 0);
  }
}

function openExercise(dayIdx, exIdx){
  currentDayIndex = dayIdx;
  const day = standardProgram[dayIdx];
  const ex = day.exercises[exIdx];
  if(!currentSession) currentSession = { title: day.title, exercises: day.exercises.map(x=>({...x})), currentIdx: exIdx, log: [], isCustom: false, startedAt:new Date().toISOString() };
  else currentSession.currentIdx = exIdx;
  
  currentExercise = ex;
  $('exerciseTitle').textContent = exerciseDisplayName(ex.name);
  $('exerciseTarget').textContent = `Цель: ${ex.sets} подходов × ${ex.reps}`;
  const previous=lastExerciseSets(ex.name);
  $('setInputs').innerHTML = Array.from({length: ex.sets}, (_,i)=>`<div class="set-row"><b>${i+1}</b><input type="number" id="w_${i}" placeholder="кг" step="0.5" min="0" value="${previous[i]?.weight??''}"><input type="number" id="r_${i}" placeholder="раз" min="0" value="${previous[i]?.reps??''}"></div>`).join("");
  renderSessionProgress();
  showPage('exercise');
}

function openCustomExercise(exIdx){
  const p = db.programs.find(x => x.id === currentProgramId);
  const d = p.days[currentDayIndex];
  const ex = d.exercises[exIdx];
  
  if(!currentSession) currentSession = { title: d.name, exercises: d.exercises.map(x=>({...x})), currentIdx: exIdx, log: [], isCustom: true, startedAt:new Date().toISOString() };
  else currentSession.currentIdx = exIdx;
  
  currentExercise = ex;
  $('exerciseTitle').textContent = exerciseDisplayName(ex.name);
  $('exerciseTarget').textContent = `Цель: ${ex.sets} подходов × ${ex.reps}`;
  const previous=lastExerciseSets(ex.name);
  $('setInputs').innerHTML = Array.from({length: ex.sets}, (_,i)=>`<div class="set-row"><b>${i+1}</b><input type="number" id="w_${i}" placeholder="кг" step="0.5" min="0" value="${previous[i]?.weight??''}"><input type="number" id="r_${i}" placeholder="раз" min="0" value="${previous[i]?.reps??''}"></div>`).join("");
  renderSessionProgress();
  showPage('exercise');
}

function returnToDay(){ showPage('day'); }

function saveExercise(){
  const sets = [];
  for(let i=0; i<currentExercise.sets; i++){
    const w = Number($(`w_${i}`).value)||0;
    const r = Number($(`r_${i}`).value)||0;
    if(r > 0) sets.push({weight:w, reps:r});
  }
  if(!sets.length) return toast("Заполни хотя бы один подход");

  const logEntry = { date: today(), exercise: currentExercise.name, sets: sets, program: currentSession ? currentSession.title : "Стандартная" };
  db.logs.push(logEntry);
  
  if(currentSession){
    currentSession.log.push(logEntry);
    const nextIdx = currentSession.currentIdx + 1;
    if(nextIdx < currentSession.exercises.length){
      toast("Упражнение сохранено. Следующее — по плану.");
      setTimeout(() => {
        if(currentSession && currentSession.isCustom) openCustomExercise(nextIdx);
        else if(currentSession) openExercise(currentDayIndex, nextIdx);
      }, 350);
    } else {
      recordWorkoutSession('completed');
      toast("Тренировка завершена! Сводка сохранена.");
      currentSession = null;
      showPage('workouts');
    }
  } else {
    toast("Подход сохранён");
    showPage('workouts');
  }
  saveDB();
  const completedExerciseName = currentExercise.name;
  if(db.aiSettings?.postWorkout) triggerPostWorkoutAI(completedExerciseName);
  if(currentExercise.rest) openTimer(currentExercise.rest);
}

function finishSession(){ 
  showCustomModal("Завершить тренировку и сохранить результат?", "", false, () => {
    recordWorkoutSession('partial'); currentSession=null; renderWorkouts(); toast("Результат тренировки сохранён");
  });
}

function closeTech(){ $('techModal').classList.remove('open');cancelAnimationFrame(level3DState.raf);stopFlowAnimation(); }

// --- AI BRAIN ---
// ==========================================
// === AI BRAIN ===
// ==========================================
if(!db.aiSettings) db.aiSettings = { digest: true, notifications: true, postWorkout: true, nutrition: true };
if(!db.chatHistory) db.chatHistory = [];
if(!db.dailyDigest) db.dailyDigest = null;

function analyzeStuckExercises() {
  const byEx = {};
  db.logs.forEach(log => {
    const maxW = Math.max(0, ...log.sets.map(s => Number(s.weight)||0));
    if(maxW <= 0) return;
    if(!byEx[log.exercise]) byEx[log.exercise] = [];
    byEx[log.exercise].push({ date: log.date, weight: maxW });
  });
  const stuck = [];
  Object.entries(byEx).forEach(([name, history]) => {
    if(history.length < 3) return;
    history.sort((a,b) => a.date.localeCompare(b.date));
    const recent = history.slice(-3);
    const maxW = Math.max(...recent.map(h => h.weight));
    const minW = Math.min(...recent.map(h => h.weight));
    if(maxW - minW < 2.5) {
      stuck.push({ name, weight: maxW, sessions: history.length, lastDate: recent[recent.length-1].date });
    }
  });
  return stuck;
}

function analyzeNutrition() {
  const last7 = [...Array(7)].map((_, i) => {
    const d = new Date(); d.setDate(d.getDate() - i);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  });
  const recentFoods = db.foods.filter(f => last7.includes(f.date));
  if(recentFoods.length === 0) return { empty: true, daysWithoutFood: 7 };
  const vegKeywords = ['овощ', 'салат', 'помидор', 'огурец', 'брокколи', 'морковь', 'перец', 'капуст', 'шпинат', 'зелень', 'свекл', 'тыкв', 'кабачок', 'баклажан'];
  const daysWithVeg = new Set();
  recentFoods.forEach(f => {
    if(vegKeywords.some(k => f.name.toLowerCase().includes(k))) daysWithVeg.add(f.date);
  });
  const proteinFoods = ['мясо', 'куриц', 'рыб', 'яйц', 'творог', 'молок', 'сыр', 'белок', 'индейк', 'говядин', 'свинин', 'протеин'];
  const daysWithProtein = new Set();
  recentFoods.forEach(f => {
    if(proteinFoods.some(k => f.name.toLowerCase().includes(k)) || Number(f.protein) >= 15) daysWithProtein.add(f.date);
  });
  const daysTracked = new Set(recentFoods.map(f => f.date)).size;
  const totalCal = recentFoods.reduce((s,f) => s + (Number(f.calories)||0), 0);
  const avgCal = daysTracked > 0 ? Math.round(totalCal / daysTracked) : 0;
  const totalProtein = recentFoods.reduce((s,f) => s + (Number(f.protein)||0), 0);
  const avgProtein = daysTracked > 0 ? Math.round(totalProtein / daysTracked) : 0;
  return {
    empty: false,
    daysTracked,
    daysWithoutVeg: daysTracked - daysWithVeg.size,
    daysWithoutProtein: daysTracked - daysWithProtein.size,
    avgCal, avgProtein,
    totalFoods: recentFoods.length
  };
}

function analyzeWorkoutBalance() {
  const last14 = db.logs.filter(l => (Date.now() - new Date(l.date)) / 86400000 <= 14);
  const muscleGroups = { "Грудь": 0, "Спина": 0, "Ноги": 0, "Плечи": 0, "Руки": 0, "Пресс": 0, "Кардио": 0 };
  last14.forEach(log => {
    const ex = EXERCISE_DB[log.exercise];
    if(ex && muscleGroups[ex.group] !== undefined) muscleGroups[ex.group]++;
  });
  return muscleGroups;
}

function getTodayWorkout() {
  if(!db.logs.length) return standardProgram[0];
  const lastLog = db.logs[db.logs.length-1];
  let lastIdx = 0;
  standardProgram.forEach((d, i) => { if(d.title === lastLog.program) lastIdx = i; });
  return standardProgram[(lastIdx + 1) % standardProgram.length];
}

function getDaysSinceLastWorkout() {
  if(!db.logs.length) return 999;
  const last = db.logs[db.logs.length-1].date;
  return Math.floor((new Date(today()) - new Date(last)) / 86400000);
}

// --- ДАЙДЖЕСТ ---
async function generateAIDigest(force = false) {
  if(!db.aiSettings.digest && !force) return;
  if(!force && db.dailyDigest && db.dailyDigest.date === today() && db.dailyDigest.text) {
    showAIDigestCard(db.dailyDigest.text, db.dailyDigest.actions);
    return;
  }
  const workout = getTodayWorkout();
  const daysSince = getDaysSinceLastWorkout();
  const stuck = analyzeStuckExercises();
  const nutrition = analyzeNutrition();
  const sleep = (db.profile.daily?.[today()]?.sleep) || 0;

  let localInsights = [];
  if(daysSince === 0) localInsights.push(`✅ Тренировка сегодня уже выполнена. День восстановления.`);
  else if(daysSince > 3 && daysSince < 999) localInsights.push(`⚠️ ${daysSince} дн. без тренировок. Начни с лёгкого дня.`);
  else localInsights.push(`🏋️ Сегодня по циклу: <strong>${workout.title}</strong>.`);

  if(sleep > 0 && sleep < 6) localInsights.push(`😴 Спал ${sleep} ч — мало. Снизь интенсивность.`);
  if(stuck.length > 0) localInsights.push(`📉 Застрял: <strong>${stuck[0].name}</strong> (${stuck[0].weight} кг × ${stuck[0].sessions} тр.). Стоит заменить или сменить схему.`);
  if(nutrition.daysWithoutVeg >= 3) localInsights.push(`🥗 ${nutrition.daysWithoutVeg} дн. без овощей. Добавь салат.`);
  if(nutrition.avgProtein > 0 && nutrition.avgProtein < 100) localInsights.push(`🥩 Белка ~${nutrition.avgProtein} г/день. Мало для роста мышц.`);

  let digestText = localInsights.join("<br><br>");
  let actions = [];

  if(db.apiKey) {
    try {
      const context = buildFullContext();
      const data = await callAI([
        { role: "system", content: context },
        { role: "user", content: "Дай короткий персональный совет дня (3-4 предложения). Сначала что делать сегодня, потом 1-2 замечания по прогрессу/питанию. Без воды, по делу." }
      ], { max_tokens: 250 });
      if(!data.error && data.choices) {
        digestText = data.choices[0].message.content.trim().replace(/\n/g, "<br>");
      }
    } catch(e) { console.log("AI digest fallback", e); }
  }

  if(daysSince > 0 && daysSince < 999) actions.push({ label: `▶️ Начать ${workout.title}`, action: `smartStartWorkout()` });
  if(stuck.length > 0) actions.push({ label: `🔄 Заменить ${stuck[0].name}`, action: `openAIChatWithQuestion('Чем заменить ${stuck[0].name}, если нет прогресса?')` });
  if(nutrition.daysWithoutVeg >= 3) actions.push({ label: `🥗 Что добавить в рацион?`, action: `openAIChatWithQuestion('Дай 5 идей овощных блюд')` });

  db.dailyDigest = { date: today(), text: digestText, actions };
  saveDB();
  showAIDigestCard(digestText, actions);
}

function showAIDigestCard(text, actions) {
  const card = $('aiDigestCard');
  if(!card) return;
  card.style.display = 'block';
  $('aiDigestText').innerHTML = text;
  let html = '';
  if(actions && actions.length) {
    html = actions.map(a => `<button class="ai-action-btn" onclick="${a.action}">${a.label}</button>`).join('');
  }
  $('aiDigestActions').innerHTML = html;
}

async function refreshAIDigest() {
  db.dailyDigest = null;
  saveDB();
  if($('aiDigestText')) $('aiDigestText').innerHTML = "Пересчитываю... ⏳";
  await generateAIDigest(true);
}

function forceAIAnalysis() {
  showCustomModal("Провести полный анализ всех данных?", "", false, async () => {
    db.dailyDigest = null;
    saveDB();
    await generateAIDigest(true);
    toast("Анализ проведён!");
    showPage('home');
  });
}

function saveAISettings() {
  db.aiSettings = {
    ...db.aiSettings,
    digest: $('toggleDigest')?.checked ?? true,
    notifications: $('toggleNotifications')?.checked ?? true,
    postWorkout: $('togglePostWorkout')?.checked ?? true,
    nutrition: $('toggleNutrition')?.checked ?? true
  };
  saveDB();
  toast("Настройки AI сохранены");
}

function loadAISettings() {
  if(!db.aiSettings) db.aiSettings = { digest: true, notifications: true, postWorkout: true, nutrition: true };
  if($('toggleDigest')) $('toggleDigest').checked = db.aiSettings.digest;
  if($('toggleNotifications')) $('toggleNotifications').checked = db.aiSettings.notifications;
  if($('togglePostWorkout')) $('togglePostWorkout').checked = db.aiSettings.postWorkout;
  if($('toggleNutrition')) $('toggleNutrition').checked = db.aiSettings.nutrition;
}

// --- УВЕДОМЛЕНИЯ ---
function requestNotificationPermission() {
  if(!('Notification' in window)) return toast("Браузер не поддерживает уведомления");
  if(Notification.permission === 'granted') return toast("Уведомления уже включены");
  Notification.requestPermission().then(p => {
    if(p === 'granted') {
      toast("Уведомления включены ✅");
      sendLocalNotification("LEVEL", "Отлично! Буду напоминать про тренировки.");
    }
  });
}

function sendLocalNotification(title, body) {
  if(!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification(title, { body });
  } catch(e) { console.log("Notification error", e); }
}

function checkDailyNotification() {
  if(!db.aiSettings.notifications) return;
  if(!('Notification' in window) || Notification.permission !== 'granted') return;
  const lastShown = localStorage.getItem('lastNotificationDate');
  if(lastShown === today()) return;
  const daysSince = getDaysSinceLastWorkout();
  if(daysSince === 0) {
    setTimeout(() => sendLocalNotification("LEVEL — Отдых сегодня", "Тренировка выполнена. Пей воду, ешь белок, спи 8 часов."), 2000);
  } else if(daysSince > 2 && daysSince < 999) {
    setTimeout(() => sendLocalNotification("LEVEL — Возвращайся!", `${daysSince} дней без тренировок. Начни с лёгкой сессии.`), 2000);
  } else {
    const workout = getTodayWorkout();
    setTimeout(() => sendLocalNotification("LEVEL — Сегодня тренировка", `${workout.title}. ${workout.exercises.length} упражнений, ~45 мин.`), 2000);
  }
  localStorage.setItem('lastNotificationDate', today());
}

// --- ЧАТ ---
function openAI(){ showPage('assistant'); if($('aiMessages') && $('aiMessages').childElementCount===0) renderChatHistory(); setTimeout(() => $('aiTextInput')?.focus(), 120); }
function closeAI(){ showPage('home'); }
function openAIChatWithQuestion(question) {
  openAI();
  setTimeout(() => { $('aiTextInput').value = question; sendAIText(); }, 300);
}

function renderChatHistory(){
  $('aiMessages').innerHTML = "";
  const stuck = analyzeStuckExercises();
  const nutrition = analyzeNutrition();
  const daysSince = getDaysSinceLastWorkout();
  let greeting = "Привет! Я LEVEL AI. Вижу твои тренировки, вес, питание, сон.\n\n";
  const issues = [];
  if(stuck.length > 0) issues.push(`⚠️ ${stuck.length} упр. без прогресса`);
  if(nutrition.daysWithoutVeg >= 3) issues.push(`🥗 ${nutrition.daysWithoutVeg} дн. без овощей`);
  if(nutrition.avgProtein > 0 && nutrition.avgProtein < 100) issues.push(`🥩 белка ${nutrition.avgProtein} г/день`);
  if(daysSince > 3 && daysSince < 999) issues.push(`📅 ${daysSince} дн. без тренировок`);
  greeting += issues.length > 0
    ? "Что замечаю:\n" + issues.map(i => "• " + i).join("\n")
    : "Всё выглядит хорошо! 💪";
  addAIMsg(greeting.replace(/\n/g, "<br>"), false, false);
  if(db.chatHistory.length > 0) {
    addAIMsg("<hr style='border-color:var(--line);margin:10px 0'>", false, false);
    db.chatHistory.forEach(msg => addAIMsg(msg.content, msg.role === 'user', false));
  }
}

function addAIMsg(text, isUser=false, saveToHistory=true){
  const d = document.createElement('div');
  d.className = `ai-msg ${isUser?'user':'bot'}`;
  d.innerHTML = text;
  $('aiMessages').appendChild(d);
  $('aiMessages').scrollTop = $('aiMessages').scrollHeight;
  if(saveToHistory) {
    db.chatHistory.push({role: isUser ? 'user' : 'assistant', content: text});
    if(db.chatHistory.length > 30) db.chatHistory.shift();
    saveDB();
    if(!isUser) speakLevelReply(text);
  }
}

function quickAsk(text){ $('aiTextInput').value = text; sendAIText(); }

function buildFullContext() {
  let ctx = "Ты — LEVEL AI, центральный управляющий LEVEL. Анализируй доступные данные, предлагай конкретные действия, не ставь медицинских диагнозов и не утверждай, что выполнил действие, если оно не выполнено инструментом. Отвечай кратко, по делу.\n\n";
  ctx += `ПОЛЬЗОВАТЕЛЬ: ${db.profile.name}\n\n`;
  if(window.LevelCore) ctx += window.LevelCore.contextSummary() + "\n\n";
  const daysSince = getDaysSinceLastWorkout();
  ctx += `ТРЕНИРОВКИ (всего ${db.logs.length}):\n`;
  if(daysSince < 999) ctx += `Последняя ${daysSince} дн. назад.\n`;
  db.logs.slice(-10).forEach(l => {
    ctx += `- ${l.date} ${l.exercise}: ${l.sets.map(s => `${s.weight}кг×${s.reps}`).join(', ')}\n`;
  });
  const stuck = analyzeStuckExercises();
  if(stuck.length > 0) {
    ctx += "\nЗАСТРЯВШИЕ УПРАЖНЕНИЯ (нет прогресса 3+ тренировки):\n";
    stuck.forEach(s => ctx += `- ${s.name}: ${s.weight} кг, ${s.sessions} тренировок\n`);
  }
  const balance = analyzeWorkoutBalance();
  ctx += "\nБАЛАНС ГРУПП (14 дней):\n";
  Object.entries(balance).forEach(([g, c]) => ctx += `- ${g}: ${c}\n`);
  const measures = db.measures.slice(-3);
  if(measures.length > 0) {
    ctx += "\nЗАМЕРЫ:\n";
    measures.forEach(m => ctx += `- ${m.date}: вес ${m.weight||'-'} кг${m.chest?`, грудь ${m.chest}`:''}${m.waist?`, талия ${m.waist}`:''}\n`);
  }
  const nutrition = analyzeNutrition();
  if(!nutrition.empty) {
    ctx += `\nПИТАНИЕ (7 дней):\n- Записей: ${nutrition.totalFoods}, дней: ${nutrition.daysTracked}\n- Без овощей: ${nutrition.daysWithoutVeg}\n- Без белка: ${nutrition.daysWithoutProtein}\n- Средние: ${nutrition.avgCal} ккал, белка ${nutrition.avgProtein} г\n`;
  }
  const targets=db.nutritionTargets||{};
  ctx += `\nЦЕЛИ ПИТАНИЯ: ${JSON.stringify(targets)}\n`;
  ctx += `ЦЕЛИ ПОЛЬЗОВАТЕЛЯ: ${JSON.stringify((db.goals||[]).slice(0,20))}\n`;
  ctx += `ВОССТАНОВЛЕНИЕ ЗА ПОСЛЕДНИЕ ДНИ: ${JSON.stringify(Object.entries(db.recovery||{}).sort((a,b)=>b[0].localeCompare(a[0])).slice(0,7))}\n`;
  ctx += "\nПРАВИЛА УПРАВЛЯЮЩЕГО:\n1. Отвечай по делу и опирайся на сохранённые данные.\n2. Разделяй факты, предположения и рекомендации.\n3. Не утверждай, что изменил данные или настройки, если приложение фактически этого не сделало.\n4. Предлагай конкретные действия; опасные, медицинские и необратимые решения не принимай.\n5. Не ставь диагнозы и не выдумывай отсутствующие показатели.\n";
  return ctx;
}

// --- ГОЛОСОВОЕ УПРАВЛЕНИЕ LEVEL AI ---
let levelVoiceRecognition = null;
let levelVoiceActive = false;

function setVoiceReplies(enabled){
  db.aiSettings = db.aiSettings || {};
  db.aiSettings.voiceReplies = !!enabled;
  saveDB();
  if(!enabled) stopVoiceOutput();
  toast(enabled ? 'Озвучивание ответов включено' : 'Озвучивание ответов выключено');
}

function stopVoiceOutput(){
  if('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function speakLevelReply(htmlText){
  if(!db.aiSettings?.voiceReplies || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return;
  const plain = String(htmlText || '').replace(/<br\s*\/?\s*>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim();
  if(!plain) return;
  stopVoiceOutput();
  const utterance = new SpeechSynthesisUtterance(plain.slice(0,1800));
  utterance.lang = 'ru-RU';
  utterance.rate = 1;
  utterance.pitch = 1;
  window.speechSynthesis.speak(utterance);
}

function startVoiceInput(){
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = $('voiceInputBtn');
  const status = $('voiceInputStatus');
  if(levelVoiceActive && levelVoiceRecognition){ levelVoiceRecognition.stop(); return; }
  if(!Recognition){
    if(status) status.textContent = 'Голосовой ввод не поддерживается этим браузером';
    toast('Голосовой ввод недоступен. Используй Chrome или вводи текстом.');
    return;
  }
  try {
    const recognition = new Recognition();
    levelVoiceRecognition = recognition;
    recognition.lang = 'ru-RU';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      levelVoiceActive = true;
      if(button){button.classList.add('listening');button.setAttribute('aria-pressed','true');button.textContent='■';}
      if(status) status.textContent = 'Слушаю… говори после сигнала браузера';
    };
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if(transcript && $('aiTextInput')){
        $('aiTextInput').value = transcript.trim();
        $('aiTextInput').focus();
        if(status) status.textContent = 'Речь распознана. Проверь текст и нажми отправить.';
      }
    };
    recognition.onerror = event => {
      if(status) status.textContent = event.error === 'not-allowed' ? 'Нет разрешения на микрофон' : 'Не удалось распознать речь';
      if(event.error !== 'no-speech') toast('Проверь разрешение на микрофон.');
    };
    recognition.onend = () => {
      levelVoiceActive = false;
      if(button){button.classList.remove('listening');button.setAttribute('aria-pressed','false');button.textContent='🎙';}
      if(status && status.textContent === 'Слушаю… говори после сигнала браузера') status.textContent = 'Голосовой ввод завершён';
      levelVoiceRecognition = null;
    };
    recognition.start();
  } catch(error) {
    levelVoiceActive = false;
    if(status) status.textContent = 'Не удалось запустить микрофон';
    toast('Не удалось запустить голосовой ввод.');
  }
}

async function sendAIText(){
  const txt = $('aiTextInput').value.trim();
  if(!txt) return;
  $('aiTextInput').value = "";
  addAIMsg(txt, true);
  const localCommand = window.LevelCore?.handleCommand(txt);
  if(localCommand?.handled) {
    addAIMsg(escapeHTML(localCommand.reply).replace(/\n/g, '<br>'));
    return;
  }
  const thinkingDiv = document.createElement('div');
  thinkingDiv.className = 'ai-msg bot';
  thinkingDiv.textContent = "Анализирую... ⏳";
  $('aiMessages').appendChild(thinkingDiv);
  $('aiMessages').scrollTop = $('aiMessages').scrollHeight;
  if(!aiIsConfigured()) {
    $('aiMessages').removeChild(thinkingDiv);
    return addAIMsg("⚠️ Настрой AI: подключи сервер или добавь локальный API-ключ в Профиле.");
  }
  try {
    const messages = [
      { role: "system", content: buildFullContext() },
      ...db.chatHistory.slice(-8),
      { role: "user", content: txt }
    ];
    let answer;
    if(window.LevelCore?.runAgent) {
      answer = await window.LevelCore.runAgent(txt, callAI, buildFullContext());
    } else {
      const data = await callAI(messages, { max_tokens: 600 });
      if(data.error) throw new Error(data.error.message);
      answer = data.choices?.[0]?.message?.content || 'AI вернул пустой ответ.';
    }
    $('aiMessages').removeChild(thinkingDiv);
    addAIMsg(escapeHTML(answer).replace(/\n/g, '<br>'));
  } catch(err) {
    $('aiMessages').removeChild(thinkingDiv);
    addAIMsg("❌ Ошибка: " + err.message);
  }
}

async function handleAIImage(input){
  if(!input.files || !input.files[0]) return;
  const file = input.files[0]; const reader = new FileReader();
  reader.onload = async (e) => {
    const base64 = e.target.result;
    addAIMsg(`<img src="${base64}" style="max-width:100%;border-radius:10px;margin-top:5px">`, true, false);
    addAIMsg("Смотрю на фото... ⏳", false, false);
    if(!aiIsConfigured()){
      $('aiMessages').lastChild.remove();
      return addAIMsg("⚠️ Настрой AI в Профиле: сервер или локальный API-ключ.");
    }
    try {
      const data = await callAI([{
        role: "user",
        content: [
          { type: "text", text: "Analyze this food. Reply STRICTLY with JSON: {\"name\": \"Name\", \"calories\": 000, \"protein\": 00, \"fat\": 00, \"carbs\": 00}. No markdown." },
          { type: "image_url", image_url: { url: base64 } }
        ]
      }], { max_tokens: 100 });
      if(data.error) throw new Error(data.error.message);
      const text = data.choices[0].message.content.trim().replace(/```json/g, '').replace(/```/g, '');
      const food = JSON.parse(text);
      if(!food || !food.name) throw new Error('Не удалось распознать блюдо.');
      for(const key of ['calories','protein','fat','carbs']) food[key] = Math.max(0, Number(food[key]) || 0);
      food.name = String(food.name).slice(0,120);
      db.foods.push({ id: Date.now(), date: today(), name: food.name, calories: food.calories, protein: food.protein, fat: food.fat, carbs: food.carbs });
      saveDB();
      $('aiMessages').lastChild.remove();
      let comment = `✅ <b>${escapeHTML(food.name)}</b><br>🔥 ${food.calories} ккал<br>🥩 Б: ${food.protein}г · 🥑 Ж: ${food.fat}г · 🍚 У: ${food.carbs}г<br><br>Записано!`;
      const vegKeywords = ['овощ', 'салат', 'помидор', 'огурец', 'брокколи', 'морковь', 'перец', 'капуст', 'шпинат', 'зелень'];
      const isVeg = vegKeywords.some(k => food.name.toLowerCase().includes(k));
      if(!isVeg && db.aiSettings.nutrition) {
        const nutrition = analyzeNutrition();
        if(nutrition.daysWithoutVeg >= 2) comment += `<br><br>💡 ${nutrition.daysWithoutVeg} дн. без овощей. Добавь салат.`;
      }
      addAIMsg(comment);
    } catch(err) {
      $('aiMessages').lastChild.remove();
      addAIMsg("❌ Ошибка: " + err.message);
    }
  };
  reader.readAsDataURL(file);
}

function saveAIKey(){ db.apiKey = $('openaiKey').value.trim(); saveDB(); toast("Ключ сохранён"); }

async function triggerPostWorkoutAI(exerciseName) {
  if(!db.aiSettings.postWorkout) return;
  const stuck = analyzeStuckExercises();
  const isStuck = stuck.find(s => s.name === exerciseName);
  if(isStuck) toast(`AI: застой в ${exerciseName} (${isStuck.weight} кг × ${isStuck.sessions} тр.)`);
}

// --- PUSH (после деплоя) ---
async function enablePush() {
  if(!CONFIG.pushReady) return requestNotificationPermission();
  if(!('serviceWorker' in navigator) || !('PushManager' in window)) return toast("Push не поддерживается");
  const permission = await Notification.requestPermission();
  if(permission !== 'granted') return toast("Разрешение отклонено");
  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(CONFIG.vapidKey)
    });
    const pushResponse = await fetch(`${CONFIG.serverUrl.replace(/\/$/, "")}/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription, userId: db.profile.id || (db.profile.id = `level-${Date.now()}`), preferences: db.aiSettings })
    });
    if(!pushResponse.ok) throw new Error(`Сервер push: HTTP ${pushResponse.status}`);
    saveDB();
    toast("🔔 Push подписка сохранена на сервере!");
  } catch(err) { toast("Ошибка: " + err.message); }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function testPushLocally() {
  if(!('Notification' in window)) return toast("Не поддерживается");
  if(Notification.permission !== 'granted') return toast("Сначала включи уведомления");
  if(navigator.serviceWorker.controller) {
    navigator.serviceWorker.ready.then(reg => {
      reg.showNotification("LEVEL — Тест", { body: "Так будет выглядеть push!" });
    });
  } else {
    new Notification("LEVEL", { body: "Уведомления работают!" });
  }
}
let timerSec = 0;
function openTimer(sec){ $('timerModal').classList.add('open'); if(sec) startTimer(sec); }
function closeTimer(){ $('timerModal').classList.remove('open'); clearInterval(timerInterval); }
function startTimer(sec){
  clearInterval(timerInterval); timerSec = sec; updateTimer();
  timerInterval = setInterval(() => {
    timerSec--; updateTimer();
    if(timerSec <= 0){ clearInterval(timerInterval); $('timerClock').textContent = "ГОТОВО"; $('timerClock').style.color = "var(--green)"; if(navigator.vibrate) navigator.vibrate([300,100,300]); }
  }, 1000);
}
function updateTimer(){
  const m = Math.floor(timerSec/60), s = timerSec%60;
  $('timerClock').textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  $('timerClock').style.color = "var(--orange)";
}
function saveFood(){
  const name = $('foodName').value.trim(); if(!name) return toast("Введи название");
  const values = ['foodCalories','foodProtein','foodFat','foodCarbs'].map(id=>Number($(id).value)||0);
  if(values.some(v=>v<0)) return toast('Значения не могут быть отрицательными');
  db.foods.push({ id:Date.now(), date:today(), name, meal:$('foodMeal')?.value||'Перекус', calories:values[0], protein:values[1], fat:values[2], carbs:values[3] });
  saveDB(); ['foodName','foodCalories','foodProtein','foodFat','foodCarbs'].forEach(id=>{ if($(id)) $(id).value=''; }); renderFoods(); toast("Добавлено");
}
function loadNutritionTargets(){
  const t=db.nutritionTargets||{};
  [['targetCalories','calories'],['targetProtein','protein'],['targetFat','fat'],['targetCarbs','carbs']].forEach(([id,key])=>{if($(id)) $(id).value=t[key]||'';});
}
function saveNutritionTargets(){
  db.nutritionTargets={calories:num('targetCalories'),protein:num('targetProtein'),fat:num('targetFat'),carbs:num('targetCarbs')};
  saveDB();renderFoods();toast('Нормы питания сохранены');
}
function renderFoods(){
  const todayFood = db.foods.filter(f=>f.date===today());
  const total = todayFood.reduce((a,f)=>({cal:a.cal+(Number(f.calories)||0), p:a.p+(Number(f.protein)||0), fat:a.fat+(Number(f.fat)||0), carbs:a.carbs+(Number(f.carbs)||0)}), {cal:0,p:0,fat:0,carbs:0});
  $('foodTotals').innerHTML = `<div class="big">${Math.round(total.cal)} ккал</div><div class="small">Белки: ${total.p.toFixed(1)} г · Жиры: ${total.fat.toFixed(1)} г · Углеводы: ${total.carbs.toFixed(1)} г</div><div class="small muted">Записей сегодня: ${todayFood.length}</div>`;
  const t=db.nutritionTargets||{};
  const rows=[['Калории',total.cal,t.calories,'ккал'],['Белки',total.p,t.protein,'г'],['Жиры',total.fat,t.fat,'г'],['Углеводы',total.carbs,t.carbs,'г']];
  $('nutritionProgress').innerHTML=rows.filter(r=>Number(r[2])>0).map(([label,value,target,unit])=>{const pct=Math.min(100,Math.round(value/target*100));return `<div class="nutrition-target-row"><div class="between small"><span>${label}</span><b>${Math.round(value*10)/10} / ${target} ${unit}</b></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;}).join('')||'<div class="small muted">Задай личные нормы, чтобы видеть выполнение целей.</div>';
  const meals=['Завтрак','Обед','Ужин','Перекус'];
  $('mealBreakdown').innerHTML=meals.map(meal=>{const items=todayFood.filter(f=>(f.meal||'Перекус')===meal);const kcal=items.reduce((sum,f)=>sum+(Number(f.calories)||0),0);return `<div class="between small meal-line"><span>${meal} · ${items.length} записей</span><b>${Math.round(kcal)} ккал</b></div>`;}).join('');
}

function renderTrainingSummary(){
  const logs=db.logs||[], dates=[...new Set(logs.map(x=>x.date))];
  const now=new Date(); const weekStart=new Date(now); weekStart.setDate(now.getDate()-6); weekStart.setHours(0,0,0,0);
  const weekLogs=logs.filter(x=>{const d=new Date(`${x.date}T00:00:00`);return d>=weekStart&&d<=now;});
  const volume=logs.reduce((sum,l)=>sum+(l.sets||[]).reduce((v,set)=>v+(Number(set.weight)||0)*(Number(set.reps)||0),0),0);
  const weekVolume=weekLogs.reduce((sum,l)=>sum+(l.sets||[]).reduce((v,set)=>v+(Number(set.weight)||0)*(Number(set.reps)||0),0),0);
  const exercises=new Set(logs.map(l=>l.exercise)).size;
  $('trainingSummary').innerHTML=[['Тренировочных дней',dates.length],['За 7 дней',weekLogs.length],['Упражнений',exercises],['Общий тоннаж',`${Math.round(volume).toLocaleString('ru-RU')} кг`],['Тоннаж за 7 дней',`${Math.round(weekVolume).toLocaleString('ru-RU')} кг`],['Записей подходов',logs.reduce((n,l)=>n+(l.sets||[]).length,0)]].map(([label,value])=>`<div class="tile"><div class="metric">${label}</div><b>${value}</b></div>`).join('');
  $('trainingSummaryHint').textContent=logs.length?'Тоннаж — сумма вес × повторения по сохранённым подходам.':'Сохрани первую тренировку, чтобы здесь появилась статистика.';
}
function renderGoals(){
  const active=db.goals.filter(g=>!g.completed);
  $('goalCount').textContent=`${active.length} активных`;
  $('goalsList').innerHTML=db.goals.length?db.goals.map(g=>`<div class="goal-item"><div class="between"><b>${escapeHTML(g.name)}</b><span class="pill">${g.completed?'Выполнена':'В работе'}</span></div><div class="small muted">Цель: ${g.target?escapeHTML(g.target):'без числового значения'} ${escapeHTML(g.unit||'')}${g.deadline?' · до '+new Date(g.deadline+'T00:00:00').toLocaleDateString('ru-RU'):''}</div><div class="row" style="margin-top:8px"><button class="btn smallbtn" onclick="toggleGoal(${g.id})">${g.completed?'Вернуть':'Выполнено'}</button><button class="btn danger smallbtn" onclick="deleteGoal(${g.id})">Удалить</button></div></div>`).join(''):'<div class="empty">Пока нет целей. Добавь первую — большую или маленькую.</div>';
}
function addGoal(){
  const name=$('goalName').value.trim(),target=Number($('goalTarget').value)||0,unit=$('goalUnit').value.trim(),deadline=$('goalDeadline').value;
  if(!name)return toast('Напиши название цели');
  db.goals.push({id:Date.now(),name,target,unit,deadline,createdAt:today(),completed:false});saveDB();
  ['goalName','goalTarget','goalUnit','goalDeadline'].forEach(id=>$(id).value='');renderGoals();toast('Цель добавлена');
}
function toggleGoal(id){const g=db.goals.find(x=>x.id===id);if(!g)return;g.completed=!g.completed;g.completedAt=g.completed?today():null;saveDB();renderGoals();}
function deleteGoal(id){showCustomModal('Удалить эту цель?','',false,()=>{db.goals=db.goals.filter(g=>g.id!==id);saveDB();renderGoals();toast('Цель удалена');});}
function saveRecovery(){
  const mood=Number($('recoveryMood').value)||0,fatigue=Number($('recoveryFatigue').value)||0,note=$('recoveryNote').value.trim();
  if(!mood&&!fatigue&&!note)return toast('Заполни хотя бы одно поле');
  db.recovery[today()]={mood,fatigue,note,updatedAt:new Date().toISOString()};saveDB();renderRecovery();toast('Состояние сохранено');
}
function renderRecovery(){
  const entry=db.recovery?.[today()]||{};
  $('recoveryMood').value=entry.mood||'';$('recoveryFatigue').value=entry.fatigue||'';$('recoveryNote').value=entry.note||'';
  const days=Object.keys(db.recovery||{}).sort((a,b)=>b.localeCompare(a)).slice(0,5);
  $('recoveryHistory').innerHTML=days.length?'Последние отметки: '+days.map(d=>{const r=db.recovery[d];return `${new Date(d+'T00:00:00').toLocaleDateString('ru-RU')}: самочувствие ${r.mood||'—'}/5, усталость ${r.fatigue||'—'}/5`;}).join(' · '):'История восстановления пока пуста.';
}

function saveMeasures(){
  const weight = Number($('m_weight').value), chest = Number($('m_chest').value), waist = Number($('m_waist').value), hips = Number($('m_hips').value);
  if(!weight && !chest && !waist && !hips) return toast("Введи параметр");
  db.measures.push({ date: today(), weight, chest, waist, hips }); saveDB(); toast("Замер сохранён"); drawWeightGraph();
  $('m_weight').value = ""; $('m_chest').value = ""; $('m_waist').value = ""; $('m_hips').value = "";
}
function drawWeightGraph(){
  const canvas = $('weightCanvas'); if(!canvas) return;
  const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height);
  const data = db.measures.filter(m => m.weight > 0).sort((a,b) => a.date.localeCompare(b.date));
  if(data.length < 2) { ctx.fillStyle = "#aab4c2"; ctx.font = "14px Arial"; ctx.textAlign = "center"; ctx.fillText("Нужно 2+ замера", canvas.width/2, canvas.height/2); return; }
  const maxW = Math.max(...data.map(d => d.weight)), minW = Math.min(...data.map(d => d.weight)), range = maxW - minW || 1;
  const padding = 40, w = canvas.width - padding * 2, h = canvas.height - padding * 2;
  ctx.strokeStyle = "#364150"; ctx.beginPath(); ctx.moveTo(padding, padding); ctx.lineTo(padding, canvas.height - padding); ctx.lineTo(canvas.width - padding, canvas.height - padding); ctx.stroke();
  ctx.strokeStyle = "#ff7a1a"; ctx.lineWidth = 3; ctx.beginPath();
  data.forEach((d, i) => {
    const x = padding + (i / (data.length - 1)) * w, y = canvas.height - padding - ((d.weight - minW) / range) * h;
    if(i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  data.forEach((d, i) => {
    const x = padding + (i / (data.length - 1)) * w, y = canvas.height - padding - ((d.weight - minW) / range) * h;
    ctx.fillStyle = "#ff7a1a"; ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = "12px Arial"; ctx.textAlign = "center"; ctx.fillText(d.weight + " кг", x, y - 10);
  });
}
function renderPRs(){
  const prs = {}; db.logs.forEach(l => l.sets.forEach(s => { if(!prs[l.exercise] || s.weight > prs[l.exercise]) prs[l.exercise] = s.weight; }));
  $('personalRecords').innerHTML = Object.entries(prs).map(([name, w]) => `<div class="between" style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${name}</b> <span class="orange" style="font-weight:bold">${w} кг</span></div>`).join("") || "Нет рекордов";
}
function renderHistory(){
  const grouped = {}; db.logs.forEach(l => { if(!grouped[l.date]) grouped[l.date] = []; grouped[l.date].push(l); });
  const sorted = Object.keys(grouped).sort((a,b) => b.localeCompare(a));
  const sessionCards=(db.workoutSessions||[]).slice().sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt))).map(x=>`<div class="card workout-history-card"><div class="between"><b>${escapeHTML(x.title)}</b><span class="pill">${x.status==='completed'?'Завершена':'Завершена досрочно'}</span></div><div class="small muted">${new Date(x.startedAt).toLocaleDateString('ru-RU')} · ${formatSessionElapsed(x.startedAt,x.endedAt)}</div><div class="workout-history-stats"><span>${x.exerciseCount||0} упражнений</span><span>${x.setCount||0} подходов</span><span>${(x.volume||0).toLocaleString('ru-RU')} кг объём</span></div></div>`).join('');
  $('historyList').innerHTML = sessionCards + sorted.map(date => `<div class="card"><h3>${new Date(date).toLocaleDateString('ru-RU')}</h3>${grouped[date].map(l => `<div class="listitem"><b>${l.exercise}</b><div class="small muted">${l.sets.map(s=>`${s.weight}кг×${s.reps}`).join(' · ')}</div></div>`).join('')}</div>`).join("") || "<div class='empty'>История пуста</div>";
}
function saveSleep(){
  const hours = Number($('sleepHours')?.value);
  if(!Number.isFinite(hours) || hours < 0 || hours > 24) return toast("Укажи сон от 0 до 24 часов");
  const day = today();
  if(!db.profile.daily[day]) db.profile.daily[day] = {};
  db.profile.daily[day].sleep = Math.round(hours * 10) / 10;
  saveDB(); renderHome(); toast("Данные сна сохранены");
}

function saveSmokeSettings(){
  db.profile.smoke.date = $('smokeDate').value; saveDB();
  const days = db.profile.smoke.date ? Math.floor((new Date().setHours(0,0,0,0) - new Date(`${db.profile.smoke.date}T00:00:00`).getTime()) / 86400000) : 0;
  $('smokeDays').textContent = days > 0 ? days : 0;
}
function renderHealth(){ $('smokeDate').value = db.profile.smoke.date || ''; const days = db.profile.smoke.date ? Math.max(0, Math.floor((new Date().setHours(0,0,0,0) - new Date(`${db.profile.smoke.date}T00:00:00`).getTime()) / 86400000)) : 0; $('smokeDays').textContent = days; }
function saveCardio(){ db.cardio.push({date:today(), minutes:num('cardioMinutes'), distance:num('cardioDistance')}); saveDB(); toast("Кардио сохранено"); $('cardioMinutes').value=""; $('cardioDistance').value=""; }
function exportCSV(){
  let csv = "Дата,Упражнение,Вес,Повторы\n"; db.logs.forEach(l => l.sets.forEach(s => { csv += `${l.date},${l.exercise},${s.weight},${s.reps}\n`; }));
  downloadBlob(new Blob(['\ufeff'+csv], {type:'text/csv;charset=utf-8'}), 'level_logs.csv');
}
function downloadBlob(blob, filename){ const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); }
function exportJSON(){ downloadBlob(new Blob([JSON.stringify(db,null,2)], {type:'application/json'}), 'level_backup.json'); }
function importJSONFile(input){
  const file=input.files?.[0]; if(!file) return;
  const reader=new FileReader();
  reader.onload=()=>{ try {
    const imported=JSON.parse(reader.result);
    if(!imported || typeof imported!=='object' || !imported.profile || !Array.isArray(imported.logs)) throw new Error('Файл не похож на резервную копию LEVEL');
    showCustomModal('Заменить текущие данные резервной копией?', '', false, ()=>{
      db=imported; db.profile.smoke=db.profile.smoke||{}; db.profile.daily=db.profile.daily||{};
      for(const key of ['logs','measures','foods','cardio','programs','workoutSessions']) if(!Array.isArray(db[key])) db[key]=[];
      if(!Array.isArray(db.goals)) db.goals=[];
      if(!db.nutritionTargets || typeof db.nutritionTargets!=='object') db.nutritionTargets={calories:0,protein:0,fat:0,carbs:0};
      if(!db.recovery || typeof db.recovery!=='object') db.recovery={};
      db.aiSettings=db.aiSettings||{digest:true,notifications:true,postWorkout:true,nutrition:true};
      if(typeof db.aiSettings.voiceReplies!=='boolean') db.aiSettings.voiceReplies=false;
      saveDB(); renderHome(); toast('Резервная копия восстановлена'); input.value='';
    });
  } catch(error){ toast('Ошибка импорта: '+error.message); input.value=''; } };
  reader.readAsText(file);
}
function saveProfile(){ db.profile.name = $('profileName').value; saveDB(); toast("Сохранено"); }
function saveDB(){
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)); return true; }
  catch(error){ console.error('LEVEL: не удалось сохранить данные', error); toast('Не удалось сохранить: память браузера заполнена'); return false; }
}

renderHome();
showPage('home');
loadAISettings();
checkDailyNotification();
setInterval(() => checkDailyNotification(), 60 * 60 * 1000);