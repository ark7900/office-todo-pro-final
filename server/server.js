const express = require('express');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bodyParser = require('body-parser');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(cors());
app.use(bodyParser.json());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL || '';
const APPS_SCRIPT_TOKEN = process.env.APPS_SCRIPT_TOKEN || '';
const DATA_FILE = path.join(__dirname, 'db.json');

function loadLocal(){
  if(fs.existsSync(DATA_FILE)) return JSON.parse(fs.readFileSync(DATA_FILE));
  const init = { users: [], todos: [] };
  fs.writeFileSync(DATA_FILE, JSON.stringify(init, null, 2));
  return init;
}
function saveLocal(db){ fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); }

async function readSheetViaScript(sheetName){
  if(!APPS_SCRIPT_URL) return [];
  const url = `${APPS_SCRIPT_URL}?action=get&sheet=${encodeURIComponent(sheetName)}`;
  const res = await fetch(url);
  const j = await res.json().catch(()=>({}));
  return j.rows || [];
}
async function appendRowViaScript(action, payload){
  if(!APPS_SCRIPT_URL) throw new Error('APPS_SCRIPT_URL not set');
  const url = `${APPS_SCRIPT_URL}?action=${action}&token=${encodeURIComponent(APPS_SCRIPT_TOKEN)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(payload)
  });
  return res.json().catch(()=>({}));
}
async function overwriteTasksViaScript(values2d){
  if(!APPS_SCRIPT_URL) throw new Error('APPS_SCRIPT_URL not set');
  const url = `${APPS_SCRIPT_URL}?action=overwriteTasks&token=${encodeURIComponent(APPS_SCRIPT_TOKEN)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ values: values2d })
  });
  return res.json().catch(()=>({}));
}

async function seedFromScript(){
  try{
    if(!APPS_SCRIPT_URL){
      const fallback = { users:[{ id:1, name:'Boss', email:'admin@office.com', password:'123456', role:'boss', createdAt:new Date().toISOString() }], todos:[] };
      saveLocal(fallback);
      return;
    }
    const usersRows = await readSheetViaScript('Users');
    const tasksRows = await readSheetViaScript('Tasks');
    const users = [];
    if(usersRows && usersRows.length){
      usersRows.forEach(r=>{
        const uid = Number(r.id) || Date.now();
        users.push({ id: uid, name: r.name||'User', email: r.email||`user${uid}@example.com`, password: r.password||'123456', role: r.role||'employee', createdAt: r.createdAt||new Date().toISOString() });
      });
    } else {
      users.push({ id:1, name:'Boss', email:'admin@office.com', password:'123456', role:'boss', createdAt:new Date().toISOString() });
    }

    const todos = [];
    if(tasksRows && tasksRows.length){
      tasksRows.forEach(r=>{
        todos.push({
          id: r.id || uuidv4(),
          userId: Number(r.userId) || (users[1] ? users[1].id : 2),
          title: r.title || 'Task',
          description: r.description || '',
          status: r.status || 'todo',
          priority: r.priority || 'medium',
          dueDate: r.dueDate || '',
          createdAt: r.createdAt || new Date().toISOString(),
          updatedAt: r.updatedAt || new Date().toISOString()
        });
      });
    }
    const db = { users, todos };
    saveLocal(db);
    console.log('Seeded local DB from Apps Script');
  }catch(e){
    console.error('Seed failed:', e);
    if(!fs.existsSync(DATA_FILE)){
      const fallback = { users:[{ id:1, name:'Boss', email:'admin@office.com', password:'123456', role:'boss', createdAt:new Date().toISOString() }], todos:[] };
      saveLocal(fallback);
    }
  }
}

(async ()=>{ await seedFromScript(); })();

app.use('/', express.static(path.join(__dirname, '../client')));

app.post('/api/register', async (req,res)=>{
  const { name, email, password } = req.body;
  if(!name || !email || !password) return res.status(400).json({ message:'Missing fields' });
  const db = loadLocal();
  if(db.users.find(u=>u.email===email)) return res.status(400).json({ message:'Email exists' });
  const id = Date.now();
  const user = { id, name, email, password, role:'employee', createdAt: new Date().toISOString() };
  db.users.push(user);
  saveLocal(db);
  try{ await appendRowViaScript('appendUser', user); } catch(e){ console.error('appendUser failed', e); }
  io.emit('usersUpdated', user);
  res.json({ ok:true, user });
});

app.post('/api/login',(req,res)=>{
  const { email, password } = req.body;
  const db = loadLocal();
  const user = db.users.find(u=>u.email===email && u.password===password);
  if(!user) return res.status(400).json({ message:'Invalid credentials' });
  res.json(user);
});

app.get('/api/people',(req,res)=>{
  const db = loadLocal();
  res.json(db.users);
});

app.get('/api/all-todos',(req,res)=>{
  const db = loadLocal();
  res.json(db.todos);
});

app.get('/api/todos/:userId',(req,res)=>{
  const db = loadLocal();
  const list = db.todos.filter(t=> t.userId == req.params.userId);
  res.json(list);
});

app.post('/api/todos', async (req,res)=>{
  const db = loadLocal();
  const t = req.body;
  const obj = {
    id: uuidv4(),
    userId: Number(t.userId),
    title: t.title,
    description: t.description || '',
    status: t.status || 'todo',
    priority: t.priority || 'medium',
    dueDate: t.dueDate || '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  db.todos.push(obj);
  saveLocal(db);
  try{ await appendRowViaScript('appendTask', obj); } catch(e){ console.error('appendTask failed', e); }
  io.emit('todoUpdated', obj);
  res.json(obj);
});

app.put('/api/todos/:id', async (req,res)=>{
  const db = loadLocal();
  const id = req.params.id;
  const idx = db.todos.findIndex(x=> x.id == id);
  if(idx === -1) return res.status(404).send();
  db.todos[idx] = { ...db.todos[idx], ...req.body, updatedAt: new Date().toISOString() };
  saveLocal(db);
  try{
    const tasksHeader = ['id','userId','title','description','status','priority','dueDate','createdAt','updatedAt'];
    const vals = [tasksHeader].concat(db.todos.map(t=>[t.id,t.userId,t.title,t.description,t.status,t.priority,t.dueDate || '',t.createdAt,t.updatedAt]));
    await overwriteTasksViaScript(vals);
  }catch(e){ console.error('sync Tasks failed', e); }
  io.emit('todoUpdated', db.todos[idx]);
  res.json(db.todos[idx]);
});

app.delete('/api/todos/:id', async (req,res)=>{
  const db = loadLocal();
  const id = req.params.id;
  db.todos = db.todos.filter(x=> x.id != id);
  saveLocal(db);
  try{
    const tasksHeader = ['id','userId','title','description','status','priority','dueDate','createdAt','updatedAt'];
    const vals = [tasksHeader].concat(db.todos.map(t=>[t.id,t.userId,t.title,t.description,t.status,t.priority,t.dueDate || '',t.createdAt,t.updatedAt]));
    await overwriteTasksViaScript(vals);
  }catch(e){ console.error('sync delete failed', e); }
  io.emit('todoDeleted', { id });
  res.sendStatus(200);
});

io.on('connection', socket => console.log('Socket connected'));

const PORT = process.env.PORT || 4000;
server.listen(PORT, ()=> console.log(`Server listening on ${PORT}`));
