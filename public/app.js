let csrfToken=null, currentUser=null;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(url,options={}){const headers={'Content-Type':'application/json',...(options.headers||{})};if(csrfToken)headers['x-csrf-token']=csrfToken;const r=await fetch(url,{...options,headers});let data={};try{data=await r.json()}catch{}if(!r.ok)throw new Error(data.error||'Request failed');return data}
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2600)}
function updateReportDate(){const el=$('reportDateText');if(!el)return;const now=new Date();const formatted=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',weekday:'long',day:'2-digit',month:'long',year:'numeric'}).format(now);el.textContent=formatted;}
updateReportDate();
setInterval(updateReportDate,60000);

function showApp(user){currentUser=user;updateReportDate();$('loginView').classList.add('hidden');$('appView').classList.remove('hidden');$('pageTitle').textContent=user.role==='admin'?'Fleet Dashboard':'Driver Portal';$('welcomeText').textContent=user.role==='admin'?'Monitor your fleet activity and manage registered trucks.':`Signed in as ${user.username}`;if(user.role==='admin'){$('adminPanel').classList.remove('hidden');$('driverPanel').classList.add('hidden');if($('pdfSummaryBtn'))$('pdfSummaryBtn').classList.remove('hidden');loadDashboard()}else{$('driverPanel').classList.remove('hidden');$('adminPanel').classList.add('hidden');if($('pdfSummaryBtn'))$('pdfSummaryBtn').classList.add('hidden');$('driverTruck').value=user.username;loadHistory()}}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginError').textContent='';try{const d=await api('/api/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value})});csrfToken=d.csrf;showApp(d.user)}catch(err){$('loginError').textContent=err.message}});
$('logoutBtn').addEventListener('click',async()=>{try{await api('/api/logout',{method:'POST',body:'{}'})}catch{}csrfToken=null;currentUser=null;if($('pdfSummaryBtn'))$('pdfSummaryBtn').classList.add('hidden');$('appView').classList.add('hidden');$('loginView').classList.remove('hidden');$('password').value='';$('username').value=''});
function fmt(d){return new Date(d).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}
function statusClass(s){return s==='Workshop'?'workshop':s==='Depot'?'parked':s==='Broken-down'?'broken':''}
async function loadDashboard(){updateReportDate();try{const d=await api('/api/dashboard');const c=d.counts;const MONTHS_LIST=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const MONTHS_EN=['January','February','March','April','May','June','July','August','September','October','November','December'];
const curMonthIdx=new Date().getMonth();
const curMonthKey='trips_'+MONTHS_LIST[curMonthIdx];
const totalMonthlyTrips=(d.latest||[]).reduce((sum,t)=>sum+(Number(t[curMonthKey])||0),0);
if($('sMonthlyTrips'))$('sMonthlyTrips').textContent=totalMonthlyTrips;
if($('sMonthlyTripsLabel'))$('sMonthlyTripsLabel').textContent=`Total trips for ${MONTHS_EN[curMonthIdx]}`;
$('sRegistered').textContent=c.registered;const statusMap=[['In-transit','sInTransit'],['Border','sBorder'],['At Customer','sAtCustomer'],['Returning back','sReturning'],['Depot','sDepot'],['Waiting Mileage','sWaitingMileage'],['Waiting for loading','sWaitingForLoading'],['Broken-down','sBrokenDown'],['Workshop','sWorkshop']];
const renderTruckList=(elId,items)=>{const el=$('trucklist-'+elId);if(!el)return;if(!items.length){el.innerHTML='<p class="no-trucks">No trucks</p>';return}el.innerHTML='<ol class="stat-truck-ol">'+items.map(t=>`<li>${esc(t.registration)}${t.created_at?` (${Number(t.days)||0}d)`:''}</li>`).join('')+'</ol>'};
const monthlyActiveTrucks=(d.latest||[]).filter(t=>(Number(t[curMonthKey])||0)>0);
const elMonthly=$('trucklist-sMonthlyTrips');
if(elMonthly){if(!monthlyActiveTrucks.length){elMonthly.innerHTML='<p class="no-trucks">No trips recorded for this month</p>';}else{elMonthly.innerHTML='<ol class="stat-truck-ol">'+monthlyActiveTrucks.map(t=>`<li>${esc(t.registration)} (${Number(t[curMonthKey])})</li>`).join('')+'</ol>';}}
const delayedTrucks=(d.latest||[]).filter(t=>t.created_at && Number(t.days)>5).sort((a,b)=>Number(b.days)-Number(a.days));
if($('sDelayed5'))$('sDelayed5').textContent=delayedTrucks.length;
const elDelayed=$('trucklist-sDelayed5');
if(elDelayed){if(!delayedTrucks.length){elDelayed.innerHTML='<p class="no-trucks">No trucks delayed more than 5 days</p>';}else{elDelayed.innerHTML='<ol class="stat-truck-ol">'+delayedTrucks.map(t=>`<li>${esc(t.registration)} (${Number(t.days)}d)</li>`).join('')+'</ol>';}}
renderTruckList('sRegistered',d.latest||[]);
statusMap.forEach(([k,id])=>{$(id).textContent=c[k]||0;renderTruckList(id,(d.latest||[]).filter(t=>t.status===k))});$('updatesTable').innerHTML=d.latest.map(x=>`<tr data-truck-id="${x.truck_id}"><td class="truck-reg">${esc(x.registration)}</td><td><input class="admin-field" data-field="location" value="${esc(x.location||'')}" placeholder="Location"></td><td><input class="admin-field days-field" data-field="days" type="number" min="0" value="${x.created_at?esc(x.days):''}" placeholder="Days"></td><td><input class="admin-field" data-field="destination" value="${esc(x.destination||'')}" placeholder="Customer name"></td><td><select class="admin-field" data-field="status"><option value="">Select status</option>${['In-transit','At Customer','Border','Returning back','Depot','Workshop','Waiting Mileage','Waiting for loading','Broken-down'].map(v=>`<option ${x.status===v?'selected':''}>${v}</option>`).join('')}</select></td>${['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].map(m=>`<td class="m-${m}"><input class="admin-field month-field" data-field="trips_${m}" type="number" min="0" value="${esc(x['trips_'+m]??0)}" placeholder="0"></td>`).join('')}</tr>`).join('');const autoSaveTimers={};
function saveRowAuto(row){
  const tid=row.dataset.truckId;
  if(!tid)return;
  const payload={};
  row.querySelectorAll('[data-field]').forEach(f=>payload[f.dataset.field]=f.value);
  api('/api/admin-update/'+tid,{method:'PATCH',body:JSON.stringify(payload)})
    .then(()=>{recalcMonthlyTotals();toast('Saved automatically');})
    .catch(e=>toast(e.message));
}
$('updatesTable').querySelectorAll('[data-field]').forEach(f=>{
  const row=f.closest('tr');
  const tid=row.dataset.truckId;
  if(f.tagName==='SELECT'){
    f.addEventListener('change',()=>saveRowAuto(row));
  }else{
    f.addEventListener('input',()=>{
      if(f.dataset.field.startsWith('trips_'))recalcMonthlyTotals();
      clearTimeout(autoSaveTimers[tid]);
      autoSaveTimers[tid]=setTimeout(()=>saveRowAuto(row),600);
    });
    f.addEventListener('change',()=>{
      clearTimeout(autoSaveTimers[tid]);
      saveRowAuto(row);
    });
  }
});recalcMonthlyTotals();
$('updatesTable').querySelectorAll('input[data-field^="trips_"]').forEach(inp=>inp.addEventListener('input',recalcMonthlyTotals));
cachedTrucks=d.trucks||[];renderRegisteredTrucks();}catch(e){toast(e.message)}}
let cachedTrucks=[];
function renderRegisteredTrucks(){
  const box=$('registeredTrucksList');
  if(!box)return;
  const q=($('truckSearchInput')?.value||'').trim().toLowerCase();
  const list=q?cachedTrucks.filter(t=>String(t.registration||'').toLowerCase().includes(q)):cachedTrucks;
  if(!list.length){box.innerHTML='<p class="empty">No matching trucks.</p>';return;}
  box.innerHTML=list.map((t,i)=>`<div class="reg-truck-row" data-id="${t.id}">
    <span class="reg-num">${i+1}.</span>
    <input class="reg-edit-input" value="${esc(t.registration)}" aria-label="Truck registration">
    <div class="reg-actions">
      <button type="button" class="btn-edit-truck" data-edit="${t.id}">Edit</button>
      <button type="button" class="btn-del-truck" data-del="${t.id}">Delete</button>
    </div>
  </div>`).join('');
  box.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',async()=>{
    const id=btn.dataset.edit;
    const row=btn.closest('.reg-truck-row');
    const reg=row.querySelector('.reg-edit-input').value.trim();
    if(!reg)return toast('Enter a valid registration');
    try{
      await api('/api/trucks/'+id+'/registration',{method:'PATCH',body:JSON.stringify({registration:reg})});
      toast('Truck updated');
      loadDashboard();
    }catch(e){toast(e.message);}
  }));
  box.querySelectorAll('[data-del]').forEach(btn=>btn.addEventListener('click',async()=>{
    const id=btn.dataset.del;
    const row=btn.closest('.reg-truck-row');
    const reg=row.querySelector('.reg-edit-input').value.trim();
    if(!confirm(`Delete truck ${reg} and its updates?`))return;
    try{
      await api('/api/trucks/'+id,{method:'DELETE'});
      toast('Truck deleted');
      loadDashboard();
    }catch(e){toast(e.message);}
  }));
}
if($('truckSearchInput'))$('truckSearchInput').addEventListener('input',renderRegisteredTrucks);

$('quickAddTruck').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/trucks',{method:'POST',body:JSON.stringify({registration:$('quickTruckReg').value})});$('quickTruckReg').value='';toast('Truck added');loadDashboard()}catch(e){toast(e.message)}});
$('exportBtn').addEventListener('click',()=>{const a=document.createElement('a');a.href='/api/export.csv';a.click()});
$('updateForm').addEventListener('submit',async e=>{e.preventDefault();$('updateMessage').textContent='';try{await api('/api/updates',{method:'POST',body:JSON.stringify({location:$('location').value,days:Number($('days').value),destination:$('destination').value,status:$('status').value,notes:$('notes').value})});$('updateMessage').textContent='Your truck update has been submitted successfully.';$('location').value='';$('days').value='';$('destination').value='';$('notes').value='';loadHistory()}catch(e){$('updateMessage').textContent=e.message}});
async function loadHistory(){try{const rows=await api('/api/updates');$('driverHistory').innerHTML=rows.length?rows.map(x=>`<div class="history-item"><strong>${esc(x.location)} → ${esc(x.destination)}</strong><p><span class="status ${statusClass(x.status)}">${esc(x.status)}</span></p><small>${fmt(x.created_at)}${x.notes?' · '+esc(x.notes):''}</small></div>`).join(''):'<p class="empty">No updates submitted yet.</p>'}catch(e){toast(e.message)}}
setInterval(()=>{if(currentUser?.role==='admin' && !$('appView').classList.contains('hidden')) loadDashboard();},30000);
(async()=>{try{const d=await api('/api/config');if(d.authenticated){csrfToken=d.csrf;showApp(d.user)}}catch{}})();

if($('pdfSummaryBtn'))$('pdfSummaryBtn').addEventListener('click',()=>{
  updateReportDate();
  const prevTitle=document.title;
  const dateStr=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Nairobi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  document.title=`LAKE-TRANS-Daily-Summary-${dateStr}`;
  window.print();
  setTimeout(()=>{document.title=prevTitle;},500);
});


const MONTHS_KEYS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
function recalcMonthlyTotals(){
  const table=$('updatesTable');
  if(!table)return;
  const sums=Object.fromEntries(MONTHS_KEYS.map(m=>[m,0]));
  table.querySelectorAll('tr[data-truck-id]').forEach(row=>{
    MONTHS_KEYS.forEach(m=>{
      const inp=row.querySelector(`input[data-field="trips_${m}"]`);
      const v=inp?Number(inp.value):0;
      if(Number.isFinite(v) && v>0)sums[m]+=v;
    });
  });
  let grand=0;
  MONTHS_KEYS.forEach(m=>{
    const el=$('tot-'+m);
    if(el)el.textContent=sums[m];
    grand+=sums[m];
  });
  if($('tot-all'))$('tot-all').textContent=grand;
}
