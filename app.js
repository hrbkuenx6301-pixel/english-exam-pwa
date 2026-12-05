const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const state = {
  catalog:null, questions:[], answers:new Map(), qmap:new Map(),
  selectedSet:null, currentSession:null, currentIndex:0,
  currentQuestionEnteredPerf:null, currentForegroundStartPerf:null,
  sessionForegroundMs:0, questionForegroundMs:0, visible:document.visibilityState==="visible",
  timers:null, result:null, judgmentEnabled:true, resultFilter:"all"
};

const DB_NAME = "english-exam-learning-v1";
const DB_VERSION = 1;
let dbPromise = null;

function openDB(){
  if(dbPromise) return dbPromise;
  dbPromise = new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB_NAME,DB_VERSION);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions",{keyPath:"session_id"});
      if(!db.objectStoreNames.contains("events")){
        const s=db.createObjectStore("events",{keyPath:"event_id"});
        s.createIndex("session_id","session_id");
        s.createIndex("question_id","question_id");
        s.createIndex("timestamp","timestamp");
      }
      if(!db.objectStoreNames.contains("attempts")){
        const s=db.createObjectStore("attempts",{keyPath:"attempt_id"});
        s.createIndex("question_id","question_id");
        s.createIndex("question_type","question_type");
        s.createIndex("session_id","session_id");
        s.createIndex("completed_at","completed_at");
      }
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  return dbPromise;
}

async function idbPut(store,value){
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,"readwrite");
    tx.objectStore(store).put(value);
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
}
async function idbAll(store){
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,"readonly");
    const req=tx.objectStore(store).getAll();
    req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);
  });
}
async function idbDeleteAll(){
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(["sessions","events","attempts"],"readwrite");
    tx.objectStore("sessions").clear();
    tx.objectStore("events").clear();
    tx.objectStore("attempts").clear();
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
}

function uuid(){
  return crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
function now(){return Date.now()}
function fmt(ms){
  ms=Math.max(0,Math.round(ms||0));
  const s=Math.floor(ms/1000),m=Math.floor(s/60),r=s%60;
  return `${String(m).padStart(2,"0")}:${String(r).padStart(2,"0")}`;
}
function pct(v){return `${Math.round((v||0)*100)}%`}
function median(v){
  const a=v.filter(Number.isFinite).sort((x,y)=>x-y);
  if(!a.length)return null;const m=Math.floor(a.length/2);
  return a.length%2?a[m]:(a[m-1]+a[m])/2;
}
function percentile(v,p){
  const a=v.filter(Number.isFinite).sort((x,y)=>x-y);
  if(!a.length)return null;const i=(a.length-1)*p,l=Math.floor(i),h=Math.ceil(i);
  return l===h?a[l]:a[l]*(h-i)+a[h]*(i-l);
}
function toast(msg){
  const el=$("#toast");el.textContent=msg;el.classList.add("show");
  clearTimeout(el._t);el._t=setTimeout(()=>el.classList.remove("show"),1800);
}
function showView(id,title){
  $$(".view").forEach(v=>v.classList.remove("active"));
  $(id).classList.add("active");
  $("#pageTitle").textContent=title;
  window.scrollTo({top:0,behavior:"instant"});
}
function escapeHtml(s=""){
  return String(s).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
}

async function loadData(){
  const [c,q,a]=await Promise.all([
    fetch("./data/catalog.json").then(r=>r.json()),
    fetch("./data/questions.json").then(r=>r.json()),
    fetch("./data/answers.json").then(r=>r.json())
  ]);
  state.catalog=c;state.questions=q.questions;
  state.qmap=new Map(state.questions.map(x=>[x.id,x]));
  state.answers=new Map(a.answers.map(x=>[x.question_id,x]));
  renderHome();
}

function renderHome(){
  const sets=$("#examSets");sets.innerHTML="";
  state.catalog.exam_sets.forEach(s=>{
    const b=document.createElement("button");b.className="set-card";
    b.innerHTML=`<span class="pill ${s.source_kind==="generated"?"muted":""}">${s.source_kind==="official"?"실제 기출":"검증 샘플"}</span>
      <strong>${escapeHtml(s.title)}</strong><small>${s.question_count}문항 · ${s.mode_support.join(" / ")}</small>`;
    b.onclick=()=>openSetup({kind:"set",data:s});sets.appendChild(b);
  });
  const drills=$("#drillSets");drills.innerHTML="";
  state.catalog.type_drill_sets.forEach(d=>{
    const b=document.createElement("button");b.className="drill-chip";
    b.textContent=`${d.question_type} ${d.question_count}`;
    b.onclick=()=>openSetup({kind:"drill",data:d});drills.appendChild(b);
  });
}

function openSetup(sel){
  state.selectedSet=sel;
  $("#setupKind").textContent=sel.kind==="set"?"세트":"유형 훈련";
  $("#setupTitle").textContent=sel.data.title;
  $("#setupMeta").textContent=`${sel.data.question_count}문항`;
  if(sel.kind==="drill"){
    document.querySelector('input[name="mode"][value="drill"]').checked=true;
  }else{
    document.querySelector('input[name="mode"][value="mock"]').checked=true;
  }
  showView("#setupView","학습 설정");
}

function emit(type,payload={},questionId=null){
  const s=state.currentSession;
  if(!s)return;
  const evt={
    event_id:uuid(),schema_version:"english_learning_events_v1.0",
    session_id:s.session_id,question_id:questionId,
    type,timestamp:now(),payload,
    client:{timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||"Asia/Seoul",
      visibility_state:document.visibilityState,document_has_focus:document.hasFocus()}
  };
  idbPut("events",evt);
  s.events.push(evt);
}

function answerState(qid){
  const s=state.currentSession;
  if(!s.answers[qid]) s.answers[qid]={choice:null,firstChoice:null,confidence:null,judgments:{},answerChanges:0,revisits:0,visits:0};
  return s.answers[qid];
}
function updateForegroundAccumulators(){
  if(!state.visible || !state.currentSession)return;
  const p=performance.now();
  if(state.currentForegroundStartPerf!=null){
    const delta=p-state.currentForegroundStartPerf;
    state.sessionForegroundMs+=delta;
    state.questionForegroundMs+=delta;
  }
  state.currentForegroundStartPerf=p;
}
function questionLeave(reason="jump",toQuestionId=null){
  const s=state.currentSession;if(!s)return;
  updateForegroundAccumulators();
  const q=s.questionIds[state.currentIndex];
  const a=answerState(q);
  a.totalDwellMs=(a.totalDwellMs||0)+state.questionForegroundMs;
  if(a.firstAnswerPerf!=null){
    const post=Math.max(0,performance.now()-a.firstAnswerPerf);
    a.postAnswerDwellEstimateMs=Math.max(a.postAnswerDwellEstimateMs||0,post);
  }
  emit("question_leave",{to_question_id:toQuestionId,reason},q);
  state.questionForegroundMs=0;
}
function questionEnter(index,fromId=null){
  const s=state.currentSession;state.currentIndex=index;
  const qid=s.questionIds[index],a=answerState(qid);
  a.visits++;if(a.visits>1)a.revisits++;
  emit("question_enter",{from_question_id:fromId,visit_index:a.visits},qid);
  state.questionForegroundMs=0;
  state.currentQuestionEnteredPerf=performance.now();
  state.currentForegroundStartPerf=state.visible?performance.now():null;
  renderQuestion();
}

async function startSession(){
  const mode=document.querySelector('input[name="mode"]:checked').value;
  const ids=state.selectedSet.data.question_ids.slice();
  state.judgmentEnabled=$("#judgmentToggle").checked;
  const session={
    session_id:`eng-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,
    set_id:state.selectedSet.kind==="set"?state.selectedSet.data.set_id:state.selectedSet.data.drill_id,
    title:state.selectedSet.data.title,mode,started_at:now(),submitted_at:null,ended_at:null,
    questionIds:ids,answers:{},events:[]
  };
  state.currentSession=session;state.currentIndex=0;state.sessionForegroundMs=0;state.questionForegroundMs=0;
  state.visible=document.visibilityState==="visible";state.currentForegroundStartPerf=state.visible?performance.now():null;
  await idbPut("sessions",{...session,answers:undefined,events:undefined});
  emit("session_start",{},null);
  buildQuestionNav();showView("#quizView",session.title);
  questionEnter(0,null);
  startTimers();
}

function buildQuestionNav(){
  const n=$("#questionNav");n.innerHTML="";
  state.currentSession.questionIds.forEach((id,i)=>{
    const b=document.createElement("button");b.className="qnav";b.textContent=i+1;b.dataset.index=i;
    b.onclick=()=>goToQuestion(i);n.appendChild(b);
  });
  updateQuestionNav();
}
function updateQuestionNav(){
  $$(".qnav").forEach((b,i)=>{
    const id=state.currentSession.questionIds[i],a=answerState(id);
    b.classList.toggle("current",i===state.currentIndex);
    b.classList.toggle("answered",a.choice!=null);
    b.classList.toggle("revisit",a.revisits>0);
  });
}

function renderQuestion(){
  const s=state.currentSession,q=state.qmap.get(s.questionIds[state.currentIndex]),a=answerState(q.id);
  $("#qNumber").textContent=state.currentIndex+1;
  $("#qType").textContent=`${q.question_type}${q.question_subtype?` · ${q.question_subtype}`:""}`;
  $("#qStem").textContent=q.stem||"";
  $("#qPassage").textContent=q.passage||"";
  const g=$("#givenSentenceBox");
  if(q.given_sentence){g.textContent=`[주어진 문장] ${q.given_sentence}`;g.classList.remove("hidden")}else g.classList.add("hidden");
  const o=$("#qOptions");o.innerHTML="";
  q.options.forEach(opt=>{
    const wrap=document.createElement("div");wrap.className="option-wrap";
    const btn=document.createElement("button");btn.className="option-main"+(a.choice===opt.no?" selected":"");
    btn.innerHTML=`<span class="option-num">${opt.no}</span><span>${escapeHtml(opt.text)}</span>`;
    btn.onclick=()=>selectAnswer(q.id,opt.no);wrap.appendChild(btn);
    if(state.judgmentEnabled){
      const jr=document.createElement("div");jr.className="judgment-row";
      ["O","△","X"].forEach(v=>{
        const jb=document.createElement("button");jb.className="judge-btn"+(a.judgments[`option:${opt.no}`]===v?" active":"");
        jb.textContent=v;jb.onclick=()=>setJudgment(q.id,`option:${opt.no}`,v);jr.appendChild(jb);
      });wrap.appendChild(jr);
    }
    o.appendChild(wrap);
  });
  $$("#confidenceBtns button").forEach(b=>b.classList.toggle("active",a.confidence===b.dataset.confidence));
  $("#prevBtn").disabled=state.currentIndex===0;
  $("#nextBtn").textContent=state.currentIndex===s.questionIds.length-1?"마지막":"다음";
  $("#setLabel").textContent=`${s.mode==="mock"?"모의":s.mode==="review"?"회독":"훈련"} · ${state.currentIndex+1}/${s.questionIds.length}`;
  updateQuestionNav();
}

function selectAnswer(qid,choice){
  const a=answerState(qid);
  if(a.choice==null){
    a.firstChoice=choice;a.choice=choice;a.firstAnswerAt=now();a.firstAnswerPerf=performance.now();
    a.firstAnswerLatencyMs=(a.totalDwellMs||0)+state.questionForegroundMs;
    emit("answer_select",{choice},qid);
  }else if(a.choice!==choice){
    const prev=a.choice;a.choice=choice;a.answerChanges++;
    emit("answer_change",{from_choice:prev,to_choice:choice},qid);
  }
  renderQuestion();
}
function setJudgment(qid,target,value){
  const a=answerState(qid),prev=a.judgments[target]||null;
  if(prev===value) delete a.judgments[target]; else a.judgments[target]=value;
  emit("statement_judgment_set",{target,value:prev===value?null:value,previous:prev},qid);
  renderQuestion();
}
function setConfidence(value){
  const qid=state.currentSession.questionIds[state.currentIndex],a=answerState(qid);
  a.confidence=value;emit("confidence_set",{value},qid);renderQuestion();
}
function goToQuestion(i){
  if(i===state.currentIndex)return;
  const from=state.currentSession.questionIds[state.currentIndex];
  const to=state.currentSession.questionIds[i];
  questionLeave(i>state.currentIndex?"next":"jump",to);questionEnter(i,from);
}
function startTimers(){
  clearInterval(state.timers);
  state.timers=setInterval(()=>{
    if(!state.currentSession)return;
    if(state.visible && state.currentForegroundStartPerf!=null){
      const d=performance.now()-state.currentForegroundStartPerf;
      $("#sessionTimer").textContent=fmt(state.sessionForegroundMs+d);
      $("#questionTimer").textContent=fmt(state.questionForegroundMs+d);
    }else{
      $("#sessionTimer").textContent=fmt(state.sessionForegroundMs);
      $("#questionTimer").textContent=fmt(state.questionForegroundMs);
    }
  },300);
}

function correctnessForJudgment(q,optNo,val){
  const answer=state.answers.get(q.id)?.answer;
  const should = optNo===answer ? "O" : "X";
  return val===should;
}
async function submitSession(){
  const s=state.currentSession;
  const unanswered=s.questionIds.filter(id=>answerState(id).choice==null).length;
  if(unanswered && !confirm(`미응답 ${unanswered}문항이 있습니다. 그대로 제출할까요?`))return;
  const current=s.questionIds[state.currentIndex];
  questionLeave("submit",null);
  s.submitted_at=now();emit("submit",{},current);
  clearInterval(state.timers);

  const priorAttempts=await idbAll("attempts");
  const attempts=[];
  for(const qid of s.questionIds){
    const q=state.qmap.get(qid),a=answerState(qid),key=state.answers.get(qid);
    const correct=a.choice===key.answer;
    const total=a.totalDwellMs||0;
    const sameType=priorAttempts.filter(x=>x.question_type===q.question_type).map(x=>x.total_dwell_time_ms).filter(Number.isFinite);
    const tstat=classifyTime(total,sameType);
    let jWrong=0,jUncertain=0;
    for(const [target,val] of Object.entries(a.judgments)){
      if(val==="△"){jUncertain++;continue}
      const m=target.match(/^option:(\d+)$/);
      if(m && !correctnessForJudgment(q,Number(m[1]),val)) jWrong++;
    }
    const row={
      attempt_id:uuid(),session_id:s.session_id,question_id:qid,question_type:q.question_type,question_subtype:q.question_subtype,
      source_kind:q.source_kind,correct,first_choice:a.firstChoice,final_choice:a.choice,
      first_answer_latency_ms:a.firstAnswerLatencyMs??null,total_dwell_time_ms:Math.round(total),
      revisit_count:a.revisits||0,answer_change_count:a.answerChanges||0,confidence_final:a.confidence||null,
      judgment_wrong_count:jWrong,judgment_uncertain_count:jUncertain,time_status:tstat,
      priority_score:0,completed_at:now(),set_id:s.set_id
    };
    row.priority_score=priorityScore(row);
    row.flags=questionFlags(row);
    attempts.push(row);await idbPut("attempts",row);
  }
  await idbPut("sessions",{session_id:s.session_id,set_id:s.set_id,title:s.title,mode:s.mode,started_at:s.started_at,submitted_at:s.submitted_at,ended_at:s.submitted_at});
  state.result={session:s,attempts};
  renderResult();
}

function classifyTime(ms,base){
  if(!Number.isFinite(ms)||base.length<4)return "unknown";
  const med=median(base),p75=percentile(base,.75),p90=percentile(base,.90);
  if(ms>=Math.max(med*2,p90))return"very_slow";
  if(ms>=Math.max(med*1.5,p75))return"slow";
  if(ms<=med*.65)return"fast";
  return"normal";
}
function priorityScore(r){
  let s=0;if(!r.correct)s+=30;
  if(r.time_status==="very_slow")s+=18;else if(r.time_status==="slow")s+=10;
  s+=Math.min(r.revisit_count||0,3)*4;s+=Math.min(r.answer_change_count||0,3)*4;
  if(r.confidence_final==="unsure")s+=8;if(r.confidence_final==="guess")s+=14;
  if(!r.correct&&r.confidence_final==="confident")s+=18;if(r.correct&&r.confidence_final==="guess")s+=10;
  s+=Math.min(r.judgment_wrong_count||0,4)*5;s+=Math.min(r.judgment_uncertain_count||0,4)*2;
  return Math.min(s,100);
}
function priorityLabel(s){return s>=80?"핵심 약점":s>=60?"우선 복습":s>=40?"복습 필요":s>=20?"주의":"안정"}
function questionFlags(r){
  const f=[];
  if(r.correct&&["slow","very_slow"].includes(r.time_status))f.push("정답이지만 느림");
  if(!r.correct&&r.time_status==="fast")f.push("빠른 오답");
  if(!r.correct&&["slow","very_slow"].includes(r.time_status))f.push("느린 오답");
  if(r.correct&&r.answer_change_count)f.push("정답 변경");
  if(!r.correct&&r.answer_change_count)f.push("오답 변경");
  if(r.revisit_count)f.push(r.correct?"정답 재방문":"오답 재방문");
  if(r.correct&&["unsure","guess"].includes(r.confidence_final))f.push("맞았지만 미숙달");
  if(!r.correct&&r.confidence_final==="confident")f.push("확신 오답");
  if(r.correct&&r.confidence_final==="guess")f.push("찍어서 정답");
  return f;
}

function renderResult(){
  const a=state.result.attempts,correct=a.filter(x=>x.correct).length,n=a.length,ratio=n?correct/n:0;
  $("#scoreTitle").textContent=`${correct} / ${n}`;
  $("#scoreMeta").textContent=`${state.result.session.title} · foreground ${fmt(a.reduce((s,x)=>s+x.total_dwell_time_ms,0))}`;
  $("#scorePercent").textContent=pct(ratio);
  $("#scoreRing").style.background=`conic-gradient(var(--primary) ${Math.round(ratio*100)}%,var(--line) 0)`;
  const risk=a.filter(x=>x.correct&&(x.priority_score>=20||x.flags.length)).length;
  const changed=a.filter(x=>x.answer_change_count>0).length,revisit=a.filter(x=>x.revisit_count>0).length;
  $("#resultStats").innerHTML=[
    ["정답률",pct(ratio)],["오답",`${n-correct}문항`],["위험 정답",`${risk}문항`],["재방문",`${revisit}문항`]
  ].map(([l,v])=>`<div class="stat-card"><span>${l}</span><strong>${v}</strong></div>`).join("");
  state.resultFilter="all";$$("#resultFilter button").forEach(b=>b.classList.toggle("active",b.dataset.filter==="all"));
  renderResultList();showView("#resultView","채점 결과");
}

function renderResultList(){
  const f=state.resultFilter;
  let rows=state.result.attempts;
  if(f==="wrong")rows=rows.filter(x=>!x.correct);
  if(f==="risk")rows=rows.filter(x=>x.correct&&(x.priority_score>=20||x.flags.length));
  $("#resultList").innerHTML=rows.map(r=>{
    const q=state.qmap.get(r.question_id),idx=state.result.session.questionIds.indexOf(r.question_id);
    const cls=!r.correct?"wrong":(r.priority_score>=20?"risk":"");
    const sub=[r.correct?"정답":"오답",fmt(r.total_dwell_time_ms),r.revisit_count?`재방문 ${r.revisit_count}`:"",r.answer_change_count?`답변경 ${r.answer_change_count}`:"",r.confidence_final||""].filter(Boolean).join(" · ");
    return `<button class="result-row ${cls}" data-qidx="${idx}"><span class="result-q">${idx+1}</span>
      <span class="result-info"><strong>${escapeHtml(q.question_type)}</strong><small>${escapeHtml(sub)}</small></span>
      <span class="badge">${priorityLabel(r.priority_score)} ${r.priority_score}</span></button>`;
  }).join("")||`<div class="card" style="padding:18px">해당 문항이 없습니다.</div>`;
  $$(".result-row").forEach(b=>b.onclick=()=>showReviewQuestion(Number(b.dataset.qidx)));
}

function showReviewQuestion(idx){
  const r=state.result.attempts[idx],q=state.qmap.get(r.question_id),key=state.answers.get(q.id),a=state.result.session.answers[q.id];
  const lines=q.options.map(o=>{
    const mark=o.no===key.answer?"✓":(o.no===a.choice?"✕":"");
    return `${mark} ${o.no}. ${o.text}`;
  }).join("\n");
  alert(`${idx+1}번 · ${q.question_type}\n\n${q.stem}\n\n${q.passage}\n\n${lines}\n\n정답: ${key.answer}\n내 답: ${a.choice??"미응답"}\n\n${key.explanation?.correct_answer_reason||"공식 기출 해설은 DB에 별도 저장되지 않았습니다."}`);
}

async function renderAnalytics(){
  const rows=await idbAll("attempts");
  if(!rows.length){
    $("#analyticsSummary").innerHTML=`<div class="stat-card"><span>기록</span><strong>0회</strong></div>`;
    $("#priorityList").innerHTML=`<div class="priority-item">아직 풀이기록이 없습니다.</div>`;
    $("#typeTable").innerHTML="";
    $("#diagnosisList").innerHTML=`<div class="diagnosis"><strong>첫 세트를 풀어보세요.</strong><p>4회 이상 누적되면 유형별 시간 기준이 생기기 시작합니다.</p></div>`;
    showView("#analyticsView","학습 분석");return;
  }
  const correct=rows.filter(r=>r.correct).length,med=median(rows.map(r=>r.total_dwell_time_ms));
  const wrong=rows.length-correct,risk=rows.filter(r=>r.correct&&r.priority_score>=20).length;
  $("#analyticsSummary").innerHTML=[
    ["누적 시도",`${rows.length}문항`],["누적 정답률",pct(correct/rows.length)],["문항 중앙시간",fmt(med)],["위험 정답",`${risk}문항`]
  ].map(([l,v])=>`<div class="stat-card"><span>${l}</span><strong>${v}</strong></div>`).join("");

  const top=[...rows].sort((a,b)=>b.priority_score-a.priority_score).slice(0,7);
  $("#priorityList").innerHTML=top.map(r=>{
    const q=state.qmap.get(r.question_id);
    return `<div class="priority-item"><strong>${escapeHtml(q?.question_type||"문항")} · ${priorityLabel(r.priority_score)} ${r.priority_score}</strong>
      <small>${r.correct?"정답":"오답"} · ${fmt(r.total_dwell_time_ms)} · 재방문 ${r.revisit_count} · 답변경 ${r.answer_change_count}</small></div>`;
  }).join("");

  const groups={};rows.forEach(r=>(groups[r.question_type]??=[]).push(r));
  $("#typeTable").innerHTML=Object.entries(groups).sort((a,b)=>a[0].localeCompare(b[0],"ko")).map(([t,g])=>{
    const acc=g.filter(x=>x.correct).length/g.length,tm=median(g.map(x=>x.total_dwell_time_ms));
    const rv=g.filter(x=>x.revisit_count>0).length/g.length,ch=g.filter(x=>x.answer_change_count>0).length/g.length;
    const status=g.length<4?"표본 부족":acc<.6?"약점":acc<.8?"주의":"양호";
    return `<tr><td>${escapeHtml(t)}</td><td>${g.length}</td><td>${pct(acc)}</td><td>${fmt(tm)}</td><td>${pct(rv)}</td><td>${pct(ch)}</td><td>${status}</td></tr>`;
  }).join("");

  const diags=[];
  Object.entries(groups).forEach(([t,g])=>{
    if(g.length<4)return;
    const acc=g.filter(x=>x.correct).length/g.length;
    const fastWrong=g.filter(x=>!x.correct&&x.time_status==="fast").length/g.length;
    const change=g.filter(x=>x.answer_change_count>0).length/g.length;
    const revisit=g.filter(x=>x.revisit_count>0).length/g.length;
    const highWrong=g.filter(x=>!x.correct&&x.confidence_final==="confident").length/g.length;
    if(acc<.6)diags.push([`${t}: 정답률 약점`,`${g.length}회 기준 정답률 ${pct(acc)}. 우선 복습 대상입니다.`]);
    if(fastWrong>=.25)diags.push([`${t}: 빠른 오답`,`${pct(fastWrong)}가 빠른 오답입니다. 근거 확인 전에 답을 고르는 패턴을 점검하세요.`]);
    if(highWrong>=.2)diags.push([`${t}: 확신 오답`,`${pct(highWrong)}가 확신 오답입니다. 개념 또는 판단 규칙 자체를 재점검하는 편이 좋습니다.`]);
    if(acc>=.7&&(change>=.3||revisit>=.3))diags.push([`${t}: 맞히지만 불안정`,`정답률은 ${pct(acc)}지만 답 변경 ${pct(change)}, 재방문 ${pct(revisit)}입니다.`]);
  });
  if(!diags.length)diags.push(["아직 뚜렷한 반복 패턴 없음","유형별 시도 4회 이상부터 진단 문구가 적극적으로 표시됩니다."]);
  $("#diagnosisList").innerHTML=diags.slice(0,8).map(([h,p])=>`<div class="diagnosis"><strong>${escapeHtml(h)}</strong><p>${escapeHtml(p)}</p></div>`).join("");
  showView("#analyticsView","학습 분석");
}

async function exportData(){
  const [sessions,events,attempts]=await Promise.all([idbAll("sessions"),idbAll("events"),idbAll("attempts")]);
  const data={exported_at:new Date().toISOString(),schema:"english_exam_export_v1",sessions,events,attempts};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=`english-study-export-${Date.now()}.json`;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function endWithoutSubmit(){
  if(!state.currentSession)return showView("#homeView","기출 분석 학습기");
  if(!confirm("현재 학습을 종료할까요? 제출하지 않은 기록은 채점되지 않습니다."))return;
  questionLeave("mode_exit",null);emit("session_end",{reason:"manual_exit"},null);
  clearInterval(state.timers);state.currentSession=null;showView("#homeView","기출 분석 학습기");
}

document.addEventListener("visibilitychange",()=>{
  const s=state.currentSession;if(!s)return;
  if(document.visibilityState==="hidden"){
    updateForegroundAccumulators();state.visible=false;state.currentForegroundStartPerf=null;emit("visibility_hidden",{},null);
  }else{
    state.visible=true;state.currentForegroundStartPerf=performance.now();emit("visibility_visible",{},null);
  }
});

$("#homeBtn").onclick=()=>state.currentSession?endWithoutSubmit():showView("#homeView","기출 분석 학습기");
$("#themeBtn").onclick=()=>{
  const h=document.documentElement,cur=h.dataset.theme;
  h.dataset.theme=cur==="dark"?"light":cur==="light"?"dark":(matchMedia("(prefers-color-scheme: dark)").matches?"light":"dark");
  localStorage.setItem("eng-theme",h.dataset.theme);
};
$("#setupBackBtn").onclick=()=>showView("#homeView","기출 분석 학습기");
$("#startBtn").onclick=startSession;
$("#prevBtn").onclick=()=>state.currentIndex>0&&goToQuestion(state.currentIndex-1);
$("#nextBtn").onclick=()=>state.currentIndex<state.currentSession.questionIds.length-1?goToQuestion(state.currentIndex+1):toast("마지막 문항입니다.");
$("#submitBtn").onclick=submitSession;
$("#exitBtn").onclick=endWithoutSubmit;
$("#confidenceBtns").onclick=e=>{const b=e.target.closest("button");if(b)setConfidence(b.dataset.confidence)};
$("#openAnalyticsBtn").onclick=renderAnalytics;
$("#analyticsHomeBtn").onclick=()=>showView("#homeView","기출 분석 학습기");
$("#resultHomeBtn").onclick=()=>{state.currentSession=null;showView("#homeView","기출 분석 학습기")};
$("#resultAnalyticsBtn").onclick=renderAnalytics;
$("#resultFilter").onclick=e=>{const b=e.target.closest("button");if(!b)return;state.resultFilter=b.dataset.filter;$$('#resultFilter button').forEach(x=>x.classList.toggle("active",x===b));renderResultList()};
$("#exportBtn").onclick=exportData;
$("#clearBtn").onclick=async()=>{
  if(!confirm("모든 풀이 기록을 초기화할까요? 문제 DB는 삭제되지 않습니다."))return;
  await idbDeleteAll();toast("학습 기록을 초기화했습니다.");
};

(async function init(){
  const t=localStorage.getItem("eng-theme");if(t)document.documentElement.dataset.theme=t;
  await openDB();await loadData();
  if("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(()=>{});
})().catch(err=>{
  console.error(err);document.body.innerHTML=`<main style="padding:30px;font-family:system-ui"><h1>앱 로딩 오류</h1><pre>${escapeHtml(err.stack||err.message)}</pre><p>로컬 파일로 직접 열었다면 간단한 HTTP 서버로 실행해 주세요.</p></main>`;
});
