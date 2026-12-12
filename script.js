const DATA_URL = "data/questions.json";
const STORAGE_KEY = "einburgerungstest-trainer-v1";
let questions = [];
let progress = {};
let deck = [];
let currentIndex = 0;
let filterMode = "all";
let cycleAnswers = {};
let selectedAnswer = null;
let exam = null;
let examTimerInterval = null;

// ========================================
// CLOUDFLARE SHARED PROGRESS SYNCHRONISATION
// ========================================

const SYNC_API = "https://trainer-progress-sync.imshakyapawan.workers.dev";
const SYNC_PASSWORD_KEY = "einburgerungstest-trainer-sync-password";

let syncPassword = localStorage.getItem(SYNC_PASSWORD_KEY) || "";
let syncEnabled = false;
let syncTimer = null;
let syncInFlight = false;
let syncPending = false;

function showSyncStatus(message) {
    let status = document.getElementById("syncStatus");

    if (!status) {
        status = document.createElement("p");
        status.id = "syncStatus";
        status.style.cssText =
            "font-size:12px;opacity:.75;margin:8px 0;text-align:center";

        document.querySelector("main")?.prepend(status);
    }

    if (status) status.textContent = message;
}

function askForSyncPassword() {
    return new Promise(resolve => {
        const main = document.querySelector("main");

        if (!main) {
            resolve(null);
            return;
        }

        document.getElementById("syncConnectPanel")?.remove();

        const panel = document.createElement("section");
        panel.id = "syncConnectPanel";
        panel.style.cssText = `
            max-width:480px;
            margin:20px auto;
            padding:20px;
            border:1px solid var(--border,#ccc);
            border-radius:14px;
            text-align:center;
        `;

        panel.innerHTML = `
            <h3 style="margin-top:0">Connect cloud progress</h3>
            <p style="font-size:14px;opacity:.8">
                Enter your Cloudflare sync password to load and save
                your training progress across devices.
            </p>
            <form id="syncPasswordForm">
                <input
                    id="syncPasswordInput"
                    type="password"
                    placeholder="Sync password"
                    autocomplete="current-password"
                    required
                    style="width:100%;box-sizing:border-box;padding:12px;
                    margin:10px 0;border-radius:8px;
                    border:1px solid var(--border,#ccc)"
                >
                <button type="submit" class="primary-btn">
                    Connect
                </button>
                <button type="button" id="syncCancelButton"
                    class="secondary-btn">
                    Use this device only
                </button>
            </form>
            <p id="syncPasswordError"
                style="color:#d33;font-size:13px"></p>
        `;

        main.prepend(panel);

        const input = panel.querySelector("#syncPasswordInput");
        const form = panel.querySelector("#syncPasswordForm");

        function finish(value) {
            panel.remove();
            resolve(value);
        }

        form.addEventListener("submit", event => {
            event.preventDefault();

            const value = input.value.trim();

            if (value) finish(value);
        });

        panel.querySelector("#syncCancelButton")
            .addEventListener("click", () => finish(null));

        input.focus();
    });
}

async function cloudRequest(method, body) {
    const response = await fetch(SYNC_API, {
        method,
        headers: {
            "X-Sync-Password": syncPassword,
            ...(body ? {"Content-Type": "application/json"} : {})
        },
        ...(body ? {body: JSON.stringify(body)} : {})
    });

    const text = await response.text();

    let data;
    try {
        data = JSON.parse(text);
    } catch {
        data = {};
    }

    if (!response.ok) {
        const error = new Error(
            data.error || `Cloud sync error: ${response.status}`
        );
        error.status = response.status;
        throw error;
    }

    return data;
}


function mergeProgress(local, cloud) {
    const localReset = Number(local?.__resetAt) || 0;
    const cloudReset = Number(cloud?.__resetAt) || 0;
    const resetAt = Math.max(localReset, cloudReset);

    let merged;

    // A newer reset wins over all older progress.
    if (localReset > cloudReset) {
        merged = {...(local || {})};
    } else if (cloudReset > localReset) {
        merged = {...(cloud || {})};
    } else {
        merged = {...(cloud || {})};

        for (const [id, record] of Object.entries(local || {})) {
            if (id === "__resetAt") continue;

            const existing = merged[id] || {};

            merged[id] = {
                correct: Math.max(
                    Number(existing.correct) || 0,
                    Number(record.correct) || 0
                ),
                wrong: Math.max(
                    Number(existing.wrong) || 0,
                    Number(record.wrong) || 0
                ),
                attempts: Math.max(
                    Number(existing.attempts) || 0,
                    Number(record.attempts) || 0
                ),
                bookmarked: Boolean(
                    existing.bookmarked || record.bookmarked
                )
            };
        }
    }

    delete merged.__resetAt;

    if (resetAt) {
        merged.__resetAt = resetAt;
    }

    return merged;
}

async function connectCloudSync() {
    if (!syncPassword) {
        const entered = await askForSyncPassword();

        if (!entered) {
            showSyncStatus("Device-only mode · cloud sync not connected");
            return;
        }

        syncPassword = entered;
    }

    showSyncStatus("Connecting to cloud progress...");

    try {
        const data = await cloudRequest("GET");

        // Store password only after successful authentication
        localStorage.setItem(SYNC_PASSWORD_KEY, syncPassword);

        progress = mergeProgress(progress, data.progress || {});

        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            version: 1,
            progress,
            updatedAt: new Date().toISOString()
        }));

        syncEnabled = true;

        renderStats();
        startDeck();

        showSyncStatus("Cloud sync connected ✓");

        await uploadProgress();

    } catch (error) {
        if (error.status === 401) {
            localStorage.removeItem(SYNC_PASSWORD_KEY);
            syncPassword = "";

            showSyncStatus("Password incorrect. Please try again.");

            const entered = await askForSyncPassword();

            if (entered) {
                syncPassword = entered;
                return connectCloudSync();
            }

            showSyncStatus("Device-only mode · cloud sync not connected");

        } else {
            showSyncStatus("Cloud sync unavailable: " + error.message);
        }
    }
}

async function uploadProgress() {
    if (!syncEnabled) return;

    if (syncInFlight) {
        syncPending = true;
        return;
    }

    syncInFlight = true;

    try {
        await cloudRequest("POST", {progress});
        showSyncStatus("Cloud sync saved ✓");

    } catch (error) {
        showSyncStatus("Cloud save failed: " + error.message);

        if (error.status === 401) {
            syncEnabled = false;
            syncPassword = "";
            localStorage.removeItem(SYNC_PASSWORD_KEY);
        }

    } finally {
        syncInFlight = false;

        if (syncPending) {
            syncPending = false;
            uploadProgress();
        }
    }
}

function scheduleCloudSave() {
    if (!syncEnabled) return;

    clearTimeout(syncTimer);
    syncTimer = setTimeout(uploadProgress, 700);
}


const $ = id => document.getElementById(id);
const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function getRecord(id){return progress[id] || {correct:0,wrong:0,attempts:0,bookmarked:false};}
function isMastered(id){return getRecord(id).correct >= 5;}
function saveProgress(){
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    version:1,
    progress,
    updatedAt:new Date().toISOString()
  }));
  renderStats();
  scheduleCloudSave();
}
function loadProgress(){try{const saved=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}");progress=saved.progress||{};}catch(e){progress={};}}
function setView(view){
  document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.view===view));
  ["practice","progress","exam"].forEach(v=>$(v+"View").classList.toggle("hidden",v!==view));
  if(view==="progress")renderProgress();
}
function renderStats(){
  const attempted=questions.filter(q=>getRecord(q.id).attempts>0).length;
  const mastered=questions.filter(q=>isMastered(q.id)).length;
  const correct=questions.reduce((n,q)=>n+getRecord(q.id).correct,0);
  const wrong=questions.reduce((n,q)=>n+getRecord(q.id).wrong,0);
  const attempts=correct+wrong;
  $("statMastered").textContent=mastered;
  $("statAttempted").textContent=attempted;
  $("statCorrect").textContent=correct;
  $("statAccuracy").textContent=attempts?Math.round(correct/attempts*100)+"%":"0%";
  $("masteredBar").style.width=(mastered/questions.length*100)+"%";
}
function eligibleQuestions(){
  return questions.filter(q=>{
    const r=getRecord(q.id);
    if(filterMode==="unlearned")return !isMastered(q.id);
    if(filterMode==="mistakes")return r.wrong>0;
    if(filterMode==="learned")return isMastered(q.id);
    return true;
  });
}
function startDeck(keepId=null){
  let items=eligibleQuestions();
  if(!items.length){deck=[];currentIndex=0;renderCard();return;}
  deck=shuffle(items.map(q=>q.id));
  currentIndex=keepId?Math.max(0,deck.indexOf(keepId)):0;
  cycleAnswers={};
  renderCard();
}
function currentQuestion(){return questions.find(q=>q.id===deck[currentIndex]);}
function imageMarkup(src,alt){return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" onerror="this.style.display='none'">`;}
function renderCard(){
  const q=currentQuestion();
  if(!q){
    $("questionCard").classList.add("hidden");
    $("deckLabel").textContent="Keine Fragen in dieser Auswahl";
    $("deckCount").textContent="0 / 0";
    $("deckBar").style.width="0";
    return;
  }
  $("questionCard").classList.remove("hidden");
  const savedAnswer=cycleAnswers[q.id];
  selectedAnswer=savedAnswer?savedAnswer.choice:null;
  $("questionTag").textContent=`ALLGEMEIN · ${q.dataId.toUpperCase()}`;
  $("questionDE").textContent=q.de;
  $("questionEN").textContent=q.en;
  $("questionImage").innerHTML="";
  $("questionImage").classList.add("hidden");
  const hasOptionImages=q.images && q.images.length===4;
  if(q.images && q.images.length && !hasOptionImages){
    $("questionImage").innerHTML=imageMarkup(q.images[0],"Bild zur Frage");
    $("questionImage").classList.remove("hidden");
  }
  $("options").innerHTML=q.options.map(o=>{
    const image=hasOptionImages?imageMarkup(q.images["ABCD".indexOf(o.letter)],"Bild zu Antwort "+o.letter):"";
    let cls="option";
    if(selectedAnswer===o.letter)cls+=" selected";
    if(savedAnswer){
      if(o.letter===q.correct)cls+=" correct";
      else if(o.letter===savedAnswer.choice && !savedAnswer.correct)cls+=" wrong";
    }
    return `<button class="${cls}" data-answer="${o.letter}" ${savedAnswer?"disabled":""}><span class="option-letter">${o.letter}</span><span class="option-text"><strong>${esc(o.de)}</strong><br><span>${esc(o.en)}</span></span>${image}</button>`;
  }).join("");
  $("options").querySelectorAll("[data-answer]").forEach(b=>b.addEventListener("click",()=>chooseAnswer(b.dataset.answer)));
  $("feedback").className="feedback hidden";
  $("explanation").classList.add("hidden");
  $("explanation").open=false;
  if(savedAnswer){
    showFeedback(q,savedAnswer);
  }
  const rec=getRecord(q.id);
  $("masteryDots").innerHTML=Array.from({length:5},(_,i)=>`<i class="${i<Math.min(5,rec.correct)?"filled":""}"></i>`).join("");
  $("masteryDots").setAttribute("aria-label",`${Math.min(5,rec.correct)} von 5 richtigen Antworten`);
  $("masteryText").textContent=rec.correct>=5?"✓ Gelernt · "+rec.correct+" richtige Antworten":`${rec.correct} / 5 richtig · ${rec.wrong?rec.wrong+" Fehler":"noch nicht gelernt"}`;
  $("bookmarkBtn").classList.toggle("saved",!!rec.bookmarked);
  $("bookmarkBtn").innerHTML=(rec.bookmarked?"★":"☆")+" <span>"+(rec.bookmarked?"Gemerkt":"Merken")+"</span>";
  $("prevBtn").disabled=currentIndex===0;
  $("nextBtn").textContent=currentIndex===deck.length-1?"Neue Runde ↻":"Weiter →";
  $("deckLabel").textContent=filterMode==="all"?"Zufällige Lernrunde":filterMode==="unlearned"?"Noch nicht gelernte Fragen":filterMode==="mistakes"?"Fragen mit Fehlern":"Bereits gelernte Fragen";
  $("deckCount").textContent=`${currentIndex+1} / ${deck.length}`;
  $("deckBar").style.width=((currentIndex+1)/deck.length*100)+"%";
}
function chooseAnswer(letter){
  if(cycleAnswers[currentQuestion().id])return;
  selectedAnswer=letter;
  $("options").querySelectorAll(".option").forEach(b=>b.classList.toggle("selected",b.dataset.answer===letter));
  checkAnswer();
}
function checkAnswer(){
  const q=currentQuestion();
  if(!selectedAnswer)return;
  const correct=selectedAnswer===q.correct;
  const r=getRecord(q.id);
  r.attempts++;
  if(correct)r.correct++;else r.wrong++;
  progress[q.id]=r;
  cycleAnswers[q.id]={choice:selectedAnswer,correct};
  saveProgress();
  renderCard();
}
function showFeedback(q,answer){
  const box=$("feedback");
  box.className="feedback "+(answer.correct?"good":"bad");
  box.textContent=answer.correct?"✓ Richtig! Deine Antwort ist korrekt.":"✕ Leider falsch. Die richtige Antwort ist "+q.correct+".";
  $("explanation").classList.remove("hidden");
  const correctOption=q.options.find(o=>o.letter===q.correct);
  $("correctAnswer").textContent=`Richtige Antwort (${q.correct}): ${correctOption?.de||""} / ${correctOption?.en||""}`;
  $("explanationText").textContent=q.explanation||"Für diese Frage ist keine Erklärung hinterlegt.";
  if(q.source){$("sourceLink").href=q.source;$("sourceLink").classList.remove("hidden");}
  else $("sourceLink").classList.add("hidden");
}
function nextQuestion(){
  if(!deck.length)return;
  if(currentIndex<deck.length-1){currentIndex++;renderCard();}
  else{startDeck();}
}
function previousQuestion(){if(currentIndex>0){currentIndex--;renderCard();}}
function toggleBookmark(){
  const q=currentQuestion();if(!q)return;
  const r=getRecord(q.id);r.bookmarked=!r.bookmarked;progress[q.id]=r;saveProgress();renderCard();
}
function renderProgress(){
  const mastered=questions.filter(q=>isMastered(q.id)).length;
  const attempted=questions.filter(q=>getRecord(q.id).attempts>0).length;
  const wrong=questions.filter(q=>getRecord(q.id).wrong>0).length;
  const working=questions.filter(q=>getRecord(q.id).attempts>0&&!isMastered(q.id)).length;
  const fresh=questions.length-mastered-working;
  $("progressMastered").textContent=mastered;
  $("progressRemaining").textContent=questions.length-mastered;
  $("progressWrong").textContent=wrong;
  $("goalPercent").textContent=Math.round(mastered/questions.length*100)+"%";
  $("goalBar").style.width=(mastered/questions.length*100)+"%";
  $("learnedSegment").style.width=(mastered/questions.length*100)+"%";
  $("workingSegment").style.width=(working/questions.length*100)+"%";
  $("newSegment").style.width=(fresh/questions.length*100)+"%";
  const mistakes=questions.filter(q=>getRecord(q.id).wrong>0).sort((a,b)=>getRecord(b.id).wrong-getRecord(a.id).wrong).slice(0,8);
  $("mistakesList").innerHTML=mistakes.length?mistakes.map(q=>`<div class="mistake-item"><span>${esc(q.number)} · ${esc(q.de)}</span><span>${getRecord(q.id).wrong} Fehler</span></div>`).join(""):"Noch keine Fehler – weiter so!";
}
function exportProgress(){
  const blob=new Blob([JSON.stringify({app:"Einbürgerungstest Trainer",version:1,exportedAt:new Date().toISOString(),progress},null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="einbuergerungstest-fortschritt.json";a.click();URL.revokeObjectURL(url);
}
function importProgress(file){
  const reader=new FileReader();reader.onload=()=>{try{const obj=JSON.parse(reader.result);if(!obj.progress||typeof obj.progress!=="object")throw new Error("Ungültige Datei");progress=obj.progress;saveProgress();renderProgress();alert("Fortschritt wurde importiert.");}catch(e){alert("Die Datei konnte nicht gelesen werden. Bitte wähle einen gültigen Fortschritts-Export.");}};reader.readAsText(file);
}

function resetProgress() {
    const hasProgress = Object.keys(progress).some(
        id => id !== "__resetAt"
    );

    if (!hasProgress) {
        alert("There is no saved learning progress to reset.");
        return;
    }

    const firstConfirm = confirm(
        "Reset ALL learning progress, including correct answers, " +
        "mistakes and bookmarks, on BOTH devices? This cannot be undone."
    );

    if (!firstConfirm) return;

    const secondConfirm = prompt(
        'Final confirmation: type RESET (capital letters) to continue.'
    );

    if (secondConfirm !== "RESET") {
        alert("Reset cancelled. Your progress has not been changed.");
        return;
    }

    // Cancel any scheduled upload of the old progress.
    clearTimeout(syncTimer);

    // The marker tells other devices that older progress must be discarded.
    const previousReset = Number(progress.__resetAt) || 0;
    const resetAt = Math.max(Date.now(), previousReset + 1);

    progress = {
        __resetAt: resetAt
    };

    cycleAnswers = {};
    selectedAnswer = null;

    // Save the empty progress locally.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        progress,
        updatedAt: new Date().toISOString()
    }));

    // Refresh all progress displays and the question deck.
    renderStats();
    renderProgress();
    startDeck();

    if (syncEnabled) {
        showSyncStatus("Resetting progress on both devices...");
        uploadProgress();
    } else {
        showSyncStatus(
            "Progress reset locally. Cloud sync is not connected yet."
        );
    }

    alert(
        "Your learning progress has been reset. " +
        "The reset will synchronise with your other device through cloud sync."
    );
}
function startExam(){
  const qs=shuffle(questions).slice(0,30);
  exam={questions:qs,answers:{},index:0,seconds:3600,finished:false};
  $("examSetup").classList.add("hidden");$("examResult").classList.add("hidden");$("examRun").classList.remove("hidden");
  renderExamQuestion();
  clearInterval(examTimerInterval);
  examTimerInterval=setInterval(()=>{if(!exam)return;exam.seconds--;const m=String(Math.floor(exam.seconds/60)).padStart(2,"0"),s=String(exam.seconds%60).padStart(2,"0");$("examTimer").textContent=m+":"+s;if(exam.seconds<=0)finishExam(true);},1000);
}
function renderExamQuestion(){
  const q=exam.questions[exam.index],answer=exam.answers[q.id];
  $("examQuestionCount").textContent=`Frage ${exam.index+1} / 30`;
  $("examBar").style.width=((exam.index+1)/30*100)+"%";
  $("examQuestion").innerHTML=`<div class="language-label">DEUTSCH</div><h3>${esc(q.de)}</h3><div class="language-label english-label">ENGLISH</div><p>${esc(q.en)}</p><div class="options">${q.options.map(o=>`<button class="option ${answer===o.letter?"selected":""}" data-exam-answer="${o.letter}"><span class="option-letter">${o.letter}</span><span class="option-text"><strong>${esc(o.de)}</strong><br>${esc(o.en)}</span></button>`).join("")}</div>`;
  $("examQuestion").querySelectorAll("[data-exam-answer]").forEach(b=>b.addEventListener("click",()=>{exam.answers[q.id]=b.dataset.examAnswer;renderExamQuestion();}));
  $("examPrev").disabled=exam.index===0;
  $("examNext").textContent=exam.index===29?"Zur Auswertung →":"Weiter →";
}
function finishExam(timeExpired=false){
  if(!exam)return;
  if(!timeExpired&&!exam.finished&&!confirm("Möchtest du den Übungstest jetzt abgeben?"))return;
  clearInterval(examTimerInterval);exam.finished=true;
  const correct=exam.questions.filter(q=>exam.answers[q.id]===q.correct).length;
  const answered=Object.keys(exam.answers).length;
  $("examRun").classList.add("hidden");$("examResult").classList.remove("hidden");
  $("examResult").innerHTML=`<p class="eyebrow">DEIN ERGEBNIS</p><div class="exam-result-score">${correct} / 30</div><h3>${correct>=15?"Gut gemacht!":"Weiter üben lohnt sich!"}</h3><p>${answered} Fragen beantwortet · ${30-answered} unbeantwortet</p><p>Dies ist ein 30-Fragen-Training mit allgemeinen Fragen, keine vollständige offizielle Prüfungssimulation.</p><button class="primary-btn" id="reviewExamBtn">Antworten überprüfen</button> <button class="secondary-btn" id="newExamBtn">Neuen Test starten</button><div id="examReview" class="exam-review"></div>`;
  $("reviewExamBtn").onclick=()=>{$("examReview").innerHTML=exam.questions.map((q,i)=>{const a=exam.answers[q.id];const right=q.options.find(o=>o.letter===q.correct);return `<div class="mistake-item"><span><strong>${i+1}. ${esc(q.de)}</strong><br>Deine Antwort: ${a||"Keine"} · Richtig: ${q.correct} – ${esc(right.de)}</span><span>${a===q.correct?"✓":"✕"}</span></div>`;}).join("");};
  $("newExamBtn").onclick=()=>{$("examResult").classList.add("hidden");$("examSetup").classList.remove("hidden");};
}
async function init(){
  try{
    const response=await fetch(DATA_URL);
    if(!response.ok)throw new Error("Die Fragen-Datei konnte nicht geladen werden.");
    questions=await response.json();
    if(!questions.length)throw new Error("Keine Fragen gefunden.");
    loadProgress();
    renderStats();
    startDeck();
    await connectCloudSync();
  }catch(err){
    document.querySelector("main").innerHTML=`<div class="exam-panel"><h2>Fragen konnten nicht geladen werden</h2><p>${esc(err.message)} Bitte öffne die Website über GitHub Pages oder einen lokalen Webserver. Ein direktes Öffnen der index.html per file:// kann das Laden der JSON-Datei blockieren.</p></div>`;
  }
}
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>setView(b.dataset.view)));
$("brandHome").addEventListener("click",e=>{e.preventDefault();setView("practice");});
$("questionFilter").addEventListener("change",e=>{filterMode=e.target.value;startDeck();});
$("prevBtn").addEventListener("click",previousQuestion);
$("nextBtn").addEventListener("click",nextQuestion);
$("bookmarkBtn").addEventListener("click",toggleBookmark);
$("practiceMistakesBtn").addEventListener("click",()=>{$("questionFilter").value="mistakes";filterMode="mistakes";startDeck();setView("practice");});
$("exportBtn").addEventListener("click",exportProgress);
$("importInput").addEventListener("change",e=>{if(e.target.files[0])importProgress(e.target.files[0]);e.target.value="";});
$("resetBtn").addEventListener("click",resetProgress);
$("startExamBtn").addEventListener("click",startExam);
$("examPrev").addEventListener("click",()=>{if(exam.index>0){exam.index--;renderExamQuestion();}});
$("examNext").addEventListener("click",()=>{if(exam.index<29){exam.index++;renderExamQuestion();}else finishExam();});
$("finishExamBtn").addEventListener("click",finishExam);
$("themeBtn").addEventListener("click",()=>{document.body.classList.toggle("dark");localStorage.setItem("trainer-dark",document.body.classList.contains("dark")?"1":"0");});
if(localStorage.getItem("trainer-dark")==="1")document.body.classList.add("dark");
document.addEventListener("keydown",e=>{if(e.target.tagName==="INPUT"||e.target.tagName==="SELECT"||e.target.tagName==="TEXTAREA")return;if($("practiceView").classList.contains("hidden"))return;if(e.key==="ArrowRight")nextQuestion();if(e.key==="ArrowLeft")previousQuestion();});
init();
