// Daily: reads RSA-sealed reminder files from the owner's "SP Wallet reminders" gist
// and sends a web push for every automatic charge due tomorrow (also to forks of that gist: other people).
import { createRequire } from 'node:module';
const webpush = createRequire(import.meta.url)('web-push');
import crypto from 'node:crypto';
import fs from 'node:fs';
const {OWNER, GH_TOKEN, VAPID_PUBLIC, VAPID_PRIVATE, PUSH_RSA_KEY, TEST, EVENT} = process.env;
{ const miss = ['VAPID_PUBLIC','VAPID_PRIVATE','PUSH_RSA_KEY'].filter(n=>!process.env[n]); if (miss.length){ console.log('Secrets missing: '+miss.join(', ')); process.exit(0); } }
webpush.setVapidDetails('https://jimcos00.github.io/wallet/', VAPID_PUBLIC, VAPID_PRIVATE);
const H = {Accept:'application/vnd.github+json', ...(GH_TOKEN?{Authorization:'Bearer '+GH_TOKEN}:{})};
const DESC = 'SP Wallet reminders (encrypted)';
function open(file){
  const j = JSON.parse(file), k = crypto.privateDecrypt({key:PUSH_RSA_KEY, padding:crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash:'sha256'}, Buffer.from(j.k,'base64'));
  const ct = Buffer.from(j.ct,'base64'), d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(j.iv,'base64'));
  d.setAuthTag(ct.subarray(ct.length-16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0,ct.length-16)), d.final()]).toString());
}
const money = (a, cur) => new Intl.NumberFormat('el-GR',{style:'currency',currency:cur||'EUR'}).format(a||0);
const dm = (s) => s.slice(8,10)+'/'+s.slice(5,7);
const api = async (path) => { const r = await fetch('https://api.github.com'+path, {headers:H}); return r.ok ? r.json() : null; };
async function all(path){ const out = []; for (let page=1; page<20; page++){ const l = await api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page); if (!Array.isArray(l) || !l.length) break; out.push(...l); if (l.length<100) break; } return out; }
const mine = await all(`/users/${OWNER}/gists`);
console.log('public gists:', mine.length);
const own = mine.filter(x=>x.description===DESC);
const hub = own.length ? own[own.length-1] : null;   // oldest one: other people fork it
console.log('reminder gists of', OWNER + ':', own.length);
// publish the public halves so other people's apps only need "Enable" + "Allow"
const rsaPub = crypto.createPublicKey(PUSH_RSA_KEY).export({type:'spki', format:'der'}).toString('base64');
const pub = JSON.stringify({vapid:VAPID_PUBLIC, rsa:rsaPub, hub: hub ? hub.id : null}, null, 1)+'\n';
const KF = new URL('../../push-keys.json', import.meta.url);
if (!fs.existsSync(KF) || fs.readFileSync(KF,'utf8') !== pub){ fs.writeFileSync(KF, pub); console.log('push-keys.json updated'); }
if (EVENT === 'push'){ console.log('keys only'); process.exit(0); }
const gists = [...own];
if (hub) for (const f of await all(`/gists/${hub.id}/forks`)){ const g = await api('/gists/'+f.id); if (g) gists.push(g); }
const seen = new Set();
let sent = 0;
for (const g of gists){
  for (const f of Object.values(g.files)){
    if (!/^dev-.*\.json$/.test(f.filename)) continue;
    let b; try { b = open(await (await fetch(f.raw_url)).text()); } catch(e){ console.log('skip', f.filename, e.message); continue; }
    const tomorrow = new Intl.DateTimeFormat('en-CA',{timeZone:b.tz||'Europe/Athens'}).format(new Date(Date.now()+864e5));
    let due = (b.plan||[]).filter(p=>p.d===tomorrow);
    if (TEST==='true' && !due.length) due = (b.plan||[]).slice(0,1);
    if (!due.length || !b.sub || seen.has(b.sub.endpoint)) continue;
    seen.add(b.sub.endpoint);
    const total = due.reduce((s,p)=>s+(p.a||0),0);
    const msg = due.length===1
      ? {title:`Αύριο χρέωση: ${due[0].n}`, body:`Αυτόματη χρέωση ${money(due[0].a,b.cur)} στις ${dm(due[0].d)}`}
      : {title:`Αύριο ${due.length} αυτόματες χρεώσεις · ${money(total,b.cur)}`, body:due.map(p=>`${p.n} ${money(p.a,b.cur)}`).join(' · ')};
    msg.tag = 'charge-'+due[0].d; msg.url = './#subs';
    try { await webpush.sendNotification(b.sub, JSON.stringify(msg), {TTL:86400}); sent++; console.log('sent', f.filename); }
    catch(e){ console.log('push failed', f.filename, e.statusCode||e.message); }
  }
}
console.log('done, sent', sent);
