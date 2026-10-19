const $ = id => document.getElementById(id);
let secret = '', rows = [], page = 0, selected = null, requestVersion = 0, detailVersion = 0;
const labels = { started: 'Iniciada', in_progress: 'En curso', ended: 'Finalizada' };
const date = value => new Date(value).toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'medium', timeStyle: 'short' });
const day = value => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
const duration = seconds => `${Math.floor(seconds/60)}m ${Math.round(seconds%60)}s`;
function el(tag, text, className) { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; }
async function api(params) {
 const response = await fetch('/.netlify/functions/dashboard?' + new URLSearchParams(params), { headers: { Authorization: `Bearer ${secret}` }, cache: 'no-store' });
 let data; try { data = await response.json(); } catch { throw Error('El servidor del dashboard no está disponible. Usa Netlify o el preview del proyecto.'); }
 if (!response.ok) { if(response.status === 401) logout(); throw Error(data.error || 'No pudimos cargar los datos.'); } return data.rows;
}
function logout() { secret=''; rows=[]; selected=null; requestVersion++; detailVersion++; $('workspace').hidden=true; $('login').hidden=false; $('logout').hidden=true; $('password').value=''; $('list').replaceChildren(); $('detail').replaceChildren(); $('notice').textContent='Sesión cerrada.'; }
function metrics() {
 const total=rows.length, ended=rows.filter(r=>r.status==='ended').length, seconds=rows.reduce((sum,r)=>sum+r.duration_seconds,0);
 $('total').textContent=total.toLocaleString('es-CL'); $('ended').textContent=ended; $('rate').textContent=`${total ? Math.round(ended/total*100) : 0}% de las sesiones`; $('duration').textContent=duration(total ? seconds/total : 0); $('time').textContent=duration(seconds);
 const days=Number($('period').value), counts=new Map();
 for(let i=days;i>=0;i--) { const key=day(Date.now()-i*86400000); counts.set(key,0); }
 for(const row of rows) {const key=day(row.created_at); counts.set(key,(counts.get(key)||0)+1);}
 const max=Math.max(1,...counts.values()); $('chart').replaceChildren();
 for(const [key,count] of counts) { const bar=el('div','','bar'); bar.style.height=`${count ? Math.max(3,count/max*100) : 1}%`; bar.title=`${key}: ${count} conversaciones`; $('chart').append(bar); }
 $('chart').setAttribute('aria-label', [...counts].map(([key,count])=>`${key}: ${count}`).join('; '));
 $('start-date').textContent=[...counts.keys()][0]; $('end-date').textContent=day(Date.now()); $('states').replaceChildren();
 for(const [status,label] of Object.entries(labels)) { const count=rows.filter(r=>r.status===status).length, state=el('div','','state'), line=el('div'), track=el('div','','track'), fill=el('span'); line.append(el('span',label),el('span',count)); fill.style.width=`${total ? count/total*100 : 0}%`; track.append(fill); state.append(line,track); $('states').append(state); }
}
function renderList() {
 const q=$('search').value.trim().toLocaleLowerCase(), status=$('status').value;
 const filtered=rows.filter(r=>(status==='all'||r.status===status)&&`${r.summary||''} ${r.id}`.toLocaleLowerCase().includes(q));
 $('count').textContent=`${filtered.length} de ${rows.length} cargadas`; $('list').replaceChildren();
 for(const row of filtered) { const button=el('button','',`row${selected===row.id?' selected':''}`), top=el('div','','row-top'); top.append(el('span',date(row.created_at)),el('span',labels[row.status]||row.status,'badge')); button.append(top,el('p',row.summary||'Sin resumen registrado'),el('small',`${duration(row.duration_seconds)} · ${row.id.slice(0,8)}`)); button.setAttribute('aria-pressed',String(selected===row.id)); button.onclick=()=>openDetail(row.id); $('list').append(button); }
 if(!filtered.length) $('list').append(el('p',rows.length?'No hay conversaciones con estos filtros.':'No hay conversaciones registradas en este período.','empty'));
}
async function openDetail(id) {
 selected=id; renderList(); const version=++detailVersion; $('detail').replaceChildren(el('p','Cargando conversación…'));
 try {const [row]=await api({id}); if(version!==detailVersion||!secret)return; if(!row)throw Error('Conversación no encontrada.'); const detail=$('detail'); detail.replaceChildren(el('p','CONVERSACIÓN · '+labels[row.status],'eyebrow'),el('h2',date(row.created_at)),el('small',`${row.id} · ${duration(row.duration_seconds)}`));
 detail.append(el('h2','Resumen'),el('p',row.summary||'Sin resumen registrado.','summary'),el('small',row.summary_kind==='ai'?'Resumen generado por IA.':'Extracto de los mensajes del visitante.'),el('h2','Transcripción'));
 if(!row.transcript?.length) detail.append(el('p','Esta sesión no tiene mensajes guardados.'));
 for(const turn of row.transcript||[]) {const bubble=el('div','',`bubble ${turn.role==='user'?'user':'assistant'}`); bubble.append(el('b',turn.role==='user'?'VISITANTE':'ASISTENTE'),el('span',turn.text)); detail.append(bubble);}
 } catch(error) {if(version===detailVersion)$('detail').replaceChildren(el('p',error.message));}
}
async function load(append=false) {
 const version=++requestVersion; $('refresh').disabled=true; $('more').disabled=true; $('notice').textContent='Consultando Supabase…';
 if(!append){page=0; rows=[]; selected=null; detailVersion++; $('list').replaceChildren(); $('detail').replaceChildren(el('p','Selecciona una conversación para leer su transcripción.')); $('workspace').hidden=true;}
 try { const batch=await api({days:$('period').value,page:append?page+1:0}); if(version!==requestVersion||!secret)return; rows=append?[...rows,...batch]:batch; if(append)page++; $('workspace').hidden=false; $('login').hidden=true; $('logout').hidden=false; $('more').hidden=batch.length<500; metrics(); renderList(); $('notice').textContent=`Actualizado ${date(Date.now())} · ${rows.length} sesiones cargadas${batch.length===500?' · Hay más datos: carga la siguiente página para completar las métricas.':''}`; }
 catch(error){ if(version===requestVersion){$('notice').textContent=error.message; if(!rows.length){$('login').hidden=false;$('workspace').hidden=true;}} }
 finally {if(version===requestVersion){$('refresh').disabled=false;$('more').disabled=false;}}
}
$('login').onsubmit=event=>{event.preventDefault();secret=$('password').value;$('password').value='';load();};
$('logout').onclick=logout; $('refresh').onclick=()=>{if(secret)load();}; $('period').onchange=()=>{if(secret)load();}; $('search').oninput=renderList; $('status').onchange=renderList; $('more').onclick=()=>load(true);
for(const button of document.querySelectorAll('[data-view]')) button.onclick=()=>{for(const item of document.querySelectorAll('[data-view]'))item.classList.toggle('active',item===button); $('overview').hidden=button.dataset.view!=='overview'; $('title').textContent=button.dataset.view==='overview'?'Una mirada a cada interacción.':'El contexto detrás de cada conversación.';};
