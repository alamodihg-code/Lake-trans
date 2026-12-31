require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const required = ['SESSION_SECRET','ADMIN_PASSWORD','DRIVER_SHARED_PASSWORD'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');

const app = express();
// Render's filesystem is ephemeral unless a Persistent Disk is mounted.
// Set DATA_DIR=/var/data in Render and attach a disk at /var/data to keep
// the SQLite fleet database and login sessions across restarts/deploys.
const dbDir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dbDir, {recursive:true});
const db = new Database(path.join(dbDir,'fleet.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS trucks (id INTEGER PRIMARY KEY AUTOINCREMENT, registration TEXT UNIQUE NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, truck_id INTEGER NOT NULL, location TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 0, destination TEXT NOT NULL, status TEXT NOT NULL, notes TEXT DEFAULT '', created_at TEXT NOT NULL, FOREIGN KEY(truck_id) REFERENCES trucks(id));
CREATE INDEX IF NOT EXISTS updates_truck_date ON updates(truck_id, created_at DESC);
`);
// Upgrade existing databases without losing registered trucks or other data.
const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const updateColumns = db.prepare("PRAGMA table_info(updates)").all().map(c=>c.name);
if (!updateColumns.includes('days')) db.exec("ALTER TABLE updates ADD COLUMN days INTEGER NOT NULL DEFAULT 0");
for (const m of MONTHS) {
  if (!updateColumns.includes('trips_' + m)) {
    db.exec(`ALTER TABLE updates ADD COLUMN trips_${m} INTEGER NOT NULL DEFAULT 0`);
  }
}
// Keep driver updates permanently. Dashboard always displays each truck’s latest saved update.

const seed = JSON.parse(fs.readFileSync(path.join(__dirname,'trucks.json'),'utf8'));
const insertTruck = db.prepare('INSERT OR IGNORE INTO trucks(registration) VALUES (?)');
const seedMany = db.transaction(items => items.forEach(x => insertTruck.run(x.registration)));
seedMany(seed);

// Seed December 2026 trips from dec_trips.json for trucks that still have 0 trips_dec
try {
  const decSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'dec_trips.json'), 'utf8'));
  const getTruck = db.prepare('SELECT id FROM trucks WHERE registration = ?');
  const getLatest = db.prepare('SELECT id, COALESCE(trips_dec,0) AS trips_dec FROM updates WHERE truck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1');
  const updDec = db.prepare('UPDATE updates SET trips_dec = ? WHERE id = ?');
  const insDec = db.prepare('INSERT INTO updates(truck_id,location,days,destination,status,notes,created_at,trips_dec) VALUES (?,?,?,?,?,?,?,?)');
  const applyDec = db.transaction(() => {
    for (const [reg, cnt] of Object.entries(decSeed)) {
      const t = getTruck.get(reg);
      if (!t) continue;
      const latest = getLatest.get(t.id);
      if (latest) {
        if (Number(latest.trips_dec) === 0 && Number(cnt) > 0) {
          updDec.run(Number(cnt), latest.id);
        }
      } else if (Number(cnt) > 0) {
        insDec.run(t.id, '', 0, '', '', 'Imported DEC 2026 loading report', new Date().toISOString(), Number(cnt));
      }
    }
  });
  applyDec();
} catch (e) {}


app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],scriptSrc:["'self'"],imgSrc:["'self'","data:"],connectSrc:["'self'"]}}}));
app.use(express.json({limit:'30kb'}));
app.use(express.urlencoded({extended:false,limit:'10kb'}));
app.use(session({
  store: new SQLiteStore({db:'sessions.sqlite',dir:dbDir}),
  name:'lake_trans_session', secret:process.env.SESSION_SECRET,
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true, sameSite:'strict', secure:process.env.NODE_ENV==='production', maxAge:8*60*60*1000}
}));
app.use(express.static(path.join(__dirname,'public')));
const safeEqual = (a,b) => {
  const aa=Buffer.from(String(a)); const bb=Buffer.from(String(b));
  return aa.length===bb.length && crypto.timingSafeEqual(aa,bb);
};
const auth = (req,res,next) => req.session.user ? next() : res.status(401).json({error:'Please sign in.'});
const admin = (req,res,next) => req.session.user?.role==='admin' ? next() : res.status(403).json({error:'Administrator access required.'});
const csrf = (req,res,next) => {
  if (['GET','HEAD','OPTIONS'].includes(req.method) || req.path === '/login') return next();
  const token=req.get('x-csrf-token');
  if (!token || !req.session.csrf || !safeEqual(token,req.session.csrf)) return res.status(403).json({error:'Security token expired. Refresh and try again.'});
  next();
};
app.use('/api',csrf);

app.get('/api/config',(req,res)=>res.json({authenticated:!!req.session.user, user:req.session.user||null, csrf:req.session.csrf||null}));
app.post('/api/login',async(req,res)=>{
  const username=String(req.body.username||'').trim(); const password=String(req.body.password||'');
  if (!username || !password) return res.status(400).json({error:'Enter username and password.'});
  if (username.toUpperCase()==='ADMIN' && safeEqual(password,process.env.ADMIN_PASSWORD)) {
    req.session.regenerate(err=>{ if(err) return res.status(500).json({error:'Unable to create session.'}); req.session.user={role:'admin',username:'ADMIN'}; req.session.csrf=crypto.randomBytes(32).toString('hex'); req.session.save(()=>res.json({ok:true,user:req.session.user,csrf:req.session.csrf})); });
    return;
  }
  const truck=db.prepare('SELECT id,registration FROM trucks WHERE registration=? AND active=1').get(username);
  if (!truck || !safeEqual(password,process.env.DRIVER_SHARED_PASSWORD)) return res.status(401).json({error:'Invalid truck number or password.'});
  req.session.regenerate(err=>{ if(err) return res.status(500).json({error:'Unable to create session.'}); req.session.user={role:'driver',username:truck.registration,truckId:truck.id}; req.session.csrf=crypto.randomBytes(32).toString('hex'); req.session.save(()=>res.json({ok:true,user:req.session.user,csrf:req.session.csrf})); });
});
app.post('/api/logout',auth,(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/me',auth,(req,res)=>res.json({user:req.session.user,csrf:req.session.csrf}));
app.post('/api/updates',auth,(req,res)=>{
  const {location,destination,status,notes=''}=req.body;
  const days = Number(req.body.days);
  const allowed=['In-transit','Border','At Customer','Returning back','Depot','Workshop','Waiting Mileage','Waiting for loading','Broken-down'];
  if (![location,destination,status].every(x=>typeof x==='string' && x.trim()) || !allowed.includes(status) || !Number.isInteger(days) || days < 0 || days > 3650) return res.status(400).json({error:'Enter location, destination, days (0 or more), and a valid status.'});
  const truckId=req.session.user.role==='admin' ? Number(req.body.truckId) : req.session.user.truckId;
  const truck=db.prepare('SELECT id FROM trucks WHERE id=? AND active=1').get(truckId);
  if (!truck) return res.status(400).json({error:'Truck not found.'});
  const result=db.prepare('INSERT INTO updates(truck_id,location,days,destination,status,notes,created_at) VALUES (?,?,?,?,?,?,?)').run(truckId,location.trim().slice(0,120),days,destination.trim().slice(0,120),status,String(notes).slice(0,1000),new Date().toISOString());
  res.json({ok:true,id:result.lastInsertRowid});
});
app.get('/api/updates',auth,(req,res)=>{
  const rows=req.session.user.role==='admin'
    ? db.prepare(`SELECT u.*,t.registration FROM updates u JOIN trucks t ON t.id=u.truck_id ORDER BY u.created_at DESC`).all()
    : db.prepare(`SELECT u.*,t.registration FROM updates u JOIN trucks t ON t.id=u.truck_id WHERE u.truck_id=? ORDER BY u.created_at DESC`).all(req.session.user.truckId);
  res.json(rows);
});
app.get('/api/dashboard',auth,admin,(req,res)=>{
  const trucks=db.prepare('SELECT id,registration,active FROM trucks ORDER BY registration COLLATE NOCASE').all();
  const latest=db.prepare(`SELECT t.id truck_id,t.registration,u.location,u.days,u.destination,u.status,u.notes,u.created_at,COALESCE(u.trips_jan,0) AS trips_jan,COALESCE(u.trips_feb,0) AS trips_feb,COALESCE(u.trips_mar,0) AS trips_mar,COALESCE(u.trips_apr,0) AS trips_apr,COALESCE(u.trips_may,0) AS trips_may,COALESCE(u.trips_jun,0) AS trips_jun,COALESCE(u.trips_jul,0) AS trips_jul,COALESCE(u.trips_aug,0) AS trips_aug,COALESCE(u.trips_sep,0) AS trips_sep,COALESCE(u.trips_oct,0) AS trips_oct,COALESCE(u.trips_nov,0) AS trips_nov,COALESCE(u.trips_dec,0) AS trips_dec FROM trucks t LEFT JOIN updates u ON u.id=(SELECT u2.id FROM updates u2 WHERE u2.truck_id=t.id ORDER BY u2.created_at DESC,u2.id DESC LIMIT 1) ORDER BY t.registration COLLATE NOCASE`).all();
  const statusNames=['In-transit','Border','At Customer','Returning back','Depot','Workshop','Waiting Mileage','Waiting for loading','Broken-down'];
  const statusCounts=Object.fromEntries(statusNames.map(status=>[status,latest.filter(x=>x.status===status).length]));
  res.json({trucks,latest,counts:{registered:trucks.length,...statusCounts},updatedIds:latest.filter(x=>x.created_at).map(x=>x.truck_id)});
});
app.patch('/api/admin-update/:truckId',auth,admin,(req,res)=>{
  const truckId=Number(req.params.truckId); const truck=db.prepare('SELECT id FROM trucks WHERE id=?').get(truckId);
  if(!truck) return res.status(404).json({error:'Truck not found.'});
  const {location='',destination='',status='',notes=''}=req.body; const days=req.body.days===''||req.body.days==null?null:Number(req.body.days);
  const allowed=['','In-transit','Border','At Customer','Returning back','Depot','Workshop','Waiting Mileage','Waiting for loading','Broken-down'];
  if(!allowed.includes(status)|| (days!==null&&(!Number.isInteger(days)||days<0||days>3650))) return res.status(400).json({error:'Invalid status or days.'});
  const tripVals = MONTHS.map(m => {
    const raw = req.body['trips_' + m];
    if (raw === '' || raw == null) return 0;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  });
  const tripCols = MONTHS.map(m => 'trips_' + m);
  const existing=db.prepare('SELECT id FROM updates WHERE truck_id=? ORDER BY created_at DESC,id DESC LIMIT 1').get(truckId);
  const values=[String(location).slice(0,120),days??0,String(destination).slice(0,120),status,String(notes).slice(0,1000),new Date().toISOString()];
  if(existing) {
    const setClause = 'location=?,days=?,destination=?,status=?,notes=?,created_at=?,' + tripCols.map(c=>c+'=?').join(',');
    db.prepare(`UPDATE updates SET ${setClause} WHERE id=?`).run(...values,...tripVals,existing.id);
  } else {
    const allCols = 'truck_id,location,days,destination,status,notes,created_at,' + tripCols.join(',');
    const placeholders = Array(7 + tripCols.length).fill('?').join(',');
    db.prepare(`INSERT INTO updates(${allCols}) VALUES (${placeholders})`).run(truckId,...values,...tripVals);
  }
  res.json({ok:true});
});
app.get('/api/trucks',auth,admin,(req,res)=>res.json(db.prepare('SELECT * FROM trucks ORDER BY registration').all()));
app.post('/api/trucks',auth,admin,(req,res)=>{
  const registration=String(req.body.registration||'').trim();
  if (!registration || registration.length>40) return res.status(400).json({error:'Enter a valid registration.'});
  try { const info=db.prepare('INSERT INTO trucks(registration) VALUES (?)').run(registration); res.json({ok:true,id:info.lastInsertRowid}); }
  catch(e){res.status(409).json({error:'This truck is already registered.'});}
});
app.patch('/api/trucks/:id/registration',auth,admin,(req,res)=>{
  const id=Number(req.params.id);
  const registration=String(req.body.registration||'').trim();
  if(!registration || registration.length>40) return res.status(400).json({error:'Enter a valid registration.'});
  const truck=db.prepare('SELECT id FROM trucks WHERE id=?').get(id);
  if(!truck) return res.status(404).json({error:'Truck not found.'});
  try{
    db.prepare('UPDATE trucks SET registration=? WHERE id=?').run(registration,id);
    res.json({ok:true});
  }catch(e){
    res.status(409).json({error:'This truck registration already exists.'});
  }
});
app.delete('/api/trucks/:id',auth,admin,(req,res)=>{
  const id=Number(req.params.id);
  const truck=db.prepare('SELECT id FROM trucks WHERE id=?').get(id);
  if(!truck) return res.status(404).json({error:'Truck not found.'});
  const tx=db.transaction(tid=>{
    db.prepare('DELETE FROM updates WHERE truck_id=?').run(tid);
    db.prepare('DELETE FROM trucks WHERE id=?').run(tid);
  });
  tx(id);
  res.json({ok:true});
});
app.patch('/api/trucks/:id',auth,admin,(req,res)=>{
  const active=req.body.active?1:0;
  const info=db.prepare('UPDATE trucks SET active=? WHERE id=?').run(active,Number(req.params.id));
  if(!info.changes) return res.status(404).json({error:'Truck not found.'}); res.json({ok:true});
});
app.get('/api/export.csv',auth,admin,(req,res)=>{
  const rows=db.prepare(`SELECT t.registration,u.location,u.days,u.destination,u.status,COALESCE(u.trips_jan,0) AS trips_jan,COALESCE(u.trips_feb,0) AS trips_feb,COALESCE(u.trips_mar,0) AS trips_mar,COALESCE(u.trips_apr,0) AS trips_apr,COALESCE(u.trips_may,0) AS trips_may,COALESCE(u.trips_jun,0) AS trips_jun,COALESCE(u.trips_jul,0) AS trips_jul,COALESCE(u.trips_aug,0) AS trips_aug,COALESCE(u.trips_sep,0) AS trips_sep,COALESCE(u.trips_oct,0) AS trips_oct,COALESCE(u.trips_nov,0) AS trips_nov,COALESCE(u.trips_dec,0) AS trips_dec,u.notes,u.created_at FROM updates u JOIN trucks t ON t.id=u.truck_id ORDER BY u.created_at DESC`).all();
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const csv=['Truck,Location,Days,Destination,Status,Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec,Notes,Updated At',...rows.map(r=>[r.registration,r.location,r.days,r.destination,r.status,...MONTHS.map(m=>r['trips_'+m]||0),r.notes,r.created_at].map(q).join(','))].join('\n');
  res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="lake-trans-updates.csv"');res.send(csv);
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
const port=Number(process.env.PORT||3000); app.listen(port,'0.0.0.0',()=>console.log(`Lake Trans Fleet Monitoring running on ${port}`));
