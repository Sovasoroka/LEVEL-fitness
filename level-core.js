/* LEVEL CORE 1.8 — автономное локальное ядро наблюдения, памяти, предложений и безопасного управления.
   Не заменяет приложение. Все операции выполняются через белый список действий. */
(function () {
  'use strict';

  const VERSION = '1.8.0';
  const MAX_INSIGHTS = 12;
  const MAX_ACTIVITY = 40;
  const MAX_ACTIONS = 20;
  const DAY_MS = 86400000;

  function ensureState() {
    if (!db.core || typeof db.core !== 'object') db.core = {};
    const defaults = {
      enabled: true, proactive: true, lastAnalysisAt: null, lastAnalysisDate: null,
      insights: [], memory: [], pendingActions: [], dismissed: [], activity: [],
      plans: [], tasks: [], lastSnapshotFingerprint: null, lastProactiveDate: null, initializedAt: null
    };
    for (const [key, value] of Object.entries(defaults)) {
      if (db.core[key] === undefined) db.core[key] = Array.isArray(value) ? [] : value;
    }
    for (const key of ['insights','memory','pendingActions','dismissed','activity','plans','tasks']) {
      if (!Array.isArray(db.core[key])) db.core[key] = [];
    }
    return db.core;
  }

  function dateKey(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  function parseDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
    const [y,m,d] = value.split('-').map(Number);
    const date = new Date(y,m-1,d);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  function daysBetween(a,b) {
    const da=parseDay(a), dbb=parseDay(b);
    if(!da||!dbb) return null;
    da.setHours(12,0,0,0); dbb.setHours(12,0,0,0);
    return Math.round((dbb.getTime()-da.getTime())/DAY_MS);
  }
  function todayKey(){ return typeof today==='function' ? today() : dateKey(new Date()); }
  function recentDayKeys(count) {
    const keys=[], now=new Date();
    for(let i=0;i<count;i++) keys.push(dateKey(new Date(now.getFullYear(),now.getMonth(),now.getDate()-i)));
    return keys;
  }
  function logActivity(title, detail='') {
    const state=ensureState();
    state.activity.unshift({id:`evt_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,title:String(title).slice(0,100),detail:String(detail).slice(0,240),at:new Date().toISOString()});
    state.activity=state.activity.slice(0,MAX_ACTIVITY);
    if(typeof saveDB==='function') saveDB();
  }
  function collectSnapshot() {
    const state=ensureState(), today=todayKey(), keys7=recentDayKeys(7), keys14=recentDayKeys(14);
    const logs=Array.isArray(db.logs)?db.logs:[], foods=Array.isArray(db.foods)?db.foods:[], measures=Array.isArray(db.measures)?db.measures:[], cardio=Array.isArray(db.cardio)?db.cardio:[];
    const daily=db.profile?.daily||{};
    const workoutDates=[...new Set(logs.map(x=>x.date).filter(Boolean))].sort();
    const lastWorkoutDate=workoutDates.at(-1)||null;
    const daysSinceWorkout=lastWorkoutDate?daysBetween(lastWorkoutDate,today):null;
    const workouts7=logs.filter(x=>keys7.includes(x.date)), workouts14=logs.filter(x=>keys14.includes(x.date));
    const foods7=foods.filter(x=>keys7.includes(x.date)), foodDays=new Set(foods7.map(x=>x.date));
    const sleepEntries=keys7.map(day=>({day,hours:Number(daily[day]?.sleep)})).filter(x=>Number.isFinite(x.hours)&&x.hours>0&&x.hours<=24);
    const avgSleep=sleepEntries.length?sleepEntries.reduce((sum,x)=>sum+x.hours,0)/sleepEntries.length:null;
    const calories7=foods7.reduce((sum,x)=>sum+(Number(x.calories)||0),0), protein7=foods7.reduce((sum,x)=>sum+(Number(x.protein)||0),0);
    const trackedFoodDays=foodDays.size, avgCalories=trackedFoodDays?calories7/trackedFoodDays:null, avgProtein=trackedFoodDays?protein7/trackedFoodDays:null;
    const lastMeasures=measures.filter(x=>x.date).sort((a,b)=>a.date.localeCompare(b.date)).slice(-5);
    const stepTotal7=keys7.reduce((sum,day)=>sum+(Number(daily[day]?.steps)||0),0);
    const cardioMinutes7=cardio.filter(x=>keys7.includes(x.date)).reduce((sum,x)=>sum+(Number(x.minutes)||0),0);
    return {
      date:today, profileName:db.profile?.name||'Атлет', workoutsTotal:logs.length, workouts7:workouts7.length, workouts14:workouts14.length,
      lastWorkoutDate,daysSinceWorkout,foods7:foods7.length,trackedFoodDays,avgCalories:avgCalories===null?null:Math.round(avgCalories),
      avgProtein:avgProtein===null?null:Math.round(avgProtein),sleepEntries:sleepEntries.length,avgSleep:avgSleep===null?null:Math.round(avgSleep*10)/10,
      stepTotal7,cardioMinutes7,latestWeight:lastMeasures.length?Number(lastMeasures.at(-1).weight)||null:null,
      measuresCount:measures.length,programsCount:Array.isArray(db.programs)?db.programs.length:0,
      pendingActions:state.pendingActions.filter(x=>x.status==='pending').length
    };
  }
  function buildInsights(s) {
    const out=[], add=(id,level,title,detail,recommendation)=>out.push({id,level,title,detail,recommendation,date:s.date});
    if(s.workoutsTotal===0) add('no-workout-history','info','Пока нет истории тренировок','Когда появятся первые записи, я смогу отслеживать нагрузку и динамику.','Начни с комфортной тренировки и сохрани результаты.');
    else if(s.daysSinceWorkout!==null&&s.daysSinceWorkout>=7) add('workout-gap','warn','Давно не было записей о тренировках',`Последняя сохранённая тренировка: ${s.daysSinceWorkout} дн. назад. Это не доказывает отсутствие активности.`,'Если был перерыв, возвращайся постепенно и начни с умеренной нагрузки.');
    else if(s.workouts7>=2) add('workout-rhythm','good','Тренировочная активность есть',`За последние 7 дней сохранено ${s.workouts7} записей упражнений.`,'Следи за восстановлением и качеством выполнения.');
    if(s.avgSleep!==null&&s.sleepEntries>=2&&s.avgSleep<6.5) add('sleep-low','warn','Сон ниже желательного уровня',`Среднее по ${s.sleepEntries} внесённым записям — ${s.avgSleep} ч.`,'По возможности стабилизируй режим сна. Оценка основана только на внесённых данных.');
    else if(s.sleepEntries===0) add('sleep-data-missing','info','Недостаточно данных о сне','За последние 7 дней нет записей сна.','Добавь несколько измерений, чтобы оценить тенденцию.');
    if(s.trackedFoodDays>=3&&s.avgProtein!==null&&s.avgProtein<60) add('protein-data','info','Низкое среднее количество записанного белка',`По внесённым данным — около ${s.avgProtein} г в день.`,'Проверь полноту дневника и свои цели; не делай выводов по неполным записям.');
    else if(s.foods7===0) add('nutrition-data-missing','info','Дневник питания пока пуст','Нет записей питания за последние 7 дней.','Добавляй еду в течение дня для более точного анализа.');
    if(s.workouts7===0&&s.cardioMinutes7===0&&s.stepTotal7===0) add('activity-data-missing','info','Мало данных об активности','За последние 7 дней нет записей тренировок, кардио или шагов.','Проверь, сохраняются ли данные в нужных разделах.');
    if(s.measuresCount===0) add('measurements-missing','info','Нет замеров прогресса','Пока не сохранено ни одного замера тела.','Добавь стартовые показатели, если хочешь отслеживать изменения.');
    if(!out.length) add('steady-state','good','Критичных сигналов по доступным данным нет','В сохранённых данных сейчас нет явных поводов для предупреждения.','Продолжай вести записи — выводы станут точнее.');
    return out;
  }
  function addSuggestedActions(snapshot, insights) {
    const state=ensureState(), pending=state.pendingActions.filter(x=>x.status==='pending');
    const exists=type=>state.pendingActions.some(x=>x.type===type&&x.createdAt?.slice(0,10)===snapshot.date);
    if(snapshot.daysSinceWorkout!==null&&snapshot.daysSinceWorkout>=7&&!exists('prepare_plan')) {
      proposeAction('Подготовить план возвращения к тренировкам','Создам мягкий черновик на основе последней активности. Действующая программа не изменится.','prepare_plan',{reason:'workout_gap'});
    }
    if(snapshot.foods7===0&&!exists('navigate')&&!state.dismissed.some(x=>x.id==='nutrition-prompt'&&x.date===snapshot.date)) {
      proposeAction('Открыть дневник питания','Перейду в раздел питания, чтобы можно было внести сегодняшние записи.','navigate',{page:'nutrition'});
    }
  }
  function persistAnalysis(insights,snapshot) {
    const state=ensureState(), old=new Map(state.insights.map(x=>[x.id,x]));
    const merged=insights.map(x=>({...x,firstSeen:old.get(x.id)?.firstSeen||new Date().toISOString()}));
    state.insights=merged.slice(0,MAX_INSIGHTS); state.lastAnalysisAt=new Date().toISOString(); state.lastAnalysisDate=todayKey();
    const fingerprint=JSON.stringify({...snapshot,pendingActions:undefined});
    if(state.lastSnapshotFingerprint&&state.lastSnapshotFingerprint!==fingerprint) logActivity('Показатели обновились','Обнаружены изменения в сохранённых данных. Анализ обновлён.');
    state.lastSnapshotFingerprint=fingerprint;
    if(typeof saveDB==='function') saveDB();
    return state;
  }
  function analyze(force) {
    const state=ensureState(), snapshot=collectSnapshot();
    if(!state.enabled) return {snapshot,insights:[],disabled:true};
    const insights=buildInsights(snapshot); persistAnalysis(insights,snapshot);
    if(state.proactive) addSuggestedActions(snapshot,insights);
    renderPanel();
    if(force&&typeof toast==='function') toast('LEVEL CORE: анализ обновлён');
    return {snapshot,insights};
  }
  function esc(v){return typeof escapeHTML==='function'?escapeHTML(v):String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
  function formatTime(value){const d=new Date(value);return Number.isNaN(d.getTime())?'':d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});}
  function renderPanel() {
    const panel=document.getElementById('levelCorePanel'); if(!panel)return;
    const state=ensureState(),s=collectSnapshot(),insights=state.insights.length?state.insights:buildInsights(s);
    const status=document.getElementById('levelCoreStatus'),summary=document.getElementById('levelCoreSummary'),list=document.getElementById('levelCoreInsights');
    if(status) status.textContent=state.enabled?(state.proactive?'НАБЛЮДАЮ':'АНАЛИЗ ВКЛЮЧЁН'):'ПАУЗА';
    if(summary){const last=state.lastAnalysisAt?formatTime(state.lastAnalysisAt):'ещё не проводился';summary.textContent=`${s.profileName}, я отслеживаю доступные данные. Тренировок за 7 дней: ${s.workouts7}; записей питания: ${s.foods7}; сон: ${s.avgSleep===null?'нет данных':s.avgSleep+' ч в среднем'}. Последний анализ: ${last}.`;}
    if(list) list.innerHTML=insights.slice(0,3).map(x=>`<div class="level-core-insight ${x.level==='good'?'good':x.level==='warn'?'warn':''}"><b>${esc(x.title)}</b><br>${esc(x.detail)}<br><span class="muted">Рекомендация: ${esc(x.recommendation)}</span></div>`).join('');
    const pending=state.pendingActions.filter(x=>x.status==='pending');
    const pendingCount=document.getElementById('levelPendingCount'),memoryCount=document.getElementById('levelMemoryCount'),planCount=document.getElementById('levelPlanCount');
    if(pendingCount)pendingCount.textContent=pending.length;if(memoryCount)memoryCount.textContent=state.memory.length;if(planCount)planCount.textContent=state.plans.length;
    const mode=document.getElementById('levelAgentMode'); if(mode)mode.textContent=typeof aiIsConfigured==='function'&&aiIsConfigured()?'AI-МОДЕЛЬ ПОДКЛЮЧЕНА':'ЛОКАЛЬНОЕ ЯДРО';
    const toggle=document.getElementById('levelProactiveToggle');if(toggle)toggle.checked=!!state.proactive;
    const actionsEl=document.getElementById('levelPendingActions');
    if(actionsEl) actionsEl.innerHTML=pending.slice(0,5).map(a=>`<div class="level-agent-item"><strong>${esc(a.title)}</strong><p>${esc(a.description)}</p><div class="row"><button class="btn" onclick="LevelCore.approveAction('${esc(a.id)}')">Подтвердить</button><button class="btn secondary" onclick="LevelCore.rejectAction('${esc(a.id)}')">Отклонить</button></div></div>`).join('')||'<div class="level-agent-empty">Нет действий, ожидающих подтверждения.</div>';
    const taskCount=document.getElementById('levelAgentTaskCount');if(taskCount)taskCount.textContent=state.tasks.filter(t=>t.status==='pending').length;
    const tasksEl=document.getElementById('levelAgentTasks');
    if(tasksEl) tasksEl.innerHTML=state.tasks.filter(t=>t.status==='pending').slice(0,4).map(t=>`<div class="level-agent-item"><strong>${esc(t.title)}</strong><p>${esc(t.dueDate==='tomorrow'?'Срок: завтра':t.dueDate==='today'?'Срок: сегодня':'Без срока')}</p><button class="btn secondary" onclick="LevelCore.completeTask('${esc(t.id)}')">Отметить выполненной</button></div>`).join('')||'<div class="level-agent-empty">Активных задач пока нет.</div>';
    const memoryEl=document.getElementById('levelAgentMemory');
    if(memoryEl) memoryEl.innerHTML=state.memory.slice(0,6).map(m=>`<div class="level-agent-item level-agent-memory-item"><div class="level-agent-memory-copy"><strong>${esc(m.category||'заметка')}</strong><p>${esc(m.text)}</p></div><button class="btn secondary" type="button" aria-label="Удалить запись памяти" title="Удалить" onclick="LevelCore.deleteMemory('${esc(m.id)}')">✕</button></div>`).join('')||'<div class="level-agent-empty">Память пока пуста. Добавь предпочтения или цели, которые важно учитывать.</div>';
    const activityEl=document.getElementById('levelAgentActivity');
    if(activityEl) activityEl.innerHTML=state.activity.slice(0,5).map(e=>`<div class="level-agent-event"><b>${esc(e.title)}</b>${e.detail?' — '+esc(e.detail):''}<br>${esc(formatTime(e.at))}</div>`).join('')||'<div class="level-agent-empty">Активность появится после анализа и действий.</div>';
  }
  function contextSummary() {
    const s=collectSnapshot(),state=ensureState();
    const memory=state.memory.slice(0,8).map(x=>`- [${x.category}] ${x.text}`).join('\n');
    return `СВОДКА LEVEL CORE:\n- Тренировок за 7 дней: ${s.workouts7}; последняя: ${s.lastWorkoutDate||'нет данных'}; дней с последней: ${s.daysSinceWorkout??'нет данных'}.\n- Питание: ${s.foods7} записей за 7 дней, дней с записями: ${s.trackedFoodDays}, средний белок по записанным дням: ${s.avgProtein??'нет данных'} г.\n- Сон: ${s.avgSleep??'нет данных'} ч по ${s.sleepEntries} записям.\n- Шаги за 7 дней: ${s.stepTotal7}; кардио: ${s.cardioMinutes7} мин.\n- Последний сохранённый вес: ${s.latestWeight??'нет данных'} кг.\n- Сохранённые заметки памяти пользователя:\n${memory||'Нет заметок.'}\nНе считай отсутствие записи доказательством отсутствия активности. Разделяй факты, предположения и рекомендации.`;
  }
  function openAssistant(){if(typeof openAI==='function')openAI();}
  function handleCommand(raw) {
    const text=String(raw||'').trim(),n=text.toLowerCase().replace(/ё/g,'е');if(!n)return{handled:false};
    const pages=[{keys:['открой level ai','открой ии','открой ассистента','перейди в level ai','открой центральный интеллект'],page:'assistant',label:'LEVEL AI'},{keys:['открой тренировки','покажи тренировки','перейди в тренировки'],page:'workouts',label:'тренировки'},{keys:['открой питание','покажи питание','перейди в питание'],page:'nutrition',label:'питание'},{keys:['открой здоровье','покажи здоровье'],page:'health',label:'здоровье'},{keys:['открой прогресс','покажи прогресс','мои результаты'],page:'progress',label:'прогресс'},{keys:['открой историю','покажи историю'],page:'history',label:'историю'},{keys:['открой профиль','настройки'],page:'profile',label:'профиль'}];
    for(const p of pages)if(p.keys.some(k=>n.includes(k))){if(typeof showPage==='function')showPage(p.page);logActivity('Открыт раздел',p.label);return{handled:true,reply:`Открываю раздел «${p.label}».`};}
    if(/(начни|запусти|стартуй).{0,25}тренировк/.test(n)){if(typeof smartStartWorkout==='function')smartStartWorkout();logActivity('Запуск тренировки','Команда выполнена по запросу пользователя.');return{handled:true,reply:'Открываю рекомендованную тренировку. Проверь план и самочувствие перед началом.'};}
    const sleep=n.match(/(?:запиши|добавь|сохрани|укажи)\s+(?:мне\s+)?сон\s+(\d+(?:[.,]\d+)?)\s*(?:ч|час(?:а|ов)?)?/);
    if(sleep){const h=Number(sleep[1].replace(',','.'));if(!Number.isFinite(h)||h<=0||h>24)return{handled:true,reply:'Укажи продолжительность сна от 0 до 24 часов.'};const day=todayKey();db.profile.daily=db.profile.daily||{};db.profile.daily[day]=db.profile.daily[day]||{};db.profile.daily[day].sleep=Math.round(h*10)/10;if(typeof saveDB==='function')saveDB();if(typeof renderHome==='function')renderHome();logActivity('Записан сон',`${h} ч за ${day}`);return{handled:true,reply:`Записала сон: ${h} ч за ${day}.`};}
    const remember=n.match(/^(?:запомни|сохрани в память|запиши в память)\s*[:,-]?\s*(.+)$/i);
    if(remember){addMemory(remember[1],'предпочтение');return{handled:true,reply:'Сохранила заметку в памяти LEVEL. Её можно будет учитывать в следующих рекомендациях.'};}
    if(/(проанализируй|проведи анализ|оцени мое состояние|как я сегодня|сводка состояния)/.test(n)){const r=analyze(false);const lines=r.insights.slice(0,5).map((x,i)=>`${i+1}. ${x.title}: ${x.detail} Совет: ${x.recommendation}`).join('\n');return{handled:true,reply:`Анализ LEVEL CORE готов.\n\n${lines}\n\nЯ оцениваю только сохранённые данные.`};}
    if(/(подготовь|составь).{0,20}(план|расписание)/.test(n)){const plan=makePlanDraft(/завтра/.test(n)?1:0);return{handled:true,reply:`Подготовила черновик плана и сохранила его в LEVEL CORE.\n\n${plan.text}\n\nПлан не изменяет действующую программу.`};}
    if(/(прогресс|динамик|результат)/.test(n)&&/(покажи|мой|мои|оцени|как)/.test(n)){const s=collectSnapshot();return{handled:true,reply:`Текущая сводка:\n• Тренировок за 7 дней: ${s.workouts7}\n• Всего записей упражнений: ${s.workoutsTotal}\n• Последняя тренировка: ${s.lastWorkoutDate||'нет данных'}\n• Средний сон: ${s.avgSleep??'нет данных'} ч\n• Питание: ${s.foods7} записей за 7 дней\n• Последний вес: ${s.latestWeight??'нет данных'} кг\n\nДля более точной динамики нужны регулярные записи.`};}
    return{handled:false};
  }
  function makePlanDraft(dayOffset=0) {
    const s=collectSnapshot(),lines=[];
    const target=new Date();target.setDate(target.getDate()+Math.max(0,Math.min(7,Number(dayOffset)||0)));
    const targetDate=dateKey(target);
    if(s.daysSinceWorkout===null||s.daysSinceWorkout>=3)lines.push('Физическая активность: при хорошем самочувствии — лёгкая или умеренная тренировка, без попыток компенсировать пропуски.');
    else lines.push('Восстановление: оцени самочувствие после недавней нагрузки; при усталости выбери отдых или прогулку.');
    if(s.avgSleep===null)lines.push('Сон: внеси продолжительность сна, чтобы отслеживать восстановление.');
    else if(s.avgSleep<7)lines.push('Сон: по возможности выдели больше времени на отдых и стабильный режим.');
    if(s.trackedFoodDays===0)lines.push('Питание: начни вести дневник, чтобы рекомендации опирались на фактические данные.');
    else lines.push('Питание: продолжай фиксировать приёмы пищи; средние значения пока относятся только к записанным дням.');
    lines.push('Контроль: не меняй резко нагрузку; ориентируйся на самочувствие и динамику.');
    const item={id:`plan_${Date.now()}`,date:targetDate,title:dayOffset?'План на завтра':'План на сегодня',text:lines.join('\n• '),createdAt:new Date().toISOString(),status:'draft'};
    const state=ensureState();state.plans.unshift(item);state.plans=state.plans.slice(0,20);logActivity('Подготовлен план',item.title);if(typeof saveDB==='function')saveDB();renderPanel();return item;
  }
  function proposeAction(title,description,type,payload) {
    const state=ensureState();
    const item={id:`act_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,title:String(title||'Действие').slice(0,100),description:String(description||'').slice(0,300),type:String(type||'manual'),payload:payload&&typeof payload==='object'?payload:{},status:'pending',createdAt:new Date().toISOString()};
    state.pendingActions.unshift(item);state.pendingActions=state.pendingActions.slice(0,MAX_ACTIONS);if(typeof saveDB==='function')saveDB();renderPanel();return item;
  }
  function approveAction(id) {
    const state=ensureState(),item=state.pendingActions.find(x=>x.id===id&&x.status==='pending');if(!item)return toast('Предложение уже обработано.');
    try {
      // Белый список: произвольный JS/код из payload никогда не исполняется.
      if(item.type==='navigate') {const page=String(item.payload.page||'home');if(!['home','assistant','workouts','nutrition','health','progress','history','profile','library'].includes(page))throw new Error('Неизвестный раздел');if(typeof showPage==='function')showPage(page);}
      else if(item.type==='prepare_plan') makePlanDraft();
      else if(item.type==='start_workout') {if(typeof smartStartWorkout==='function')smartStartWorkout();}
      else throw new Error('Этот тип действия пока не поддерживается.');
      item.status='completed';item.completedAt=new Date().toISOString();logActivity('Предложение выполнено',item.title);if(typeof saveDB==='function')saveDB();renderPanel();toast('Действие выполнено');
    } catch(error){toast(`Не удалось выполнить: ${error.message}`);}
  }
  function rejectAction(id) {
    const state=ensureState(),item=state.pendingActions.find(x=>x.id===id&&x.status==='pending');if(!item)return;
    item.status='rejected';item.completedAt=new Date().toISOString();state.dismissed.push({id:item.type==='navigate'?'nutrition-prompt':item.id,date:todayKey()});state.dismissed=state.dismissed.slice(-60);logActivity('Предложение отклонено',item.title);if(typeof saveDB==='function')saveDB();renderPanel();
  }
  function addMemory(note,category) {
    const value=String(note||'').trim().slice(0,500);if(!value)return false;
    const state=ensureState();state.memory.unshift({id:`mem_${Date.now()}`,category:String(category||'note').slice(0,40),text:value,createdAt:new Date().toISOString()});state.memory=state.memory.slice(0,100);logActivity('Обновлена память',value.slice(0,100));if(typeof saveDB==='function')saveDB();renderPanel();return true;
  }
  function rememberFromPrompt(){if(typeof showCustomModal==='function')showCustomModal('Что мне запомнить?','',true,value=>{if(value&&String(value).trim()){addMemory(value,'заметка');if(typeof toast==='function')toast('Добавлено в память LEVEL');}});else{const value=window.prompt('Что мне запомнить?');if(value)addMemory(value,'заметка');}}
  function getMemory(){return ensureState().memory.slice();}
  function deleteMemory(id){
    const state=ensureState(),before=state.memory.length;
    state.memory=state.memory.filter(item=>item.id!==id);
    if(state.memory.length===before)return false;
    logActivity('Удалена запись памяти','Пользователь удалил сохранённую заметку.');
    if(typeof saveDB==='function')saveDB();renderPanel();
    if(typeof toast==='function')toast('Запись памяти удалена');
    return true;
  }
  function dismissInsight(id){const state=ensureState();state.dismissed.push({id,date:todayKey()});state.dismissed=state.dismissed.slice(-50);state.insights=state.insights.filter(x=>x.id!==id);if(typeof saveDB==='function')saveDB();renderPanel();}
  function setProactive(enabled){const state=ensureState();state.proactive=!!enabled;logActivity(state.proactive?'Автономное наблюдение включено':'Автономное наблюдение приостановлено');if(typeof saveDB==='function')saveDB();renderPanel();}
  // LEVEL 5.7 — безопасный набор инструментов для модели.
  // Модель может выбирать инструменты, но не может выполнять произвольный JavaScript.
  const AGENT_TOOLS = [
    {type:'function',function:{name:'get_level_overview',description:'Получить сводку сохранённых показателей LEVEL и текущие наблюдения.',parameters:{type:'object',properties:{},additionalProperties:false}}},
    {type:'function',function:{name:'get_recent_workouts',description:'Получить последние сохранённые записи упражнений.',parameters:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:10,description:'Сколько последних записей вернуть'}},additionalProperties:false}}},
    {type:'function',function:{name:'get_nutrition_summary',description:'Получить сводку дневника питания за последние 7 дней.',parameters:{type:'object',properties:{},additionalProperties:false}}},
    {type:'function',function:{name:'navigate_to_section',description:'Открыть указанный раздел приложения по прямой просьбе пользователя.',parameters:{type:'object',properties:{page:{type:'string',enum:['home','assistant','workouts','nutrition','health','progress','history','profile','library']}},required:['page'],additionalProperties:false}}},
    {type:'function',function:{name:'record_sleep',description:'Записать продолжительность сна за сегодня, если пользователь прямо попросил это сделать.',parameters:{type:'object',properties:{hours:{type:'number',minimum:0.1,maximum:24}},required:['hours'],additionalProperties:false}}},
    {type:'function',function:{name:'create_plan_draft',description:'Создать черновик плана на сегодня или завтра. Не меняет действующую программу.',parameters:{type:'object',properties:{day:{type:'string',enum:['today','tomorrow']}},required:['day'],additionalProperties:false}}},
    {type:'function',function:{name:'remember_user_note',description:'Сохранить предпочтение или факт в памяти только по явной просьбе пользователя запомнить.',parameters:{type:'object',properties:{note:{type:'string',minLength:1,maxLength:500},category:{type:'string',enum:['предпочтение','цель','ограничение','заметка']}},required:['note'],additionalProperties:false}}},
    {type:'function',function:{name:'propose_level_action',description:'Создать предложение, которое пользователь должен подтвердить перед выполнением.',parameters:{type:'object',properties:{action:{type:'string',enum:['start_workout','prepare_plan','open_nutrition','open_progress']},reason:{type:'string',maxLength:240}},required:['action','reason'],additionalProperties:false}}},
    {type:'function',function:{name:'create_followup_task',description:'Добавить задачу в список LEVEL. Задача не выполняется автоматически.',parameters:{type:'object',properties:{title:{type:'string',minLength:2,maxLength:100},due:{type:'string',enum:['today','tomorrow','none']}},required:['title'],additionalProperties:false}}},
    {type:'function',function:{name:'list_followup_tasks',description:'Показать текущие незавершённые задачи LEVEL.',parameters:{type:'object',properties:{},additionalProperties:false}}}
  ];

  function addTask(title,due='none') {
    const clean=String(title||'').trim().slice(0,100);if(clean.length<2)throw new Error('Название задачи слишком короткое.');
    const state=ensureState(),task={id:`task_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,title:clean,dueDate:['today','tomorrow'].includes(due)?due:'none',status:'pending',createdAt:new Date().toISOString()};
    state.tasks.unshift(task);state.tasks=state.tasks.slice(0,50);logActivity('Добавлена задача',clean);if(typeof saveDB==='function')saveDB();renderPanel();return task;
  }
  function completeTask(id) {
    const task=ensureState().tasks.find(x=>x.id===id&&x.status==='pending');if(!task)return false;
    task.status='completed';task.completedAt=new Date().toISOString();logActivity('Задача выполнена',task.title);if(typeof saveDB==='function')saveDB();renderPanel();if(typeof toast==='function')toast('Задача отмечена выполненной');return true;
  }
  function recentWorkoutData(limit=5) {
    const safe=Math.max(1,Math.min(10,Number(limit)||5));
    return (Array.isArray(db.logs)?db.logs:[]).slice(-safe).reverse().map(x=>({date:x.date||null,exercise:String(x.exercise||'Упражнение'),program:String(x.program||''),sets:Array.isArray(x.sets)?x.sets.slice(0,12).map(z=>({weight:Number(z.weight)||0,reps:Number(z.reps)||0})):[]}));
  }
  function nutritionSummary() {
    const days=recentDayKeys(7),foods=(Array.isArray(db.foods)?db.foods:[]).filter(x=>days.includes(x.date));
    const totals=foods.reduce((a,x)=>{a.calories+=Number(x.calories)||0;a.protein+=Number(x.protein)||0;a.fat+=Number(x.fat)||0;a.carbs+=Number(x.carbs)||0;return a;},{calories:0,protein:0,fat:0,carbs:0});
    const trackedDays=new Set(foods.map(x=>x.date)).size;
    return {entries:foods.length,trackedDays,totals:{calories:Math.round(totals.calories),protein:Math.round(totals.protein),fat:Math.round(totals.fat),carbs:Math.round(totals.carbs)},averagesPerTrackedDay:trackedDays?{calories:Math.round(totals.calories/trackedDays),protein:Math.round(totals.protein/trackedDays),fat:Math.round(totals.fat/trackedDays),carbs:Math.round(totals.carbs/trackedDays)}:null,note:'Средние рассчитаны только по дням, в которые есть записи; пустой дневник не означает отсутствие еды.'};
  }
  function executeAgentTool(name,args) {
    args=args&&typeof args==='object'?args:{};
    switch(name) {
      case 'get_level_overview': return {snapshot:collectSnapshot(),insights:ensureState().insights.slice(0,8)};
      case 'get_recent_workouts': return {workouts:recentWorkoutData(args.limit)};
      case 'get_nutrition_summary': return nutritionSummary();
      case 'navigate_to_section': {
        const page=String(args.page||'');const allowed=['home','workouts','nutrition','health','progress','history','profile','library'];
        if(!allowed.includes(page))throw new Error('Раздел не разрешён.');
        if(typeof showPage==='function')showPage(page);logActivity('AI открыл раздел',page);return {success:true,page};
      }
      case 'record_sleep': {
        const hours=Number(args.hours);if(!Number.isFinite(hours)||hours<=0||hours>24)throw new Error('Продолжительность сна должна быть от 0 до 24 часов.');
        const day=todayKey();db.profile=db.profile||{};db.profile.daily=db.profile.daily||{};db.profile.daily[day]=db.profile.daily[day]||{};db.profile.daily[day].sleep=Math.round(hours*10)/10;
        if(typeof saveDB==='function')saveDB();if(typeof renderHome==='function')renderHome();logActivity('AI записал сон',`${hours} ч`);return {success:true,date:day,hours:Math.round(hours*10)/10};
      }
      case 'create_plan_draft': {const offset=args.day==='tomorrow'?1:0;const plan=makePlanDraft(offset);return {success:true,plan};}
      case 'remember_user_note': {if(!args.note)throw new Error('Пустая заметка.');addMemory(args.note,args.category||'заметка');return {success:true,saved:true};}
      case 'propose_level_action': {
        const map={start_workout:{title:'Подготовить запуск тренировки',type:'start_workout',payload:{}},prepare_plan:{title:'Подготовить план тренировок',type:'prepare_plan',payload:{}},open_nutrition:{title:'Открыть дневник питания',type:'navigate',payload:{page:'nutrition'}},open_progress:{title:'Открыть прогресс',type:'navigate',payload:{page:'progress'}}};
        const item=map[args.action];if(!item)throw new Error('Такое действие не поддерживается.');
        const proposed=proposeAction(item.title,String(args.reason||'Предложение LEVEL AI'),item.type,item.payload);return {success:true,requiresApproval:true,actionId:proposed.id,title:proposed.title};
      }
      case 'create_followup_task': {const task=addTask(args.title,args.due||'none');return {success:true,task};}
      case 'list_followup_tasks': return {tasks:ensureState().tasks.filter(x=>x.status==='pending').slice(0,20)};
      default: throw new Error(`Инструмент ${name} не входит в белый список.`);
    }
  }
  async function runAgent(userText, aiCall, systemContext) {
    if(typeof aiCall!=='function')throw new Error('AI-соединение не настроено.');
    const state=ensureState();
    const system=`Ты — LEVEL AI, управляющий приложением. Используй инструменты, когда нужно получить точные данные или выполнить действие. Не выдумывай результаты инструментов. Действия записи выполняй только при явной просьбе пользователя. Для изменения программы, запуска тренировки по собственной инициативе и других потенциально значимых действий сначала создай предложение через propose_level_action — пользователь подтвердит его в панели. Не ставь диагнозы. Отсутствие записи не доказывает отсутствие активности. Если инструмент недоступен, честно сообщи об этом.\n\n${systemContext||contextSummary()}`;
    const history=(Array.isArray(db.chatHistory)?db.chatHistory:[]).filter(x=>['user','assistant'].includes(x.role)&&typeof x.content==='string').slice(-9);
    // sendAIText уже сохраняет пользовательское сообщение в истории; не дублируем его в запросе.
    if(history.length && history[history.length-1].role==='user' && history[history.length-1].content===String(userText||'')) history.pop();
    const messages=[{role:'system',content:system},...history.slice(-8).map(x=>({role:x.role,content:x.content})),{role:'user',content:String(userText||'')}];
    const options={max_tokens:850,tools:AGENT_TOOLS,tool_choice:'auto'};
    let toolCount=0;
    for(let round=0;round<4;round++) {
      const response=await aiCall(messages,options),message=response?.choices?.[0]?.message;
      if(!message)throw new Error('AI вернул ответ в неизвестном формате.');
      if(!Array.isArray(message.tool_calls)||message.tool_calls.length===0) {
        const answer=String(message.content||'Не удалось сформировать ответ.');
        logActivity('AI ответил',`Циклов инструментов: ${toolCount}`);return answer;
      }
      messages.push({role:'assistant',content:message.content||null,tool_calls:message.tool_calls});
      for(const call of message.tool_calls.slice(0,5)) {
        if(toolCount>=8)break;
        toolCount++;
        const name=call.function?.name||'';let args={};
        try{args=JSON.parse(call.function?.arguments||'{}');}catch(error){messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify({error:'Некорректные аргументы инструмента.'})});continue;}
        try {
          const result=executeAgentTool(name,args);logActivity('AI использовал инструмент',name);
          messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)});
        } catch(error) {
          messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify({error:error.message||'Ошибка инструмента'})});
        }
      }
      if(toolCount>=8)break;
    }
    const last=messages.filter(x=>x.role==='tool').slice(-4).map(x=>x.content).join('\n');
    return `Я выполнила доступные операции, но достигнут лимит шагов агента. Результаты инструментов:\n${last}`;
  }

  function init(){
    const state=ensureState();if(!state.initializedAt)state.initializedAt=new Date().toISOString();
    if(typeof saveDB==='function')saveDB();analyze(false);renderPanel();
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&db.core?.enabled)analyze(false);});
    window.setInterval(()=>{if(!document.hidden&&db.core?.enabled&&db.core?.proactive)analyze(false);},30*60*1000);
    logActivity('LEVEL CORE запущен',`Версия ${VERSION}; мониторинг при открытом приложении.`);renderPanel();
  }
  window.LevelCore={version:VERSION,analyze,runAnalysis:analyze,collectSnapshot,contextSummary,renderPanel,handleCommand,openAssistant,addMemory,getMemory,deleteMemory,proposeAction,approveAction,rejectAction,dismissInsight,setProactive,makePlanDraft,rememberFromPrompt,runAgent,agentTools:AGENT_TOOLS,addTask,completeTask,getTasks:()=>ensureState().tasks.slice()};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
