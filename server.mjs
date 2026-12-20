import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, createReadStream, writeFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sendCode from './api/send-code.js';
import verifyCode from './api/verify-code.js';
import suggest from './api/address-suggestions.js';
import locate from './api/address-geolocate.js';
import mapConfig from './api/map-config.js';
import { previewGate } from './preview.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dir = resolve(process.env.DATA_DIR || resolve(root, 'data'));
mkdirSync(resolve(dir, 'uploads'), {recursive:true, mode:0o700});
const preview = process.env.SITE_MODE === 'preview';
if (process.env.SITE_MODE && !['preview','live'].includes(process.env.SITE_MODE)) throw new Error('SITE_MODE must be preview or live');
const telegramBotToken = (preview ? process.env.PREVIEW_TG_BOT_TOKEN : undefined) || process.env.TG_BOT_TOKEN;
const telegramChatId = preview ? process.env.PREVIEW_TG_CHAT_ID?.trim() : process.env.TG_CHAT_ID?.trim();
const telegramNotificationsEnabled = Boolean(telegramBotToken && telegramChatId &&
  (!preview || telegramChatId !== process.env.TG_CHAT_ID?.trim()));
const db = new DatabaseSync(resolve(dir,'site.sqlite'));
const requestsDb = preview ? new DatabaseSync(resolve(dir,'preview-requests.sqlite')) : db;
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS content (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, json TEXT NOT NULL);');
requestsDb.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, type TEXT NOT NULL, created TEXT NOT NULL, payload TEXT NOT NULL, notified INTEGER DEFAULT 0); CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);');
const production = process.env.NODE_ENV === 'production' && !preview;
const legalFields = ['operator','registration','address','email','contract','terms','privacy','processing'];
const documentTitles = {contract:'Договор с рестораном',terms:'Пользовательское соглашение',privacy:'Политика обработки персональных данных',processing:'Условия обработки персональных данных'};
const legalReady = data => legalFields.every(key => typeof data.legal?.[key] === 'string' && data.legal[key].trim());
const ordersReady = data => legalReady(data) && data.menu.every(dish => dish.nutritionVerified === true);
const seed = JSON.parse(readFileSync(resolve(root,'content.json'),'utf8'));
db.prepare('INSERT OR IGNORE INTO content VALUES (1,1,?)').run(JSON.stringify(seed));
const snapshot = () => {
  const {version,json} = db.prepare('SELECT version,json FROM content WHERE id=1').get();
  return {version,...JSON.parse(json)};
};
function publicSnapshot() {
  const data = snapshot();
  return {
    ...data,
    production,
    bookingReady: !production || Boolean(legalReady(data)),
    checkoutReady: !production || ordersReady(data),
    loginReady: preview ? Boolean(process.env.TELEGRAM_GATEWAY_TOKEN?.trim()) :
      !production || Boolean(legalReady(data) && process.env.ENABLE_TELEGRAM_LOGIN === '1' && process.env.TELEGRAM_GATEWAY_TOKEN),
    menu: production ? data.menu.map(dish => {
      if (dish.nutritionVerified === true) return dish;
      const {grams, nutrition, ...publicDish} = dish;
      return publicDish;
    }) : data.menu
  };
}
const siteTemplate = readFileSync(resolve(root,'index.html'),'utf8');
const adminStyle = readFileSync(resolve(root,'admin.html'),'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
const adminStyleHash = createHash('sha256').update(adminStyle.replace(/\r\n?/g,'\n')).digest('base64');
function serveHome(req,res) {
  const data = JSON.stringify(publicSnapshot()).replace(/</g,'\\u003c');
  const page = siteTemplate.replace('<!-- SITE_CONTENT -->', () => data);
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','Content-Length':Buffer.byteLength(page)});
  res.end(req.method === 'HEAD' ? undefined : page);
}
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
function serveLegal(req,res) {
  const {legal={}}=snapshot();
  const sections=Object.entries(documentTitles).map(([id,title]) =>
    `<section id="${id}"><h2>${title}</h2><p>${escapeHtml(legal[id] || 'Документ пока не опубликован.')}</p></section>`).join('');
  const fields={operator:'Исполнитель',registration:'Регистрационные сведения',address:'Адрес',email:'Электронная почта'};
  const operator=Object.entries(fields).filter(([id])=>legal[id]).map(([id,label])=>
    `<dt>${label}</dt><dd>${escapeHtml(legal[id])}</dd>`).join('');
  const page=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Документы и реквизиты · Эль Крыша</title><link rel="stylesheet" href="/legal.css"></head><body><main><a href="/">← На главную</a><h1>Документы и реквизиты</h1>${operator ? `<dl>${operator}</dl>` : ''}<nav aria-label="Документы">${Object.entries(documentTitles).map(([id,title])=>`<a href="#${id}">${title}</a>`).join('')}</nav>${sections}</main></body></html>`;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','Content-Length':Buffer.byteLength(page)});
  res.end(req.method==='HEAD' ? undefined : page);
}
const mime = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.jfif':'image/jpeg','.webp':'image/webp','.mp4':'video/mp4','.webm':'video/webm','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
const media = value => typeof value==='string' && /^\/?(?:public\/(?:images|video)\/|uploads\/)[a-z0-9 ._/-]+\.(?:png|jpe?g|jfif|webp|mp4|webm)$/i.test(value) && !value.includes('..');
function validContent(data) {
  return media(data.hero) && /\.(mp4|webm)$/i.test(data.hero)
    && (data.legal === undefined || data.legal && legalFields.every(key =>
      typeof data.legal[key] === 'string' && data.legal[key].length <= 12000))
    && Array.isArray(data.menu) && data.menu.length > 0 && data.menu.length <= 300
    && new Set(data.menu.map(d=>d?.id)).size===data.menu.length
    && data.menu.every(d=>d && Number.isSafeInteger(d.id) && d.id>0 && typeof d.name==='string' && d.name.trim().length>0 && d.name.length<=150
      && ['desc','fullDescription'].every(k=>d[k]===undefined || typeof d[k]==='string' && d[k].length<=1200)
      && Number.isSafeInteger(d.price) && d.price>0 && d.price<=100000 && ['roll','salad','cold','hot','soup','pasta','main','garnish','dop'].includes(d.cat)
      && (!d.image || media(d.image) && !/\.(mp4|webm)$/i.test(d.image))
      && Number.isInteger(d.grams) && d.grams>0 && d.grams<=10000
      && Array.isArray(d.nutrition) && d.nutrition.length===4 && d.nutrition.every(n=>Number.isFinite(n) && n>=0 && n<=1000)
      && (d.nutritionVerified === undefined || typeof d.nutritionVerified === 'boolean')
      && (d.emoji===undefined || typeof d.emoji==='string' && /^[^<>&"']{0,16}$/u.test(d.emoji))
      && (d.tag===null || d.tag===undefined || ['hit','new'].includes(d.tag))
      && (d.recommendations===undefined || Array.isArray(d.recommendations) && d.recommendations.every(Number.isSafeInteger)))
    && Array.isArray(data.events) && data.events.length<=50
    && data.events.every(e=>e && ['title','desc','tag','time','date'].every(k=>typeof e[k]==='string' && e[k].length<=1200)
      && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && Array.isArray(e.media) && e.media.length>0 && e.media.length<=12
      && e.media.every(m=>m && ['video','image'].includes(m.type) && media(m.src) && (m.type==='video')===/\.(mp4|webm)$/i.test(m.src) && (!m.poster || media(m.poster) && !/\.(mp4|webm)$/i.test(m.poster)))
      && (e.emoji===undefined || typeof e.emoji==='string' && /^[^<>&"']{0,16}$/u.test(e.emoji)));
}
function json(res,status,data) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
async function body(req,limit) {
  if(Number(req.headers['content-length'])>limit) throw Object.assign(new Error(),{status:413});
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if(size>limit) throw Object.assign(new Error(),{status:413});
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readJson(req,limit=32768) {
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) throw Object.assign(new Error(),{status:415});
  try {return JSON.parse(await body(req,limit));}
  catch(error) {throw Object.assign(error,{status:error.status||400});}
}
function serve(req,res,file) {
  let stat;
  try {stat=statSync(file);} catch {return json(res,404,{error:'NOT_FOUND'});}
  if(!stat.isFile()) return json(res,404,{error:'NOT_FOUND'});
  const headers={'Content-Type':mime[extname(file).toLowerCase()]||'application/octet-stream','Accept-Ranges':'bytes','Content-Length':stat.size};
  let range;
  if(req.headers.range && stat.size>0) {
    const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if(m && (m[1]||m[2])) {
      const start=m[1]?Number(m[1]):Math.max(0,stat.size-Number(m[2]));
      const end=m[1]&&m[2]?Math.min(stat.size-1,Number(m[2])):stat.size-1;
      if(start<=end && start<stat.size) range={start,end};
    }
    if(!range){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});return res.end();}
    headers['Content-Length']=range.end-range.start+1;
    headers['Content-Range']='bytes '+range.start+'-'+range.end+'/'+stat.size;
  }
  res.writeHead(range?206:200,headers);
  if(req.method==='HEAD') return res.end();
  const stream=createReadStream(file,range);
  res.on('close',()=>stream.destroy());
  stream.on('error',()=>res.destroy()).pipe(res);
}
const hash = text => createHash('sha256').update(text).digest();
function isAdmin(req) {
  const token=process.env.ADMIN_TOKEN;
  return !!token && token.length>=32 && timingSafeEqual(hash(req.headers.authorization||''),hash('Bearer '+token));
}
const hits=new Map();
const sweep=setInterval(()=>{for(const [key,hit] of hits) if(hit.until<Date.now()) hits.delete(key);},60000);
sweep.unref();
function rate(req,path,limit) {
  const ip=process.env.TRUST_LOCAL_PROXY==='1' ? (req.headers['x-real-ip']||req.socket.remoteAddress) : req.socket.remoteAddress;
  const key=path+'|'+ip;
  const now=Date.now();
  if(!hits.has(key) || hits.get(key).until<now) hits.set(key,{count:0,until:now+60000});
  return ++hits.get(key).count<=limit;
}
const clean=(value,max=120)=>typeof value==='string'?value.trim().slice(0,max):'';
async function acceptRequest(req,res) {
  const data=await readJson(req);
  if(!data || !['order','booking'].includes(data.type)) return json(res,400,{error:'INVALID_REQUEST'});
  const id=data.requestId ?? randomUUID();
  if(typeof id!=='string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return json(res,400,{error:'INVALID_REQUEST_ID'});
  const fingerprint=hash(JSON.stringify(data)).toString('hex');
  const previous=requestsDb.prepare('SELECT fingerprint FROM submissions WHERE id=?').get(id);
  if(previous) return previous.fingerprint===fingerprint ? json(res,200,{ok:true,id}) : json(res,409,{error:'REQUEST_ID_REUSED'});
  const current=snapshot();
  if(production && !(data.type==='order' ? ordersReady(current) : legalReady(current))) return json(res,503,{error:'REQUESTS_UNAVAILABLE'});
  const name=clean(data.name),phone=clean(data.phone,30),type=data.type;
  if(!name || !/^(?:7|8)?\d{10}$/.test(phone.replace(/\D/g,''))) return json(res,400,{error:'INVALID_CONTACT'});
  const record={name,phone};
  if(type==='order') {
    const catalog=new Map(current.menu.map(d=>[d.id,d]));
    if(!Array.isArray(data.lines)||!data.lines.length||data.lines.length>80||new Set(data.lines.map(line=>line?.id)).size!==data.lines.length||
      data.lines.some(line=>!catalog.has(line?.id)||!Number.isInteger(line.qty)||line.qty<1||line.qty>99)) return json(res,400,{error:'INVALID_ITEMS'});
    record.lines=data.lines.map(({id,qty})=>({id,qty,name:catalog.get(id).name,price:catalog.get(id).price}));
    record.total=record.lines.reduce((sum,line)=>sum+line.qty*line.price,0);
    if(record.total<1490) return json(res,400,{error:'MINIMUM_ORDER_NOT_MET'});
    if(data.total!==record.total) return json(res,409,{error:'PRICE_CHANGED'});
    record.fulfillment=data.fulfillment;
    record.payment=data.payment;
    record.people=data.people;
    if(!['cash','card'].includes(record.payment)||!['delivery','pickup'].includes(record.fulfillment)||!Number.isInteger(record.people)||record.people<1||record.people>99) return json(res,400,{error:'INVALID_ORDER'});
    if(record.fulfillment==='delivery'){
      record.address=clean(data.address,250);
      if(!record.address)return json(res,400,{error:'ADDRESS_REQUIRED'});
      for(const field of ['floor','entrance','intercom']) record[field]=clean(data[field],40);
    }
    record.comment=clean(data.comment,500);
  } else {
    record.date=clean(data.date); record.time=clean(data.time); record.guests=Number(data.guests);
    const date=record.date.split('.').reverse().join('-');
    const parsed=new Date(date+'T12:00:00+03:00');
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
    if(!/^\d{2}\.\d{2}\.\d{4}$/.test(record.date)||!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==date||date<today||
      !/^(?:1[2-9]|2[0-3]):(?:00|30)$/.test(record.time)||!Number.isInteger(record.guests)||record.guests<1||record.guests>100)
      return json(res,400,{error:'INVALID_BOOKING'});
  }
  requestsDb.exec('BEGIN IMMEDIATE');
  try {
    requestsDb.prepare('INSERT INTO submissions VALUES(?,?)').run(id,fingerprint);
    requestsDb.prepare('INSERT INTO requests(id,type,created,payload) VALUES(?,?,?,?)').run(id,type,new Date().toISOString(),JSON.stringify(record));
    requestsDb.exec('COMMIT');
  } catch(error) {
    requestsDb.exec('ROLLBACK');
    throw error;
  }
  json(res,201,{ok:true,id});
  if(telegramNotificationsEnabled) {
    const summary=(type==='order'?'Новый заказ ':'Новая заявка на бронь ')+id+'. Подробности в панели управления.';
    const details = type==='order'
      ? ['Новый заказ '+id, name, phone, record.fulfillment==='delivery'?'Доставка: '+record.address:'Самовывоз',
        ...['floor','entrance','intercom'].map((key,i)=>record[key] ? ['Этаж','Подъезд','Домофон'][i]+': '+record[key] : '').filter(Boolean),
        ...record.lines.map(line=>line.name+' × '+line.qty+' = '+(line.qty*line.price)+' ₽'), 'Итого: '+record.total+' ₽',
        'Персон: '+record.people,record.payment==='cash'?'Наличными':'Картой при получении',record.comment].join('\n')
      : ['Заявка на бронь '+id,name,phone,record.date+' '+record.time,'Гостей: '+record.guests].join('\n');
    const message=preview ? '[ТЕСТ] '+summary :
      process.env.TG_INCLUDE_REQUEST_DETAILS==='1' && !production ? details.slice(0,4000) : summary;
    const thread=preview ? process.env.PREVIEW_TG_THREAD_ID : process.env[type==='order'?'TG_THREAD_ORDER':'TG_THREAD_BOOKING'];
    try {
      const response=await fetch('https://api.telegram.org/bot'+telegramBotToken+'/sendMessage',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(6000),
        body:JSON.stringify({chat_id:telegramChatId,text:message,...(thread?{message_thread_id:Number(thread)}:{})})
      });
      if(response.ok && (await response.json()).ok) requestsDb.prepare('UPDATE requests SET notified=1 WHERE id=?').run(id);
      else console.warn('Telegram notification rejected for request',id,'HTTP',response.status);
    } catch { console.warn('Telegram notification failed for request',id); }
  }
}
const oldApi={'/api/send-code':sendCode,'/api/verify-code':verifyCode,'/api/check-code':verifyCode,'/api/address-suggestions':suggest,'/api/address-geolocate':locate,'/api/map-config':mapConfig};
const uploadTypes={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','video/mp4':'.mp4','video/webm':'.webm'};
function validUpload(bytes,type) {
  if(type==='image/jpeg') return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  if(type==='image/png') return bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
  if(type==='image/webp') return bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  if(type==='video/mp4') return bytes.toString('ascii',4,8)==='ftyp';
  return bytes.subarray(0,4).toString('hex')==='1a45dfa3';
}
http.createServer({requestTimeout:30000,headersTimeout:10000},async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"base-uri 'self'; object-src 'none'; frame-ancestors 'none'");
  res.setHeader('Permissions-Policy','camera=(), microphone=()');
  try {
    const url=new URL(req.url,'http://localhost'),path=decodeURIComponent(url.pathname),method=req.method;
    if(preview && await previewGate(req,res,path,body,rate)) return;
    if(path==='/api/health'&&method==='GET') return json(res,200,{ok:true});
    if(path==='/api/content'&&method==='GET') return json(res,200,publicSnapshot());
    if(path.startsWith('/api/admin/')) {
      if(!rate(req,'admin',60)) return json(res,429,{error:'TOO_MANY_REQUESTS'});
      if(!isAdmin(req)) return json(res,401,{error:'LOGIN_REQUIRED'});
      if(path==='/api/admin/content'&&method==='GET') return json(res,200,snapshot());
      if(path==='/api/admin/requests'&&method==='GET') return json(res,200,requestsDb.prepare('SELECT * FROM requests ORDER BY created DESC LIMIT 100').all().map(row=>({...row,payload:JSON.parse(row.payload)})));
      if(path==='/api/admin/content'&&method==='PUT'){
        const data=await readJson(req,512000);
        if(!data || !validContent(data))return json(res,400,{error:'INVALID_CONTENT'});
        const legal=data.legal && Object.fromEntries(legalFields.map(key=>[key,data.legal[key].trim()]));
        const result=db.prepare('UPDATE content SET version=version+1,json=? WHERE id=1 AND version=?').run(JSON.stringify({hero:data.hero,menu:data.menu,events:data.events,legal}),Number(data.version)||0);
        return result.changes?json(res,200,snapshot()):json(res,409,{error:'STALE_CONTENT'});
      }
      if(path==='/api/admin/upload'&&method==='POST'){
        const type=req.headers['content-type'],extension=uploadTypes[type];
        if(!extension)return json(res,415,{error:'UNSUPPORTED_MEDIA'});
        const bytes=await body(req,type.startsWith('video/')?64*1024*1024:8*1024*1024);
        if(!validUpload(bytes,type))return json(res,400,{error:'INVALID_MEDIA'});
        const name=randomUUID()+extension;
        writeFileSync(resolve(dir,'uploads',name),bytes,{flag:'wx',mode:0o600});
        return json(res,201,{url:'/uploads/'+name});
      }
      return json(res,404,{error:'NOT_FOUND'});
    }
    if(path==='/api/send'&&method==='POST'){
      if(!rate(req,path,10))return json(res,429,{error:'TOO_MANY_REQUESTS'});
      return await acceptRequest(req,res);
    }
    if(Object.hasOwn(oldApi,path)){
      if((preview || production) && ['/api/send-code','/api/verify-code','/api/check-code'].includes(path) && !publicSnapshot().loginReady) return json(res,503,{error:'LOGIN_UNAVAILABLE'});
      if(!rate(req,path,path==='/api/send-code'?3:30))return json(res,429,{error:'TOO_MANY_REQUESTS'});
      req.query=Object.fromEntries(url.searchParams);
      if(method==='POST')req.body=await readJson(req);
      res.status=status=>({json:data=>json(res,status,data)});
      return await oldApi[path](req,res);
    }
    if(!['GET','HEAD'].includes(method))return json(res,405,{error:'METHOD_NOT_ALLOWED'});
    if(path==='/')return serveHome(req,res);
    if(path==='/legal')return serveLegal(req,res);
    if(path==='/legal.css')return serve(req,res,resolve(root,'legal.css'));
    if(path==='/admin'||path==='/admin/'){
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'self'; style-src 'sha256-${adminStyleHash}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
      return serve(req,res,resolve(root,'admin.html'));
    }
    if(path==='/admin.js')return serve(req,res,resolve(root,'admin.js'));
    if(/^\/uploads\/[a-f0-9-]{36}\.(?:png|jpg|webp|mp4|webm)$/.test(path))return serve(req,res,resolve(dir,path.slice(1)));
    if(media(path)&&path.startsWith('/public/'))return serve(req,res,resolve(root,path.slice(1)));
    return json(res,404,{error:'NOT_FOUND'});
  } catch(error) {
    if(!res.headersSent) json(res,error.status||500,{error:error.status===413?'FILE_TOO_LARGE':'REQUEST_FAILED'});
    else res.end();
    if(!error.status)console.error('Request failed:',error.name);
  }
}).listen(Number(process.env.PORT)||3000,process.env.HOST||'127.0.0.1');
