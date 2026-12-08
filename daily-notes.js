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
      ${canAssign?`<label class="daily-to"><span>Кому</span><select name="to"><option value="">Себе</option><option value="__all">Всем</option>${people.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>`:''}
    </form>
    <p class="meta" id="dailyStatus" role="status"></p><div id="dailyList"></div>`;
  const form=panel.querySelector('form'),list=panel.querySelector('#dailyList'),status=panel.querySelector('#dailyStatus');
  const add=form.querySelector('[type=submit]'),cancel=panel.querySelector('#dailyCancel');
  const day=form.elements.day,text=form.elements.text;
  let notes=[],editing=null,deleted=null;
  const rows=entries=>`<ul class="daily-list">${entries.map(note=>`<li class="daily-row" data-daily-row="${esc(note.id)}"><div class="daily-swipe-actions" aria-hidden="true">
      <button type="button" class="daily-act" data-daily-tomorrow="${esc(note.id)}">Завтра</button>
      <button type="button" class="daily-act" data-daily-move="${esc(note.id)}">Другой день</button>
      <button type="button" class="daily-act" data-daily-edit="${esc(note.id)}">Изменить</button>
      <button type="button" class="daily-act danger" data-daily-delete="${esc(note.id)}">Удалить</button></div><div class="daily-front"><label>
    <input type="checkbox" data-daily-check="${esc(note.id)}" ${note.done?'checked':''}>
    <span>${esc(note.text)}${who(note)}${note.day!==day.value?`<small>${fmtDate(note.day)}</small>`:''}${note.moved?.length?`<small>перенесена с ${fmtDate(note.moved[note.moved.length-1].from)}</small>`:''}</span></label>
    <div class="daily-row-actions">
      <button class="daily-icon" data-daily-open="${esc(note.id)}" type="button" aria-label="Действия: перенести, изменить, удалить" title="Перенести, изменить, удалить">⋯</button>
    </div></div></li>`).join('')}</ul>`;
  const draw=()=>{
    const chosen=notes.filter(note=>visible(note)&&note.day===day.value);
    const overdue=notes.filter(note=>visible(note)&&note.day<today&&note.day!==day.value&&!note.done);
    list.innerHTML=(chosen.length?rows(chosen)+'<p class="daily-tip">Смахните задачу влево, чтобы перенести на завтра или другой день.</p>':'<p class="meta">На выбранную дату задач нет.</p>')+
      (overdue.length?`<details class="daily-overdue" ${day.value===today?'open':''}><summary>Просрочено · ${overdue.length}</summary>${rows(overdue)}</details>`:'');
  };
  const reset=()=>{editing=null;text.value='';add.textContent='+';cancel.hidden=true;};
  const save=async(change,message)=>{
    try{notes=await updateDailyNotes(change);if(panel.isConnected){draw();status.textContent=message;}return true;}
    catch(error){status.textContent=error.message;return false;}
  };
  try{notes=(await docGet(DAILY_NOTES_ID))?.notes||[];}catch(error){status.textContent='Не удалось открыть ежедневник.';}
  if(!panel.isConnected)return;
  draw();
  day.onchange=draw;
  cancel.onclick=()=>{reset();draw();};
  panel.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {dailyEdit,dailyDelete,dailyUndo,dailyMove,dailyTomorrow,dailyOpen}=button.dataset;
    if(dailyOpen){const row=button.closest('.daily-row');if(row.classList.contains('open'))closeRows();else openRow(row);return;}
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
      button.replaceWith(picker);picker.focus();try{picker.showPicker();}catch{}
      return;
    }
    if(dailyEdit){
      const note=notes.find(entry=>entry.id===dailyEdit);
      if(!note)return;
      editing=note.id;text.value=note.text;day.value=note.day;add.textContent='Сохранить';cancel.hidden=false;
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
  // Смахивание задачи влево открывает действия: Завтра, Другой день, Изменить, Удалить.
  const closeRows=()=>list.querySelectorAll('.daily-row.open').forEach(r=>r.classList.remove('open'));
  const openRow=row=>{closeRows();const a=row.querySelector('.daily-swipe-actions');row.classList.add('open');row.style.setProperty('--daily-reveal',a.offsetWidth+'px');};
  let swipe=null;
  list.addEventListener('pointerdown',e=>{const row=e.target.closest('.daily-row');if(!row||e.target.closest('.daily-swipe-actions,input,button'))return;swipe={row,x:e.clientX,y:e.clientY};});
  list.addEventListener('pointermove',e=>{if(!swipe)return;const dx=e.clientX-swipe.x,dy=e.clientY-swipe.y;if(Math.abs(dy)>30&&Math.abs(dy)>Math.abs(dx)){swipe=null;return;}
    if(dx<-50){openRow(swipe.row);swipe.done=true;swipe=null;}else if(dx>50){swipe.row.classList.remove('open');swipe.done=true;swipe=null;}});
  list.addEventListener('pointerup',()=>{swipe=null;});list.addEventListener('pointercancel',()=>{swipe=null;});
  list.addEventListener('click',e=>{if(e.target.closest('.daily-row.open .daily-front')&&!e.target.closest('button')){e.preventDefault();closeRows();}},true);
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
    if(!await save(current=>current.map(note=>note.id===id?{...note,done}:note),done?'Задача выполнена.':'Задача снова открыта.')){
      checkbox.checked=!done;checkbox.disabled=false;
    }
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const content=text.value.trim(),date=day.value,id=editing,to=form.elements.to?.value||'';
    if(!content||!date)return;
    add.disabled=true;
    const ok=await save(current=>id?current.map(note=>note.id===id?{...note,text:content,day:date}:note):
      [...current,{id:crypto.randomUUID(),text:content,day:date,done:false,by:self,...(to?{to,from:self}:{})}],id?'Задача обновлена.':to?`Задача отправлена: ${to==='__all'?'всем':to}. В вашем ежедневнике её не будет.`:'Задача добавлена.');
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
