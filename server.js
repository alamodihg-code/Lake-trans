require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const required = ['SESSION_SECRET','ADMIN_PASSWORD','DRIVER_SHARED_PASSWORD'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');

const app = express();
const dbDir = path.join(__dirname, 'data');
fs.mkdirSync(dbDir, {recursive:true});
const db = new Database(path.join(dbDir,'fleet.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS trucks (id INTEGER PRIMARY KEY AUTOINCREMENT, registration TEXT UNIQUE NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, truck_id INTEGER NOT NULL, location TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 0, destination TEXT NOT NULL, status TEXT NOT NULL, notes TEXT DEFAULT '', created_at TEXT NOT NULL, FOREIGN KEY(truck_id) REFERENCES trucks(id));
CREATE INDEX IF NOT EXISTS updates_truck_date ON updates(truck_id, created_at DESC);
`);
// Upgrade existing databases without losing registered trucks or other data.
const updateColumns = db.prepare("PRAGMA table_info(updates)").all().map(c=>c.name);
if (!updateColumns.includes('days')) db.exec("ALTER TABLE updates ADD COLUMN days INTEGER NOT NULL DEFAULT 0");
// Kenya (EAT, UTC+3) calendar-day boundary. Previous-day updates are permanently purged.
function kenyaDayStartIso(now = new Date()) {
  const kenyaNow = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  const midnightUtc = Date.UTC(kenyaNow.getUTCFullYear(), kenyaNow.getUTCMonth(), kenyaNow.getUTCDate()) - 3 * 60 * 60 * 1000;
  return new Date(midnightUtc).toISOString();
}
function purgePreviousKenyaDayUpdates() { db.prepare('DELETE FROM updates WHERE created_at < ?').run(kenyaDayStartIso()); }
purgePreviousKenyaDayUpdates();
function scheduleKenyaMidnightPurge() {
  const nextMidnight = new Date(new Date(kenyaDayStartIso()).getTime() + 24 * 60 * 60 * 1000);
  const delay = Math.max(1000, nextMidnight.getTime() - Date.now() + 250);
  setTimeout(() => { purgePreviousKenyaDayUpdates(); scheduleKenyaMidnightPurge(); }, delay).unref();
}
scheduleKenyaMidnightPurge();

const seed = JSON.parse(fs.readFileSync(path.join(__dirname,'trucks.json'),'utf8'));
const insertTruck = db.prepare('INSERT OR IGNORE INTO trucks(registration) VALUES (?)');
const seedMany = db.transaction(items => items.forEach(x => insertTruck.run(x.registration)));
seedMany(seed);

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
const loginLimiter = rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false,message:{error:'Too many login attempts. Try again later.'}});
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
app.post('/api/login',loginLimiter,async(req,res)=>{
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
  const allowed=['In-transit','Border','At Customer','Returning back','Depot','Workshop','Waiting Mileage','Broken-down'];
  if (![location,destination,status].every(x=>typeof x==='string' && x.trim()) || !allowed.includes(status) || !Number.isInteger(days) || days < 0 || days > 3650) return res.status(400).json({error:'Enter location, destination, days (0 or more), and a valid status.'});
  const truckId=req.session.user.role==='admin' ? Number(req.body.truckId) : req.session.user.truckId;
  const truck=db.prepare('SELECT id FROM trucks WHERE id=? AND active=1').get(truckId);
  if (!truck) return res.status(400).json({error:'Truck not found.'});
  const result=db.prepare('INSERT INTO updates(truck_id,location,days,destination,status,notes,created_at) VALUES (?,?,?,?,?,?,?)').run(truckId,location.trim().slice(0,120),days,destination.trim().slice(0,120),status,String(notes).slice(0,1000),new Date().toISOString());
  res.json({ok:true,id:result.lastInsertRowid});
});
app.get('/api/updates',auth,(req,res)=>{
  purgePreviousKenyaDayUpdates();
  const rows=req.session.user.role==='admin'
    ? db.prepare(`SELECT u.*,t.registration FROM updates u JOIN trucks t ON t.id=u.truck_id WHERE u.created_at >= ? ORDER BY u.created_at DESC`).all(kenyaDayStartIso())
    : db.prepare(`SELECT u.*,t.registration FROM updates u JOIN trucks t ON t.id=u.truck_id WHERE u.truck_id=? AND u.created_at >= ? ORDER BY u.created_at DESC`).all(req.session.user.truckId,kenyaDayStartIso());
  res.json(rows);
});
app.get('/api/dashboard',auth,admin,(req,res)=>{
  purgePreviousKenyaDayUpdates();
  const trucks=db.prepare('SELECT id,registration,active FROM trucks ORDER BY registration').all();
  const dayStart=kenyaDayStartIso();
  const latest=db.prepare(`SELECT u.*,t.registration FROM updates u JOIN trucks t ON t.id=u.truck_id WHERE u.created_at >= ? AND u.id=(SELECT u2.id FROM updates u2 WHERE u2.truck_id=u.truck_id AND u2.created_at >= ? ORDER BY u2.created_at DESC LIMIT 1) ORDER BY u.created_at DESC`).all(dayStart,dayStart);
  const statusNames=['In-transit','Border','At Customer','Returning back','Depot','Workshop','Waiting Mileage','Broken-down'];
  const statusCounts=Object.fromEntries(statusNames.map(status=>[status,latest.filter(x=>x.status===status).length]));
  res.json({trucks,latest,counts:{registered:trucks.length,...statusCounts},updatedIds:latest.map(x=>x.truck_id)});
});
app.get('/api/trucks',auth,admin,(req,res)=>res.json(db.prepare('SELECT * FROM trucks ORDER BY registration').all()));
app.post('/api/trucks',auth,admin,(req,res)=>{
  const registration=String(req.body.registration||'').trim();
  if (!registration || registration.length>40) return res.status(400).json({error:'Enter a valid registration.'});
  try { const info=db.prepare('INSERT INTO trucks(registration) VALUES (?)').run(registration); res.json({ok:true,id:info.lastInsertRowid}); }
  catch(e){res.status(409).json({error:'This truck is already registered.'});}
});
app.patch('/api/trucks/:id',auth,admin,(req,res)=>{
  const active=req.body.active?1:0;
  const info=db.prepare('UPDATE trucks SET active=? WHERE id=?').run(active,Number(req.params.id));
  if(!info.changes) return res.status(404).json({error:'Truck not found.'}); res.json({ok:true});
});
app.get('/api/export.csv',auth,admin,(req,res)=>{
  purgePreviousKenyaDayUpdates();
  const rows=db.prepare(`SELECT t.registration,u.location,u.days,u.destination,u.status,u.notes,u.created_at FROM updates u JOIN trucks t ON t.id=u.truck_id WHERE u.created_at >= ? ORDER BY u.created_at DESC`).all(kenyaDayStartIso());
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const csv=['Truck,Location,Days,Destination,Status,Notes,Updated At',...rows.map(r=>[r.registration,r.location,r.days,r.destination,r.status,r.notes,r.created_at].map(q).join(','))].join('\n');
  res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="lake-trans-updates.csv"');res.send(csv);
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
const port=Number(process.env.PORT||3000); app.listen(port,'0.0.0.0',()=>console.log(`Lake Trans Fleet Monitoring running on ${port}`));
