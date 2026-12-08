'use strict';

const DAILY_NOTES_ID='workspace-daily-notes';

function updateDailyNotes(change){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('docs','readwrite'),store=tx.objectStore('docs'),read=store.get(DAILY_NOTES_ID);
    let notes,failure;
    read.onsuccess=()=>{
      const state=read.result||{id:DAILY_NOTES_ID,kind:'daily_notes',notes:[]};
      try{
        notes=change(state.notes);
        store.put({...state,notes});
      }catch(error){failure=error;tx.abort();}
    };
    tx.oncomplete=()=>resolve(notes);
    tx.onabort=()=>reject(failure||tx.error||new Error('Не удалось сохранить запись.'));
  });
}

// Сроки из журналов (СИЗ, инструктажи, проверка знаний…): напоминание за 2 дня и при просрочке.
// Начальник и мастер видят все сроки, монтёр — только свои.
function registerDue(self,manager){
  if(typeof registerEntries!=='function')return [];
  const limit=new Date(workplaceDay()+'T12:00:00');limit.setDate(limit.getDate()+2);const until=limit.toISOString().slice(0,10);
  return registerEntries().filter(x=>x.next&&x.next<=until&&(manager||samePerson(x.person,self)));
}
// Счётчик на значке приложения — только для того, кто сейчас вошёл: новые задачи, выполненные поручения, сроки журналов.
async function dailyBadgeCount(self,manager){
  if(!self)return 0;
  let notes=[];try{notes=(await docGet(DAILY_NOTES_ID))?.notes||[];}catch{}
  const fresh=notes.filter(n=>n.to&&(samePerson(n.to,self)||(n.to==='__all'&&!samePerson(n.from,self)))&&!(n.seen||[]).some(x=>samePerson(x,self))).length;
  const done=notes.filter(n=>n.to&&n.from&&samePerson(n.from,self)&&n.done&&!n.doneSeen).length;
  return fresh+done+registerDue(self,manager).length;
}

// Задачи можно давать сотрудникам: начальник и мастер выбирают «Кому» (журнал замечаний ПСГИ-003).
// Без сервера задача видна получателю только на этом телефоне; на другой телефон её отправляют сообщением.
async function bindDailyNotes(panel){
  const today=workplaceDay();
  const self=me()||'',canAssign=!location.hash.startsWith('#/e');
  const people=getStaff().filter(n=>n!==self);
  // Задача с получателем видна только получателю («Всем» — всем, кроме постановщика). Личные — только автору.
  // Старые записи без автора видны только на столах начальника и мастера.
  const visible=n=>n.to?(samePerson(n.to,self)||(n.to==='__all'&&!samePerson(n.from,self))):(n.by!==undefined?(n.by===self||samePerson(n.by,self)):canAssign);
  const who=n=>n.from&&n.from!==self?`<small class="daily-who">от ${esc(n.from)}</small>`:'';
  panel.innerHTML=`<form id="dailyNoteForm">
      <div class="daily-heading"><h2>Ежедневник</h2>
        <input type="date" name="day" aria-label="Дата ежедневника" value="${today}" required></div>
      <div class="daily-add"><textarea name="text" rows="1" maxlength="1000" required placeholder="Новая задача" aria-label="Что сделать"></textarea><button class="btn accent small" type="submit" aria-label="Добавить задачу">+</button><button class="btn ghost small" type="button" id="dailyCancel" hidden>Отмена</button></div>
      <div class="daily-opts"><label class="daily-to"><span>Срок до</span><input type="date" name="until" aria-label="Выполнить до"></label>
      ${canAssign?`<label class="daily-to"><span>Кому</span><select name="to"><option value="">Себе</option><option value="__all">Всем</option>${people.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>`:''}</div>
    </form>${typeof notifyBtnHTML==='function'&&canNotify()&&Notification.permission==='default'?'<button type="button" class="btn ghost small" id="dailyNotif">🔔 Включить уведомления о задачах</button>':''}
    <p class="meta" id="dailyStatus" role="status"></p><div id="dailyList"></div>`;
  const form=panel.querySelector('form'),list=panel.querySelector('#dailyList'),status=panel.querySelector('#dailyStatus');
  const add=form.querySelector('[type=submit]'),cancel=panel.querySelector('#dailyCancel');
  const day=form.elements.day,text=form.elements.text;
  let notes=[],editing=null,deleted=null;
  const until=n=>n.until&&n.until!==n.day?`<small class="daily-until${!n.done&&n.until<today?' late':''}">до ${fmtDate(n.until)}</small>`:'';
  const doneBy=n=>n.done&&n.doneBy&&!samePerson(n.doneBy,self)?`<small>выполнил ${esc(n.doneBy)}</small>`:'';
  // Действия видны сразу: перенести (календарь), изменить (карандаш), удалить (урна).
  const rows=entries=>`<ul class="daily-list">${entries.map(note=>`<li class="daily-row" data-daily-row="${esc(note.id)}"><div class="daily-front"><label>
    <input type="checkbox" data-daily-check="${esc(note.id)}" ${note.done?'checked':''}>
    <span>${esc(note.text)}${who(note)}${until(note)}${doneBy(note)}${note.day!==day.value?`<small>${fmtDate(note.day)}</small>`:''}${note.moved?.length?`<small>перенесена с ${fmtDate(note.moved[note.moved.length-1].from)}</small>`:''}</span></label>
    <div class="daily-row-actions">
      <button class="daily-icon" data-daily-move="${esc(note.id)}" type="button" aria-label="Перенести на другой день" title="Перенести на другой день">${icon('calendar')}</button>
      <button class="daily-icon" data-daily-edit="${esc(note.id)}" type="button" aria-label="Изменить" title="Изменить">${icon('edit')}</button>
      <button class="daily-icon danger" data-daily-delete="${esc(note.id)}" type="button" aria-label="Удалить" title="Удалить">${icon('trash')}</button>
    </div></div></li>`).join('')}</ul>`;
  const draw=()=>{
    const chosen=notes.filter(note=>visible(note)&&note.day===day.value);
    const overdue=notes.filter(note=>visible(note)&&(note.until||note.day)<today&&note.day!==day.value&&!note.done);
    list.innerHTML=(chosen.length?rows(chosen):'<p class="meta">На выбранную дату задач нет.</p>')+
      (overdue.length?`<details class="daily-overdue" ${day.value===today?'open':''}><summary>Просрочено · ${overdue.length}</summary>${rows(overdue)}</details>`:'');
  };
  const reset=()=>{editing=null;text.value='';form.elements.until.value='';add.textContent='+';cancel.hidden=true;};
  const save=async(change,message)=>{
    try{notes=await updateDailyNotes(change);if(panel.isConnected){draw();status.textContent=message;}return true;}
    catch(error){status.textContent=error.message;return false;}
  };
  try{notes=(await docGet(DAILY_NOTES_ID))?.notes||[];}catch(error){status.textContent='Не удалось открыть ежедневник.';}
  if(!panel.isConnected)return;
  draw();
  const due=registerDue(self,canAssign);
  if(due.length){
    const box=document.createElement('div');box.className='daily-due';
    box.innerHTML=`<b>Сроки по журналам</b>${due.map(x=>`<a href="${canAssign?'#/b/registers/'+esc(x.kind||'ppe'):'#/e'}"><span>${esc(x.title)} — ${esc(x.person)}</span><small class="${x.next<today?'late':''}">${x.next<today?'просрочено с':'до'} ${fmtDate(x.next)}</small></a>`).join('')}`;
    form.after(box);
    for(const x of due){const key='psgiDueNotified:'+(x.id||x.created||x.title)+':'+x.next+':'+self;if(!lsGet(key)){lsSet(key,'1');notify('Срок по журналу',`${x.title} — ${x.person}: ${x.next<today?'просрочено с':'до'} ${fmtDate(x.next)}`,location.hash);}}
  }
  const nb=panel.querySelector('#dailyNotif');if(nb)nb.onclick=async()=>{const p=await Notification.requestPermission();nb.remove();status.textContent=p==='granted'?'Уведомления о задачах включены.':'Уведомления не разрешены.';};
  // Уведомления: получателю — о новой задаче, постановщику — о выполнении. Пока работает на одном телефоне, между телефонами — после сервера.
  const fresh=notes.filter(n=>n.to&&visible(n)&&!(n.seen||[]).some(x=>samePerson(x,self)));
  const doneNews=notes.filter(n=>n.to&&n.from&&samePerson(n.from,self)&&n.done&&!n.doneSeen);
  if(self&&(fresh.length||doneNews.length)){
    for(const n of fresh)notify('Новая задача',`От ${n.from||'руководителя'}: ${n.text}${n.until?` (до ${fmtDate(n.until)})`:''}`,location.hash);
    for(const n of doneNews)notify('Задача выполнена',`${n.doneBy||'Сотрудник'}: ${n.text}`,location.hash);
    if(fresh.length)status.textContent=`Новых задач: ${fresh.length}.`;
    if(doneNews.length)status.textContent=(status.textContent?status.textContent+' ':'')+`Выполнено ваших поручений: ${doneNews.length}.`;
    const ids=new Set(fresh.map(n=>n.id)),dids=new Set(doneNews.map(n=>n.id));
    try{notes=await updateDailyNotes(cur=>cur.map(n=>({...n,...(ids.has(n.id)?{seen:[...(n.seen||[]),self]}:{}),...(dids.has(n.id)?{doneSeen:true}:{})})));}catch{}
    if(panel.isConnected)draw();
  }
  if(typeof counts==='function')counts().catch(()=>{});
  day.onchange=draw;
  cancel.onclick=()=>{reset();draw();};
  panel.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {dailyEdit,dailyDelete,dailyUndo,dailyMove,dailyTomorrow}=button.dataset;
    if(dailyTomorrow){
      const note=notes.find(entry=>entry.id===dailyTomorrow);if(!note)return;
      const next=new Date(note.day+'T12:00:00');next.setDate(next.getDate()+1);const to=next.toISOString().slice(0,10);
      await save(current=>current.map(n=>n.id===note.id?{...n,day:to,moved:[...(n.moved||[]),{from:n.day,to,at:Date.now()}]}:n),`Задача перенесена на ${fmtDate(to)}.`);
      return;
    }
    // Перенос задачи: выбираем новую дату, текст и отметка сохраняются, в истории — откуда перенесена.
    if(dailyMove){
      const note=notes.find(entry=>entry.id===dailyMove);if(!note)return;
      const picker=document.createElement('input');picker.type='date';picker.className='daily-move-date';picker.value=note.day;picker.dataset.dailyMovedate=note.id;picker.setAttribute('aria-label','Новая дата задачи');
      button.after(picker);try{picker.showPicker();}catch{picker.focus();}
      picker.addEventListener('blur',()=>setTimeout(()=>picker.remove(),300));
      return;
    }
    if(dailyEdit){
      const note=notes.find(entry=>entry.id===dailyEdit);
      if(!note)return;
      editing=note.id;text.value=note.text;day.value=note.day;form.elements.until.value=note.until||'';add.textContent='Сохранить';cancel.hidden=false;
      text.focus();draw();
    }
    if(dailyDelete){
      button.disabled=true;
      let removed;
      const ok=await save(current=>{
        const index=current.findIndex(note=>note.id===dailyDelete);
        if(index<0)return current;
        removed={index,note:current[index]};
        return current.filter(note=>note.id!==dailyDelete);
      },'Задача удалена.');
      if(!ok){button.disabled=false;return;}
      if(editing===dailyDelete)reset();
      if(removed&&panel.isConnected){
        deleted=removed;
        const undo=document.createElement('button');
        undo.type='button';undo.className='daily-undo';undo.dataset.dailyUndo='1';undo.textContent='Отменить';
        status.append(' ',undo);
      }
    }
    if(dailyUndo&&deleted){
      const {note,index}=deleted;
      button.disabled=true;
      const ok=await save(current=>{
        if(current.some(entry=>entry.id===note.id))return current;
        const restored=current.slice();restored.splice(index,0,note);return restored;
      },'Задача восстановлена.');
      if(ok)deleted=null;else button.disabled=false;
    }
  };
  list.onchange=async event=>{
    const movedId=event.target.dataset.dailyMovedate;
    if(movedId){
      const to=event.target.value;if(!to)return;
      await save(current=>current.map(note=>note.id===movedId&&note.day!==to?{...note,day:to,moved:[...(note.moved||[]),{from:note.day,to,at:Date.now()}]}:note),`Задача перенесена на ${fmtDate(to)}.`);
      return;
    }
    const checkbox=event.target,id=checkbox.dataset.dailyCheck;
    if(!id)return;
    const done=checkbox.checked;checkbox.disabled=true;
    if(!await save(current=>current.map(note=>note.id===id?{...note,done,doneBy:done?self:'',doneAt:done?Date.now():0,doneSeen:false}:note),done?'Задача выполнена.':'Задача снова открыта.')){
      checkbox.checked=!done;checkbox.disabled=false;
    }
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const content=text.value.trim(),date=day.value,id=editing,to=form.elements.to?.value||'',due=form.elements.until.value>date?form.elements.until.value:'';
    if(!content||!date)return;
    add.disabled=true;
    const ok=await save(current=>id?current.map(note=>note.id===id?{...note,text:content,day:date,until:due}:note):
      [...current,{id:crypto.randomUUID(),text:content,day:date,until:due,done:false,by:self,...(to?{to,from:self}:{})}],id?'Задача обновлена.':to?`Задача отправлена: ${to==='__all'?'всем':to}. В вашем ежедневнике её не будет.`:'Задача добавлена.');
    add.disabled=false;
    if(ok&&editing===id&&text.value.trim()===content)reset();
    // Отправить задачу получателю сообщением (Telegram, WhatsApp, СМС) — пока нет общего сервера.
    if(ok&&to&&!id&&panel.isConnected){
      const msg=`Задача от ${self||'руководителя'} на ${fmtDate(date)}: ${content}`;
      const send=document.createElement('button');send.type='button';send.className='daily-undo';send.textContent='Отправить сообщением';
      send.onclick=async()=>{try{if(navigator.share)await navigator.share({text:msg});else{await navigator.clipboard.writeText(msg);status.textContent='Текст задачи скопирован — вставьте его в сообщение.';}}catch{}};
      status.append(' ',send);
    }
  };
}
